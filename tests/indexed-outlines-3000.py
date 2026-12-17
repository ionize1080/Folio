"""Simple Type 1C outlines with numbered Differences and no text labels."""
import io
import sys
from pathlib import Path

import fitz
import pikepdf as p
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'native'))

TEXT = '文字识别测试'
BASE = 0x82


def create(path):
    source = TTFont(ROOT / 'native/fonts/NotoSansSC.ttf')
    scale = 1000/source['head'].unitsPerEm
    chars = source.getBestCmap()
    glyphs = source.getGlyphSet()
    names = ['.notdef'] + [f'G{BASE+i:02X}' for i in range(len(TEXT))]
    programs = {}
    for i, name in enumerate(names):
        pen = T2CharStringPen(1000, glyphs)
        if i:
            glyphs[chars[ord(TEXT[i-1])]].draw(TransformPen(pen, (scale,0,0,scale,0,0)))
        programs[name] = pen.getCharString()
    builder = FontBuilder(1000, isTTF=False)
    builder.setupGlyphOrder(names)
    builder.setupCFF('FolioIndexed', {'FullName':'FolioIndexed','FamilyName':'FolioIndexed'}, programs, {})
    stream = io.BytesIO()
    builder.font['CFF '].cff.compile(stream, builder.font)
    with p.new() as doc:
        page = doc.add_blank_page(page_size=(420,480))
        data = doc.make_stream(stream.getvalue())
        data.Subtype = p.Name.Type1C
        descriptor = doc.make_indirect(p.Dictionary(
            Type=p.Name.FontDescriptor, FontName=p.Name('/FolioIndexed'),
            Flags=4, Ascent=900, Descent=-120, CapHeight=720, StemV=90,
            ItalicAngle=0, FontBBox=[-10,-200,1010,940], FontFile3=data))
        font = doc.make_indirect(p.Dictionary(
            Type=p.Name.Font, Subtype=p.Name.Type1, BaseFont=p.Name('/FolioIndexed'),
            FirstChar=BASE, LastChar=BASE+len(TEXT)-1, Widths=[1000]*len(TEXT),
            FontDescriptor=descriptor, Encoding=p.Dictionary(
                Type=p.Name.Encoding, Differences=[BASE]+[p.Name('/'+n) for n in names[1:]])))
        page.Resources = p.Dictionary(Font=p.Dictionary(F1=font))
        text = bytes(range(BASE,BASE+len(TEXT))).hex()
        page.Contents = doc.make_stream((
            f'BT /F1 36 Tf 64 365 Td <{text}> Tj ET\n'
            f'BT /F1 24 Tf 64 222 Td <{text}> Tj ET\n').encode('ascii'))
        doc.save(path)
    source.close()


def verify_selection(raw):
    """Rendering a reviewed crop never hides its neighbours in the document."""
    import pypdfium2 as pdf
    from ocr_raster import paragraph_bitmap

    with pdf.PdfDocument(raw) as doc:
        page = doc[0]
        entries = [[i, *obj.get_bounds()] for i, obj in enumerate(page.get_objects(max_depth=1))]
        scope = dict(count=2, selected=entries[:1], exclude=entries[1:])
        def render(selection):
            bitmap, hidden = paragraph_bitmap(page, 2, selection)
            samples = bytes(bitmap.buffer)
            bitmap.close()
            return samples, hidden
        original = render(None)
        ink, count = render(scope)
        assert ink != original[0] and count == 1
        assert render(None) == original
        # A stale index, different coordinates, a repeated object, or the
        # same target on both sides must not change the rendered image.
        moved = entries[1].copy()
        moved[2] += 1
        for args in (dict(count=1), dict(exclude=[moved]), dict(selected=[]),
                     dict(exclude=[entries[1]]*2), dict(exclude=entries[:1]),
                     dict(selected=[[100, 1, 2, 3, 4]])):
            assert render({**scope, **args}) == original
        from unittest.mock import patch
        with patch.object(page, 'render', side_effect=RuntimeError('cancel')):
            try:
                render(scope)
            except RuntimeError as exc:
                assert str(exc) == 'cancel'
            else:
                raise AssertionError('Cancelled render should stop')
        assert render(None) == original
        page.close()


