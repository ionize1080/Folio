"""Line edits in one MCID nested inside BT. Check nesting and untouched ink."""
import base64
import io
import logging
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'tests'), str(ROOT / 'native')]
from p8_helpers import models, layout, pixels, worker, save
from structure_checks_v191 import assert_tag_structure_preserved
import fitz
import pikepdf
import pypdfium2 as pdfium
logging.getLogger('pypdf').setLevel(logging.ERROR)

LINES = ['Earlier text', 'Inside first', 'Middle line', 'Inside last', 'Following text']


def fixture():
    with fitz.open() as doc:
        page = doc.new_page(width=370, height=360)
        page.insert_font(fontname='F', fontfile=str(ROOT / 'native/fonts/DejaVuSans.ttf'))
        for n, line in enumerate(LINES):
            page.insert_text((45, 50 + n * 62), line, fontsize=14, fontname='F')
        shows = re.findall(rb'\[<.*?>\]TJ', page.read_contents())
        raw = doc.tobytes(garbage=4, deflate=True)
    D, A, N = pikepdf.Dictionary, pikepdf.Array, pikepdf.Name
    with pikepdf.open(io.BytesIO(raw)) as pdf:
        page = pdf.pages[0].obj
        page.StructParents = 0
        page.Contents = pdf.make_stream(b'\n'.join([
            b'BT /F 14 Tf 1 0 0 1 45 310 Tm', shows[0], b'/Span << /MCID 0 >> BDC',
            b'0 -62 TD 0.4 Tc', shows[1], b'0.7 Tw T*', shows[2],
            b'0 Tc T*', shows[3], b'EMC', b'4 -62 Td', shows[4], b'ET']))
        tree = pdf.make_indirect(D(Type=N.StructTreeRoot))
        element = pdf.make_indirect(D(Type=N.StructElem, S=N.Span, P=tree, Pg=page, K=0, C=N.Body))
        tree.K = A([element])
        tree.ParentTree = pdf.make_indirect(D(Nums=A([0, A([element])])))
        tree.ParentTreeNextKey = 1
        pdf.Root.StructTreeRoot = tree
        pdf.Root.MarkInfo = D(Marked=True)
        buf = io.BytesIO()
        pdf.save(buf)
        return buf.getvalue()


def crop(raw, index):
    y = 50 + index * 62
    area = fitz.Rect(0, y - 24, 370, y + 20)
    with pdfium.PdfDocument(raw) as pdf:
        bitmap = pdf[0].render(scale=2, crop=(0, 360 - y - 20, 0, y - 24))
        try:
            return bytes(bitmap.buffer), pixels(raw, clip=area)
        finally:
            bitmap.close()


def check_nesting(raw):
    with pikepdf.open(io.BytesIO(raw)) as pdf:
        stack = []
        for args, op in pikepdf.parse_content_stream(pdf.pages[0]):
            op = str(op)
            if op in ('BDC', 'BMC', 'BT', 'q'):
                if op == 'BT':
                    assert 'BT' not in stack
                stack.append(op)
            elif op == 'ET':
                assert stack.pop() == 'BT'
            elif op == 'EMC':
                assert stack.pop() in ('BDC', 'BMC')
            elif op == 'Q':
                assert stack.pop() == 'q'
            elif op == 'Do':
                assert 'BT' not in stack and 'BDC' in stack
        assert not stack


def long_run():
    with pikepdf.open(io.BytesIO(fixture())) as pdf:
        page = pdf.pages[0].obj
        shows = re.findall(rb'\[<.*?>\]TJ', page.Contents.read_bytes())
        page.Contents = pdf.make_stream(b'\n'.join([
            b'BT /Span << /MCID 0 >> BDC 1 i /F 14 Tf 1 0 0 1 45 310 Tm', shows[0],
            b'0.25 0 Td\n' * 140, b'-35 -62 Td', shows[1], b'0 -62 Td', shows[2],
            b'0 -62 Td', shows[3], b'0 -62 Td', shows[4], b'EMC ET']))
        buf = io.BytesIO()
        pdf.save(buf)
        src = buf.getvalue()
    _, choices = models(src)
    assert [m['text'] for m in choices] == LINES
    m = choices[1]
    m['text'] = 'Other line'
    m['frame'].update(width=220, height=35)
    out = save(src, m)
    check_nesting(out)
    assert_tag_structure_preserved(src, out)
    assert {m['text'] for m in models(out)[1]} == set(LINES[:1] + ['Other line'] + LINES[2:])
    for i in range(5):
        for a,b in zip(crop(src,i), crop(out,i)):
            assert (a!=b)==(i==1), i


