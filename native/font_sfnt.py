"""Bounded sfnt normalization without rewriting glyph outlines or hint programs.

PDF embedded programs need not have the tables required by a browser font.
Keep PDF character/CID/GID maps separate from the Unicode cmap built for editing.
"""
import math
import struct
import hashlib
from collections import OrderedDict

MAGIC = (b'\0\1\0\0', b'OTTO', b'true')
_validated_outlines = OrderedDict()
_MAX_OUTLINES = 64

def checksum(data):
    # Sum byte columns as big-endian words, implicitly padding the last word
    # with zeros. Avoid a Python tuple of millions of integers for CJK fonts.
    return ((sum(data[0::4]) << 24) + (sum(data[1::4]) << 16) +
            (sum(data[2::4]) << 8) + sum(data[3::4])) & 0xffffffff

def tables(blob):
    if len(blob) < 12 or blob[:4] not in MAGIC:
        raise ValueError('字体不是有效的 OpenType/TrueType 数据')
    n = struct.unpack_from('>H', blob, 4)[0]
    if not 1 <= n <= 256 or 12 + 16*n > len(blob):
        raise ValueError('字体表目录不完整')
    out = {}
    for i in range(n):
        tag, _, offset, length = struct.unpack_from('>4sIII', blob, 12+16*i)
        if tag in out or offset < 12+16*n or offset+length > len(blob):
            raise ValueError('字体表范围无效')
        out[tag] = blob[offset:offset+length]
    return out

def build(version, parts):
    parts = dict(parts)
    if b'head' not in parts or len(parts[b'head']) < 54:
        raise ValueError('字体 head 表无效')
    parts[b'head'] = parts[b'head'][:8] + b'\0'*4 + parts[b'head'][12:]
    n = len(parts); power = 1 << (n.bit_length()-1); offset = 12+16*n
    directory = []; chunks = []; head = None; table_sum = 0
    for tag, data in sorted(parts.items()):
        value = checksum(data)
        table_sum += value
        directory.append(struct.pack('>4sIII', tag, value, offset, len(data)))
        if tag == b'head': head = offset
        padded = data + b'\0'*(-len(data) % 4); chunks.append(padded); offset += len(padded)
    header = version + struct.pack('>HHHH', n, power*16, int(math.log2(power)), n*16-power*16) + b''.join(directory)
    # Every table starts on a 32-bit boundary. Reuse the sums computed for
    # the directory instead of scanning and copying the entire font again.
    out = bytearray().join([header, *chunks])
    struct.pack_into('>I', out, head+8, (0xb1b0afba-checksum(header)-table_sum) & 0xffffffff)
    return bytes(out)

def glyph_flags(parts):
    """Repair only reserved flags in bounded simple-glyph flag arrays.

    PDF.js sanitizeGlyph uses the same separation between flags and coordinates.
    Never scan or mask arbitrary outline, instruction or composite bytes.
    """
    if b'glyf' not in parts or b'loca' not in parts:return
    count=struct.unpack_from('>H',parts[b'maxp'],4)[0]
    short=struct.unpack_from('>h',parts[b'head'],50)[0]==0
    size=2 if short else 4
    if len(parts[b'loca'])<(count+1)*size:raise ValueError('字体 loca 表不完整')
    # PDF fonts can share outlines while using different Unicode maps and
    # advances. Only reuse validation of the exact, already-clean glyph bytes.
    # No font data, glyphs or mutable dictionaries are kept in the cache.
    shape=(count,short,hashlib.sha256(parts[b'loca']).digest())
    key=(*shape,hashlib.sha256(parts[b'glyf']).digest())
    if key in _validated_outlines:
        _validated_outlines.move_to_end(key)
        return
    offsets=struct.unpack_from('>'+('H' if short else 'I')*(count+1),parts[b'loca'])
    if short:offsets=[v*2 for v in offsets]
    data=bytearray(parts[b'glyf'])
    for a,b in zip(offsets,offsets[1:]):
        if not 0<=a<=b<=len(data):raise ValueError('字体字形范围无效')
        if a==b:continue
        if b-a<10:raise ValueError('字体字形头不完整')
        contours=struct.unpack_from('>h',data,a)[0]
        if contours<=0:continue
        end=a+10+2*contours
        if end+2>b:raise ValueError('字体轮廓点表不完整')
        points=struct.unpack_from('>H',data,end-2)[0]+1
        instructions=struct.unpack_from('>H',data,end)[0]
        pos=end+2+instructions;seen=0;coordinates=0
        while seen<points:
            if pos>=b:raise ValueError('字体字形标记不完整')
            flag=data[pos]&0x7f;data[pos]=flag;pos+=1;repeat=1
            if flag&8:
                if pos>=b:raise ValueError('字体重复点标记不完整')
                repeat+=data[pos];pos+=1
            seen+=repeat
            if seen>points:raise ValueError('字体重复点数量无效')
            coordinates+=repeat*((1 if flag&2 else 0 if flag&16 else 2)+(1 if flag&4 else 0 if flag&32 else 2))
        if pos+coordinates>b:raise ValueError('字体字形坐标不完整')
    if data!=parts[b'glyf']:
        parts[b'glyf']=bytes(data)
        key=(*shape,hashlib.sha256(data).digest())
    _validated_outlines[key]=None
    if len(_validated_outlines)>_MAX_OUTLINES:
        _validated_outlines.popitem(last=False)

