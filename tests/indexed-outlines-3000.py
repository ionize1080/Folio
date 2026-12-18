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


def create(path, content=TEXT):
    source = TTFont(ROOT / 'native/fonts/NotoSansSC.ttf')
    scale = 1000/source['head'].unitsPerEm
    chars = source.getBestCmap()
    glyphs = source.getGlyphSet()
    names = ['.notdef'] + [f'G{BASE+i:02X}' for i in range(len(content))]
    programs = {}
    for i, name in enumerate(names):
        pen = T2CharStringPen(1000, glyphs)
        if i:
            glyphs[chars[ord(content[i-1])]].draw(TransformPen(pen, (scale,0,0,scale,0,0)))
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
            FirstChar=BASE, LastChar=BASE+len(content)-1, Widths=[1000]*len(content),
            FontDescriptor=descriptor, Encoding=p.Dictionary(
                Type=p.Name.Encoding, Differences=[BASE]+[p.Name('/'+n) for n in names[1:]])))
        page.Resources = p.Dictionary(Font=p.Dictionary(F1=font))
        text = bytes(range(BASE,BASE+len(content))).hex()
        page.Contents = doc.make_stream((
            f'BT /F1 36 Tf 64 365 Td <{text}> Tj ET\n'
            f'BT /F1 24 Tf 64 222 Td <{text}> Tj ET\n').encode('ascii'))
        doc.save(path)
    source.close()


def label_run(encoded, obj, slots, text):
    import base64
    import worker
    codes = [g['reviewCode'] for g in slots]
    key = slots[0]['reviewKey']
    label = worker.run({'command':'font-label-outlines','faces':[
        {'key':key,'pairs':[[code,ch] for code,ch in zip(codes,text)]}]})['keys'][0]
    style = {'fontKey':label}
    glyphs = [dict(g,style=style,start=i,end=i+1,text=text[i]) for i,g in enumerate(slots)]
    layout = dict(text=text,glyphs=glyphs,softBreaks=[])
    model = dict(text=text,softBreaks=[],reviewedShapes=True,originalLayout=layout,
                 runs=[dict(start=0,end=len(text),**style)])
    edit = dict(type='flow',page=1,sources=[dict(index=0,signature=obj['signature'])],model=model)
    saved = worker.run({'command':'apply','edits':[edit],'bytes':encoded})['bytes']
    after = base64.b64decode(saved)
    assert b'/FolioRead' in after and b'/FolioEdit' not in after
    again = worker.run({'command':'inspect','bytes':saved,'page':1})['objects']
    assert again[0]['flowText']==text
    return after, again


def read(blob):
    import pypdfium2 as pdf
    with pdf.PdfDocument(blob) as doc:
        page=doc[0]
        image=page.render(scale=3)
        tp=page.get_textpage()
        data, extracted=bytes(image.buffer),tp.get_text_bounded()
        tp.close()
        image.close()
        page.close()
    with fitz.open(stream=blob,filetype='pdf') as doc:
        return data,doc[0].get_pixmap(matrix=fitz.Matrix(2,2)).samples,extracted,doc[0].get_text()


