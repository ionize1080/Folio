"""ISO 32000-2:2020 clauses 7.9.4, 7.9.7 and 12.4.2, plus associated files."""
import base64
import hashlib
import io
import sys
import tempfile
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "native"))
import pikepdf as p
from document_utilities import process
from pdf_standards import _parse_pdf_date, format_page_label


def dates():
    for raw, expected in [
        ("D:2024", "2024-01-01 00:00:00"),
        ("D:202402", "2024-02-01 00:00:00"),
        ("D:20240229", "2024-02-29 00:00:00"),
        ("D:2024022923", "2024-02-29 23:00:00"),
        ("D:202402292314", "2024-02-29 23:14:00"),
        ("D:20240229231430Z", "2024-02-29 23:14:30 Z"),
        ("D:20240229231430Z00'00", "2024-02-29 23:14:30 Z"),
        ("D:20240229231430-06'45'", "2024-02-29 23:14:30 -06:45"),
        ("D:20240229231430+05'30", "2024-02-29 23:14:30 +05:30"),
        ("D:20240229231430+0800", "2024-02-29 23:14:30 +08:00"),
        ("D:20240229231430+03'", "2024-02-29 23:14:30 +03:00"),
        ("D:20240229231430-23'59", "2024-02-29 23:14:30 -23:59"),
    ]:
        assert _parse_pdf_date(p.String(raw)) == expected, raw
    for raw in ["D:2023bad", "2025", "D:202400", "D:20240231", "D:20230229",
                "D:20241231246011", "D:20241231235961", "D:20241231235959+24'00",
                "D:20241231235959-08'60", "D:20241231235959Z00'01", "D:20241231235959Zremainder",
                "D:2024123123595", "D:20240101120000+", "D:0000", "D:２０２６"]:
        assert _parse_pdf_date(raw) == raw, raw


def labels(folder):
    for n, s in [(1, "A"), (26, "Z"), (27, "AA"), (28, "BB"), (52, "ZZ"), (53, "AAA"), (313, "A"*13)]:
        assert format_page_label("A", n) == s
        assert format_page_label("a", n, "册-") == "册-" + s.lower()
    assert format_page_label("A", 2**31 - 1) == str(2**31 - 1)
    assert format_page_label("r", 7002) == "mmmmmmmii"
    file = folder/"labels.pdf"
    with p.new() as pdf:
        for _ in range(8):
            pdf.add_blank_page()
        first = pdf.make_indirect(p.Dictionary(Nums=p.Array([
            0, p.Dictionary(S=p.Name.A, St=311), True, p.Dictionary(S=p.Name.r),
            1.7, p.Dictionary(S=p.Name.D), "2", p.Dictionary(S=p.Name.a),
            3, p.Dictionary(S=p.Name.r, St=4000), 3, p.Dictionary(S=p.Name.D),
        ])))
        last = pdf.make_indirect(p.Dictionary(Nums=p.Array([
            5, p.Dictionary(S=p.Name.D, St=4.9), 6, p.Dictionary(P="末", St=False), 7,
        ])))
        pdf.Root.PageLabels = p.Dictionary(Kids=p.Array([first, last, last]))
        pdf.save(file)
    args = {"input": str(file), "action": "page-labels"}
    r = process(args)
    assert r["preview"] == ["Y"*12, "Z"*12, "A"*13, "mmmm", "mmmmi", "1", "末", "末"], r
    assert [item["startPage"] for item in r["ranges"]] == [1, 4, 6, 7]
    encoded = process({**args, "options": {"operation": "set", "ranges": r["ranges"]}})
    file.write_bytes(base64.b64decode(encoded["bytes"]))
    assert process(args) == r
    with p.open(file) as pdf:
        assert list(pdf.Root.PageLabels.Nums)[::2] == [0, 3, 5, 6]


def file_manager(file, password=""):
    def manage(operation="list", **options):
        r = process({"input": str(file), "action": "attachments",
                     "options": dict(options, operation=operation, password=password)})
        if "bytes" in r:
            content = base64.b64decode(r.pop("bytes"), validate=True)
            assert len(content) == r["size"]
            if operation in {"add", "remove"}:
                assert r["extension"] == "pdf"
                file.write_bytes(content)
            else:
                return content
        return r
    return manage


