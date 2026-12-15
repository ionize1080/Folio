"""Run native source discovery, TOC synthesis and page-tree rewrites end to end."""
import base64
import io
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "native"))
import fitz
import pikepdf as p
from pikepdf import Array as A, Dictionary as D, Name as N
from document_utilities import process


def create(path):
    with fitz.open() as doc:
        for i in range(6):
            page=doc.new_page(width=490,height=670)
            page.insert_text((50,110),"Sheet %d"%(i+1),fontsize=22)
            if not i:
                for k,name in enumerate(["Echo", "Orchid", "Stone", "Review", "Elsewhere",
                                        "Echo road", "Echonet", "ECHO"]):
                    page.insert_text((50,180+k*42),name,fontsize=14)
        data=doc.tobytes()
    with p.open(io.BytesIO(data)) as pdf:
        pages=[pg.obj for pg in pdf.pages]
        f=pages[0]
        f.CropBox=A([17,22,451,641])
        f.Rotate=90
        dest=A([pages[4],N.XYZ,17,345.78,None])
        main=pdf.make_indirect(D(Type=N.Annot,Subtype=N.Highlight,Rect=[50,485,84,504],
                      QuadPoints=[50,504,84,504,50,485,84,485],C=[1,0,0],T=p.String("Author"),
                      Contents=p.String("Check date"),P=f))
        reply=pdf.make_indirect(D(Type=N.Annot,Subtype=N.Text,IRT=main,Rect=[120,485,135,504],
                       Contents=p.String("Confirmed"),T=p.String("Second"),P=f))
        field=pdf.make_indirect(D(Type=N.Annot,Subtype=N.Widget,FT=N.Tx,Rect=[48,356,135,383],
                       T=p.String("Name"),V=p.String("Sample"),P=f))
        pdf.Root.AcroForm=D(Fields=[field])
        pdf.Root.Names=D(Dests=D(Names=[p.String("Chapter"),D(D=dest)]))
        f.Annots=A([main,reply,field,
          pdf.make_indirect(D(Type=N.Annot,Subtype=N.Link,Rect=[48,398,135,423],Dest=p.String("Chapter"),P=f)),
          pdf.make_indirect(D(Type=N.Annot,Subtype=N.Link,Rect=[48,315,135,341],
                          A=D(S=N.URI,URI=p.String("https://example.org/")),P=f))])
        root=pdf.make_indirect(D(Type=N.Outlines,Count=1))
        item=pdf.make_indirect(D(Title=p.String("Original"),Parent=root,A=D(S=N.GoTo,D=dest,Next=D(S=N.Named,N=N.FirstPage))))
        root.First=root.Last=item
        pdf.Root.Outlines=root
        pdf.Root.PageLabels=D(Nums=[0,D(S=N.r),2,D(S=N.D,St=3,P=p.String("S-")),5,D(P=p.String("End"))])
        pdf.save(path)


def run(path,operation,**opts):
    return process({"input":str(path),"action":"bookmark-tools","options":{"operation":operation,**opts}})


def parsed(result):
    return p.open(io.BytesIO(base64.b64decode(result["bytes"])))


def entry(title,page=5):
    return dict(title=title,page=page,mode="XYZ",args=[17,345.78,None],level=2)


def targets(pdf,first,fifth):
    leaf=pdf.Root.Outlines.Last
    assert str(leaf.Title)=="Original" and leaf.A.Next.N==N.FirstPage
    page=pdf.pages[fifth-1].obj
    assert page.objgen==leaf.A.D[0].objgen==pdf.Root.Names.Dests.Names[1].D[0].objgen
    start=pdf.pages[first-1].obj
    assert start.Rotate==90 and list(start.CropBox)==[17,22,451,641]
    assert len(start.Annots)==5
    assert start.Annots[1].IRT.objgen==start.Annots[0].objgen
    field=pdf.Root.AcroForm.Fields[0]
    assert field.objgen==start.Annots[2].objgen and field.P.objgen==start.objgen


