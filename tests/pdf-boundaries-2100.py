"""Synthetic PDF checks without external documents or networking."""
import base64, hashlib, json, sys, zipfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, 'native')
import fitz, pikepdf, worker
from pypdf import PdfReader
from browser_fonts import cff_units
from clip_contract import clip_states
from document_utilities import process
from story import layout

out = Path('tests/output/boundaries-2100')
out.mkdir(exist_ok=True, parents=True)


def reject(call):
    try:
        call()
    except ValueError:
        return
    raise AssertionError('Invalid input was accepted')


def utility(source, action, **options):
    result = process({'input': str(source), 'action': action, 'options': options})
    if 'bytes' not in result:
        return result
    path = out / (action + '.' + result['extension'])
    path.write_bytes(base64.b64decode(result['bytes']))
    return path


assert cff_units([.00048828099, 0, 0, .00048828099, 0, 0]) == 2048
assert cff_units([.001, 0, 0, .001, 0, 0]) == 1000
for matrix in ([.001, 0, 0, .002, 0, 0], [.001, 0, 0, .001, 1, 0], [.001, 1, 0, .001, 0, 0]):
    reject(lambda: cff_units(matrix))

for mode in range(4, 8):
    ops = [([], b'q'), ([], b'BT'), ([mode], b'Tr'), ([b'A'], b'Tj'),
           ([], b'ET'), ([], b'BT'), ([[b'B']], b'TJ'), ([], b'ET'), ([], b'Q')]
    states = clip_states(ops)
    assert states[3] == () and states[4] == (None,) and states[7] == (None, None) and states[8] == ()

source = out / 'sample.pdf'
with fitz.open() as doc:
    for angle in (0, 90, 180, 270):
        p = doc.new_page(width=360, height=460)
        p.set_rotation(angle)
        p.insert_text((25, 50), 'Original page ' + str(angle))
    pm = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 28, 36), True)
    pm.clear_with(128)
    pm.set_alpha(bytes(range(252)) * 4)
    ref = doc[0].insert_image(fitz.Rect(80, 80, 108, 116), pixmap=pm)
    doc[1].insert_image(fitz.Rect(20, 20, 48, 56), xref=ref)
    doc.save(source)
digest = hashlib.sha256(source.read_bytes()).digest()

order = [{'page': i} for i in range(1, 5)]
stamp = dict(kind='footer', pages=[4, 2, 2, 1], text='DOC-{bates}', digits=4, start=98, align='right')
marked = utility(source, 'organize-pages', order=order, marks=stamp)
with fitz.open(marked) as doc:
    for n, token in enumerate(('DOC-0098', 'DOC-0099', None, 'DOC-0100')):
        p = doc[n]
        if token is None:
            assert 'DOC-' not in p.get_text()
            continue
        hits = p.search_for(token)
        assert len(hits) == 1
        box = hits[0] * p.rotation_matrix
        assert box.y0 > p.rect.height - 55 and abs(p.rect.width - box.x1 - 24) < 2, box
for option in ({'pages': [0]}, {'start': -1}, {'digits': 13}, {'margin': -1}):
    reject(lambda: utility(source, 'organize-pages', order=order, marks={**stamp, **option}))

archive = utility(source, 'export-images', pages=[1, 2], mode='embedded')
with zipfile.ZipFile(archive) as z:
    items = json.loads(z.read('manifest.json'))['images']
    assert len(items) == 1 and items[0]['pages'] == [1, 2]
    for k in ('file', 'softMask'):
        pm = fitz.Pixmap(z.read(items[0][k]))
        assert (pm.width, pm.height) == (28, 36)
reject(lambda: utility(source, 'export-images', pages=[3], mode='embedded'))
reject(lambda: utility(source, 'export-images', pages=[0], mode='embedded'))

