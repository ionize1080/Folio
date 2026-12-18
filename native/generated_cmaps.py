"""Encode supplementary scalars emitted by older MuPDF as PDF UTF-16BE.

Only invalid five/six-hex scalar destinations are repaired. Valid multi-codepoint
UTF-16 sequences, source character codes and glyph indices remain untouched.
"""
import re

_GENERATED_ENTRY=re.compile(
    rb'(?m)^([ \t]*<([a-fA-F0-9]{4})>[ \t]+(?:<([a-fA-F0-9]{4})>[ \t]+)?)'
    rb'<([a-fA-F0-9]{4,6})>(?=[ \t]*\r?$)')

def prefer_written_scalars(data, written, *, originals=None):
    """Fix ambiguous inverses only in a fresh MuPDF Identity-H CMap.

    A Type 1 subset can map U+2212 and U+2A7E to the same minus outline.
    MuPDF inverts that mapping to just one Unicode scalar. Use the scalar
    passed to the glyph writer if all occurrences of this GID agree.
    Never change an imported ToUnicode map or the bytes of a text show.
    """
    from bisect import bisect_left, bisect_right
    gids=sorted(gid for gid,cp in written.items() if 0<gid<=65535 and cp is not None)
    if not gids:return data
    def target(cp):
        return b'<'+chr(cp).encode('utf-16-be').hex().encode('ascii')+b'>'
    def replace(match):
        first=int(match[2],16)
        last=int(match[3],16) if match[3] else first
        start=bisect_left(gids,first)
        if start==len(gids) or gids[start]>last:return match[0]
        base=int(match[4],16)
        if not match[3]:
            cp=written[first]
            if originals is not None and originals.get(first)!=base:return match[0]
            return match[0] if cp==base else match[1]+target(cp)
        # Keep one range record so the block's declared count stays exact.
        # An array preserves every unaffected target, including the neighbours.
        if base+last-first>0x10ffff or base<=0xdfff and base+last-first>=0xd800:
            return match[0]
        changed={gid:written[gid] for gid in gids[start:bisect_right(gids,last)]
                 if written[gid]!=base+gid-first and
                 (originals is None or originals.get(gid)==base+gid-first)}
        if not changed:return match[0]
        return match[1]+b'['+b' '.join(target(changed.get(gid,base+gid-first))
                                     for gid in range(first,last+1))+b']'
    return _GENERATED_ENTRY.sub(replace,data)


def _story_aliases(doc, font, data, requested, unexpected):
    """Recover a unique Unicode alias in a freshly shaped Story fragment.

    Some TeX fonts give vertical bar and club suit the same code in the
    underlying font program. Verify both scalars against this exact face,
    the emitted GID and the generated ToUnicode destination before editing.
    A fragment using two aliases of a glyph needs per-show handling.
    """
    import fitz
    if not unexpected or font[1] not in ('otf','ttf') or font[2]!='Type0' or font[5]!='Identity-H':
        return data
    program=doc.extract_font(font[0])[3]
    if not program:return data
    face=fitz.Font(fontbuffer=program)
    original={gid:cp for cp,gid in unexpected if face.has_glyph(cp)==gid}
    if not original:return data
    chosen={}
    for cp in requested:
        gid=face.has_glyph(cp)
        if gid in original and chosen.setdefault(gid,cp)!=cp:
            chosen[gid]=None
    return prefer_written_scalars(data,chosen,originals=original)

RANGE=re.compile(rb'(?m)^\s*<([0-9a-fA-F]{1,4})>\s*<([0-9a-fA-F]{1,4})>\s*<([0-9a-fA-F]{5,6})>\s*$')
CHAR=re.compile(rb'(?m)^\s*<([0-9a-fA-F]{1,4})>\s*<([0-9a-fA-F]{5,6})>\s*$')

def scalar(cp):
    if not 0x10000<=cp<=0x10ffff:raise ValueError('生成字体的 Unicode 标量无效')
    return b'<'+chr(cp).encode('utf-16-be').hex().encode()+b'>'

def repair_map(data):
    def interval(m):
        a,b,cp=(int(v,16) for v in m.groups())
        if b<a or b-a>65535:raise ValueError('生成字体的字符范围无效')
        return b'<'+m[1]+b'> <'+m[2]+b'> ['+b' '.join(scalar(cp+i)for i in range(b-a+1))+b']'
    return CHAR.sub(lambda m:b'<'+m[1]+b'> '+scalar(int(m[2],16)),RANGE.sub(interval,data))

