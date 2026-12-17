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


def inline_alternatives_on_shared_lines():
    """Replace two inline ActualText spans, keeping both adjacent marked lines."""
    from content import map_objects
    from pypdf import PdfReader
    from text_advance import text_line_site

    def document(span):
        with pikepdf.open(io.BytesIO(fixture())) as pdf:
            page = pdf.pages[0].obj
            page.Resources.Font.T = pdf.make_indirect(pikepdf.Dictionary(
                Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Courier))
            page.Contents = pdf.make_stream(
                b'/P <</MCID 0>> BDC BT /T 12 Tf 45 310 Td '
                b'/Span <</ActualText (Keep)>> BDC (Keep) Tj EMC ' + span +
                b' /Span <</ActualText (B)>> BDC (B) Tj EMC (C) Tj '
                b'/Span <</ActualText (Last)>> BDC 0 -62 Td (Last) Tj EMC ET EMC')
            buf = io.BytesIO()
            pdf.save(buf)
            return buf.getvalue()

    span = b'/Span <</ActualText (A)>> BDC 0 -62 Td (A) Tj EMC'
    src = document(span)
    _, choices = models(src)
    assert [m['text'] for m in choices] == ['Keep', 'ABC', 'Last']
    edit = choices[1]
    assert len(edit['sources']) == 3
    edit['text'] = 'AXC'
    out = save(src, edit)
    check_nesting(out)
    assert_tag_structure_preserved(src, out)
    assert sorted(m['text'] for m in models(out)[1]) == ['AXC', 'Keep', 'Last']
    for i in range(3):
        for old, new in zip(crop(src, i), crop(out, i)):
            assert (old != new) == (i == 1)
    with pikepdf.open(io.BytesIO(out)) as pdf:
        ops = pikepdf.parse_content_stream(pdf.pages[0])
        assert [str(a[1].ActualText) for a, op in ops
                if str(op) == 'BDC' and '/ActualText' in a[1]] == ['Keep', 'Last']
    for candidate in (span, span.replace(b'(A)>>', b'(A) /Lang (fr)>>'),
                      span.replace(b'(A)>>', b'(A) /Alt (Other)>>'),
                      span.replace(b'(A) Tj', b'(A) Tj (X) Tj'),
                      span.replace(b'(A) Tj', b'/Span BMC (A) Tj EMC'),
                      span.replace(b'(A) Tj', b'1 0 0 rg (A) Tj')):
        page = PdfReader(io.BytesIO(document(candidate))).pages[0]
        stream, mapped = map_objects(page)
        entries = mapped[1:-1]
        site = text_line_site(stream, entries, entries[0]['structureScopes'][0], page=page)
        assert bool(site) == (candidate == span), candidate
    print('Inline alternatives edited within a shared paragraph, keeping adjacent spans and structure')


def rendering_intent():
    from content import map_objects
    from pypdf import PdfReader
    from text_advance import text_line_site

    for intent in (b'/RelativeColorimetric', b'/AbsoluteColorimetric', b'/Perceptual',
                   b'/Saturation', b'/Unknown', b'(Saturation)', b''):
        with pikepdf.open(io.BytesIO(fixture())) as pdf:
            page = pdf.pages[0].obj
            page.Contents = pdf.make_stream(page.Contents.read_bytes().replace(
                b'0.7 Tw', intent + b' ri 0.7 Tw'))
            buf = io.BytesIO()
            pdf.save(buf)
            src = buf.getvalue()
        page = PdfReader(io.BytesIO(src)).pages[0]
        stream, mapped = map_objects(page)
        site = text_line_site(stream, [mapped[2]], mapped[2]['structureScopes'][0], page=page)
        assert bool(site) == (intent.startswith(b'/') and intent != b'/Unknown'), intent
        if intent != b'/RelativeColorimetric':
            continue
        edit = models(src)[1][2]
        edit['text'] = 'Updated'
        out = save(src, edit)
        check_nesting(out)
        assert_tag_structure_preserved(src, out)
        with pikepdf.open(io.BytesIO(out)) as pdf:
            ops = pikepdf.parse_content_stream(pdf.pages[0])
            assert [str(a[0]) for a, op in ops if str(op) == 'ri'] == [intent.decode()]
        for i in range(5):
            for old, new in zip(crop(src, i), crop(out, i)):
                assert (old != new) == (i == 2)