def attachments(folder):
    file = folder / "associated.pdf"
    with p.new() as pdf:
        first, second = pdf.add_blank_page(), pdf.add_blank_page()
        def spec(name, data):
            return p.AttachedFileSpec(pdf, data, filename=name, relationship=p.Name.Data)
        doc = spec("report.csv", b"master")
        pdf.attachments["p1-a1"] = doc
        pdf.attachments["REPORT (2).csv"] = spec("REPORT (2).csv", b"other")
        note = pdf.make_indirect(p.Dictionary(Type=p.Name.Annot, Subtype=p.Name.FileAttachment,
            Rect=[30,40,50,60], FS=spec("../REPORT.csv", b"note").obj, Contents="see note"))
        popup = pdf.make_indirect(p.Dictionary(Type=p.Name.Annot, Subtype=p.Name.Popup,
            Rect=[50,50,150,100], Parent=note))
        note.Popup = popup
        free = spec("aux.txt", b"separate").obj
        comment = pdf.make_indirect(p.Dictionary(Type=p.Name.Annot, Subtype=p.Name.Text,
            Rect=[10,20,30,40], AF=[doc.obj, free]))
        first.Annots = p.Array([note, popup, comment])
        pdf.Root.AF = p.Array([doc.obj, doc.obj])
        second.AF = p.Array([doc.obj])
        leaf = pdf.make_stream(b"", Type=p.Name.XObject, Subtype=p.Name.Form, BBox=[0,0,1,1], AF=[doc.obj])
        form = pdf.make_stream(b"", Type=p.Name.XObject, Subtype=p.Name.Form, BBox=[0,0,1,1])
        form.Resources = p.Dictionary(XObject=p.Dictionary(Leaf=leaf, Loop=form))
        second.Resources = p.Dictionary(XObject=p.Dictionary(Fm=form), Properties=p.Dictionary(Link=[doc.obj]))
        pdf.Root.StructTreeRoot = pdf.make_indirect(p.Dictionary(Type=p.Name.StructTreeRoot, K=[
            pdf.make_indirect(p.Dictionary(S=p.Name.P, AF=[doc.obj], K=0))]))
        pdf.Root.DPartRoot = pdf.make_indirect(p.Dictionary(DPartRootNode=p.Dictionary(
            DParts=[pdf.make_indirect(p.Dictionary(AF=[doc.obj, free]))])))
        pdf.save(file, min_version="2.0")
    manage = file_manager(file)
    listed = manage()
    items = {v["id"]: v for v in listed["attachments"]}
    assert len(items) == listed["total"] == 4, items
    assert {v["source"] for v in items["embedded:p1-a1"]["locations"]} == {
        "af", "page", "annotation-af", "structure", "content", "xobject", "dpart"}
    assert manage("extract", id="annotation:p1-a1", name="p1-a1") == b"note"
    with zipfile.ZipFile(io.BytesIO(manage("extract", all=True))) as z:
        assert {k.casefold(): z.read(k) for k in z.namelist()} == {
            "report.csv": b"master", "report (2).csv": b"other", "report (3).csv": b"note", "_aux.txt": b"separate"}
    manage("remove", id="annotation:p1-a1", name="p1-a1")
    assert manage()["total"] == 3
    assert manage("extract", id="embedded:p1-a1") == b"master"
    with p.open(file) as pdf:
        assert len(pdf.pages[0].Annots) == 1 and pdf.pages[0].Annots[0].Subtype == p.Name.Text
    manage("remove", id="embedded:p1-a1")
    assert manage()["total"] == 2
    with p.open(file) as pdf:
        assert "/AF" not in pdf.Root and "/AF" not in pdf.pages[1]
        assert not len(pdf.pages[1].Resources.Properties.Link)
        assert "/AF" not in pdf.pages[1].Resources.XObject.Fm.Resources.XObject.Leaf
        assert len(pdf.pages[0].Annots[0].AF) == 1
        assert "/AF" not in pdf.Root.StructTreeRoot.K[0]
    free_row = next(row for row in manage()["attachments"] if row["filename"] == "aux.txt")
    manage("remove", id=free_row["id"])
    assert manage()["total"] == 1
    with p.open(file) as pdf:
        assert "/AF" not in pdf.pages[0].Annots[0]
        assert "/AF" not in pdf.Root.DPartRoot.DPartRootNode.DParts[0]
    with p.open(file, allow_overwriting_input=True) as pdf:
        alias = pdf.attachments["REPORT (2).csv"]
        pdf.attachments["alias"] = alias
        pdf.Root.AF = p.Array([alias.obj])
        pdf.pages[0].Annots.append(pdf.make_indirect(p.Dictionary(Type=p.Name.Annot,
            Subtype=p.Name.FileAttachment, Rect=[0,0,10,10], FS=alias.obj)))
        pdf.save(file)
    manage("remove", id="embedded:alias")
    assert manage("extract", id="embedded:REPORT (2).csv") == b"other"
    with p.open(file) as pdf:
        assert len(pdf.Root.AF) == 1 and pdf.Root.AF[0].EF.F.read_bytes() == b"other"
    manage("remove", id="embedded:REPORT (2).csv")
    assert manage("extract", id="annotation:p1-a2") == b"other"
    with p.open(file) as pdf:
        assert "/AF" not in pdf.Root


