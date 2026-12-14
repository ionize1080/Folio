"""Comprehensive native regression suite for Folio 2.11.0 ISO 32000-2 standards features."""
import base64
import io
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "native"))

import fitz
import pikepdf

from document_utilities import process


def _make_sample_pdf(path, pages=6, encrypted=False):
    doc = fitz.open()
    for i in range(pages):
        p = doc.new_page(width=595, height=842)
        p.insert_text((72, 72), f"Document Page {i + 1}", fontsize=14)
        if i == 0:
            p.insert_text((72, 120), "Contact: alice.smith@example.com", fontsize=11)
            p.insert_text((72, 145), "Phone: 13812345678", fontsize=11)
            p.insert_text((72, 170), "Secret Code: PROJECT-APOLLO-99", fontsize=11)
            p.insert_text((72, 195), "Public Notice: Keep this intact.", fontsize=11)
    doc.set_metadata({"title": "Confidential Draft", "author": "Alice"})
    if encrypted:
        doc.save(path, encryption=fitz.PDF_ENCRYPT_AES_256, owner_pw="owner123", user_pw="")
    else:
        doc.save(path)
    doc.close()


def test_page_labels_iso_32000_2():
    with tempfile.TemporaryDirectory(prefix="folio-pl-") as tmp:
        src = Path(tmp) / "src.pdf"
        _make_sample_pdf(src, pages=6, encrypted=True)
        # Must reject first range not starting on page 1 (ISO 32000-2 §12.4.2).
        try:
            process({"input": str(src), "action": "page-labels", "options": {"operation": "set", "ranges": [{"startPage": 2, "style": "D", "start": 1}]}})
            raise AssertionError("Expected ValueError when startPage 1 is missing")
        except ValueError:
            pass

        res = process({
            "input": str(src),
            "action": "page-labels",
            "options": {
                "operation": "set",
                "ranges": [
                    {"startPage": 1, "style": "r", "prefix": "", "start": 1},
                    {"startPage": 3, "style": "D", "prefix": "", "start": 1},
                    {"startPage": 5, "style": "A", "prefix": "App-", "start": 26},
                ],
            },
        })
        assert res["preview"] == ["i", "ii", "1", "2", "App-Z", "App-AA"], res["preview"]
        out = Path(tmp) / "out.pdf"
        out.write_bytes(base64.b64decode(res["bytes"]))
        with pikepdf.open(out, password="owner123") as check:
            assert check.is_encrypted, "page-labels must preserve encryption"
        inspected = process({"input": str(out), "action": "page-labels", "options": {"operation": "inspect"}})
        assert inspected["preview"] == ["i", "ii", "1", "2", "App-Z", "App-AA"], inspected


def test_viewer_preferences_iso_32000_2():
    with tempfile.TemporaryDirectory(prefix="folio-vp-") as tmp:
        src = Path(tmp) / "src.pdf"
        _make_sample_pdf(src, pages=4)
        res = process({
            "input": str(src),
            "action": "viewer-preferences",
            "options": {
                "operation": "set",
                "pageLayout": "TwoPageRight",
                "pageMode": "UseThumbs",
                "direction": "R2L",
                "displayDocTitle": True,
                "fitWindow": True,
                "openPage": 3,
            },
        })
        out = Path(tmp) / "out.pdf"
        out.write_bytes(base64.b64decode(res["bytes"]))
        inspected = process({"input": str(out), "action": "viewer-preferences", "options": {"operation": "inspect"}})
        assert inspected["pageLayout"] == "TwoPageRight"
        assert inspected["pageMode"] == "UseThumbs"
        assert inspected["direction"] == "R2L"
        assert inspected["displayDocTitle"] is True
        assert inspected["fitWindow"] is True
        assert inspected["openPage"] == 3


