"""Round-trip vector covers and title overlays without changing the input PDF."""
import base64
from pathlib import Path
import runpy
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"native"))
import fitz
import numpy as np
import pikepdf as p
from pikepdf import Name as N, Dictionary as D

helper = runpy.run_path(str(Path(__file__).with_name("bookmark-output-2120.py")))
create, run, entry, parsed, targets = (helper[k] for k in ("create","run","entry","parsed","targets"))


def covers(root):
    path = root/"original.pdf"
    create(path)
    before = path.read_bytes()
    titles = ["Section 1", "第一章 · 河流", "Résumé", "ישיבת צוות", "交通与城市"]
    opts = dict(entries=[entry(s,1 if i<2 else 5) for i,s in enumerate(titles)],
                position="cover", align="left", color="#175469", size=25, labelPrefix="Ch-")
    preview = run(path,"chapters",**opts,preview=True,previewPage=2)
    assert preview["count"]==2 and preview["target"]==5 and preview["items"]==5
    assert base64.b64decode(preview["preview"]).startswith(b"\x89PNG")
    res = run(path,"chapters",**opts)
    assert res["count"]==2 and res["missing"]==0 and res["pages"]==8
    with parsed(res) as pdf:
        targets(pdf,2,7)
        for index in (0,5):
            page = pdf.pages[index]
            assert len(page.Annots)==(2 if not index else 3)
            for link in page.Annots:
                assert link.P.objgen==page.obj.objgen and link.Dest[0].objgen==pdf.pages[index+1].obj.objgen
                assert link.Dest[1]==N.XYZ and abs(float(link.Dest[3])-345.78)<.001
    dst = root/"covers.pdf"
    dst.write_bytes(base64.b64decode(res["bytes"]))
    with fitz.open(dst) as doc:
        assert [page.get_label() for page in doc]==["Ch-1","i","ii","S-3","S-4","Ch-2","S-5","End"]
        assert doc[0].rect==doc[1].rect and doc[5].rect==doc[6].rect
        assert "第一章" in doc[0].get_text()
    repeat = run(dst,"chapters",entries=[entry("Old",2),entry("Old",7)],preview=True)
    assert repeat["count"]==0 and repeat["existing"]==2
    many = [entry("Group "+str(i),5) for i in range(124)]
    many[3]["title"] = ("A much longer title in the same chapter " * 80).strip()
    copy = run(path,"chapters",entries=many)
    assert copy["items"]==124 and copy["continuations"]==copy["count"]-1 and copy["count"]>2
    with parsed(copy) as pdf:
        body = 4+copy["count"]
        targets(pdf,1,body+1)
        for index in range(4,body):
            assert all(link.Dest[0].objgen==pdf.pages[body].obj.objgen for link in pdf.pages[index].Annots)
    with fitz.open(stream=base64.b64decode(copy["bytes"]),filetype="pdf") as doc:
        text = "".join("".join(doc[k].get_text().split()) for k in range(4,4+copy["count"]))
        assert text=="".join("".join(x["title"].split()) for x in many)
    for position in ["top","bottom"]:
        result = run(path,"chapters",entries=opts["entries"],position=position,size=11)
        with parsed(result) as pdf:
            targets(pdf,1,5)
            assert len(pdf.pages)==6
            assert N.FolioTitle in pdf.pages[0].Resources.XObject
            assert "/XObject" not in pdf.pages[1].Resources
    assert path.read_bytes()==before


