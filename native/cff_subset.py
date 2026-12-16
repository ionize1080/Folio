"""Sparse, GID-stable subsets of generated CID-keyed CFF1 OpenType fonts.

A local Type 2 subroutine may be called with operands already on the stack.
Renumbering the subroutines can corrupt the outline even though the PDF text,
advance and ToUnicode entry survive. Keep all font dictionaries, subroutines,
hints and byte offsets; only unused CharStrings become endchar. The zeroed
gap after the shorter INDEX compresses away in the PDF stream.
"""
import io
import re
import struct

from font_sfnt import tables, build


def sparse_program(blob, used):
    from fontTools.cffLib import CFFFontSet, Index
    if blob[:4] != b'OTTO':
        return
    parts = tables(blob)
    data = parts.get(b'CFF ')
    if not data or data[0]!=1:
        return
    f = io.BytesIO(data)
    cff = CFFFontSet()
    cff.decompile(f,None)
    if len(cff.topDictIndex)!=1:
        return
    top = cff.topDictIndex[0].rawDict
    if 'ROS' not in top or 'FDArray' not in top or 'FDSelect' not in top:
        return
    at = top['CharStrings']
    count = struct.unpack_from('>H',parts[b'maxp'],4)[0]
    if (not 0 < at < len(data)-3 or not count or not used or
            min(used)<0 or max(used)>=count):
        raise ValueError('CID 字形编号超出原字体范围')
    f.seek(at)
    index = Index(f)
    width = data[at+2]
    offsets = index.offsets
    start, end = index.offsetBase+1, index.offsetBase+offsets[-1]
    if (not 1<=width<=4 or len(offsets)!=count+1 or offsets[0]!=1 or
            start!=at+3+width*(count+1) or end>len(data) or
            any(a>=b for a,b in zip(offsets,offsets[1:]))):
        raise ValueError('CID 字形目录不完整')
    output = bytearray(data)
    cursor = start
    for gid in range(count):
        if not gid or gid in used:
            left = index.offsetBase+offsets[gid]
            right = index.offsetBase+offsets[gid+1]
            output[cursor:cursor+right-left] = data[left:right]
            cursor += right-left
        else:
            output[cursor] = 14
            cursor += 1
        p = at+3+(gid+1)*width
        output[p:p+width] = (cursor-index.offsetBase).to_bytes(width,'big')
    output[cursor:end] = bytes(end-cursor)
    parts[b'CFF '] = bytes(output)
    return build(b'OTTO',parts)


def _story_uses(doc):
    """MuPDF Story writes direct Identity-H shows on the generated page."""
    from pypdf.generic import DecodedStreamObject, ContentStream
    from cid_variants import identity_codes
    uses={}
    for page in doc:
        names={'/'+resource:ref for ref,_,_,_,resource,encoding,*_ in page.get_fonts()
               if encoding=='Identity-H'}
        current=None
        stack=[]
        stream=DecodedStreamObject()
        stream.set_data(page.read_contents())
        for args,op in ContentStream(stream,None).operations:
            if op==b'q':stack.append(current)
            elif op==b'Q':current=stack.pop() if stack else None
            elif op==b'Tf':current=names.get(args[0])
            elif current and op in (b'Tj',b'TJ',b"'",b'"'):
                uses.setdefault(current,set()).update(identity_codes((args,op)))
    return uses


def protected_programs(doc, streams, written):
    """Return only generated programs paired with their exact text shows."""
    found={}
    for pid in range(len(doc)):
        for ref,ext,kind,_,_,enc,*_ in doc.get_page_fonts(pid):
            if kind!='Type0' or ext!='otf' or enc!='Identity-H':
                continue
            child=re.fullmatch(r'\[\s*(\d+)\s+\d+\s+R\s*\]',doc.xref_get_key(ref,'DescendantFonts')[1])
            if not child:
                continue
            k,v=doc.xref_get_key(int(child[1]),'FontDescriptor/FontFile3')
            if k!='xref' or int(v.split()[0]) not in streams:
                continue
            stream=int(v.split()[0])
            if written is None:
                written=_story_uses(doc)
            found.setdefault(stream,set()).update(written.get(ref,()))
    for stream,gids in found.items():
        if gids:
            subset=sparse_program(doc.xref_stream(stream),gids)
            if subset is not None:
                yield stream,subset