def verify_series():
    """Soft breaks are UTF-16 offsets, and partial documents stay independent."""
    import copy
    from outline_transcription import _markers, rejoin

    markers = _markers(dict(text='𠀀\n文\n字',softBreaks=[2,4]), [(1,1,0),(4,4,2)])
    items = []
    for n, (begin, _) in enumerate(markers):
        meta = begin[0][1]
        obj = dict(type='text',flowGroup=n)
        mark = dict(at=n,objects=[obj],flowText=str(meta['/FolioText']),
                    flowSoftBreaks=meta['/FolioSoftBreaks'],insideOwned=False,mcid=None,text=None)
        items.append((str(meta['/FolioSeries']),mark))
    assert items[0][1]['flowText']=='𠀀\n'
    assert items[1][1]['flowSoftBreaks']==[1]
    for bad in (items[:1], items[::-1], items+[items[1]], [(items[0][0]+'0',items[0][1]),items[1]]):
        copy_items = copy.deepcopy(bad)
        rejoin(copy_items)
        assert copy_items == bad
    for field, value in (('mcid',3), ('insideOwned',True), ('flowSoftBreaks',None), ('text','actual')):
        copy_items = copy.deepcopy(items)
        copy_items[0][1][field]=value
        rejoin(copy_items)
        assert copy_items[1]==items[1]
    rejoin(items)
    for _, item in items:
        o = item['objects'][0]
        assert o['flowGroup']==0 and o['flowText']=='𠀀\n文\n字'
        assert o['flowSoftBreaks']==[2,4]


def verify_interleaved(path):
    """Two lines and an independent column share a PDF text object."""
    import base64
    import worker
    import pypdfium2 as pdf
    from pypdf import PdfReader
    from content import map_objects

    def pixels(raw):
        with pdf.PdfDocument(raw) as doc:
            page = doc[0]
            img = page.render(scale=2.5)
            samples = bytes(img.buffer)
            img.close()
            tp = page.get_textpage()
            text = ''.join(tp.get_text_bounded().split())
            tp.close()
            page.close()
        with fitz.open(stream=raw, filetype='pdf') as doc:
            mupdf = doc[0].get_pixmap(matrix=fitz.Matrix(1.5, 1.5)).samples
        return samples, mupdf, text

    for mode in ('left', 'right', 'state', 'overlap', 'dependent'):
        buffer = io.BytesIO()
        x = 230 if mode == 'right' else 64
        side = 64 if mode == 'right' else 230
        y = 315 if mode == 'right' else 365
        size = 22
        if mode == 'overlap':
            side, y, size = x, 315, 86
        color = '0 g ' if mode == 'state' else ''
        follow = '' if mode == 'dependent' else '1 0 0 1 64 170 Tm '
        with p.open(path) as doc:
            doc.pages[0].Contents = doc.make_stream((
                f'BT /F1 32 Tf 1 0 0 1 {x} 365 Tm <828384> Tj '
                f'/F1 {size} Tf 1 0 0 1 {side} {y} Tm <8783> Tj '
                f'{color}/F1 32 Tf 1 0 0 1 {x} 355 Tm 0 -40 TD <858687> Tj '
                f'/F1 18 Tf {follow}<8283> Tj T* <8485> Tj ET').encode('ascii'))
            doc.save(buffer)
        raw = buffer.getvalue()
        encoded = base64.b64encode(raw).decode()
        result = worker.run({'command':'inspect','bytes':encoded,'page':1})
        objects = result['objects']
        assert len(objects)==5
        indices = [0,2]
        key = objects[0]['glyphs'][0]['reviewKey']
        labels = [[i,ch] for i,ch in enumerate(TEXT, BASE)]
        font = worker.run({'command':'font-label-outlines','faces':[{'key':key,'pairs':labels}]})['keys'][0]
        style = {'fontKey':font}
        glyphs = [dict(g, style=style) for i in indices for g in objects[i]['glyphs']]
        assert len(glyphs) == 6
        glyphs.insert(3, {'text':'\n', 'synthetic':True})
        text = TEXT[:3]+'\n'+TEXT[3:]
        for k, g in enumerate(glyphs):
            g.update(start=k, end=k+1, text=text[k])
        sources = [dict(index=i,signature=objects[i]['signature']) for i in indices]
        layout = dict(text=text, glyphs=glyphs, softBreaks=[3])
        model = dict(text=text,softBreaks=[3],reviewedShapes=True,originalLayout=layout,
                     runs=[dict(start=0,end=len(text),**style)])
        edit = dict(type='flow',page=1,sources=sources,model=model)
        saved = worker.run({'command':'apply','edits':[edit],'bytes':encoded})['bytes']
        after = base64.b64decode(saved)
        left, right = pixels(raw), pixels(after)
        assert left[:2] == right[:2], mode
        report = worker.run({'command':'inspect','bytes':saved,'page':1})
        group = [q for q in report['objects'] if q.get('flowText')]
        assert len(group)==2 and all(q['flowText']==text for q in group), mode
        assert len({q['flowGroup'] for q in group})==1, mode
        assert all(q['flowSoftBreaks']==[3] for q in group), mode
        assert len(report['objects']) == len(objects)
        stream, mapped = map_objects(PdfReader(io.BytesIO(after)).pages[0])
        series = [a[1] for a,op in stream.operations
                  if op==b'BDC' and isinstance(a[1],dict) and '/FolioSeries' in a[1]]
        if mode in ('left','right'):
            assert not series and right[2].count(TEXT)==1, mode
        else:
            assert len(series)==2, mode
            assert 'flowGroup' not in mapped[1]
    print('PASS interleaved and overlapping text, leading, selection scope, exact dual-engine pixels')


