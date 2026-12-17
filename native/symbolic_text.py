"""Resolve declared symbolic TrueType codes and suggest text for two broken encodings.

Some exporters put proprietary one-byte codes in a Mac format 6 cmap and
write a ToUnicode *without any mappings*. PDFium then returns those codes
literally. A family name alone or a visual similarity score is insufficient.
Require a complete, unambiguous match of the outlines and advances against
printable Latin characters and ligatures in the installed face. This remains
an inference (homoglyphs exist), displayed for review only in the editor.
"""
import io
import re
from collections import defaultdict
from functools import lru_cache
from typing import NamedTuple

from fontTools.ttLib import TTFont

REVIEW = '根据本机字体的字形推测了拉丁文字，请在应用前核对字符。'


def declared_symbolic_map(font,descriptor,blob,cmap):
    """Resolve a simple symbolic TrueType font with explicit ToUnicode.

    ISO 32000-2 §9.6.5.4 assigns the source byte to a (3,0) symbol
    subtable, or to (1,0) when there is no (3,0). The PDF's ToUnicode
    maps that same original byte to text. Never interpret byte values
    themselves as Unicode or infer characters from the font name.
    """
    from ligatures import mapped_scalar
    flags=int(descriptor.get('/Flags',0))
    if (not flags&4 or flags&32 or font.get('/Encoding') is not None
            or not cmap or cmap.get(-1)!=1 or '/Widths' not in font):
        return None
    first=int(font.get('/FirstChar',-1))
    last=int(font.get('/LastChar',-1))
    widths=font['/Widths']
    if not 0<=first<=last<=255 or len(widths)!=last-first+1:
        return None
    with TTFont(io.BytesIO(blob),lazy=True,recalcBBoxes=False,recalcTimestamp=False) as face:
        if not all(k in face for k in ('cmap','glyf','hmtx','head')):
            return None
        windows=face['cmap'].getcmap(3,0)
        mac=face['cmap'].getcmap(1,0)
        if windows is not None:
            bases={code&~255 for code in windows.cmap}
            if len(bases)!=1 or not bases.issubset({0,0xf000,0xf100,0xf200}):
                return None
            base=bases.pop()
            lookup=windows.cmap
        elif mac is not None:
            base=0
            lookup=mac.cmap
        else:
            return None
        result={}
        units=face['head'].unitsPerEm
        for code,text in cmap.items():
            if code==-1:
                continue
            if not isinstance(code,str) or len(code)!=1 or not isinstance(text,str):
                return None
            ch=mapped_scalar(text)
            if len(ch)!=1 or not ch.isprintable() or ch=="�":
                continue
            raw=ord(code)
            if raw>255:
                return None
            if not first<=raw<=last:
                continue
            name=lookup.get(base+raw)
            if not name:
                continue
            gid=face.getGlyphID(name)
            width=face['hmtx'][name][0]*1000/units
            # A PDF width may be truncated to an integer. A larger
            # discrepancy is not evidence of the same positioned glyph.
            if not gid or abs(float(widths[raw-first])-width)>1.001:
                return None
            if result.setdefault(ord(ch),gid)!=gid:
                return None
        return result or None


def _fingerprint(face, name):
    glyf=face['glyf']
    coords,ends,flags=glyf[name].getCoordinates(glyf)
    if len(coords)>4096:
        raise ValueError('Glyph outside comparison budget')
    # Retain absolute control points, contour boundaries and on-curve flags.
    # Hint programs, compression and subset glyph numbering can differ.
    return (face['hmtx'][name],tuple(coords),tuple(ends),bytes(f&1 for f in flags))