def parse_unicode(font, parser):
    from pypdf.generic import DictionaryObject,NameObject,DecodedStreamObject
    cmap=font.get('/ToUnicode')
    if cmap:
        resolved=cmap.get_object()
        # Named CMaps are handled by the PDF parser, not stream-byte repair.
        if not hasattr(resolved,'get_data'):
            return parser(font)
        raw=resolved.get_data();fixed=repair_map(raw)
        if fixed!=raw:
            font=DictionaryObject(dict(font));stream=DecodedStreamObject();stream.set_data(fixed)
            font[NameObject('/ToUnicode')]=stream
    return parser(font)

def expand_ligatures(data):
    """Generated presentation ligatures extract as their Unicode sequences."""
    import unicodedata
    def destination(cp):
        text=unicodedata.normalize('NFKC',chr(cp)) if 0xfb00<=cp<=0xfb06 else chr(cp)
        return b'<'+text.encode('utf-16-be').hex().encode()+b'>'
    def interval(m):
        a,b,cp=(int(v,16) for v in m.groups())
        if b<a or cp>0xfb06 or cp+b-a<0xfb00:return m[0]
        return b'<'+m[1]+b'> <'+m[2]+b'> ['+b' '.join(destination(cp+i) for i in range(b-a+1))+b']'
    data=re.sub(rb'(?m)^\s*<([0-9a-fA-F]{1,4})>\s*<([0-9a-fA-F]{1,4})>\s*<([0-9a-fA-F]{4})>\s*$',interval,data)
    return re.sub(rb'(?m)^(\s*<[0-9a-fA-F]{1,4}>\s*)<([fF][bB]0[0-6])>\s*$',lambda m:m[1]+destination(int(m[2],16)),data)

def repair(blob, generated=False, logical_text='', *, story_text='', font_sources=None):
    import fitz
    with fitz.open(stream=blob,filetype='pdf') as doc:
        changed=False;seen=set()
        requested=set(map(ord,story_text))
        for page in doc:
            unexpected=set()
            if requested:
                unexpected={(cp,gid) for s in page.get_texttrace() for cp,gid,*_ in s['chars']
                            if gid>0 and 0<cp<=0x10ffff and cp!=0xfffd and cp not in requested
                            and not chr(cp).isspace()}
            for font in page.get_fonts(full=True):
                if generated and doc.xref_get_key(font[0],'Subtype')==('name','/Type0') and doc.xref_get_key(font[0],'Encoding')==('name','/Identity-H'):
                    doc.xref_set_key(font[0],'FolioGIDEncoding','/Identity');changed=True
                kind,value=doc.xref_get_key(font[0],'ToUnicode')
                if kind!='xref':continue
                ref=int(value.split()[0])
                if ref in seen:continue
                seen.add(ref);data=doc.xref_stream(ref)
                fixed=repair_map(_story_aliases(doc,font,data,requested,unexpected) if unexpected else data)
                if generated:fixed=expand_ligatures(fixed)
                # A shared hyphen glyph may invert to U+00AD after subsetting.
                # For a generated fragment that contains only visible hyphens,
                # fix the bfchar destination, never a source code or bfrange.
                # A line-wide ActualText around this glyph duplicates part of
                # the line in some readers. Mixed input keeps per-show handling.
                if generated and '-' in logical_text and '\xad' not in logical_text:
                    def visible_hyphens(block):
                        return re.sub(rb'(?m)^([ \t]*<[0-9a-fA-F]{1,4}>[ \t]*)<00[aA][dD]>([ \t]*\r?)$',
                                      rb'\g<1><002d>\2', block[0])
                    fixed=re.sub(rb'(?s)\bbeginbfchar\b.*?\bendbfchar\b',visible_hyphens,fixed)
                if fixed!=data:doc.update_stream(ref,fixed);changed=True
                if generated and font_sources:
                    from subset_source import remember
                    remember(doc,font,fixed,font_sources)
        if not changed:return blob
        # The initial Story pass still contains full font programs. Leave
        # these streams uncompressed until the final subset is written.
        if story_text and not generated:return doc.tobytes()
        return doc.tobytes(garbage=3,deflate=True)
