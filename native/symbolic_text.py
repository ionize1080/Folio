"""Suggest Latin text for a very specific broken TrueType subset.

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

from fontTools.ttLib import TTFont

REVIEW = '根据本机字体的字形推测了拉丁文字，请在应用前核对字符。'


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


def recover(font,descriptor,blob,name):
    if not (blob and len(blob)<=1024**2 and font.get('/Subtype')=='/TrueType'
            and '/Encoding' not in font and int(descriptor.get('/Flags',0))&4
            and re.fullmatch(r'[A-Z]{6}\+[A-Za-z0-9_-]+',name)):
        return None
    cmap=font.get('/ToUnicode')
    if not cmap:return None
    cmap=cmap.get_object()
    if not hasattr(cmap,'get_data') or '/UseCMap' in cmap:return None
    content=cmap.get_data()
    if (b'begincodespacerange' not in content or b'endcmap' not in content or
            re.search(rb'begin(?:bf|cid|notdef)(?:char|range)|usecmap',content,re.I)):
        return None
    return _match(blob,name)


def suggest(obj,entry,operation,recovered):
    if (not obj.get('flowEditable') or entry.get('semanticScopes') or
            entry.get('structureScopes') or 'flowGroup' in entry):
        return
    args,op=operation
    parts=args[0] if op==b'TJ' else [args[-1]]
    raw=b''.join(v.original_bytes if isinstance(v,str) else bytes(v)
                 for v in parts if isinstance(v,(str,bytes)))
    text=obj['text']
    glyphs=obj.get('glyphs',[])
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