form = utility(source, 'create-form', fields=[
    dict(name='Receipt', type='checkbox', page=2, rect=[300, 40, 318, 58]),
    dict(name='Review', page=1, rect=[25, 180, 340, 300], multiline=True),
    dict(name='Fixed', page=1, rect=[25, 310, 300, 335])
])
reject(lambda: utility(source, 'create-form', fields=[dict(name='x.y', page=1, rect=[20, 20, 80, 40])]))
custom = out / 'author.pdf'
with pikepdf.open(form) as pdf:
    w = pdf.pages[1].Annots[0]
    w.AP.N['/Approved'] = w.AP.N['/Yes']
    del w.AP.N['/Yes']
    pdf.pages[0].Annots[1].Ff = 1
    pdf.save(custom)
fields = {f['name']: f for f in utility(custom, 'forms')['fields']}
assert fields['Review']['multiline'] and not fields['Fixed']['editable']
assert fields['Receipt']['checkbox'] and not fields['Receipt']['checked']
reject(lambda: utility(custom, 'fill', fields={'Fixed': 'change'}))
with fitz.open(custom) as doc:
    p = doc[1]
    rect = next(p.widgets()).rect * p.rotation_matrix
    assert abs(rect.x0 - 300) < .01 and abs(rect.y0 - 40) < .01, rect
    off = p.get_pixmap().digest
filled = utility(custom, 'fill', fields={'Receipt': True, 'Review': 'Original figures\nChecked on receipt'})
assert PdfReader(filled).get_fields()['Receipt']['/V'] == '/Approved'
with pikepdf.open(filled) as pdf:
    assert str(pdf.pages[1].Annots[0].AS) == '/Approved'
with fitz.open(filled) as doc:
    assert doc[1].get_pixmap().digest != off
    assert 'Checked on receipt' in next(doc[0].widgets()).field_value
cleared = utility(filled, 'fill', fields={'Receipt': False, 'Review': '已核对页码和图表\n通过复核'})
with fitz.open(cleared) as doc:
    assert doc[1].get_pixmap().digest == off
    assert '已核对页码和图表\n通过复核' in doc[0].get_text()

# Accept the first text box on a page with no resources or contents.
blank = out / 'blank.pdf'
with pikepdf.new() as doc:
    p = doc.add_blank_page(page_size=(480, 320))
    del p.Resources
    del p.Contents
    doc.save(blank)
model = dict(text='Review well-being figures before publication.', pageWidth=480, pageHeight=320,
             frame=dict(x=20, y=50, width=410, height=150), size=12, lineHeight=1.2,
             color='#104488', align='left', layoutMode='reflow')
res = layout(model)
assert not res['overflow'] and res['mappingComplete']
changed = worker.run(dict(input=str(blank), command='apply', page=1, edits=[
    dict(page=1, type='flow', sources=[], model=model, fragment=res['fragment'])]))
with fitz.open(stream=base64.b64decode(changed['bytes']), filetype='pdf') as doc:
    assert doc[0].get_text().strip() == model['text'], doc[0].get_text()
assert hashlib.sha256(source.read_bytes()).digest() == digest

# Two instances share a stencil. The second is in a different fill colour.
stencil = out / 'stencil.pdf'
with pikepdf.new() as doc:
    p = doc.add_blank_page(page_size=(200, 100))
    img = doc.make_stream(bytes([0x00, 0x55] * 4))
    img.Type = pikepdf.Name.XObject
    img.Subtype = pikepdf.Name.Image
    img.Width = 8
    img.Height = 8
    img.BitsPerComponent = 1
    img.ImageMask = True
    p.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(Mask=img))
    p.Contents = doc.make_stream(b'1 0 0 rg q 0 0 1 rg Q q 64 0 0 64 12 20 cm /Mask Do Q '
                                 b'q 0 1 0 rg 64 0 0 64 112 20 cm /Mask Do Q')
    doc.save(stencil)
args = dict(input=str(stencil), page=1)
image = worker.run(dict(command='inspect', imagesOnly=True, **args))['objects'][0]
from image_adjustments import source_image
assert source_image(dict(index=image['index'], **args)).getpixel((0,0))[:3] == (255,0,0)
result = worker.run(dict(command='apply', edits=[dict(page=1, type='image', index=image['index'],
                         matrix=image['matrix'], signature=image['signature'], adjustments={'saturation':-100})], **args))