def verify_tracking(path):
    """PDFium's extra spaces inside one TJ must not consume any glyph slots."""
    from copy import deepcopy
    import base64
    import indexed_outlines
    import worker
    with p.open(path) as doc:
        page = doc.pages[0]
        page.Contents = doc.make_stream(
            b'BT /F1 24 Tf 64 365 Td [<82> -200 <83> -300 <84> -400 <85> -500 <86> -600 <87>] TJ ET')
        buf = io.BytesIO()
        doc.save(buf)
    raw = buf.getvalue()
    encoded = base64.b64encode(raw).decode()
    obj, = worker.run({'command':'inspect','bytes':encoded,'page':1})['objects']
    slots = obj['glyphs']
    assert [g['reviewCode'] for g in slots] == list(range(BASE, BASE+len(TEXT)))
    assert [round(g['originX'],1) for g in slots] == [64,92.8,124,157.6,193.6,232]
    after, again = label_run(encoded, obj, slots, TEXT)
    before, result = read(raw), read(after)
    assert result[:2] == before[:2]
    assert all(TEXT == ''.join(s.split()) for s in result[2:])

    # Missing evidence, visible glyphs, inconsistent text and actual
    # spaces in the content stream must all stay untouched.
    space = dict(text=' ', w=0, h=0, generatedSpace=True)
    evidence = ('face', {32, BASE, BASE+1})
    for extra, text, data in [
            ([dict(space,generatedSpace=False)], '\x82 \x83', b'\x82\x83'),
            ([dict(space,w=1)], '\x82 \x83', b'\x82\x83'),
            ([dict(space,h=1)], '\x82 \x83', b'\x82\x83'),
            ([space], '\x82\x83', b'\x82\x83'),
            ([space], '\x82 \x83', b'\x83\x82'),
            ([space,space], '\x82  \x83', b'\x82\x83'),
            ([space,space], '\x82  \x83', b'\x82 \x83')]:
        obj = dict(text=text,flowEditable=True,
                   glyphs=[{'text':'\x82'}, *extra, {'text':'\x83'}])
        before = deepcopy(obj)
        indexed_outlines.attach(obj, {}, ([[data]], b'TJ'), evidence)
        assert obj == before
    print('PASS tracked TJ spaces, exact glyph origins and unchanged dual-engine pixels')


def verify_page_number(path):
    """A backwards TJ for 104 must stay 104 and retain the following origin."""
    import base64
    import worker
    import outline_transcription as ot
    from content import map_objects
    from pypdf import PdfReader
    create(path, '012345')
    with p.open(path) as doc:
        doc.pages[0].Contents = doc.make_stream(
            b'BT /F1 24 Tf 1 0 0 1 210 365 Tm '
            b'[<86> 1999.7 <82> 1999.8 <83>] TJ [-4000 <84>] TJ ET')
        file = io.BytesIO()
        doc.save(file)
    raw = file.getvalue()
    encoded = base64.b64encode(raw).decode()
    objects = worker.run({'command':'inspect','bytes':encoded,'page':1})['objects']
    obj = objects[0]
    slots = obj['glyphs'][::-1]
    codes = [g['reviewCode'] for g in slots]
    assert codes == [0x83, 0x82, 0x86]
    text = '104'
    pg = PdfReader(io.BytesIO(raw)).pages[0]
    stream, mapped = map_objects(pg)
    operation = stream.operations[mapped[0]['at']]
    face = pg['/Resources']['/Font']['/F1']
    assert ot._number_in_reading_order(operation,face,obj,'IX') is None
    assert ot._number_in_reading_order(operation,face,dict(obj,charSpacing=2),text) is None
    assert ot._number_in_reading_order(operation,face,dict(obj,glyphs=slots),text) is None
    assert ot._number_in_reading_order(operation,face,dict(obj,verticalMetrics=True),text) is None
    assert ot._number_in_reading_order(([],b'TJ'),face,obj,text) is None
    assert ot._number_in_reading_order(operation,dict(face,**{'/Widths':[999.5]*6}),obj,text) is None
    after, again = label_run(encoded, obj, slots, text)
    # The sum of displacements in the output file must be exact. PDFium
    # accumulates individual steps as floats, up to one ULP here at x=283.
    from decimal import Decimal
    from text_advance import advances
    def advance(data):
        page=PdfReader(io.BytesIO(data)).pages[0]
        stream, entries = map_objects(page)
        numbers=advances(page,stream)[entries[0]['at']][-1][0][0]
        return sum(Decimal(str(n)) for n in numbers)
    assert advance(raw)==advance(after)
    assert max(abs(a-b) for a,b in zip(again[1]['bounds'],objects[1]['bounds']))<.00004
    before, result = read(raw),read(after)
    assert result[:2]==before[:2]
    assert all('104' in s and '401' not in s for s in result[2:])
    print('PASS reversed decimal TJ, dual-engine order and exact net advance')