def test_attachments_and_associated_files():
    with tempfile.TemporaryDirectory(prefix="folio-att-") as tmp:
        src = Path(tmp) / "src.pdf"
        _make_sample_pdf(src, pages=2)
        payload = b"id,value\nalpha,42\n"
        added = process({
            "input": str(src),
            "action": "attachments",
            "options": {
                "operation": "add",
                "filename": "metrics.csv",
                "description": "Quarterly CSV data",
                "relationship": "Data",
                "data": base64.b64encode(payload).decode(),
            },
        })
        out = Path(tmp) / "with-att.pdf"
        out.write_bytes(base64.b64decode(added["bytes"]))

        listed = process({"input": str(out), "action": "attachments", "options": {"operation": "list"}})
        assert listed["total"] == 1, listed
        item = listed["attachments"][0]
        assert item["filename"] == "metrics.csv"
        assert item["relationship"] == "Data"
        assert item["size"] == len(payload)
        assert len(item["checksum"]) == 32

        ext = process({"input": str(out), "action": "attachments", "options": {"operation": "extract", "id": item["id"]}})
        assert base64.b64decode(ext["bytes"]) == payload

        ext_all = process({"input": str(out), "action": "attachments", "options": {"operation": "extract", "all": True}})
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(ext_all["bytes"]))) as zf:
            assert zf.read("metrics.csv") == payload

        removed = process({"input": str(out), "action": "attachments", "options": {"operation": "remove", "id": item["id"]}})
        out2 = Path(tmp) / "no-att.pdf"
        out2.write_bytes(base64.b64decode(removed["bytes"]))
        listed2 = process({"input": str(out2), "action": "attachments", "options": {"operation": "list"}})
        assert listed2["total"] == 0


def test_true_redaction_and_sanitization():
    with tempfile.TemporaryDirectory(prefix="folio-red-") as tmp:
        src = Path(tmp) / "src.pdf"
        _make_sample_pdf(src, pages=2)
        preview = process({
            "input": str(src),
            "action": "redact",
            "options": {
                "operation": "preview",
                "queries": ["PROJECT-APOLLO-99"],
                "presets": ["email", "phone"],
            },
        })
        assert preview["totalMatches"] >= 3, preview
        assert preview["pagesAffected"] == 1

        applied = process({
            "input": str(src),
            "action": "redact",
            "options": {
                "operation": "apply",
                "queries": ["PROJECT-APOLLO-99"],
                "presets": ["email", "phone"],
                "overlayText": "REDACTED",
                "sanitize": True,
            },
        })
        assert applied["verified"] is True, applied
        assert applied["redactedCount"] >= 3
        out_bytes = base64.b64decode(applied["bytes"])
        with fitz.open(stream=out_bytes, filetype="pdf") as check:
            text = check[0].get_text()
            assert "PROJECT-APOLLO-99" not in text, text
            assert "alice.smith@example.com" not in text, text
            assert "13812345678" not in text, text
            assert "Public Notice: Keep this intact." in text, text
            assert not (check.metadata.get("title") or "").strip()


