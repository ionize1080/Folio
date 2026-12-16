"""Searchable OCR Forms with a document-local, invisible Unicode text font.

ISO 32000-2 9.3.6 (rendering mode 3), 9.7 and 9.10.3.  Each assigned CID
has a zero-area TrueType outline, an explicit advance and a ToUnicode entry.
The image is the sole source of visible ink. Never use this font for visible
text, comments or paragraph editing.
"""
import hashlib
import io
import math
import unicodedata
from functools import lru_cache
from pathlib import Path
from bidi_text import SCRIPT, runs
from pypdf.generic import (ArrayObject as Array, DecodedStreamObject, DictionaryObject as Dict,
                           NameObject as Name, NumberObject as Int, TextStringObject as Text)

FONT_DIR=Path(__file__).resolve().parent/'fonts'
MAX_CODES=60000


def encodable(char):
    code=ord(char)
    # Keep invalid controls, surrogates, private-use glyphs and Unicode
    # noncharacters in review. A missing visible font is not an OCR error.
    return (code>=32 and not 0x7f<=code<=0x9f and not 0xd800<=code<=0xf8ff
            and not 0xfdd0<=code<=0xfdef and code<0xf0000 and (code&0xffff)<0xfffe)


@lru_cache(maxsize=1)
def _metrics():
    import fitz
    return tuple(fitz.Font(fontfile=str(FONT_DIR/name)) for name in ('NotoSansSC.ttf','DejaVuSans.ttf'))


@lru_cache(maxsize=32768)
def advance(c):
    """Use proportional advances for accurate search and selection geometry."""
    if unicodedata.category(c) in ('Mn','Me','Cf'):return 0
    for font in _metrics():
        if font.has_glyph(ord(c)):
            return max(1,round(font.glyph_advance(ord(c))*1000))
    return 1000 if unicodedata.east_asian_width(c) in ('F','W') else 600


def _program(name,chars,widths):
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    builder=FontBuilder(1000,isTTF=True)
    font=builder.font
    font.recalcTimestamp=False
    font['head'].created=font['head'].modified=3660681600
    order=['.notdef']+['c%d'%i for i in range(1,len(chars)+1)]
    builder.setupGlyphOrder(order)
    builder.setupCharacterMap(dict(zip(map(ord,chars),order[1:])),allowFallback=True)
    missing=TTGlyphPen(None)
    missing.moveTo((0,-200));missing.lineTo((0,800));missing.lineTo((500,800))
    missing.lineTo((500,-200));missing.closePath()
    # PDFium returns a 1/1000 em selection height for a missing contour.
    # A closed, two-point contour has no area but gives text selectors its
    # exact em box. The PDF text itself also uses invisible rendering mode.
    glyphs={}
    by_width={}
    for key,width in zip(order[1:],widths):
        if width not in by_width:
            pen=TTGlyphPen(None)
            pen.moveTo((0,-200))
            pen.lineTo((width,800))
            pen.closePath()
            by_width[width]=pen.glyph()
        glyphs[key]=by_width[width]
    glyphs['.notdef']=missing.glyph()
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics({g:(w,0) for g,w in zip(order,[500,*widths])})
    builder.setupHorizontalHeader(ascent=800,descent=-200)
    builder.setupNameTable(dict(familyName=name,styleName='Regular',fullName=name,
                                uniqueFontIdentifier=name,psName=name))
    builder.setupOS2(sTypoAscender=800,sTypoDescender=-200,usWinAscent=800,usWinDescent=200,
                     fsType=0,sCapHeight=700,sxHeight=500)
    builder.setupPost(keepGlyphNames=False)
    out=io.BytesIO()
    builder.save(out)
    return out.getvalue()


def _unicode(name,chars):
    parts=['/CIDInit /ProcSet findresource begin','12 dict begin','begincmap',
           '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
           f'/CMapName /{name}-UCS def','/CMapType 2 def',
           '1 begincodespacerange','<0000> <FFFF>','endcodespacerange']
    for i in range(0,len(chars),100):
        piece=chars[i:i+100]
        parts.append(f'{len(piece)} beginbfchar')
        parts.extend(f'<{cid:04X}> <{c.encode("utf-16-be").hex().upper()}>' for cid,c in enumerate(piece,i+1))
        parts.append('endbfchar')
    parts.extend(['endcmap','CMapName currentdict /CMap defineresource pop','end','end',''])
    return '\n'.join(parts).encode('ascii')