def trailing_alternative():
    """A later Span can keep its own selection and alternative text."""
    with pikepdf.open(io.BytesIO(fixture())) as pdf:
        page = pdf.pages[0].obj
        page.Resources.Font.T = pdf.make_indirect(pikepdf.Dictionary(
            Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Courier))
        page.Contents = pdf.make_stream(
            b'/P <</MCID 0>> BDC BT /T 12 Tf 45 310 Td (Edit) Tj '
            b'/Span <</ActualText (Keep)>> BDC 0 -62 Td (Keep) Tj EMC ET EMC')
        buf = io.BytesIO()
        pdf.save(buf)
        src = buf.getvalue()
    _, choices = models(src)
    edit = next(m for m in choices if m['text'] == 'Edit')
    edit['text'] = 'New'
    out = save(src, edit)
    assert_tag_structure_preserved(src, out)
    check_nesting(out)
    assert crop(src, 1) == crop(out, 1)
    assert sorted(m['text'] for m in models(out)[1]) == ['Keep', 'New']
    with pikepdf.open(io.BytesIO(out)) as pdf:
        ops = pikepdf.parse_content_stream(pdf.pages[0])
        assert [str(a[1].ActualText) for a, op in ops
                if str(op) == 'BDC' and '/ActualText' in a[1]] == ['Keep']


def repeated_rows():
    """A verified source can fill an empty extraction, never an overprint."""
    from pypdf import PdfReader
    from content import map_objects, decoded_texts
    from structure_scope import recover_repeated_runs
    with pikepdf.open(io.BytesIO(fixture())) as pdf:
        page = pdf.pages[0].obj
        page.Resources.Font.T = pdf.make_indirect(pikepdf.Dictionary(
            Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Courier))
        page.Contents = pdf.make_stream(
            b'/P << /MCID 0 >> BDC BT /T 12 Tf 45 310 Td (Code) Tj '
            b'0 -12 Td [(Co) 1 (de)] TJ ET EMC')
        buf = io.BytesIO()
        pdf.save(buf)
        src = buf.getvalue()
    pg = PdfReader(io.BytesIO(src)).pages[0]
    stream, mapped = map_objects(pg)
    codes = {}
    decoded = decoded_texts(pg, stream, codes=codes)
    info, _ = models(src)
    first, repeated = info['objects']
    assert codes[mapped[0]['at']] == codes[mapped[1]['at']]
    for reason in ('valid', 'font', 'overprint', 'hidden', 'alternative', 'width'):
        check = {**repeated, 'text': '', 'glyphs': [{'text': 'wrong'}]}
        entries = [dict(e) for e in mapped]
        ids = dict(codes)
        if reason == 'overprint':
            check['bounds'] = first['bounds']
        if reason == 'font':
            ids[entries[1]['at']] = ('/Other', b'Code')
        if reason == 'hidden':
            check['renderMode'] = 3
        if reason == 'alternative':
            entries[1]['semanticScopes'] = [{'count': 2}]
        if reason == 'width':
            check['bounds'] = [45, 296, 92, 308]
        recover_repeated_runs(entries, [first, check], decoded, ids)
        assert check['text'] == ('Code' if reason == 'valid' else ''), reason
        assert check['signature'] == repeated['signature']
        if reason == 'valid':
            assert 'glyphs' not in check and 'omittedTaggedInk' not in check


