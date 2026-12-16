"""A small change in a large tagged book must leave the document graph intact."""
import io
import base64
import hashlib
import logging
import tempfile
from pathlib import Path
import sys
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'tests'), str(ROOT / 'native')]
from p8_helpers import models, layout, pixels, save
from structure_checks_v191 import assert_tag_structure_preserved
import fitz
import pikepdf
import pypdfium2 as pdfium
import targeted_save
import worker
logging.getLogger('pypdf').setLevel(logging.ERROR)

PAGE = 13


def fixture():
    with fitz.open() as doc:
        for i in range(40):
            page = doc.new_page(width=350, height=160)
            page.insert_font(fontname='F', fontfile=str(ROOT / 'native/fonts/DejaVuSans.ttf'))
            page.insert_text((40, 85), 'Original text %02d' % i, fontsize=14, fontname='F')
        doc.set_toc([[1, 'Beginning', 1], [1, 'Final chapter', 39]])
        doc[PAGE].insert_link(dict(kind=fitz.LINK_GOTO, page=38, to=fitz.Point(12, 24),
                                   **{'from': fitz.Rect(18, 15, 89, 33)}))
        raw = doc.tobytes(garbage=4, deflate=True)
    D, A, N = pikepdf.Dictionary, pikepdf.Array, pikepdf.Name
    with pikepdf.open(io.BytesIO(raw)) as pdf:
        page = pdf.pages[PAGE].obj
        page.Resources = pdf.make_indirect(D(page.Resources))
        pdf.pages[0].obj.Resources = page.Resources
        page.StructParents = 12
        page.Contents = pdf.make_stream(b'/P << /MCID 0 >> BDC\n' +
            b'\n'.join(s.read_bytes() for s in page.Contents) + b'\nEMC')
        tree = pdf.make_indirect(D(Type=N.StructTreeRoot))
        element = pdf.make_indirect(D(Type=N.StructElem, S=N.P, P=tree, Pg=page, K=0))
        tree.K = A([element])
        tree.ParentTree = pdf.make_indirect(D(Nums=A([12, A([element])])))
        tree.ParentTreeNextKey = 13
        pdf.Root.StructTreeRoot = tree
        pdf.Root.MarkInfo = D(Marked=True)
        pdf.Root.OpenAction = A([pdf.pages[6].obj, N.Fit])
        buf = io.BytesIO()
        pdf.save(buf)
        return buf.getvalue()


def rendered(raw, n):
    with pdfium.PdfDocument(raw) as pdf:
        bitmap = pdf[n].render(scale=1.5)
        try:
            return bytes(bitmap.buffer)
        finally:
            bitmap.close()


def preview_patch(source, number, model):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp, "book.pdf")
        path.write_bytes(source)
        digest = hashlib.sha256(source).hexdigest()
        edit = dict(page=number, type="flow", model=model, sources=model['sources'],
                    fragment=layout(model)['fragment'])
        args = dict(command="flow-background", page=number, input=str(path),
                    inspectionSourceHash=digest, contentPatch=True, edits=[edit])
        preview=worker.run(args)
        result=preview.get('contentPatch')
        if result:
            assert result['page']==number and result['sourceHash']==digest
            with pikepdf.open(path) as doc:
                pg=doc.pages[number-1].obj
                assert result['ref']==list(pg.objgen) and result['pages']==len(doc.pages)
                pg.Contents=doc.make_stream(base64.b64decode(result['data']))
                output=io.BytesIO()
                doc.save(output)
            display=base64.b64decode(preview['pdf'])
            assert pixels(output.getvalue(),number-1)==pixels(display)
            assert rendered(output.getvalue(),number-1)==rendered(display,0)
            assert 'contentPatch' not in worker.run({**args, 'inspectionSourceHash':None})
        return result


