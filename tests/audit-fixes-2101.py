"""Regression tests for native Python audit fixes (Folio 2.10.1)."""
import base64
import io
import os
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "native"))

import fitz
import pikepdf
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, FloatObject, NameObject

import content
import document_assembly
import document_utilities
import image_compression
import large_pdf
import page_organization
import pdf_structure
import table_export


def test_document_assembly_blocks_path_traversal():
    doc = fitz.open()
    doc.new_page()
    raw = doc.tobytes()
    doc.close()
    try:
        document_assembly.assemble({
            "bytes": base64.b64encode(raw).decode(),
            "parts": [{"data": base64.b64encode(b"x").decode(), "format": r"a\..\..\escaped.txt"}],
        })
        raise AssertionError("Expected ValueError for path traversal format")
    except ValueError:
        pass


def test_encryption_preserved_in_image_compression_and_structure():
    with tempfile.TemporaryDirectory(prefix="folio-enc-") as tmp:
        src = Path(tmp) / "enc.pdf"
        doc = fitz.open()
        p = doc.new_page()
        p.insert_text((72, 72), "Secret")
        doc.save(src, encryption=fitz.PDF_ENCRYPT_AES_256, owner_pw="owner123", user_pw="user123")
        doc.close()

        res = image_compression.process({"input": str(src), "options": {"password": "user123", "preset": "balanced"}})
        out = base64.b64decode(res["bytes"])
        with fitz.open(stream=out, filetype="pdf") as check:
            assert check.is_encrypted, "image_compression stripped PDF encryption"

        owner_only = Path(tmp) / "owner.pdf"
        with pikepdf.new() as pdf:
            pdf.add_blank_page()
            pdf.save(owner_only, encryption=pikepdf.Encryption(owner="owner123", user="", R=6))
        lres = pdf_structure.layers({"input": str(owner_only), "options": {"operation": "create", "name": "L1", "pages": [1]}})
        with pikepdf.open(io.BytesIO(base64.b64decode(lres["bytes"])), password="owner123") as check:
            assert check.is_encrypted, "pdf_structure stripped owner encryption"

        plain = Path(tmp) / "plain.pdf"
        with pikepdf.new() as pdf:
            pdf.add_blank_page()
            pdf.save(plain)
        pres = pdf_structure.layers({"input": str(plain), "options": {"operation": "create", "name": "L2", "pages": [1]}})
        with pikepdf.open(io.BytesIO(base64.b64decode(pres["bytes"]))) as check:
            assert not check.is_encrypted, "pdf_structure unexpectedly encrypted plain PDF"


def test_blank_page_without_resources():
    writer = PdfWriter()
    page = writer.add_blank_page(width=200, height=200)
    page.pop("/Resources", None)
    buf = io.BytesIO()
    writer.write(buf)
    reader = PdfReader(io.BytesIO(buf.getvalue()))
    stream, objs = content.map_objects(reader.pages[0])
    assert objs == []


def test_quadpoints_scaled_on_page_resize():
    writer = PdfWriter()
    page = writer.add_blank_page(width=200, height=200)
    annot = DictionaryObject({
        NameObject("/Type"): NameObject("/Annot"),
        NameObject("/Subtype"): NameObject("/Highlight"),
        NameObject("/Rect"): ArrayObject([FloatObject(50), FloatObject(50), FloatObject(100), FloatObject(70)]),
        NameObject("/QuadPoints"): ArrayObject([FloatObject(50), FloatObject(70), FloatObject(100), FloatObject(70), FloatObject(50), FloatObject(50), FloatObject(100), FloatObject(50)]),
    })
    page[NameObject("/Annots")] = ArrayObject([writer._add_object(annot)])
    buf = io.BytesIO()
    writer.write(buf)
    raw = buf.getvalue()

    with tempfile.TemporaryDirectory(prefix="folio-qp-") as tmp:
        src = Path(tmp) / "qp.pdf"
        src.write_bytes(raw)
        res = page_organization.process({
            "input": str(src),
            "options": {"order": [{"source": "current", "page": 1, "size": [400, 400], "resize": {"keepAspect": True}}]},
        })
    out = PdfReader(io.BytesIO(base64.b64decode(res["bytes"])))
    a = out.pages[0]["/Annots"][0].get_object()
    rect = [float(v) for v in a["/Rect"]]
    qp = [float(v) for v in a["/QuadPoints"]]
    assert [round(v) for v in rect] == [100, 100, 200, 140], rect
    assert [round(v) for v in qp] == [100, 140, 200, 140, 100, 100, 200, 100], qp