def _repair_bmp_map(data, count):
    """Filter deleted GIDs in a format 4 subtable, without renumbering glyphs."""
    # OpenType 'cmap' format 4. Only rebuild ordered, bounded segments.
    if len(data) < 24:
        return
    _, length, language, twice = struct.unpack_from('>4H', data)
    if length != len(data) or not twice or twice % 2 or 16 + 4 * twice > length:
        return
    segments = twice // 2
    def array_at(pos):
        return struct.unpack_from(f'>{segments}H', data, pos)

    ends = array_at(14)
    starts = array_at(16 + twice)
    deltas = array_at(16 + 2 * twice)
    offsets = array_at(16 + 3 * twice)
    if ends[-1] != 0xffff or starts[-1] != 0xffff:
        return
    previous = -1
    damaged = False
    for i, (lo, hi, delta, offset) in enumerate(zip(starts, ends, deltas, offsets)):
        if not previous < lo <= hi:
            return
        previous = hi
        if not offset:
            # When the sum wraps, the run must include 0xffff, an invalid GID.
            damaged |= ((lo + delta) & 0xffff) + hi - lo >= count
            continue
        pos = 16 + 3 * twice + 2 * i + offset
        size = 2 * (hi - lo + 1)
        if offset % 2 or pos < 16 + 4 * twice or pos + size > length:
            return
        if not damaged:
            damaged = any(gid and ((gid + delta) & 0xffff) >= count
                          for gid, in struct.iter_unpack('>H', data[pos:pos+size]))
    if not damaged:
        return
    from fontTools.ttLib import TTFont
    from fontTools.ttLib.tables._c_m_a_p import CmapSubtable
    font = TTFont()
    order = ['.notdef', *(f'g{i}' for i in range(1, count))]
    font.setGlyphOrder(order)
    sub = CmapSubtable.newSubtable(4)
    sub.decompile(bytes(data), font)
    valid = font.getReverseGlyphMap()
    sub.cmap = {code: name for code, name in sub.cmap.items() if name in valid}
    return sub.compile(font)


def prune_cmap(blob, count):
    """Repair stale indices left by PDF subsetting on the derived face only."""
    if len(blob) < 4:
        return blob
    version, n = struct.unpack_from('>HH', blob)
    if version or n > 64 or len(blob) < 4 + 8 * n:
        return blob
    result = None
    replacements = {}
    for i in range(n):
        field = 8 + i * 8
        pos = struct.unpack_from('>I', blob, field)[0]
        if pos < 4 + 8 * n or pos + 4 > len(blob):
            continue
        if pos not in replacements:
            fmt, length = struct.unpack_from('>HH', blob, pos)
            if fmt not in (0, 4) or pos + length > len(blob):
                continue
            table = memoryview(blob)[pos:pos+length]
            repaired = None
            if fmt == 4:
                repaired = _repair_bmp_map(table, count)
            elif length == 262 and count < 256 and max(table[6:]) >= count:
                repaired = bytes(table[:6]) + bytes(g if g < count else 0 for g in table[6:])
            if repaired:
                if result is None:
                    result = bytearray(blob)
                # Directory entries can share a subtable. Leave bytes for other
                # encodings (including non-BMP and variation selectors) intact.
                replacements[pos] = len(result)
                result.extend(repaired)
            else:
                replacements[pos] = pos
        if replacements[pos] != pos:
            struct.pack_into('>I', result, field, replacements[pos])
    return bytes(result) if result is not None else blob


