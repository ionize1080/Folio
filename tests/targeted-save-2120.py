"""A small change in a large tagged book must leave the document graph intact."""
import io
import logging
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


def verify():
    src = fixture()
    model = models(src, PAGE + 1)[1][0]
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


if __name__ == '__main__':
    verify()