def add_files(folder):
    for secure, archive in [(False, False), (True, False), (False, True)]:
        file = folder / f"add-{secure}-{archive}.pdf"
        password = "reader" if secure else ""
        with p.new() as pdf:
            pdf.add_blank_page()
            pdf.add_blank_page()
            if archive:
                with pdf.open_metadata() as meta:
                    meta["pdfaid:part"] = "3"
                    meta["pdfaid:conformance"] = "B"
            pdf.save(file, min_version="1.7",
                     encryption=p.Encryption(user=password, owner="owner", R=6) if secure else False)
        manage = file_manager(file, password)
        assert manage()["associationRequired"] is archive
        for bad in [{"page": 0}, {"page": 3}, {"page": True}, {"relationship": "Bad"}]:
            try:
                manage("add", filename="bad", data="", **bad)
                raise AssertionError(bad)
            except ValueError:
                pass
        row = manage("add", filename="café.txt", data="", associate=False)
        assert row["attachmentSize"] == 0 and row["added"] == "café.txt"
        assert manage("extract", id="embedded:café.txt") == b""
        with p.open(file, password=password) as pdf:
            assert pdf.is_encrypted is secure
            assert ("/AF" in pdf.Root) == archive
            assert ("/AFRelationship" in pdf.attachments["café.txt"].obj) == archive
            if not secure:
                assert pdf.pdf_version == "1.7"
        b64 = base64.b64encode(b"abc").decode()
        row = manage("add", filename="CAFÉ (2).txt", data=b64, page=2, relationship="Source")
        new = manage("add", filename="cafe\u0301.txt", data=b64, page=1, relationship="Data")
        assert new["added"].endswith(" (3).txt")
        assert manage()["total"] == 3
        with p.open(file, password=password) as pdf:
            assert pdf.is_encrypted is secure and pdf.pdf_version == ("1.7" if archive else "2.0")
            assert pdf.pages[1].AF[0].AFRelationship == p.Name.Source
            assert pdf.pages[0].AF[0].AFRelationship == p.Name.Data
            params = pdf.pages[0].AF[0].EF.F.Params
            assert params.Size == 3 and bytes(params.CheckSum) == hashlib.md5(b"abc").digest()
            assert str(params.ModDate).endswith("Z")
        manage("remove", name=new["added"])
        assert manage()["total"] == 2


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="folio-standards-") as temp:
        dates()
        labels(Path(temp))
        attachments(Path(temp))
        add_files(Path(temp))
    print("PASS dates, label ranges, number trees, attachment identity and associated files")