def continued_line(changes=False):
    """The first show after EMC uses the previous text matrix, not Tlm."""
    with pikepdf.open(io.BytesIO(fixture())) as pdf:
        page = pdf.pages[0].obj
        shows = re.findall(rb'\[<.*?>\]TJ', page.Contents.read_bytes())
        page.Resources.Font.Changed=page.Resources.Font.F
        switch=b'/Changed 11 Tf 78 Tz' if changes else b''
        page.Contents = pdf.make_stream(b'\n'.join([
            b'BT /F 14 Tf 1 0 0 1 45 310 Tm', shows[0],
            b'/Span << /MCID 0 >> BDC 0 -62 TD 0.25 Tc 94 Tz', shows[1],
            b'0 -62 Td', shows[2].replace(b']TJ',b' -5800]TJ'), switch, b'EMC 0 Tc',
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


def graphics_state_after_edit():
    """Keep a transparent following line intact and inside its original tag."""
    D, N = pikepdf.Dictionary, pikepdf.Name
    with pikepdf.open(io.BytesIO(fixture())) as pdf:
        pg = pdf.pages[0].obj
        pg.Resources.ExtGState = pdf.make_indirect(D(
            Fade=pdf.make_indirect(D(Type=N.ExtGState, ca=0.35)),
            Normal=pdf.make_indirect(D(Type=N.ExtGState, ca=1))))
        stream = pg.Contents.read_bytes().replace(b'0.7 Tw', b'/Fade gs 0.7 Tw')
        pg.Contents = pdf.make_stream(stream.replace(b'0 Tc T*', b'/Normal gs 0 Tc T*'))
        buf = io.BytesIO()
        pdf.save(buf)
        src = buf.getvalue()
    _, choices = models(src)
    edit = next(m for m in choices if m['text'] == LINES[1])
    edit['text'] = 'Amended'
    out = save(src, edit)
    assert_tag_structure_preserved(src, out)
    check_nesting(out)
    for i in (0, 2, 3, 4):
        assert crop(src, i) == crop(out, i), i
    with pikepdf.open(io.BytesIO(out)) as pdf:
        ops = pikepdf.parse_content_stream(pdf.pages[0])
        assert [str(a[0]) for a, op in ops if str(op) == 'gs'] == ['/Fade', '/Normal']
    from pypdf import PdfReader
    from content import map_objects
    from text_advance import text_line_site
    pg = PdfReader(io.BytesIO(src)).pages[0]
    st, objects = map_objects(pg)
    selected = objects[1]
    scope = selected['structureScopes'][0]
    assert text_line_site(st, [selected], scope, page=pg)
    gs = pg['/Resources']['/ExtGState']
    gs['/Fade'].update({'/Font': [pg['/Resources']['/Font']['/F'], 12]})
    assert text_line_site(st, [selected], scope, page=pg) is None
    del gs['/Fade']
    assert text_line_site(st, [selected], scope, page=pg) is None
    print('Following ExtGState and its opacity survived a partial tagged line edit')


def shared_boundaries(continued=False, single=False):
    """One line runs across two MCIDs. Both also own untouched text."""
    D,A,N=pikepdf.Dictionary,pikepdf.Array,pikepdf.Name
    with pikepdf.open(io.BytesIO(fixture())) as pdf:
        pg=pdf.pages[0].obj
        pg.Resources.Font.Body=pdf.make_indirect(D(Type=N.Font,Subtype=N.Type1,BaseFont=N.Courier))
        data=b'\n'.join([
            b'/P << /MCID 0 /Lang (en-US) >> BDC',
            b'BT /Body 14 Tf 45 310 Td (Before) Tj ET',
            b'40 281 160 1 re f',
            b'BT /Body 14 Tf 45 248 Td (Edit ) Tj ET EMC',
            b'/P << /MCID 1 /Lang (en-US) >> BDC',
            b'BT /Body 14 Tf 87 248 Td (here) Tj ET',
            b'40 219 160 1 re f',
            b'BT /Body 14 Tf 45 186 Td (After) Tj ET EMC'])
        if continued:
            data=b'40 219 160 1 re f\n'+data.replace(
                b'(here) Tj ET\n40 219 160 1 re f\nBT /Body 14 Tf 45 186 Td',
                b'(here) Tj -42 -62 Td')
        if single:
            data=data.replace(b'ET EMC\n/P << /MCID 1 /Lang (en-US) >> BDC', b'ET')
        pg.Contents=pdf.make_stream(data)
        tree=pdf.Root.StructTreeRoot
        ids = [0] if single else [0,1]
        owner=pdf.make_indirect(D(Type=N.StructElem,S=N.P,P=tree,Pg=pg,K=A(ids)))
        tree.K=A([owner])
        tree.ParentTree.Nums=A([0,A([owner]*len(ids))])
        buf=io.BytesIO()
        pdf.save(buf)
        src=buf.getvalue()
    cur=src
    for before,after in [('Edit here','New text'),('New text','New line')]:
        _,choices=models(cur)
        labels=[m['text'] for m in choices]
        assert sorted(labels)==sorted(['Before',before,'After']),labels
        edit=next(m for m in choices if m['text']==before)
        if cur==src:
            assert len(edit['sources'])==2
            # An incomplete source model may never authorise a partial scope.
            from pypdf import PdfReader
            from content import map_objects
            from structure_scope import validate_scopes
            pg=PdfReader(io.BytesIO(cur)).pages[0]
            stream,mapped=map_objects(pg)
            bad={**edit,'originalLayout':{'text':'Not the selected text'}}
            try:validate_scopes(pg,stream,mapped,mapped,edit['sources'],bad,models(cur)[0]['objects'])
            except ValueError:pass
            else:raise AssertionError('unexpected partial scope permission')
        edit['text']=after
        edit['frame'].update(width=135,height=27)
        out=save(cur,edit)
        assert_tag_structure_preserved(src,out)
        check_nesting(out)
        with pikepdf.open(io.BytesIO(out)) as pdf:
            ops=pikepdf.parse_content_stream(pdf.pages[0])
            assert [int(a[1].MCID) for a,o in ops if str(o)=='BDC' and '/MCID' in a[1]]==ids
            assert sum(str(o)=='f' for a,o in ops)==2
        assert [m['text'] for m in models(out)[1]].count(after)==1
        for index in (0,2):
            assert crop(src,index)==crop(out,index)
        for region in (fitz.Rect(0,72,240,86),fitz.Rect(0,134,240,149)):
            assert pixels(src,clip=region)==pixels(out,clip=region)
        cur=out
    print('Shared MCID boundaries preserved rules and adjacent text twice', continued, ids)


def formula_alternative():
    for marker in (b'/S /Span << /ActualText (equation alternative) >> BDC',
                   b'/Span << /ActualText (equation alternative) >> BDC'):
        with pikepdf.open(io.BytesIO(fixture())) as pdf:
            pg=pdf.pages[0].obj
            shows=re.findall(rb'\[<.*?>\]TJ',pg.Contents.read_bytes())
            pg.Contents=pdf.make_stream(b'\n'.join([
                marker,b'BT /F 14 Tf 45 310 Td',shows[0],b'0 -62 Td',shows[1],b'ET EMC',
                b'BT /F 14 Tf 45 186 Td',shows[2],b'ET']))
            buf=io.BytesIO()
            pdf.save(buf)
            src=buf.getvalue()
        info,choices=models(src)
        assert not any(o.get('flowEditable') for o in info['objects'][:2])
        assert [c['text'] for c in choices]==[LINES[2]]
        edited=choices[0]
        edited['text']='Later line'
        out=save(src,edited)
        assert all(crop(src,k)==crop(out,k) for k in (0,1))
        with pikepdf.open(io.BytesIO(out)) as pdf:
            data=pdf.pages[0].obj.Contents.read_bytes()
            assert data.count(b'/ActualText')==1
            assert len([1 for _,op in pikepdf.parse_content_stream(pdf.pages[0]) if str(op)=='Do'])==1
    print('A shared equation alternative is preserved as metadata without typesetting it')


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
    inline_alternatives_on_shared_lines()
    rendering_intent()
    trailing_alternative()
    repeated_rows()
    continued_line()
    continued_line(changes=True)
    graphics_state_after_edit()
    shared_boundaries()
    shared_boundaries(continued=True)
    shared_boundaries(continued=True, single=True)
    formula_alternative()