def _font(writer,target,chars):
    def stream(data,program=False):
        s=DecodedStreamObject()
        s.set_data(data)
        s=s.flate_encode()
        if program:s[Name('/Length1')]=Int(len(data))
        return writer._add_object(s)
    widths=[advance(c) for c in chars]
    name='FolioOCRText-'+hashlib.sha256(''.join(chars).encode('utf8')).hexdigest()[:16]
    base=Name('/'+name)
    data=_program(name,chars,widths)
    descriptor=Dict({
        Name('/Type'):Name('/FontDescriptor'),Name('/FontName'):base,Name('/Flags'):Int(4),
        Name('/Ascent'):Int(800),Name('/Descent'):Int(-200),Name('/CapHeight'):Int(700),
        Name('/StemV'):Int(80),Name('/ItalicAngle'):Int(0),
        Name('/FontBBox'):Array(map(Int,[0,-200,max(500,max(widths)),800])),Name('/FontFile2'):stream(data,True),
    })
    info=Dict({Name('/Registry'):Text('Adobe'),Name('/Ordering'):Text('Identity'),Name('/Supplement'):Int(0)})
    descendant=Dict({
        Name('/Type'):Name('/Font'),Name('/Subtype'):Name('/CIDFontType2'),
        Name('/BaseFont'):base,Name('/CIDSystemInfo'):info,Name('/CIDToGIDMap'):Name('/Identity'),
        Name('/FontDescriptor'):writer._add_object(descriptor),
        Name('/W'):Array([Int(1),Array(map(Int,widths))]),
    })
    target.update({
        Name('/Type'):Name('/Font'),Name('/Subtype'):Name('/Type0'),Name('/BaseFont'):base,
        Name('/Encoding'):Name('/Identity-H'),Name('/ToUnicode'):stream(_unicode(name,chars)),
        Name('/DescendantFonts'):Array([writer._add_object(descendant)]),
    })


def _transform(quad,text):
    if not isinstance(quad,(list,tuple)) or len(quad)!=4:raise ValueError('OCR 四角坐标无效')
    corners=[(float(x),float(y)) for x,y in quad]
    if any(not math.isfinite(v) or abs(v)>100000 for p in corners for v in p):
        raise ValueError('OCR 四角坐标无效')
    (ax,ay),_,(cx,cy),(dx,dy)=corners
    # Bottom edge determines advance, left edge determines typographic
    # height. Position the baseline one descent above the lower left.
    length=max(.01,sum(advance(c) for c in text)/1000)
    xx,xy=(cx-dx)/length,(cy-dy)/length
    yx,yy=ax-dx,ay-dy
    if abs(xx*yy-xy*yx)<1e-9:raise ValueError('OCR 四角坐标无效')
    return xx,xy,yx,yy,dx+.2*yx,dy+.2*yy


def _matrix(transform,offset):
    xx,xy,yx,yy,x,y=transform
    values=xx,xy,yx,yy,x+offset*xx,y+offset*xy
    return ' '.join(f'{n:.9f}'.rstrip('0').rstrip('.') for n in values)


def _chunks(text):
    """Position mixed OCR runs without reversing numbers or Latin identifiers.

    Emit consecutive codes from left to right inside each run. Text readers
    reconstruct RTL words from their physical ordering. Keep runs in logical
    order in the content stream, including on sloped baselines.
    """
    if not SCRIPT.search(text):
        yield 0,text
        return
    segments=runs(text)
    offsets=[0]*(len(segments)+1)
    for start,end,_,index in segments:
        offsets[index+1]=sum(advance(c) for c in text[start:end])
    for i in range(len(segments)):
        offsets[i+1]+=offsets[i]
    for start,end,level,index in segments:
        if not level%2:
            yield offsets[index]/1000,text[start:end]
            continue
        # Readers can attach neutral punctuation at the edges to the wrong
        # directional run. Separate it without moving a diacritic off its base.
        a,b=start,end
        while a<b and unicodedata.bidirectional(text[a]) not in ('R','AL','NSM'):a+=1
        while b>a and unicodedata.bidirectional(text[b-1]) not in ('R','AL','NSM'):b-=1
        pos=offsets[index+1]
        for segment in (text[start:a],text[a:b],text[b:end]):
            if not segment:continue
            pos-=sum(advance(c) for c in segment)
            yield pos/1000,segment[::-1]


class SearchableText:
    """Accumulate only the character map across pages, not page image data."""
    def __init__(self,writer):
        self.writer=writer
        self.faces=[]

    def page(self,blocks):
        commands=['BT 0 Tc 0 Tw 100 Tz 0 TL 3 Tr 0 Ts']
        fonts=Dict()
        for b in blocks:
            if b.get('excluded'):continue
            if b.get('needsReview') and not (b.get('corrected') or b.get('reviewAccepted') or b.get('reviewSkipped') is True):
                raise ValueError('OCR 疑点尚未确认，请校对、跳过全部待校对或排除后应用')
            text=str(b.get('text') or '').translate({0x200b:None,0xfeff:None,9:32,10:32,13:32})
            if not text:continue
            if len(text)>20000:raise ValueError('单个文字对象过长')
            if not self.faces or (len(self.faces[-1][0])+len(text)>MAX_CODES and
                                  len(set(text)-self.faces[-1][0].keys())+len(self.faces[-1][0])>MAX_CODES):
                self.faces.append(({},self.writer._add_object(Dict())))
            codes,ref=self.faces[-1]
            key=Name('/OCR%d'%len(self.faces))
            if key not in fonts:
                fonts[key]=ref
                commands.append(f'{key} 1 Tf')
            transform=_transform(b['quad'],text)
            for offset,segment in _chunks(text):
                data=''.join(f'{codes.setdefault(c,len(codes)+1):04X}' for c in segment)
                commands.append(f'{_matrix(transform,offset)} Tm <{data}> Tj')
        commands.append('ET\n')
        return '\n'.join(commands).encode('ascii'),Dict({Name('/Font'):fonts})

    def finish(self):
        for codes,ref in self.faces:
            _font(self.writer,ref.get_object(),list(codes))
