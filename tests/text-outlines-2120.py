"""Native text outlining. Check real paths, appearance, isolation and OCR retention."""
import base64
import io
from pathlib import Path
import sys
import tempfile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"native"))
import fitz
import pikepdf as p
from pikepdf import Dictionary as D, Name as N
from document_utilities import process
from text_outlines import compare


def fixture(path):
    with p.Pdf.new() as pdf:
        helv = pdf.make_indirect(D(Type=N.Font,Subtype=N.Type1,BaseFont=N.Helvetica))
        times = pdf.make_indirect(D(Type=N.Font,Subtype=N.Type1,BaseFont=N("/Times-Bold")))
        art = pdf.make_stream(b"0 0 0 0 11 12 d1 0 0 11 12 re f")
        mask = pdf.make_stream(b"0 0 0 0 10 10 d1 10 0 0 10 0 0 cm BI /IM true /W 4 /H 4 /BPC 1 /F /AHx ID\n0F6F6F0F>\nEI\n")
        t3 = pdf.make_indirect(D(Type=N.Font,Subtype=N.Type3,FontMatrix=[0.05,0,0,0.05,0,0],
                 CharProcs=D(g1=art,g2=mask),FontBBox=[0,0,14,14],FirstChar=65,LastChar=66,
                 Encoding=D(Type=N.Encoding,Differences=[65,N.g1,N.g2]),Widths=[14,14]))
        form = pdf.make_stream(b"BT /F1 12 Tf 1 0 0 1 0 4 Tm (Shared) Tj ET")
        form.Type=N.XObject
        form.Subtype=N.Form
        form.Matrix=[1,0,0,1,0,0]
        form.BBox=[0,0,112,30]
        form.Resources=D(Font=D(F1=helv))
        resources=pdf.make_indirect(D(Font=D(F1=helv,F2=times,T3=t3),XObject=D(Box=form),
             ExtGState=D(Fade=D(ca=0.62,CA=0.7))))
        pg=[pdf.add_blank_page(page_size=(480,690)) for _ in range(7)]
        for page in pg:
            page.Resources=resources
        pg[0].obj.CropBox=[11,26,437,665]
        pg[0].obj.Rotate=90
        pg[0].obj.Contents=pdf.make_stream(
          b"q .16 .42 .55 rg 10 50 312 9 re f 1 .12 -.1 1 12 0 cm /Fade gs "
          b"/P <</MCID 0>> BDC BT /F1 17.5 Tf 1.25 Tc 3 Tw 88 Tz 21 TL 2 Ts "
          b"64 512 Td [(AV) 135 (W) -245 ( Text)] TJ (Quote) ' 3 .3 (Next) \" ET EMC Q "
          b"q 0.6 w 0.1 0.4 0.8 RG BT /F2 33 Tf 1 Tr 63 300 Td (Stroke) Tj ET Q "
          b"q .2 .3 .6 rg 0 0 0 RG .4 w BT /F1 35 Tf 2 Tr 62 202 Td (Both) Tj ET Q")
        pg[1].obj.Contents=pdf.make_stream(
          b"q 1 0 0 1 50 100 cm /Box Do Q q 1 0 0 1 50 170 cm BT 3 Tc ET /Box Do Q")
        pg[2].obj.Contents=pdf.make_stream(b"q 1 0 0 1 80 260 cm /Box Do Q")
        pg[3].obj.Contents=pdf.make_stream(
          b"BT /F1 15 Tf 3 Tr 60 550 Td (Hidden OCR) Tj 0 Tr (Tail) Tj ET "
          b"BT /F2 16 Tf 1 0 0 1 62 202 Tm (Other) Tj ET")
        pg[4].obj.Contents=pdf.make_stream(
          b"q BT /F1 52 Tf 7 Tr 60 450 Td (Cl) Tj (ip) Tj ET .1 .55 .3 rg 22 270 400 300 re f Q")
        pg[5].obj.Contents=pdf.make_stream(
          b"q 0 0.4 0.6 rg BT /T3 -34 Tf 270 370 Td (AABBA) Tj ET Q")
        pg[6].obj.Contents=pdf.make_stream(b"1 0 0 rg 20 40 100 70 re f")
        pg[0].obj.Annots=[pdf.make_indirect(D(Type=N.Annot,Subtype=N.Link,Rect=[31,26,66,48],
            Border=[0,0,0],Dest=[pg[2].obj,N.Fit],P=pg[0].obj)),
            pdf.make_indirect(D(Type=N.Annot,Subtype=N.Text,Rect=[41,128,66,148],
              Contents=p.String("Keep comment"),P=pg[0].obj))]
        root=pdf.make_indirect(D(Type=N.Outlines,Count=1))
        root.First=root.Last=pdf.make_indirect(D(Title=p.String("Retain"),Parent=root,Dest=[pg[0].obj,N.XYZ,None,60,None]))
        pdf.Root.Outlines=root
        pdf.Root.PageLabels=D(Nums=[0,D(S=N.r)])
        pdf.save(path)


