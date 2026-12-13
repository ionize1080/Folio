"""Encode supplementary scalars emitted by older MuPDF as PDF UTF-16BE.

Only invalid five/six-hex scalar destinations are repaired. Valid multi-codepoint
UTF-16 sequences, source character codes and glyph indices remain untouched.
"""
import re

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

def repair(blob, generated=False, logical_text=''):
    import fitz
    with fitz.open(stream=blob,filetype='pdf') as doc:
        changed=False;seen=set()
        for page in doc:
            for font in page.get_fonts(full=True):
                if generated and doc.xref_get_key(font[0],'Subtype')==('name','/Type0') and doc.xref_get_key(font[0],'Encoding')==('name','/Identity-H'):
                    doc.xref_set_key(font[0],'FolioGIDEncoding','/Identity');changed=True
                kind,value=doc.xref_get_key(font[0],'ToUnicode')
                if kind!='xref':continue
                ref=int(value.split()[0])
                if ref in seen:continue
                seen.add(ref);data=doc.xref_stream(ref);fixed=repair_map(data)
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
        return doc.tobytes(garbage=3,deflate=True) if changed else blob