def check_geometry(root):
    file = root/"mixed.pdf"
    with p.Pdf.new() as pdf:
        shared = pdf.make_indirect(D(XObject=D()))
        stream = pdf.make_stream(b"1 0 0 1 30 15 cm\n")
        shared_content = pdf.make_indirect(p.Array([stream]))
        for i in range(8):
            page = pdf.add_blank_page(page_size=(600,760))
            page.obj.CropBox = [15,21,540,700]
            page.obj.Rotate = (i%4)*90
            page.obj.UserUnit = 1+i//4
            page.obj.Resources = shared
            page.obj.Contents = shared_content
        pdf.save(file,min_version="1.6")
    entries = [entry("Running-"+str(i),i+1) for i in range(8)]
    now = file
    for position in ["top","bottom"]:
        opts = dict(entries=entries,position=position,margin=23,size=12,align="right")
        preview = run(now,"chapters",**opts,preview=True,previewPage=6)
        assert (preview["width"],preview["height"])==(1358,1050)
        result = run(now,"chapters",**opts)
        assert result["pages"]==result["count"]==8
        out = root/(position+".pdf")
        out.write_bytes(base64.b64decode(result["bytes"]))
        with fitz.open(out) as doc:
            for i,page in enumerate(doc):
                words = page.get_text("words")
                assert len(words)==(1 if position=="top" else 2)
                assert all(word[4]=="Running-"+str(i) for word in words)
                # Measure where actual ink lands. The translation of MuPDF's
                # rotation_matrix can be in unscaled units even on /UserUnit 2.
                pix = page.get_pixmap(colorspace=fitz.csGRAY)
                pixels = np.frombuffer(pix.samples,dtype=np.uint8).reshape(pix.height,pix.width)
                y,x = np.where(pixels<186)
                assert abs(pix.width-x.max()-23)<4,(i,x.max(),pix.width)
                assert 23<=y.min()<=30,(i,y.min())
                if position=="bottom":
                    assert 22<=pix.height-y.max()<=31,(i,y.max(),pix.height)
        now = out
    for position in ("top","bottom"):
        assert run(now,"chapters",entries=entries,position=position,preview=True)["existing"]==8


def avoid_overlap(root):
    path = root/"fixtures.pdf"
    with fitz.open() as doc:
        pg = doc.new_page()
        pg.insert_text((18,28),"Existing header",fontsize=12)
        pg = doc.new_page()
        for t in range(3,115,6):
            pg.draw_line((0,t),(550,t),width=2)
        doc.new_page(width=152,height=58)
        doc.save(path)
    entries = [entry("Head",1),entry("Head",2)]
    opts = dict(position="top",entries=entries,align="left",margin=18,avoid=True)
    result = run(path,"chapters",**opts)
    assert result["moved"]==1 and result["occupiedPages"]==[2] and result["count"]==1
    with fitz.open(stream=base64.b64decode(result["bytes"]),filetype="pdf") as doc:
        a,b = doc[0].search_for("Existing")[0],doc[0].search_for("Head",quads=False)[-1]
        assert a.y1<=b.y0 or a.y0>=b.y1,(a,b)
        assert "Head" not in doc[1].get_text()
    result = run(path,"chapters",entries=[entry("Blank page",3)],position="cover")
    assert result["narrower"]==1 and result["count"]==1
    # One title per line would overlap the dark band. Whole titles can
    # share the clear area when the user enables compact fallback.
    compact = root/"dense.pdf"
    with fitz.open() as doc:
        pg = doc.new_page()
        for y in range(45,215,5):
            pg.draw_line((0,y),(595,y),width=2)
        doc.save(compact)
    group = [entry("Topic "+str(i),1) for i in range(5)]
    opts = dict(position="top",entries=group,margin=18,avoid=True)
    assert run(compact,"chapters",preview=True,**opts)["occupied"]==1
    fitted = run(compact,"chapters",compact=True,**opts)
    assert fitted["compacted"]==1 and fitted["items"]==5 and fitted["occupied"]==0
    with fitz.open(stream=base64.b64decode(fitted["bytes"]),filetype="pdf") as doc:
        assert doc[0].get_text().count("Topic")==5
        assert all(word[3]<45 for word in doc[0].get_text("words"))
    for item in (dict(position="bad"),dict(margin=-10),dict(size=102),dict(color="unknown"),dict(align="bad")):
        try:
            run(path,"chapters",entries=entries,**item)
        except ValueError:
            continue
        raise AssertionError("Accepted an invalid chapter style")


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as folder:
        for check in (covers,check_geometry,avoid_overlap):
            check(Path(folder))
            print("PASS",check.__name__)