def run(path,**opts):
    return process({"input":str(path),"action":"text-outlines","options":opts})


def check(path):
    original=path.read_bytes()
    preview=run(path,pages=[1,3],preview=True,previewPage=1)
    assert "bytes" not in preview
    assert base64.b64decode(preview["before"]).startswith(b"\x89PNG")
    assert base64.b64decode(preview["after"]).startswith(b"\x89PNG")
    assert preview["summary"]["glyphs"]>10
    assert set(preview["fonts"])=={"Helvetica","Times-Bold"}
    assert not run(path,pages=[7]).get("bytes")
    assert not run(path,pages=[2],forms=False).get("bytes")
    result=run(path,pages=[1,2,4,5,6,7])
    print(result["summary"],result["report"])
    assert result["summary"]["converted"]==5
    assert result["summary"]["invisible"]==1
    data=base64.b64decode(result["bytes"])
    with p.open(io.BytesIO(data)) as pdf:
        assert len(pdf.pages)==7
        assert pdf.pages[0].Rotate==90 and list(pdf.pages[0].CropBox)==[11,26,437,665]
        assert pdf.pages[0].Annots[0].Dest[0].objgen==pdf.pages[2].objgen
        assert str(pdf.pages[0].Annots[1].Contents)=="Keep comment"
        assert pdf.Root.Outlines.First.Dest[0].objgen==pdf.pages[0].objgen
        ops=lambda num:[str(v.operator) for v in p.parse_content_stream(pdf.pages[num])]
        assert "c" in ops(0) and "S" in ops(0) and "B" in ops(0)
        assert "Tj" not in ops(0) and "TJ" not in ops(0)
        assert "BDC" in ops(0) and "EMC" in ops(0)
        assert "/Font" not in pdf.pages[0].Resources
        assert ops(3).count("Tj")==1 and "W" in ops(4)
        assert "Tj" not in ops(5) and "re" in ops(5) and "INLINE IMAGE" not in ops(5)
        assert pdf.pages[1].Resources.objgen!=pdf.pages[2].Resources.objgen
        for op in p.parse_content_stream(pdf.pages[1]):
            if str(op.operator)=="Do":
                assert b"Tj" not in pdf.pages[1].Resources.XObject[str(op.operands[0])].read_bytes()
    with fitz.open(stream=data,filetype="pdf") as doc:
        assert not doc[0].get_text().strip()
        assert not doc[1].get_text().strip()
        assert "Shared" in doc[2].get_text()
        assert doc[3].get_text().strip()=="Hidden OCR",doc[3].get_text()
        assert doc[4].get_label()=="v"
    filtered=run(path,pages=[1],font="Times-Bold")
    with fitz.open(stream=base64.b64decode(filtered["bytes"]),filetype="pdf") as doc:
        text=doc[0].get_text()
        assert "Stroke" not in text and "Next" in text and "Both" in text
    assert original==path.read_bytes()
    print("PASS: fill, stroke, clip, shared forms, Type3 masks, OCR, links, rotation, selection, filter")


def local_difference():
    with fitz.open() as doc:
        pg=doc.new_page(width=500,height=500)
        pg.draw_rect((60,60,220,190),fill=(0,0,0))
        before=pg.get_pixmap()
        pg.draw_rect((311,311,319,319),fill=(0,0,0))
        after=pg.get_pixmap()
        delta=compare(before,after)
        assert delta["mae"]<1 and not delta["verified"],delta


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as directory:
        f=Path(directory)/"original.pdf"
        fixture(f)
        check(f)
        local_difference()