@lru_cache(maxsize=8)
def _reference(key):
    from font_match import load_font
    local=load_font(key)
    if not local:return None
    with TTFont(local['path'],lazy=True,recalcBBoxes=False,recalcTimestamp=False) as face:
        if 'glyf' not in face:return None
        cmap=face.getBestCmap() or {}
        ascii_names={name:chr(cp) for cp,name in cmap.items() if 32<=cp<=126}
        if len(ascii_names)!=95:return None
        shapes=defaultdict(set)
        for name,char in ascii_names.items():
            shapes[_fingerprint(face,name)].add(char)
        # Some Latin ligatures, e.g. ft and ti, have no Unicode scalar.
        # Only accept a sequence actually defined in this font's GSUB table.
        if 'GSUB' in face and face['GSUB'].table.LookupList:
            for lookup in face['GSUB'].table.LookupList.Lookup:
                for subtable in lookup.SubTable:
                    table=getattr(subtable,'ExtSubTable',subtable)
                    for first,ligatures in getattr(table,'ligatures',{}).items():
                        if first not in ascii_names:continue
                        for ligature in ligatures:
                            names=[first,*ligature.Component]
                            if not 2<=len(names)<=4 or any(n not in ascii_names for n in names):continue
                            word=''.join(ascii_names[n] for n in names)
                            if word.isalpha():
                                shapes[_fingerprint(face,ligature.LigGlyph)].add(word)
        unique={k:next(iter(v)) for k,v in shapes.items() if len(v)==1}
        return face['head'].unitsPerEm,face['name'].getDebugName(6),unique


def match_face(blob, name, reference):
    if not reference:return None
    units,ps,shapes=reference
    if ps!=name.split('+',1)[-1]:return None
    with TTFont(io.BytesIO(blob),lazy=True,recalcBBoxes=False,recalcTimestamp=False) as face:
        if ('glyf' not in face or 'cmap' not in face or 'name' not in face or
                face['name'].getDebugName(6) not in (name,ps) or
                face['head'].unitsPerEm!=units or len(face['cmap'].tables)!=1):
            return None
        table=face['cmap'].tables[0]
        if (table.platformID,table.platEncID,table.format)!=(1,0,6):return None
        if not 6<=len(table.cmap)<=95:return None
        result={}
        for code,glyph in table.cmap.items():
            if not 32<=code<=126:return None
            value=shapes.get(_fingerprint(face,glyph))
            if not value:return None
            result[chr(code)]=value
        if len(set(result.values()))!=len(result):return None
        return result


@lru_cache(maxsize=64)
def _match(blob,name):
    from font_resolver import resolve_name
    system=resolve_name(name)
    if not system or system.get('fontResolution')!='system-name':return None
    mapping=match_face(blob,name,_reference(system['fontKey']))
    if not mapping:return None
    return system['fontKey'],mapping


# A second broken encoding uses two identical byte-to-glyph maps and
# exposes the Windows one only in the private-use area. The code is not a
# character (even 00 and 20 can paint a full ideograph). Match to an installed
# TrueType face, then verify each painted show's location against PDFium.
SYMBOL_REVIEW = '根据本机字体的轮廓和字宽推测了文字，请在应用前核对字符。'


class SymbolMatch(NamedTuple):
    key: str
    mapping: dict
    bold: bool
    italic: bool


def _bounds(face, name):
    glyph = face['glyf'][name]
    if glyph.numberOfContours:
        return glyph.xMin, glyph.yMin, glyph.xMax, glyph.yMax


def _contours(face, name):
    # Narrow candidates without decoding every ideograph. Subsets can
    # recompute looser or tighter bounding boxes for the exact same points.
    import struct
    glyph = face['glyf'].glyphs[name]
    raw = getattr(glyph, 'data', None)
    if raw is not None:
        if len(raw) < 10:
            return None
        n = struct.unpack_from('>h', raw)[0]
        if n < 0:
            return b'composite'
        return raw[10:10+2*n] if 0 < n <= 1024 and len(raw) >= 10+2*n else None
    if glyph.isComposite():
        return b'composite'
    if 0 < glyph.numberOfContours <= 1024:
        return struct.pack('>%dH' % glyph.numberOfContours, *glyph.endPtsOfContours)