def embedded_alternative():
    with pikepdf.open(io.BytesIO(fixture())) as pdf:
        page = pdf.pages[0].obj
        page.Resources.Font.T = pdf.make_indirect(pikepdf.Dictionary(
            Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Courier))
        page.Contents = pdf.make_stream(
            b'/P <</MCID 0>> BDC BT /T 12 Tf 45 310 Td (A) Tj '
            b'/Span <</ActualText (B)>> BDC (B) Tj EMC (C) Tj ET EMC '
            b'BT /T 12 Tf 45 248 Td (Keep) Tj ET')
        buf=io.BytesIO()
        pdf.save(buf)
        src=buf.getvalue()
    _,choices=models(src)
    assert [m['text'] for m in choices]==['ABC','Keep']
    m=choices[0]
    assert len(m['sources'])==3
    m['text']='AXC'
    out=save(src,m)
    assert_tag_structure_preserved(src,out)
    assert {m['text'] for m in models(out)[1]}=={'AXC','Keep'}
    assert crop(src,1)==crop(out,1)
    with pikepdf.open(io.BytesIO(out)) as pdf:
        assert b'/ActualText (B)' not in pdf.pages[0].obj.Contents.read_bytes()


def continued_line():
    """The first show after EMC uses the previous text matrix, not Tlm."""
    with pikepdf.open(io.BytesIO(fixture())) as pdf:
        page = pdf.pages[0].obj
        shows = re.findall(rb'\[<.*?>\]TJ', page.Contents.read_bytes())
        page.Contents = pdf.make_stream(b'\n'.join([
            b'BT /F 14 Tf 1 0 0 1 45 310 Tm', shows[0],
            b'/Span << /MCID 0 >> BDC 0 -62 TD 0.25 Tc 94 Tz', shows[1],
            b'0 -62 Td', shows[2].replace(b']TJ',b' -5800]TJ'), b'EMC 0 Tc',
            shows[3], b'0 -124 Td', shows[4], b'ET']))
        buf = io.BytesIO()
        pdf.save(buf)
        src = buf.getvalue()
    _, choices = models(src)
    chosen = next(m for m in choices if m['text']==LINES[1])
    chosen['text'] = 'New wording'
    chosen['frame'].update(width=210, height=32)
    out = save(src, chosen)
    check_nesting(out)
    assert_tag_structure_preserved(src, out)
    assert [m['text'] for m in models(out)[1]].count('New wording') == 1
    for index in (0, 2, 4):
        for original, current in zip(crop(src,index),crop(out,index)):
            assert original == current, index
    with fitz.open(stream=out, filetype='pdf') as doc:
        text = ''.join(chr(c[0]) for s in doc[0].get_texttrace() for c in s['chars'])
        for word in [LINES[0], *LINES[2:]]:
            assert text.count(word)==1, (text, word)
    print('Verified numeric text advances across a marked-content boundary in two renderers')


def verify():
    src = fixture()
    info, choices = models(src)
    assert [c['text'] for c in choices] == LINES, [c['text'] for c in choices]
    edits = []
    for n in (2, 1, 3):
        model = choices[n]
        model['text'] = 'Revised %d' % n
        model['frame'].update(width=200, height=35)
        view = layout(model)
        edits.append(dict(type='flow', page=1, sources=model['sources'], model=model, fragment=view['fragment']))
        result = worker.run(dict(command='apply', bytes=base64.b64encode(src).decode(), edits=edits))
        out = base64.b64decode(result['bytes'])
        assert_tag_structure_preserved(src, out)
        check_nesting(out)
        actual = [c['text'] for c in models(out)[1]]
        for i, text in enumerate(LINES):
            changed = any(e['model']['text'] == 'Revised %d' % i for e in edits)
            expected = 'Revised %d' % i if changed else text
            assert actual.count(expected) == 1, (expected, actual)
            for a, b in zip(crop(src, i), crop(out, i)):
                assert (a != b) == changed, (n, i, changed)
    print('Three partial edits in one MCID passed, including nesting, offsets and adjacent ink')


if __name__ == '__main__':
    verify()
    long_run()
    embedded_alternative()
    continued_line()