def verify_selection(raw):
    """Rendering a reviewed crop never hides its neighbours in the document."""
    import pypdfium2 as pdf
    from ocr_raster import paragraph_bitmap
    import worker
    for empty in [None, []]:
        try:
            worker.recognize(None, None, dict(paragraphPreview=True, region=empty))
        except ValueError as exc:
            assert '选区' in str(exc)
        else:
            raise AssertionError('An empty selection must not become full-page OCR')

    with pdf.PdfDocument(raw) as doc:
        page = doc[0]
        entries = [[i, *obj.get_bounds()] for i, obj in enumerate(page.get_objects(max_depth=1))]
        scope = dict(count=2, selected=entries[:1], exclude=entries[1:])
        def render(selection, proof=None, line=None):
            bitmap, hidden = paragraph_bitmap(page, 2, selection, proof, line)
            samples = bytes(bitmap.buffer)
            bitmap.close()
            return samples, hidden
        original = render(None)
        proof=[]
        assert render(dict(scope,proofSlots=True,exclude=[]),proof)==original
        assert proof==[entries[0][1:]]
        line=[]
        assert render(dict(scope,proofLine=6,exclude=[]),line=line)==original
        assert line==[6,*entries[0][1:]]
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
            proof=[]
            assert render({**scope, **args, 'proofSlots':True},proof)==original
            assert not proof
            line=[]
            assert render({**scope, **args, 'proofLine':6},line=line)==original
            assert not line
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


def verify_slot_retry():
    from types import SimpleNamespace
    from ocr_diagnostics import recover_slots
    import numpy as np
    engine = SimpleNamespace(load_img=lambda a:a)
    region = [[110,300],[230,300],[230,240],[110,240]]
    slots = [[120,260,140,280],[155,250,185,290],[200,260,220,280]]
    image = np.zeros((120,240,3),dtype=np.uint8)
    evidence = [dict(text='第',quad=[[12,38],[70,38],[70,84],[12,84]]),
                dict(text='章',quad=[[171,35],[230,35],[230,82],[171,82]])]
    def missing(blocks=evidence, boxes=slots):
        return recover_slots(engine, image, region, boxes, blocks)
    def correct(crops):
        assert len(crops)==2 and crops[0].shape==(80,60,3)
        assert crops[1].shape==(100,80,3)
        return SimpleNamespace(txts=['3','3'],scores=[.99,.98])
    engine.recognize_txt = correct
    extra, = missing()
    assert extra['needsReview'] and extra['text']=='3'
    assert extra['quad']==[[90,20],[150,20],[150,100],[90,100]]
    assert extra['diagnostic']['reasons']==['glyph-retry']
    assert missing([*evidence, extra])==[]
    assert missing([dict(evidence[0],text='第一'),evidence[1]])==[]
    assert missing([evidence[0],evidence[0]])==[]
    assert missing(boxes=[slots[0], [135,250,185,290], slots[2]])==[]
    assert missing(boxes=[slots[0], [155,212,185,252], slots[2]])==[]
    for text, score in [(['3','8'],.99),(['3','3'],.8),(['3','3'],float('nan')),
                        (['33','33'],1),([' ',' '],1),(['.','.'],1)]:
        engine.recognize_txt=lambda crops:SimpleNamespace(txts=text,scores=[1,score])
        assert missing()==[]
    print('PASS bounded single-glyph retry, independent crop scores and review requirement')