@lru_cache(maxsize=2)
def _symbol_reference(key):
    from font_match import load_font
    local = load_font(key)
    if not local:
        return None
    with open(local['path'], 'rb') as source:
        face = TTFont(io.BytesIO(source.read()), lazy=True,
                      recalcBBoxes=False, recalcTimestamp=False)
    if not all(k in face for k in ('glyf', 'hmtx', 'name', 'head')):
        return None
    cmap = face.getBestCmap() or {}
    if not 1 <= len(cmap) <= 100000:
        return None
    candidates = defaultdict(list)
    for cp, glyph in cmap.items():
        contours = _contours(face, glyph)
        if contours is not None:
            candidates[face['hmtx'][glyph], contours].append((cp, glyph))
    return face, candidates


def match_symbol_subset(blob, name, reference):
    if not reference:
        return None
    local, candidates = reference
    ps = local['name'].getDebugName(6)
    if name.split('+', 1)[-1] != ps:
        return None
    with TTFont(io.BytesIO(blob), lazy=True, recalcBBoxes=False, recalcTimestamp=False) as face:
        if not all(k in face for k in ('cmap', 'glyf', 'hmtx', 'head', 'name')):
            return None
        units = face['head'].unitsPerEm
        if (not units or units != local['head'].unitsPerEm or
                face['name'].getDebugName(6) not in (name, ps) or
                len(face['cmap'].tables) != 2):
            return None
        mac = face['cmap'].getcmap(1, 0)
        win = face['cmap'].getcmap(3, 0)
        if (not mac or not win or mac.format != 0 or win.format != 4 or
                not 1 <= len(mac.cmap) <= 256 or
                {0xf000 + k: v for k, v in mac.cmap.items()} != win.cmap):
            return None
        result, used = {}, set()
        for code, glyph in mac.cmap.items():
            metric = face['hmtx'][glyph]
            bounds = _bounds(face, glyph)
            if not bounds or metric[0] <= 0:
                return None
            options = candidates.get((metric, _contours(face, glyph)), ())
            if not 1 <= len(options) <= 32:
                return None
            shape = _fingerprint(face, glyph)
            matches = [chr(cp) for cp, g in options if _fingerprint(local, g) == shape]
            if (len(matches) != 1 or not matches[0].isprintable() or
                    matches[0].isspace() or matches[0] in used):
                return None
            used.add(matches[0])
            result[code] = (matches[0], metric[0] * 1000 / units,
                            tuple(v / units for v in bounds))
        return result


@lru_cache(maxsize=48)
def _match_symbol(blob, name):
    from font_resolver import resolve_name
    system = resolve_name(name)
    if not system or system.get('fontResolution') != 'system-name':
        return None
    key = system['fontKey']
    reference = _symbol_reference(key)
    mapping = match_symbol_subset(blob, name, reference)
    if mapping:
        # PDFium can classify a regular CJK face as bold from StemV. The
        # actual matched outlines already include the face's weight.
        face = reference[0]
        style = face['head'].macStyle
        selection = face['OS/2'].fsSelection if 'OS/2' in face else 0
        return SymbolMatch(key, mapping, bool(style & 1 or selection & 32),
                           bool(style & 2 or selection & 1))
    return None


def _recover_symbol(font, blob, name):
    if '/Widths' not in font or '/FirstChar' not in font:
        return None
    matched = _match_symbol(blob, name)
    if not matched:
        return None
    first, widths = int(font['/FirstChar']), font['/Widths']
    for code, (_, advance, _) in matched.mapping.items():
        if not (0 <= code - first < len(widths) and
                abs(float(widths[code - first]) - advance) <= .51):
            return None
    return matched