def test_table_export_csv_minus_and_xlsx_control_chars():
    table = {
        "rows": 1,
        "columns": 2,
        "cells": [
            {"row": 0, "column": 0, "model": {"text": "-2+3+cmd|' /C calc'!A0"}},
            {"row": 0, "column": 1, "model": {"text": "hello\x02world"}},
        ],
    }
    csv_text = base64.b64decode(table_export.export(table, "csv")["base64"]).decode("utf-8-sig")
    assert csv_text.startswith("'-2+3"), csv_text
    xlsx_bytes = base64.b64decode(table_export.export(table, "xlsx")["base64"])
    with zipfile.ZipFile(io.BytesIO(xlsx_bytes)) as z:
        sheet = z.read("xl/worksheets/sheet1.xml")
        root = ET.fromstring(sheet)
        assert "helloworld" in ET.tostring(root, encoding="unicode")


def test_large_pdf_outline_count_iso_32000_2():
    with tempfile.TemporaryDirectory(prefix="folio-lpdf-") as tmp:
        src = Path(tmp) / "in.pdf"
        dst = Path(tmp) / "out.pdf"
        doc = fitz.open()
        doc.new_page()
        doc.set_toc([[1, "A", 1], [2, "B", 1], [3, "C", 1]])
        # Collapse both A and B
        xrefs = doc.get_outline_xrefs()
        doc.xref_set_key(xrefs[0], "Count", "-1")
        doc.xref_set_key(xrefs[1], "Count", "-1")
        doc.save(src)
        doc.close()

        info = large_pdf.process({"command": "large-info", "input": str(src)})
        large_pdf.process({"command": "large-save", "input": str(src), "output": str(dst), "outlines": info["outlines"]})
        with fitz.open(dst) as check:
            out_xrefs = check.get_outline_xrefs()
            # A is closed; if A were opened, only B is visible (B itself is closed), so A's Count must be -1 (not -2).
            assert check.xref_get_key(out_xrefs[0], "Count") == ("int", "-1")


def test_document_utilities_xmp_and_flags():
    with tempfile.TemporaryDirectory(prefix="folio-util-") as tmp:
        src = Path(tmp) / "in.pdf"
        doc = fitz.open()
        doc.new_page()
        doc.save(src)
        doc.close()
        res = document_utilities.process({"input": str(src), "action": "metadata", "options": {"fields": {"/Title": "Audit Title"}}})
        with pikepdf.open(io.BytesIO(base64.b64decode(res["bytes"]))) as check:
            with check.open_metadata() as xmp:
                assert xmp.get("dc:title") == "Audit Title"
        enc = document_utilities.process({"input": str(src), "action": "encrypt", "options": {"ownerPassword": "pw"}})
        assert enc["encrypted"] is True


if __name__ == "__main__":
    for fn in [
        test_document_assembly_blocks_path_traversal,
        test_encryption_preserved_in_image_compression_and_structure,
        test_blank_page_without_resources,
        test_quadpoints_scaled_on_page_resize,
        test_table_export_csv_minus_and_xlsx_control_chars,
        test_large_pdf_outline_count_iso_32000_2,
        test_document_utilities_xmp_and_flags,
    ]:
        fn()
        print("PASS", fn.__name__)