def check(path):
    before=path.read_bytes()
    def collect(kind,**opts):
        return run(path,"collect",pages=[1,2],source=kind,**opts)["items"]
    h=collect("highlights")
    assert len(h)==1 and h[0]["title"]=="Echo" and h[0]["color"].lower()=="#ff0000",h
    assert h[0]["target"]["args"]==[50,510,None]
    assert [x["title"] for x in collect("comments")]==["Check date"]
    assert [x["title"] for x in collect("comments",replies=True)]==["Check date","Confirmed"]
    link=collect("links")
    assert len(link)==1 and link[0]["title"]=="Stone" and link[0]["target"]["page"]==5,link
    assert [x["title"] for x in collect("text",terms=["Orchid","Sheet","Sheet"],every=True)]==["Sheet","Orchid","Sheet"]
    opts=dict(pages=[1],entries=[entry(x) for x in ["Echo","Orchid","Review","Stone","Elsewhere"]])
    preview=run(path,"links",preview=True,whole=True,**opts)
    assert preview["count"]==3 and preview["skipped"]==3,preview
    assert run(path,"links",preview=True,whole=False,**opts)["count"]==4
    assert run(path,"links",preview=True,whole=True,case=True,**opts)["count"]==2
    collision=run(path,"links",preview=True,pages=[1],entries=[entry("Echo"),entry("ECHO",3)])
    assert collision["ambiguous"]==1 and collision["count"]==0
    output=run(path,"links",whole=True,underline=True,**opts)
    with parsed(output) as pdf:
        annots=pdf.pages[0].Annots
        assert len(annots)==8
        assert all(a.BS.S==N.U and a.Dest[0].objgen==pdf.pages[4].objgen for a in list(annots)[5:])
        assert abs(float(annots[5].Rect[0])-50)<0.2
        assert 480<float(annots[5].Rect[1])<490
    entries=[entry("第 %d 节 · Résumé 假名"%(i+1),i%6+1) for i in range(90)]
    entries[5]["title"]="Very long heading in a nested outline " * 14
    opts=dict(title="综合目录",entries=entries,insertAt=2,logical=True,leaders=True,includeBookmark=True)
    preview=run(path,"contents",preview=True,previewPage=2,**opts)
    assert preview["count"]>=3 and preview["page"]==2 and preview["items"]==90,preview["count"]
    assert base64.b64decode(preview["preview"]).startswith(b"\x89PNG")
    doc=run(path,"contents",**opts)
    n=doc["count"]
    assert doc["pages"]==n+6 and n==preview["count"]
    with parsed(doc) as pdf:
        targets(pdf,1,5+n)
        root=pdf.Root.Outlines
        assert root.Count==2 and root.First.objgen==root.Last.Prev.objgen
        assert root.First.Dest[0].objgen==pdf.pages[1].objgen
        links=[a for i in range(1,n+1) for a in pdf.pages[i].Annots]
        assert len(links)>=90
        assert links[0].Dest[0].objgen==pdf.pages[0].objgen
        assert links[-1].Dest[0].objgen==pdf.pages[n+5].objgen
    with fitz.open(stream=base64.b64decode(doc["bytes"]),filetype="pdf") as out:
        assert [pg.get_label() for pg in out]==["i"]+["TOC-"+str(k+1) for k in range(n)]+["ii","S-3","S-4","S-5","End"]
        assert "综合目录" in out[1].get_text()
    result=run(path,"reorder",order=[5,6,3,4,1,2])
    with parsed(result) as pdf:
        targets(pdf,5,1)
    with fitz.open(stream=base64.b64decode(result["bytes"]),filetype="pdf") as pdf:
        assert [pg.get_label() for pg in pdf]==["S-5","End","S-3","S-4","i","ii"]
        assert all("Sheet "+str(page) in pdf[i].get_text() for i,page in enumerate([5,6,3,4,1,2]))
    for bad in [[1,1,3,4,5,6],[0,1,2,3,4,5],[],[True,2,3,4,5,6]]:
        try:
            run(path,"reorder",order=bad)
        except ValueError:
            continue
        raise AssertionError("Accepted invalid page order")
    assert path.read_bytes()==before
    print("PASS: rotated source, replies, named links, exclusions, TOC pages",n,"page reorder, labels, forms, action chains")


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as directory:
        path=Path(directory)/"chapters.pdf"
        create(path)
        check(path)