with fitz.open(stencil) as src, fitz.open(stream=base64.b64decode(result['bytes']), filetype='pdf') as dst:
    left, right = fitz.Rect(0,0,100,100), fitz.Rect(100,0,200,100)
    assert src[0].get_pixmap(clip=left).digest != dst[0].get_pixmap(clip=left).digest
    assert src[0].get_pixmap(clip=right).digest == dst[0].get_pixmap(clip=right).digest
    assert len(dst[0].get_images()) == 1

packed = {**model, 'fitFrame':True, 'size':16, 'frame':dict(x=20, y=50, width=270, height=22),
          'runs':[dict(start=0, end=6, size=18)]}
fit = worker.run(dict(command='flow-layout', model=packed))
assert not fit['frameOverset'] and fit['mappingComplete'] and fit['fitted']['size'] < 16
assert abs(fit['fitted']['runs'][0]['size']/fit['fitted']['size'] - 18/16) < .001
assert packed['size']==16 and packed['runs'][0]['size']==18
reject(lambda: worker.run(dict(command='flow-layout', model={**packed,'frame':dict(x=20,y=30,width=15,height=8)})))

# ISO 32000-2 sections 14.7, 14.8 and 14.13. The file is reachable from
# the catalog, the page and a tagged figure, all sharing one file spec.
from pikepdf import Dictionary as D, Array as A, Name as N
tagged = out / 'tagged.pdf'
csv_bytes = b'category,value\nBlue,42\n'
with pikepdf.Pdf.new() as doc:
    first = doc.add_blank_page(page_size=(380,460))
    second = doc.add_blank_page(page_size=(240,320))
    file = pikepdf.AttachedFileSpec(doc, csv_bytes, filename='figure.csv', mime_type='text/csv', relationship=N.Data)
    doc.attachments['figure.csv'] = file
    doc.Root.AF = A([file.obj])
    doc.Root.MarkInfo = D(Marked=True)
    doc.Root.Lang = 'en-US'
    doc.Root.ViewerPreferences = D(DisplayDocTitle=True)
    doc.Root.PageLabels = D(Nums=A([0,D(S=N.D,P='A-')]))
    ns = doc.make_indirect(D(Type=N.Namespace, NS='http://iso.org/pdf2/ssn'))
    tree = doc.make_indirect(D(Type=N.StructTreeRoot, Namespaces=A([ns])))
    root = doc.make_indirect(D(Type=N.StructElem, S=N.Document, P=tree, NS=ns))
    fig = doc.make_indirect(D(Type=N.StructElem, S=N.Figure, P=root, NS=ns, Pg=first.obj,
                             K=0, Alt='Blue square', AF=A([file.obj])))
    root.K, tree.K = A([fig]), A([root])
    tree.ParentTree = doc.make_indirect(D(Nums=A([0,A([fig])])))
    doc.Root.StructTreeRoot = tree
    first.StructParents = 0
    first.AF = A([file.obj])
    first.Contents = doc.make_stream(b'/Figure <</MCID 0>> BDC q 0 0 1 rg 20 250 120 120 re f Q EMC')
    first.Annots = A([doc.make_indirect(D(Type=N.Annot, Subtype=N.Link, Rect=A([20,250,140,370]),
                                          Dest=A([second.obj,N.Fit])))])
    with doc.open_metadata(set_pikepdf_as_editor=False) as metadata:
        metadata['dc:title'] = 'Figure data'
    doc.save(tagged, min_version='2.0')


