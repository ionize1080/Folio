"""Physical page marks, widgets and render transforms with shared page arrays."""
import base64
import io
from pathlib import Path
import sys
import tempfile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"native"))
import fitz
import numpy as np
import pikepdf as p
from pikepdf import Array as A, Dictionary as D, Name as N
from document_utilities import process


def fixture(path):
    with p.Pdf.new() as pdf:
        other = pdf.make_stream(b"")
        other.Type=N.XObject
        other.Subtype=N.Form
        other.BBox=A([0,0,20,20])
        shared = pdf.make_indirect(D(XObject=D(FolioMark=other)))
        content = pdf.make_indirect(A([pdf.make_stream(b"1 0 0 1 40 80 cm\n")]))
        for i in range(12):
            page = pdf.add_blank_page(page_size=(600,760))
            page.obj.MediaBox = [-30,-40,570,720]
            page.obj.CropBox = [15,21,540,700]
            page.obj.Rotate = (i%4)*90
            page.obj.UserUnit = [1,1.25,2][i//4]
            page.obj.Resources = shared
            page.obj.Contents = content
        pdf.save(path,min_version="1.7")


def pixels(page):
    pix = page.get_pixmap(colorspace=fitz.csGRAY)
    ys,xs = np.where(np.frombuffer(pix.samples,np.uint8).reshape(pix.height,pix.width)<210)
    return (xs.min(),ys.min(),xs.max(),ys.max()) if xs.size else None


def check(path):
    before = path.read_bytes()
    def api(action,**options):
        return process(dict(input=str(path),action=action,options=options))
    order = [dict(page=i) for i in range(1,13)]
    # Only eight selected pages receive marks. No other page, resource or
    # content stream changes, even though they share both dictionaries.
    wanted = [1,3,4,6,9,10,11,12]
    for kind in ["header","footer","watermark","background"]:
        mark = dict(kind=kind,align="right",margin=23,text="NOTE-{bates}",pages=wanted,
                    opacity=1,size=12,color="#335577")
        data = base64.b64decode(api("organize-pages",order=order,marks=mark)["bytes"])
        with p.open(io.BytesIO(data)) as pdf, fitz.open(stream=data,filetype="pdf") as doc:
            for i,page in enumerate(doc):
                resources = pdf.pages[i].Resources.XObject
                assert resources.FolioMark.read_bytes()==b""
                original = [s for s in pdf.pages[i].Contents if s.read_bytes()==b"1 0 0 1 40 80 cm\n"]
                assert len(original)==1
                if i+1 not in wanted:
                    assert pixels(page) is None and len(resources)==1
                    continue
                assert len(resources)==2 and "/FolioMark1" in resources
                x,y,r,t = pixels(page)
                if kind=="background":
                    assert x<=1 and y<=1 and r>=page.rect.width-2 and t>=page.rect.height-2
                    continue
                assert page.get_text().strip()=="NOTE-%06d"%(wanted.index(i+1)+1)
                assert 21<page.rect.width-r<28,(i,r,page.rect)
                if kind=="header":
                    assert 24<y<31
                elif kind=="footer":
                    assert 24<page.rect.height-t<32
                else:
                    assert abs(t-page.rect.height/2)<5
    fields = [dict(name="Field"+str(i),type="text",page=i,rect=[16,24,156,56],value="Test") for i in range(1,13)]
    result = api("create-form",fields=fields)
    with fitz.open(stream=base64.b64decode(result["bytes"]),filetype="pdf") as doc:
        for page in doc:
            assert pixels(page)==(16,24,155,55)
    for i in range(12):
        a = 1/[1,1.25,2][i//4]
        matrix = [(a,0,0,-a,15,700),(0,a,a,0,15,21),(-a,0,0,a,540,21),(0,-a,-a,0,540,700)][i%4]
        rendered = api("render-page",page=i+1,dpi=72)
        assert np.allclose(rendered["imageToPdf"],matrix,atol=.0001)
    assert path.read_bytes()==before


def extreme(path):
    with p.Pdf.new() as pdf:
        for width,height,unit in [(612,792,1),(4,4,1),(1800,3600,10)]:
            pg=pdf.add_blank_page(page_size=(width,height))
            pg.obj.MediaBox=A([width,height,0,0])
            pg.obj.CropBox=A([0,height,width,0])
            pg.obj.UserUnit=unit
        pdf.save(path,min_version="1.7")
    def invoke(**opts):
        result=process(dict(input=str(path),action="organize-pages",options=opts))
        return base64.b64decode(result["bytes"])
    order=[dict(page=i+1) for i in range(3)]
    marks=dict(kind="header",text="Q-{bates}",margin=24,size=10)
    try:
        invoke(order=order,marks=marks)
    except ValueError:
        pass
    else:
        raise AssertionError("Unrequested scaling on a 4 pt page")
    data=invoke(order=order,marks=dict(marks,fit=True))
    with fitz.open(stream=data,filetype="pdf") as doc:
        assert [page.get_text().strip() for page in doc]==["Q-000001","Q-000002","Q-000003"]
        assert tuple(doc[2].rect)==(0,0,18000,36000)
    order[0]["crop"]=[10,20,30,40]
    with p.open(io.BytesIO(invoke(order=order))) as pdf:
        assert list(pdf.pages[0].cropbox)==[10,40,582,772]


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as folder:
        source = Path(folder)/"shared.pdf"
        fixture(source)
        check(source)
        extreme(Path(folder)/"sizes.pdf")
        print("PASS shared streams, inherited resources, all right angles, UserUnit, forms and page markings")