def verify(path):
    import indexed_outlines
    import worker
    from font_match import load_font
    result = worker.run({'command':'inspect', 'input':str(path), 'page':1})
    objects = [o for o in result['objects'] if o['type']=='text']
    assert len(objects)==2
    keys=set()
    for obj in objects:
        assert not obj.get('fontKey') and obj['fontResolution']=='unresolved'
        assert obj['text'] != TEXT
        keys.update(g['reviewKey'] for g in obj['glyphs'])
        assert [g['reviewCode'] for g in obj['glyphs']]==list(range(BASE,BASE+len(TEXT)))
    assert len(keys)==1
    key=keys.pop()
    labels=[[i,ch] for i,ch in enumerate(TEXT,BASE)]
    new=worker.run({'command':'font-label-outlines','faces':[{'key':key,'pairs':labels}]})['keys'][0]
    restored=load_font(new)
    assert set(restored['coverage'])==set(map(ord,TEXT))
    old=fitz.Font(fontfile=load_font(key)['path'])
    face=fitz.Font(fontfile=restored['path'])
    for code,ch in labels:
        assert face.has_glyph(ord(ch))==old.has_glyph(0xE000+code)!=0
        assert not face.has_glyph(0xE000+code)
    for pairs in ([], [[BASE, 'abc']], [[BASE,'\x01']], [[BASE,'\ue000']], [[0,'字']],
                  [[BASE,'甲'],[BASE,'乙']], [[BASE,'甲'],[BASE+1,'甲']]):
        try:
            indexed_outlines.label_face(key,pairs)
        except ValueError:
            continue
        raise AssertionError('Invalid transcription accepted')
    print('PASS indexed outlines, verified glyph IDs and conflicting transcriptions')


if __name__=='__main__':
    if len(sys.argv)>1:
        create(Path(sys.argv[1]))
    else:
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            output=Path(folder)/'unlabelled.pdf'
            create(output)
            verify(output)
            verify_selection(output.read_bytes())
            verify_interleaved(output)
            verify_series()