def normalize(blob):
    parts = tables(blob)
    # Empty optional hint/kerning tables have no content to preserve and are
    # rejected by OTS. Required outlines and metrics are validated below.
    for tag in (b'cvt ',b'fpgm',b'prep',b'kern',b'gasp'):
        if tag in parts and not parts[tag]:del parts[tag]
    required = {b'head', b'hhea', b'maxp', b'hmtx', b'cmap'}
    missing = required - parts.keys()
    if missing:
        raise ValueError('字体缺少必要表：'+', '.join(t.decode('ascii') for t in sorted(missing)))
    if len(parts[b'head'])<54:raise ValueError('字体 head 表无效')
    changed = False
    if not parts.get(b'name'):
        # This metadata is optional in PDF programs. Rebuild it without changing
        # outlines, glyph order, advances or the PDF character mapping.
        from fontTools.ttLib import TTFont,newTable
        font=TTFont();name=newTable('name');name.names=[]
        family='Folio Embedded '+hashlib.sha256(blob).hexdigest()[:12]
        for key,value in {1:family,2:'Regular',3:family,4:family,6:family.replace(' ','')}.items():
            name.setName(value,key,3,1,0x409)
        parts[b'name']=name.compile(font);changed=True
    if not parts.get(b'post'):
        # Format 3 carries metrics, without a glyph-name array. PDF.js also
        # constructs this format for embedded fonts. No glyph indices change.
        italic = bool(struct.unpack_from('>H', parts[b'head'], 44)[0] & 2)
        parts[b'post'] = struct.pack('>IihhIIIII', 0x00030000, -12*65536 if italic else 0, 0, 0, 0, 0, 0, 0, 0)
        changed = True
    if len(parts[b'hhea']) < 36 or len(parts[b'maxp']) < 6:
        raise ValueError('字体度量表不完整')
    count = struct.unpack_from('>H', parts[b'maxp'], 4)[0]
    metrics = struct.unpack_from('>H', parts[b'hhea'], 34)[0]
    if not 1 <= metrics <= count or len(parts[b'hmtx']) < 4*metrics+2*(count-metrics):
        raise ValueError('字体字宽数量不一致')
    parts[b'cmap'] = prune_cmap(parts[b'cmap'], count)
    maximum = max(struct.iter_unpack('>H2x', memoryview(parts[b'hmtx'])[:4*metrics]))[0]
    if not parts.get(b'OS/2'):
        # PDF subsets may omit Windows metadata. Recover conservative metrics
        # from existing head/hhea/hmtx; never change outline or advance tables.
        # OpenType OS/2 v4 layout: Microsoft OpenType specification.
        head=parts[b'head'];units=struct.unpack_from('>H',head,18)[0]
        style=struct.unpack_from('>H',head,44)[0];ascent,descent,gap=struct.unpack_from('>hhh',parts[b'hhea'],4)
        ymin,ymax=struct.unpack_from('>h',head,38)[0],struct.unpack_from('>h',head,42)[0]
        widths=[struct.unpack_from('>H',parts[b'hmtx'],4*i)[0]for i in range(metrics)]
        widths += [widths[-1]]*(count-metrics);nonzero=[w for w in widths if w]
        average=min(32767,round(sum(nonzero)/len(nonzero))) if nonzero else 0
        os2=bytearray(96)
        struct.pack_into('>HhHHH',os2,0,4,average,700 if style&1 else 400,5,0)
        values=[.65,.6,0,.14,.65,.6,0,.48,.05,.25,0]
        struct.pack_into('>11h',os2,10,*(max(-32768,min(32767,round(v*units)))for v in values))
        os2[58:62]=b'FOLI'
        selection=(32 if style&1 else 0)|(1 if style&2 else 0)
        struct.pack_into('>HHHhhhHH',os2,62,selection or 64,0,65535,ascent,descent,gap,min(65535,max(0,ascent,ymax)),min(65535,max(0,-descent,-ymin)))
        struct.pack_into('>hhHHH',os2,86,0,max(0,ascent),0,0,1)
        parts[b'OS/2']=bytes(os2);changed=True
    if struct.unpack_from('>H', parts[b'hhea'], 10)[0] < maximum:
        header = bytearray(parts[b'hhea']); struct.pack_into('>H', header, 10, maximum)
        parts[b'hhea'] = bytes(header); changed = True
    glyph_flags(parts)
    # Rebuild directory search parameters and checksums even if no table was
    # missing: PDF subsets can have invalid rangeShift with otherwise valid data.
    return build(b'\0\1\0\0' if blob[:4] == b'true' else blob[:4], parts)
