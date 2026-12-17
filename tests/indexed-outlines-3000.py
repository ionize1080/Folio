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
