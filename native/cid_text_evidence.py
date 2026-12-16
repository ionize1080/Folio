"""Recover explicit replacement characters from a second, identical CID font.

Some publishing systems write a rich ToUnicode map for body text and a
separate, incomplete one for labels. Use no external font names or linguistic
guesses. A mapping applies only to matching glyph indices of the same embedded
program, with independently verified text positions.
"""
from collections import defaultdict
import hashlib
import unicodedata
from pypdf.errors import PyPdfError


_BAD_FONT = (PyPdfError, ValueError, TypeError, LookupError, AttributeError,
             NotImplementedError, OverflowError, RecursionError)


def _font(font):
    from pypdf.generic import IndirectObject
    f=font.get_object()
    if (f.get('/Subtype')!='/Type0' or f.get('/Encoding')!='/Identity-H'
            or not isinstance(f.get('/ToUnicode'),IndirectObject)):
        return None
    cid=f['/DescendantFonts'][0].get_object()
    if cid.get('/Subtype')!='/CIDFontType2' or cid.get('/CIDToGIDMap','/Identity')!='/Identity':
        return None
    program=cid['/FontDescriptor']['/FontFile2']
    raw=program.get_data()
    if not raw or len(raw)>16*1024*1024:
        return None
    return hashlib.sha256(raw).digest(),f


def _letter(value):
    if not isinstance(value,str) or len(value)!=1:
        return None
    if '\ufb1d'<=value<='\ufdff' or '\ufe70'<=value<='\ufefc':
        value=unicodedata.normalize('NFKC',value)
    if len(value)==1 and unicodedata.category(value).startswith('L') and unicodedata.bidirectional(value) in ('R','AL'):
        return value
    return None


def _maps(resources, names):
    from pypdf._cmap import get_encoding
    by_program=defaultdict(dict)
    if len(resources)>128:
        return {}
    for name,ref in resources.items():
        try:
            info=_font(ref)
            if info:
                key,f=info
                by_program[key][name]=f
        except _BAD_FONT:
            continue
    out={}
    for group in by_program.values():
        if len(group)<2 or not names.intersection(group):
            continue
        maps={}
        for name,f in group.items():
            try:
                cmap=get_encoding(f)[1]
                if isinstance(cmap,dict) and len(cmap)<=65537:
                    maps[name]=cmap
            except _BAD_FONT:
                # A malformed sibling is not evidence about a different font.
                continue
        for name in names.intersection(maps):
            current=maps[name]
            missing={c for c,v in current.items() if v=='\ufffd' and isinstance(c,str) and len(c)==1}
            if not missing:
                continue
            found=defaultdict(set)
            for other,alt in maps.items():
                if other==name or not missing.intersection(alt):
                    continue
                # Require additional shared assignments to agree. Ignore
                # bracket mirroring, which is independent of letter identity.
                agreed=0
                for c in current.keys() & alt.keys():
                    letter=_letter(current[c])
                    if letter and _letter(alt[c]):
                        if letter!=_letter(alt[c]):
                            agreed=0
                            break
                        agreed+=1
                if agreed<2:
                    continue
                for c in missing.intersection(alt):
                    if alt[c]!='\ufffd':
                        found[c].add(_letter(alt[c]))
            out[name]=(current,{c:next(iter(v)) for c,v in found.items() if len(v)==1 and None not in v})
    return out


def recover(page, mapped, objects, decoded, codes):
    """Update the logical description only. Never rewrite a source CMap."""
    if not codes or len(mapped)!=len(objects):
        return
    needed={codes[i][0] for i,v in decoded.items() if i in codes and '\ufffd' in v}
    if not needed:
        return
    from fontTools.unicodedata.Mirrored import MIRRORED
    try:
        maps=_maps(page['/Resources']['/Font'],needed)
    except _BAD_FONT:
        return
    for entry,obj in zip(mapped,objects):
        at=entry.get('at')
        if (at not in codes or entry.get('actualText') is not None
                or '\ufffd' not in (obj.get('text') or '') or not obj.get('glyphs')):
            continue
        name,data=codes[at]
        if name not in maps or len(data)%2:
            continue
        cmap,extra=maps[name]
        # Identity-H codes are 16-bit glyph ids, not UTF-16 strings.
        ids=[chr(int.from_bytes(data[i:i+2],'big')) for i in range(0,len(data),2)]
        if not extra or any(c not in cmap or len(cmap[c])!=1 for c in ids):
            continue
        old=''.join(cmap[c] for c in ids)
        new=''.join(extra.get(c,cmap[c]) for c in ids)
        if old!=decoded[at] or '\ufffd' in new or new==old:
            continue
        scalars=unicodedata.normalize('NFKC',old)
        glyphs=obj['glyphs']
        if len(scalars)!=len(glyphs) or len(ids)!=len(glyphs):
            continue
        if obj['matrix'][0]<=0:
            continue
        physical=sorted(glyphs,key=lambda g:g['originX'])
        if any(g['text']!=c and g['text']!=c.translate(MIRRORED) for g,c in zip(physical,scalars)):
            continue
        for g,c in zip(physical,new):
            if g['text']=='\ufffd':
                g['text']=c
        obj['text']=''.join(g['text'] for g in glyphs)
        decoded[at]=new
        obj['recoveredCID']=True