def verify():
    src = fixture()
    model = models(src, PAGE + 1)[1][0]
    model['text'] = 'Original text 15'
    assert not preview_patch(src, PAGE+1, model)
    model['text'] = 'Replaced text 13'
    model['frame'].update(width=255, height=50)
    view = layout(model)
    with patch('targeted_save.candidate', return_value=None):
        reference = save(src, model, PAGE + 1, view)
    with patch('targeted_save.join', wraps=targeted_save.join) as join, \
            patch('pdf_writer.clone_document', side_effect=AssertionError('unexpected full clone')):
        edited = save(src, model, PAGE + 1, view)
        assert join.call_count == 1
    assert_tag_structure_preserved(src, edited)
    assert models(edited, PAGE + 1)[1][0]['text'] == model['text']
    assert pixels(src, PAGE) != pixels(edited, PAGE)
    assert rendered(src, PAGE) != rendered(edited, PAGE)
    for n in (0, PAGE - 1, PAGE, PAGE + 1, 38):
        expected = reference if n == PAGE else src
        assert pixels(edited, n) == pixels(expected, n), n
        assert rendered(edited, n) == rendered(expected, n), n
    with pikepdf.open(io.BytesIO(edited)) as doc:
        assert doc.Root.OpenAction[0].objgen == doc.pages[6].obj.objgen
        assert '/XObject' not in doc.pages[0].Resources
        assert '/FolioEdit1' in doc.pages[PAGE].Resources.XObject
    with fitz.open(stream=edited, filetype='pdf') as doc:
        assert doc[PAGE].get_links()[0]['page'] == 38
        assert doc.get_toc()[1][2] == 39
    # Import failures must preserve edits by retrying against the whole book.
    with patch('targeted_save.join', return_value=None):
        fallback = save(src, model, PAGE + 1, view)
        assert_tag_structure_preserved(src, fallback)
        assert pixels(fallback, PAGE) == pixels(reference, PAGE)
    print('Single-page tagged edit, shared resources, graph, two renderers, fallback passed')


def ordinary():
    """Double spaces collapsed by the editor keep their physical advances."""
    from original_patch import _painted_text
    assert _painted_text('A  b', 'A b', 'A c') == 'A  c'
    for raw,old,new in [('A  b','A b','Abc'), ('A   b','A  b','A  c'),
                        ('A xb','A b','A c'), ('A\u00a0 b','A b','A c')]:
        assert _painted_text(raw,old,new) is None
    with fitz.open() as doc:
        for i in range(40):
            p = doc.new_page(width=345, height=180)
            p.insert_text((30, 50), 'Station %02d  |  April 2026' % i, fontsize=15)
            p.insert_text((30, 124), 'Verify the station', fontsize=12)
        doc.set_toc([[1, 'Start', 1], [1, 'Last', 40]])
        doc.set_page_labels([dict(startpage=0, prefix='R-', style='D', firstpagenum=1)])
        doc[0].add_highlight_annot(doc[0].search_for('Verify'))
        src = doc.tobytes(garbage=4, deflate=True)
    data = src
    for digit in '78':
        m = models(data, 40)[1][0]
        assert m['text'] == 'Station 39 | April 202'+str(int(digit)-1),m['text']
        m['text'] = m['text'][:-1]+digit
        assert preview_patch(data,40,m)
        with patch('pdf_writer.clone_document',side_effect=AssertionError('unexpected full clone')):
            data = save(data, m, 40)
        with fitz.open(stream=data, filetype='pdf') as pdf, fitz.open(stream=src, filetype='pdf') as original:
            assert pdf[-1].get_label()=='R-40' and pdf.get_toc()==original.get_toc()
            assert len(list(pdf[0].annots()))==1
            a, b = original[-1].get_texttrace(), pdf[-1].get_texttrace()
            assert [s['font'] for s in a] == [s['font'] for s in b]
            assert [g[2] for s in a for g in s['chars']]==[g[2] for s in b for g in s['chars']]
            assert ''.join(chr(g[0]) for g in b[0]['chars'])=='Station 39  |  April 202'+digit
        assert rendered(src,0)==rendered(data,0)
        assert pixels(src,38)==pixels(data,38)
    # A narrower correction adds a font alias. The targeted merge must
    # decline the import if it cannot carry that alias.
    m=models(src,40)[1][1]
    m['text']='verify the station'
    assert not preview_patch(src,40,m)
    with patch('targeted_save.join',wraps=targeted_save.join) as join:
        narrow=save(src,m,40)
        assert join.call_count==1
    with pikepdf.open(io.BytesIO(narrow)) as pdf:
        assert '/FolioPatch1' in pdf.pages[-1].Resources.Font
    assert models(narrow,40)[1][1]['text']==m['text']
    print('Ordinary book, repeated spaces, repeated edits and narrower glyph fallback passed')


if __name__ == '__main__':
    verify()
    ordinary()