def check_tagged(path, index):
    with pikepdf.Pdf.open(path) as d:
        assert d.pdf_version == '2.0' and d.Root.Lang == 'en-US' and d.Root.MarkInfo.Marked
        assert d.Root.ViewerPreferences.DisplayDocTitle and d.Root.PageLabels.Nums[1].P == 'A-'
        assert b'Figure data' in d.Root.Metadata.read_bytes()
        page = d.pages[index]
        tree = d.Root.StructTreeRoot
        fig = tree.K[0].K[0]
        assert fig.NS.objgen == tree.Namespaces[0].objgen and fig.Alt == 'Blue square'
        assert fig.Pg.objgen == page.obj.objgen and page.StructParents == 0
        assert tree.ParentTree.Nums[1][0].objgen == fig.objgen
        assert page.Annots[0].Dest[0].objgen == d.pages[1-index].obj.objgen
        assert d.Root.AF[0].objgen == page.AF[0].objgen == fig.AF[0].objgen
        assert d.Root.AF[0].AFRelationship == N.Data
        assert d.attachments['figure.csv'].get_file().read_bytes() == csv_bytes


note = dict(text='Source data accompany this figure.', pageWidth=380, pageHeight=460,
            frame=dict(x=22,y=395,width=337,height=28), size=10, lineHeight=1.2,
            color='#104488', align='left', layoutMode='reflow')
edit = dict(type='flow', page=1, sources=[], model=note, fragment=layout(note)['fragment'])
result = worker.run(dict(command='apply', input=str(tagged), edits=[edit]))
edited = out / 'tagged-edit.pdf'
edited.write_bytes(base64.b64decode(result['bytes']))
check_tagged(edited, 0)
check_tagged(utility(tagged, 'compress'), 0)
check_tagged(utility(tagged, 'create-form', fields=[dict(name='Check',type='checkbox',page=1,rect=[22,28,40,46])]), 0)
check_tagged(utility(tagged, 'organize-pages', order=[dict(page=2),dict(page=1)]), 1)
combined = utility(tagged, 'organize-pages', order=[dict(page=2),dict(page=1,rotation=90)],
                   marks={'text':'Page {page}','pages':[2]})
check_tagged(combined, 1)
with fitz.open(combined) as doc:
    assert doc[1].rotation == 90 and 'Page 2' in doc[1].get_text()
    assert b'/Subtype /PageNum' in doc[1].read_contents()
    assert b'/Artifact' not in doc[0].read_contents()
reject(lambda: utility(tagged, 'organize-pages', order=[dict(page=1,rotation=0.0),dict(page=2)],
                       marks={'text':'{page}'}))
for marks, expected in [({'text':'ID-{bates}'},b'/Subtype /Bates'), ({'text':'{page}'},b'/Subtype /PageNum'),
                        ({'kind':'background'},b'/Type /Background'), ({'kind':'watermark'},b'/Subtype /Watermark')]:
    with patch('page_organization.clone_document', side_effect=AssertionError('Pure marking cloned the document')):
        marked = utility(tagged, 'organize-pages', order=[dict(page=1),dict(page=2)], marks={**marks,'pages':[1]})
    check_tagged(marked, 0)
    with fitz.open(marked) as doc:
        data = doc[0].read_contents()
        assert data.count(b'/Artifact') == 1 and expected in data and b'/MCID 0' in data
        assert data.count(b'EMC') == 2 and b'/Artifact' not in doc[1].read_contents()
subset = utility(tagged, 'organize-pages', order=[dict(page=2)])
with pikepdf.Pdf.open(subset) as doc:
    assert len(doc.pages)==1 and '/AF' not in doc.Root and not list(doc.attachments)
legacy = out / 'legacy.pdf'
with pikepdf.Pdf.new() as doc:
    doc.add_blank_page(page_size=(380,460))
    doc.save(legacy, force_version='1.3')
marked = utility(legacy, 'organize-pages', order=[dict(page=1)], marks={'text':'ID-{bates}'})
with pikepdf.Pdf.open(marked) as doc:
    assert doc.pdf_version == '1.4'
with fitz.open(marked) as doc:
    stream = doc[0].read_contents()
    assert b'/Artifact' in stream and b'/Subtype /Bates' not in stream
print('PDF editing boundaries passed')