def _suggest_symbol(obj, raw, match, height):
    import math
    mapping = match.mapping
    if not height or not raw or any(code not in mapping for code in raw):
        return
    matrix = obj.get('matrix', ())
    if len(matrix) != 6 or tuple(matrix[:4]) != (1, 0, 0, 1):
        return
    size = obj['size']
    if not .1 <= size <= 1296:
        return
    current = obj.get('glyphs', [])
    if len(raw) == 1:
        # A zero byte can have no Unicode text at all. A fake Latin
        # ligature can have two anchors. Only the actual show owns the ink.
        slots = [(matrix[4], matrix[5], obj['bounds'])]
    else:
        if len(current) > len(raw):
            # A single symbol byte may be exposed as the MacRoman "fi" or
            # "fl" ligature. Collapse only identical origins AND ink boxes.
            distinct = []
            for g in current:
                if not distinct or any(g[k] != distinct[-1][k] for k in
                                       ('originX','baseline','x','y','w','h')):
                    distinct.append(g)
            current = distinct
        if len(raw) != len(current):
            return
        slots = [(g['originX'], height - g['baseline'],
                  (g['x'], height - g['y'] - g['h'], g['x'] + g['w'], height - g['y']))
                 for g in current]
    glyphs = []
    for code, (x, y, box) in zip(raw, slots):
        text, _, (l, b, r, t) = mapping[code]
        expected = (x + l*size, y + b*size, x + r*size, y + t*size)
        if (len(box) != 4 or not all(math.isfinite(a) and math.isfinite(v)
                and abs(a - v) <= max(.025, size*.0025) for a, v in zip(expected, box))):
            return
        glyphs.append(dict(text=text, originX=x, baseline=height-y,
                           x=box[0], y=height-box[3], w=box[2]-box[0], h=box[3]-box[1]))
    obj.update(text=''.join(g['text'] for g in glyphs), glyphs=glyphs, fontKey=match.key,
               fontBold=match.bold, bold=match.bold or obj.get('renderMode') == 2,
               fontItalic=match.italic, italic=match.italic or bool(obj.get('syntheticItalic')),
               fontResolution='system-name', fontBrowserReady=True,
               fontFallback=SYMBOL_REVIEW, outlineInferred=True)


def recover(font,descriptor,blob,name):
    if not (blob and len(blob)<=1024**2 and font.get('/Subtype')=='/TrueType'
            and '/Encoding' not in font and int(descriptor.get('/Flags',0))&4
            and re.fullmatch(r'[A-Z]{6}\+[A-Za-z0-9_-]+',name)):
        return None
    if '/ToUnicode' not in font:
        return _recover_symbol(font, blob, name)
    cmap=font.get('/ToUnicode')
    if not cmap:return None
    cmap=cmap.get_object()
    if not hasattr(cmap,'get_data') or '/UseCMap' in cmap:return None
    content=cmap.get_data()
    if (b'begincodespacerange' not in content or b'endcmap' not in content or
            re.search(rb'begin(?:bf|cid|notdef)(?:char|range)|usecmap',content,re.I)):
        return None
    return _match(blob,name)


def suggest(obj,entry,operation,recovered,height=None):
    if (not obj.get('flowEditable') or entry.get('semanticScopes') or
            entry.get('structureScopes') or 'flowGroup' in entry):
        return
    args,op=operation
    parts=args[0] if op==b'TJ' else [args[-1]]
    raw=b''.join(v.original_bytes if isinstance(v,str) else bytes(v)
                 for v in parts if isinstance(v,(str,bytes)))
    text=obj['text']
    glyphs=obj.get('glyphs',[])
    if isinstance(recovered, SymbolMatch):
        return _suggest_symbol(obj, raw, recovered, height)
    key,mapping=recovered
    if (not text or not text.isascii() or text.encode('ascii')!=raw or
            text!=''.join(g['text'] for g in glyphs) or any(c not in mapping for c in text)):
        return
    # Keep PDFium's immutable signature and original byte stream. Only the
    # paragraph editing view gets these labels, with the review warning.
    obj.update(text=''.join(mapping[c] for c in text),fontKey=key,
               fontResolution='system-name',fontBrowserReady=True,
               fontFallback=REVIEW,outlineInferred=True)
    for g in glyphs:g['text']=''.join(mapping[c] for c in g['text'])