def test_annotations_report_and_flatten_and_choice_forms():
    with tempfile.TemporaryDirectory(prefix="folio-ann-") as tmp:
        src = Path(tmp) / "src.pdf"
        doc = fitz.open()
        page = doc.new_page()
        page.insert_text((72, 72), "Reviewable paragraph text")
        annot = page.add_text_annot((100, 100), "=1+1 dangerous note")
        annot.set_info(title="Reviewer A", subject="Audit")
        annot.update()
        w = fitz.Widget()
        w.field_name = "department"
        w.field_type = fitz.PDF_WIDGET_TYPE_COMBOBOX
        w.choice_values = ["Finance", "Engineering", "Legal"]
        w.field_value = "Finance"
        w.rect = fitz.Rect(72, 160, 240, 185)
        page.add_widget(w)
        doc.save(src)
        doc.close()

        # Choice form inspect + fill
        forms = process({"input": str(src), "action": "forms"})
        assert forms["fields"][0]["choice"] is True
        assert "Engineering" in forms["fields"][0]["options"]
        filled = process({"input": str(src), "action": "fill", "options": {"fields": {"department": "Engineering"}}})
        filled_path = Path(tmp) / "filled.pdf"
        filled_path.write_bytes(base64.b64decode(filled["bytes"]))
        forms2 = process({"input": str(filled_path), "action": "forms"})
        assert forms2["fields"][0]["value"] == "Engineering", forms2

        # Annotations report & CSV formula guard
        rep = process({"input": str(filled_path), "action": "annotations-report", "options": {"operation": "inspect"}})
        assert rep["total"] == 1
        assert rep["annotations"][0]["author"] == "Reviewer A"
        csv_exp = process({"input": str(filled_path), "action": "annotations-report", "options": {"operation": "export", "format": "csv"}})
        csv_text = base64.b64decode(csv_exp["bytes"]).decode("utf-8-sig")
        assert "'=1+1 dangerous note" in csv_text, csv_text

        md_exp = process({"input": str(filled_path), "action": "annotations-report", "options": {"operation": "export", "format": "md"}})
        md_text = base64.b64decode(md_exp["bytes"]).decode("utf-8")
        assert "Reviewer A" in md_text

        # Flatten forms & annotations
        flat = process({"input": str(filled_path), "action": "flatten", "options": {"forms": True, "annotations": True}})
        assert flat["flattenedForms"] >= 1
        assert flat["flattenedAnnotations"] >= 1
        flat_path = Path(tmp) / "flat.pdf"
        flat_path.write_bytes(base64.b64decode(flat["bytes"]))
        assert process({"input": str(flat_path), "action": "forms"})["fields"] == []
        assert process({"input": str(flat_path), "action": "annotations-report"})["total"] == 0


def test_signatures_inspector_and_document_health():
    with tempfile.TemporaryDirectory(prefix="folio-sig-") as tmp:
        src = Path(tmp) / "sig.pdf"
        with pikepdf.new() as pdf:
            page = pdf.add_blank_page()
            sig_dict = pdf.make_indirect(pikepdf.Dictionary(
                Type=pikepdf.Name.Sig,
                Filter=pikepdf.Name("/Adobe.PPKLite"),
                SubFilter=pikepdf.Name("/adbe.pkcs7.detached"),
                Name="Jane Doe",
                Reason="Approved for release",
                Location="Shanghai",
                M="D:20261214120000+08'00'",
                ByteRange=pikepdf.Array([0, 10, 20, 30]),
                Contents=pikepdf.String(b"\x30\x00"),
            ))
            sig_field = pdf.make_indirect(pikepdf.Dictionary(
                FT=pikepdf.Name.Sig,
                T="ApprovalSig",
                V=sig_dict,
                P=page.obj,
            ))
            pdf.Root.AcroForm = pikepdf.Dictionary(Fields=pikepdf.Array([sig_field]))
            pdf.save(src)

        sigs = process({"input": str(src), "action": "signatures"})
        assert sigs["signedCount"] == 1, sigs
        entry = sigs["signatures"][0]
        assert entry["signer"] == "Jane Doe"
        assert entry["subFilter"] == "adbe.pkcs7.detached"
        assert entry["reason"] == "Approved for release"
        assert entry["signingTime"].startswith("2026-12-14 12:00:00")

        info = process({"input": str(src), "action": "inspect"})
        assert info["pages"] == 1
        assert info["standards"]["signatures"] == 1
        assert info["standards"]["pdfVersion"]


if __name__ == "__main__":
    for fn in (
        test_page_labels_iso_32000_2,
        test_viewer_preferences_iso_32000_2,
        test_attachments_and_associated_files,
        test_true_redaction_and_sanitization,
        test_annotations_report_and_flatten_and_choice_forms,
        test_signatures_inspector_and_document_health,
    ):
        fn()
        print("PASS", fn.__name__)
