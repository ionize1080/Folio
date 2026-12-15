"""Synthetic numbered Type 3 masks without a Unicode map (ISO 32000-2 §9.6.4)."""
import sys
from pathlib import Path
root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root/"native"))
from PIL import Image, ImageDraw, ImageFont
import pikepdf as p
import worker
import fitz
import pypdfium2 as pp


def create(path):
    font = ImageFont.truetype(str(root/"native/fonts/DejaVuSans.ttf"), 68)
    with p.new() as doc:
        page = doc.add_blank_page(page_size=(550, 560))
        procs = p.Dictionary()
        widths, names = p.Array(), p.Array([1])
        codepoints = "FOLI4826"
        for i, ch in enumerate(codepoints, 1):
            name = p.Name("/a" + str(i))
            width = int(font.getlength(ch) + 4)
            mask = Image.new("1", (width, 84), 1)
            ImageDraw.Draw(mask).text((1, 1), ch, fill=0, font=font)
            glyph = (f"{width} 0 0 0 {width} 84 d1\n"
                     f"{width} 0 0 84 0 0 cm\n"
                     f"BI /IM true /W {width} /H 84 /BPC 1 /F /AHx ID\n"
                     f"{mask.tobytes().hex()}>\nEI\n")
            procs[name] = doc.make_stream(glyph.encode("ascii"))
            widths.append(width)
            names.append(name)
        face = doc.make_indirect(p.Dictionary(
            Type=p.Name.Font, Subtype=p.Name.Type3, Name=p.Name.F,
            FirstChar=1, LastChar=len(widths),
            FontBBox=p.Array([0,0,100,84]), FontMatrix=p.Array([1,0,0,1,0,0]),
            Widths=widths, CharProcs=procs,
            Encoding=p.Dictionary(Type=p.Name.Encoding, Differences=names)))
        page.Resources = p.Dictionary(Font=p.Dictionary(F=face, H=p.Dictionary(
            Type=p.Name.Font, Subtype=p.Name.Type1, BaseFont=p.Name.Helvetica)))
        def show(word):
            return "<"+bytes([codepoints.index(c)+1 for c in word]).hex()+"> Tj"
        contents = "\n".join(f"BT /F 1 Tf .42 0 0 .42 98 {465-row*48} Tm {show('FOLIO')} 310 0 Td {show('4826')} ET"
                             for row in range(9))
        page.Contents = doc.make_stream((contents+"\nBT /H 16 Tf 90 65 Td (Keep 318) Tj ET").encode("ascii"))
        doc.save(path)


def verify(path):
    result = worker.run(dict(command="inspect", input=str(path), page=1))
    masks = [o for o in result["objects"] if o.get("bitmapText")]
    assert len(masks)==18 and all(o["flowEditable"] for o in masks), (len(masks),result["fonts"])
    assert not result["objects"][-1].get("bitmapText")
    with pp.PdfDocument(path) as pdf:
        page = pdf[0]
        tp = page.get_textpage()
        assert len(tp.get_text_range().strip()) > 80
        tp.close()
        assert worker.searchable_text(page, pp.raw, "any")
        assert not worker.searchable_text(page, pp.raw)
        page.close()
    with fitz.open(path) as doc:
        assert "Keep 318" in doc[0].get_text()


if __name__ == "__main__":
    path = Path(sys.argv[1]) if len(sys.argv)>1 else root/"tests/output/bitmap-text-2120.pdf"
    path.parent.mkdir(parents=True, exist_ok=True)
    create(path)
    verify(path)
    print("PASS Type 3 masks and smart OCR detection")
