"""Font programs, indirect and direct references, fields and late-page annotations."""
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "native"))
import pikepdf as p
from pikepdf import Array as A, Dictionary as D, Name as N
from document_utilities import process
from document_inventory import _name


def sample(path):
    with p.Pdf.new() as pdf:
        pdf.Root.Version = N("/2.0")
        pdf.docinfo["/Pages"] = "wrong"
        helv = pdf.make_indirect(D(Type=N.Font, Subtype=N.Type1, BaseFont=N.Helvetica))
        # The prefix does not establish that a program is present.
        courier = D(Type=N.Font, Subtype=N.Type1, BaseFont=N("/ABCDEF+Courier"))
        shared = pdf.make_indirect(D(Font=D(F1=helv, F2=courier)))
        for _ in range(501):
            pg = pdf.add_blank_page()
            pg.obj.Resources = shared
        pdf.pages[0].obj.Resources.Font.Alias = helv
        nested = pdf.make_stream(b"")
        nested.Type, nested.Subtype = N.XObject, N.Form
        nested.BBox = A([0, 0, 24, 24])
        nested.Resources = D(XObject=D(Cycle=nested), Font=D(F3=D(
            Type=N.Font, Subtype=N.Type3, Name=N("/Icons"), CharProcs=D(A=pdf.make_stream(b"1 0 d0")))))
        cmap = pdf.make_stream(b"/CIDInit /ProcSet findresource begin\n")
        cid = D(Subtype=N.CIDFontType2, BaseFont=N.Test,
                FontDescriptor=D(FontFile2=pdf.make_stream(b"program")))
        composite = pdf.make_indirect(D(Type=N.Font, Subtype=N.Type0, DescendantFonts=A([cid]),
                                        Encoding=N("/Identity-H"), ToUnicode=cmap))
        invalid = D(Type=N.Font, Subtype=N.Type3, Name=N("/Empty"), CharProcs=D())
        invalid_file = D(Type=N.Font, Subtype=N.Type1, BaseFont=N("/Broken"),
                         FontDescriptor=D(FontFile=N("/NotAStream")))
        last = pdf.pages[-1].obj
        last.Resources = D(Font=D(C=composite, I=invalid, B=invalid_file), XObject=D(Form=nested))
        field = pdf.make_indirect(D(T="City", FT=N.Tx))
        widgets = [pdf.make_indirect(D(Subtype=N.Widget, Parent=field, Rect=A([0, 0, 40, 10]))) for _ in range(2)]
        field.Kids = A(widgets)
        sig = pdf.make_indirect(D(FT=N.Sig, T="Signature", V=D(Type=N.Sig)))
        pdf.Root.AcroForm = D(Fields=A([field, sig]), DR=D(Font=D(Helv=helv, F3=composite)))
        pdf.pages[0].obj.Annots = A([widgets[0]])
        pdf.pages[7].obj.Annots = A([D(Subtype=N.Text, AP=D(N=D(On=nested)))])
        last.Annots = A([widgets[1], D(Subtype=N.Highlight), D(Subtype=N.Link), D(Subtype=N.Popup)])
        pdf.save(path, force_version="1.4")


def check(path):
    original = path.read_bytes()
    def read(**options):
        return process(dict(input=str(path), action="inspect", options=options))
    result = read()
    st = result["standards"]
    assert result["metadata"]["Pages"] == "wrong" and result["pages"] == 501
    assert st["pdfVersion"] == "2.0"
    assert st["inspectedPages"] == 501 and not st["inspectionPartial"] and not st["fontsPartial"]
    assert (st["annotations"], st["formFields"], st["widgets"], st["signatures"]) == (2, 2, 2, 1)
    assert (st["fontsTotal"], st["fontsEmbedded"], st["fontsType3"], st["fontsInvalid"]) == (6, 2, 1, 2)
    fonts = {f["name"]: f for f in st["fonts"]}
    assert fonts["Helvetica"]["ranges"] == [[1, 500]]
    assert fonts["Helvetica"]["status"] == "missing"
    assert fonts["ABCDEF+Courier"]["subsetTag"] and fonts["ABCDEF+Courier"]["status"] == "missing"
    assert fonts["ABCDEF+Courier"]["ref"] == ""
    assert fonts["Icons"]["ranges"] == [[8, 8], [501, 501]] and fonts["Icons"]["pageCount"] == 2
    assert fonts["Icons"]["status"] == "type3"
    assert fonts["Test"]["toUnicode"] and fonts["Test"]["program"] == "FontFile2"
    assert fonts["Test"]["descendant"] == "CIDFontType2" and fonts["Test"]["firstPage"] == 501
    assert fonts["Empty"]["status"] == fonts["Broken"]["status"] == "invalid"
    assert "standards" not in read(metadataOnly=True)
    assert path.read_bytes() == original
    for text, encoding in [("宋体", "gb18030"), ("新細明體", "big5"), ("黑体", "utf-8")]:
        name = p.Object.parse(b"/" + b"".join(b"#%02X" % b for b in text.encode(encoding)))
        assert _name(name) == text


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        pdf_path = Path(folder) / "inventory.pdf"
        sample(pdf_path)
        check(pdf_path)
    print("PASS document and font inventory, 501 pages, nested resources, encoding and widgets")
