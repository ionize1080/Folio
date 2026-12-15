"""Confirm per-instance edits, repeated re-entry and link-only preview isolation."""
import io
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).parent))
from p8_helpers import dump, models, pixels, save, fitz
import pikepdf
import pypdfium2 as pdfium
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject as A, DictionaryObject as D, NameObject as N
from pypdf.generic import FloatObject as F, NumberObject as I, BooleanObject, TextStringObject
from pypdf.generic import DecodedStreamObject, ContentStream
from form_compat import reopen
from form_scopes import restore
from pdf_writer import clone_document, remove_orphans
from preview_page import paragraph_preview_writer

def source(text):
    with fitz.open() as d:
        p=d.new_page(width=225,height=155)
        p.insert_text((30,70),text,fontsize=16,fontname="helv")
        return PdfReader(io.BytesIO(d.tobytes())).pages[0]

def fixture(kind):
    writer=PdfWriter()
    f=DecodedStreamObject()
    original=source("Shared 2026")
    f.update({N('/Type'):N('/XObject'),N('/Subtype'):N('/Form'),
              N('/BBox'):A(F(x) for x in original.mediabox),
              N('/Matrix'):A(F(x) for x in [.99,0,0,.99,5,3]),
              N('/Resources'):original['/Resources'].clone(writer)})
    code=original.get_contents().get_data()
    if kind=='isolated':
        f[N('/Group')]=D({N('/Type'):N('/Group'),N('/S'):N('/Transparency'),
            N('/I'):BooleanObject(True),N('/CS'):N('/DeviceRGB')})
    if kind=='layer':
        group=writer._add_object(D({N('/Type'):N('/OCG'),N('/Name'):TextStringObject("Text")}))
        f[N('/OC')]=group
        f['/Resources'][N('/Properties')]=D({N('/Inner'):D({N('/Type'):N('/OCMD'),
            N('/P'):N('/AnyOn'),N('/OCGs'):group})})
        code=b"/OC /Inner BDC\n"+code+b"\nEMC"
        writer.root_object[N('/OCProperties')]=D({N('/OCGs'):A([group]),
            N('/D'):D({N('/Order'):A([group]),N('/ON'):A([group])})})
    f.set_data(code)
    fp=writer._add_object(f)
    for _ in range(2):
        page=writer.add_blank_page(width=550,height=400)
        # The page's own text means this isn't just a wrapper page. Both
        # placements and the next page deliberately share the very same Form.
        label=source("Page header")
        resources=label['/Resources'].clone(writer)
        resources[N('/XObject')]=D({N('/Body'):fp})
        page[N('/Resources')]=resources
        s=DecodedStreamObject()
        s.set_data(label.get_contents().get_data()+b"\nq 1 0 0 1 20 155 cm /Body Do Q\nq 1 0 0 1 270 155 cm /Body Do Q")
        page[N('/Contents')]=writer._add_object(s)
    return dump(writer)

def rendered(data):
    with pdfium.PdfDocument(data) as d:
        page=d[0]
        bitmap=page.render(scale=1.5)
        try:return bytes(bitmap.buffer)
        finally:bitmap.close();page.close()

for kind in ('mixed','isolated','layer'):
    raw=fixture(kind)
    expanded=reopen(raw,[1],edit_view=True)
    assert b'FolioEditViews' in expanded, kind
    writer=clone_document(PdfReader(io.BytesIO(expanded)))
    restore(writer.pages[0]);remove_orphans(writer)
    same=dump(writer)
    assert b'FolioEditViews' not in same and b'FolioP7_' not in same
    assert pixels(raw)==pixels(same) and rendered(raw)==rendered(same)
    first=raw
    for old,new in [('Shared 2026','Revised 2045'),('Revised 2045','Verified 42')]:
        _,candidates=models(first)
        target=min((m for m in candidates if m['text'].strip()==old),key=lambda m:m['frame']['x'])
        target['text']=new
        target['frame']['width']=128
        target['frame']['height']=48
        target['runs']=[{**target['runs'][0],'start':0,'end':len(new)}]
        changed=save(first,target)
        assert b'FolioEditViews' not in changed
        _,after=models(changed)
        assert sorted(m['text'].strip() for m in after)==sorted([new,"Shared 2026","Page header"]), (kind,[m['text'] for m in after])
        assert pixels(raw,1)==pixels(changed,1)
        assert pixels(raw,clip=fitz.Rect(260,0,550,400))==pixels(changed,clip=fitz.Rect(260,0,550,400))
        with pikepdf.open(io.BytesIO(changed)) as pdf:
            p=pdf.pages[0]
            names=[x.operands[0] for x in pikepdf.parse_content_stream(p) if str(x.operator)=='Do']
            assert len(names)==2 and names[0]!=names[1]
            form=p.Resources.XObject[names[0]]
            assert list(form.Matrix)==list(p.Resources.XObject.Body.Matrix)
            if kind=='isolated':assert form.Group.I and form.Group.S==pikepdf.Name.Transparency
            if kind=='layer':
                assert form.OC.objgen==pdf.Root.OCProperties.OCGs[0].objgen
                assert form.Resources.Properties.Inner.OCGs.objgen==form.OC.objgen
                assert b'/OC /Inner BDC' in form.read_bytes()
        first=changed
    print(kind,'preserved and edited twice',flush=True)

# Internal link targets must not load the sibling page into a display-only writer.
w=PdfWriter()
p=w.add_page(source("Link owner"))
other=w.add_page(source("Destination"))
dest=A([other.indirect_reference,N('/Fit')])
link=D({N('/Type'):N('/Annot'),N('/Subtype'):N('/Link'),
        N('/Rect'):A(I(x) for x in (10,35,150,87)),N('/Dest'):dest,
        N('/Border'):A([I(0),I(0),I(1)]),N('/P'):p.indirect_reference})
p[N('/Annots')]=A([w._add_object(link)])
w.root_object[N('/OpenAction')]=dest
r=PdfReader(io.BytesIO(dump(w)))
candidate,owner=paragraph_preview_writer(r,1,[{'type':'flow','page':1}])
assert len(candidate.pages)==1 and owner is r.pages[0]
assert owner['/Annots'][0].get_object()['/Dest'][0]==r.pages[1].indirect_reference
assert candidate.pages[0]['/Annots'][0].get_object()['/Border']==[0,0,1]
assert '/Dest' not in candidate.pages[0]['/Annots'][0].get_object()
assert '/OpenAction' not in candidate.root_object
print('Linked page preview retains appearance without following destinations')