def verify_line_retry():
    from types import SimpleNamespace
    from ocr_diagnostics import recover_line
    import numpy as np
    region = [[110,300],[230,300],[230,240],[110,240]]
    line = [3,120,250,210,290]
    image = np.zeros((120,240,3),dtype=np.uint8)
    engine = SimpleNamespace(load_img=lambda a:a)
    blocks = [dict(text='2'), dict(text='5'), dict(text='•')]
    def retry(txts=('2.5','2.5','2.5'),scores=(.98,.93,.99),source=line,original=blocks):
        def read(crops):
            assert len(crops)==3 and len({a.shape for a in crops})==3
            return SimpleNamespace(txts=txts,scores=scores)
        engine.recognize_txt=read
        return recover_line(engine, image, region, source, original)
    a=retry()
    assert a==dict(text='2.5',agreements=3,confidence=.93,needsReview=True,
                   quad=[[120,290],[210,290],[210,250],[120,250]])
    assert retry(('2.5','25','2.5'))['agreements']==2
    assert [b['text'] for b in blocks]==['2','5','•']
    assert retry(original=[dict(text='2.5')]) is None
    for values in (('2.5','2.6','25.'),('25','25','25'),('2.5\n3',)*3,('2\u202e.5',)*3,('2.5',)):
        assert retry(values) is None
    for scores in ((.89,.89,.89),(float('nan'),.8,.9),(.9,)):
        assert retry(scores=scores) is None
    for invalid in ([], [3,100,250,210,290], [3,120,250,210,301], [3,120,250,120,290],
                    [True,*line[1:]], [129,*line[1:]]):
        assert retry(source=invalid) is None
    engine.recognize_txt=lambda crops:None
    assert recover_line(engine, image, region, line, blocks) is None
    print('PASS whole-line agreement, exact source crop, confidence and untouched blocks')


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

    for mode in ('left', 'right', 'state', 'overlap', 'dependent', 'image',
                 'image-under', 'image-overlap', 'image-color', 'image-spacing', 'image-marked'):
        has_image=mode.startswith('image')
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
            gap=''
            if has_image:
                # A caption can interrupt one paragraph after a separately
                # clipped Image XObject. The path must stay local to the image.
                image=doc.make_stream(bytes((17,57,122)))
                image.Type=p.Name.XObject
                image.Subtype=p.Name.Image
                image.Width=image.Height=1
                image.ColorSpace=p.Name.DeviceRGB
                image.BitsPerComponent=8
                doc.pages[0].Resources.XObject=p.Dictionary(Photo=image)
                left=64 if mode in ('image-under','image-overlap') else 232
                bottom, height=(300,93) if mode=='image-overlap' else (365,28)
                reset='2 Tw' if mode=='image-spacing' else '0 Tw'
                paint='0.7 g ' if mode=='image-color' else ''
                layer='/Artifact BMC ' if mode=='image-marked' else ''
                close='EMC ' if layer else ''
                gap=(f'{reset} ET {layer}q {left} {bottom} 40 {height} re W n q '
                     f'40 0 0 {height} {left} {bottom} cm /Photo Do Q Q {close}{paint}BT ')
                y=245
            doc.pages[0].Contents = doc.make_stream((
                f'BT /F1 32 Tf 1 0 0 1 {x} 365 Tm <828384> Tj {gap}'
                f'/F1 {size} Tf 1 0 0 1 {side} {y} Tm <8783> Tj '
                f'{color}/F1 32 Tf 1 0 0 1 {x} 355 Tm 0 -40 TD <858687> Tj '
                f'/F1 18 Tf {follow}<8283> Tj T* <8485> Tj ET').encode('ascii'))
            doc.save(buffer)
        raw = buffer.getvalue()
        encoded = base64.b64encode(raw).decode()
        result = worker.run({'command':'inspect','bytes':encoded,'page':1})
        objects = result['objects']
        assert len(objects)==5+int(has_image), mode
        indices = [0,2+int(has_image)]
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
        if mode in ('left','right','image','image-under'):
            assert not series and right[2].count(TEXT)==1, mode
        else:
            assert len(series)==2, mode
            assert 'flowGroup' not in mapped[1+int(has_image)]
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
            verify_tracking(output)
            verify_selection(output.read_bytes())
            verify_interleaved(output)
            verify_slot_retry()
            verify_line_retry()
            verify_series()
            verify_page_number(Path(folder)/'number.pdf')
