"""Preserve TrueType advances through PDF subsetting and subsequent editing."""
import math
import hashlib
import struct
import unicodedata
from collections import OrderedDict

from font_sfnt import tables, build, MAGIC


def metric_table(parts):
    count = struct.unpack_from('>H', parts[b'maxp'], 4)[0]
    number = struct.unpack_from('>H', parts[b'hhea'], 34)[0]
    raw = parts[b'hmtx']
    if not 1 <= number <= count or len(raw) < number * 4 + (count - number) * 2:
        raise ValueError('字体字宽数量不一致')
    return raw, number, count


def sparse_identity_map(blob, cmap, shared):
    """Restrict Folio Identity TrueType maps to surviving subset glyphs.

    Our writer keeps the original GIDs, including empty slots and a shared
    ToUnicode map. Do not restore widths or create alternate typefaces for
    slots without outlines. Preserve the same mark, separator and control
    exceptions as populated_coverage, even for zero-advance glyphs.
    """
    if len(cmap) < 512 or blob[:4] not in (b'\0\1\0\0', b'true'):
        return cmap
    parts = tables(blob)
    if b'loca' not in parts or b'glyf' not in parts or b'CFF ' in parts or b'CFF2' in parts:
        return cmap
    count = struct.unpack_from('>H', parts[b'maxp'], 4)[0]
    fmt = struct.unpack_from('>h', parts[b'head'], 50)[0]
    if fmt not in (0, 1) or len(parts[b'loca']) < (count+1)*(4 if fmt else 2):
        return cmap
    # The normalizer still validates the entire loca table and every glyph.
    # No need to rescale short offsets for an equality comparison.
    offsets = struct.unpack_from('>%d%s' % (count+1, 'I' if fmt else 'H'), parts[b'loca'])
    live = [gid for gid, (a, b) in enumerate(zip(offsets, offsets[1:])) if a != b]
    if len(live) * 2 >= len(cmap):
        return cmap
    cached = shared.get(id(cmap))
    if cached is None or cached[0] is not cmap:
        special = {code: text for code, text in cmap.items()
                   if isinstance(text, str) and len(text) == 1
                   and unicodedata.category(text)[0] in ('M', 'Z', 'C')}
        if len(shared) < 64:
            shared[id(cmap)] = cmap, special
    else:
        special = cached[1]
    filtered = special.copy()
    for gid in live:
        code = chr(gid)
        if code in cmap:
            filtered[code] = cmap[code]
    return filtered


def identity_coverage(blob, mapping, face):
    """Read the normalized generated cmap by GID without synthesizing names."""
    parts = tables(blob)
    widths, number, count = metric_table(parts)
    glyf = parts[b'glyf']
    short = struct.unpack_from('>h', parts[b'head'], 50)[0] == 0
    offsets = struct.unpack_from('>%d%s' % (count+1, 'H' if short else 'I'), parts[b'loca'])
    scale = 2 if short else 1
    result = set()
    for cp, gid in mapping.items():
        if not 0 < gid < count or face.has_glyph(cp) != gid:
            continue
        if unicodedata.category(chr(cp))[0] in ('M', 'Z', 'C'):
            result.add(cp)
            continue
        a, b = offsets[gid] * scale, offsets[gid+1] * scale
        if not 0 <= a <= b <= len(glyf):
            raise ValueError('字体字形范围无效')
        advance = struct.unpack_from('>H', widths, 4 * min(gid, number-1))[0]
        if advance and b-a >= 10 and struct.unpack_from('>h', glyf, a)[0] != 0:
            result.add(cp)
    return result


def metrics(parts):
    raw, number, count = metric_table(parts)
    full = [struct.unpack_from('>Hh', raw, i * 4) for i in range(number)]
    full.extend((full[-1][0], struct.unpack_from('>h', raw, number * 4 + i * 2)[0])
                for i in range(count - number))
    return full


def write_metrics(blob, parts, full):
    parts[b'hmtx'] = b''.join(struct.pack('>Hh', *pair) for pair in full)
    parts[b'hhea'] = parts[b'hhea'][:34] + struct.pack('>H', len(full)) + parts[b'hhea'][36:]
    return build(blob[:4], parts)


def expanded_metrics(blob):
    """Equivalent full hmtx avoids MuPDF clearing shared trailing advances.

    Its native subsetter empties unused glyph metrics. With compressed hmtx it
    can clear the last explicit advance even when later retained glyphs share
    it. Expand the representation before subsetting; every original advance,
    side bearing, glyph index, outline and hint remains unchanged.
    """
    if blob[:4] not in MAGIC:
        return blob
    parts = tables(blob)
    if b'glyf' not in parts:
        return blob
    raw, number, count = metric_table(parts)
    if number == count:
        return blob
    # Interleave the shared advance and the exact signed-bearing bytes.
    # Avoid two Python object allocations per glyph in large CJK fonts.
    offset = 4 * number
    tail = bytearray(raw[offset-4:offset] * (count-number))
    end = offset + 2 * (count-number)
    tail[2::4] = raw[offset:end:2]
    tail[3::4] = raw[offset+1:end:2]
    parts[b'hmtx'] = raw[:offset] + tail
    parts[b'hhea'] = parts[b'hhea'][:34] + struct.pack('>H', count) + parts[b'hhea'][36:]
    return build(blob[:4], parts)


_expanded = OrderedDict()
_EXPANDED_LIMIT = 24*1024*1024


def _cached_expansion(blob):
    # Several edits in the same paragraph repeatedly subset the same full
    # face. Cache the lossless metric expansion only. A glyph subset itself
    # depends on the text of the edit and must always be regenerated.
    if not (128*1024 <= len(blob) <= _EXPANDED_LIMIT):
        return expanded_metrics(blob)
    key = hashlib.sha256(blob).digest()
    if key in _expanded:
        _expanded.move_to_end(key)
        return _expanded[key] or blob
    fixed = expanded_metrics(blob)
    if len(fixed) <= _EXPANDED_LIMIT:
        _expanded[key] = fixed if fixed is not blob else b''
        while len(_expanded)>16 or sum(map(len,_expanded.values()))>_EXPANDED_LIMIT:
            _expanded.popitem(last=False)
    return fixed


def subset_fonts(doc, written=None):
    """Use the fast native subsetter after making its metric input lossless."""
    seen = set()
    cff = set()
    descriptors = {}
    for xref in range(1, doc.xref_length()):
        kind, value = doc.xref_get_key(xref, 'FontFile2')
        if kind != 'xref':
            kind, value = doc.xref_get_key(xref, 'FontFile3')
            if kind == 'xref':
                stream = int(value.split()[0])
                cff.add(stream)
                descriptors[xref] = (stream, value)
            continue
        ref = int(value.split()[0])
        if ref in seen:
            continue
        seen.add(ref)
        blob = doc.xref_stream(ref)
        fixed = _cached_expansion(blob)
        if fixed != blob:
            # This full font is immediately subsetted. Deflating its megabytes
            # first adds avoidable latency; the final PDF writer compresses the
            # much smaller subset normally.
            doc.update_stream(ref, fixed, compress=False)
            doc.xref_set_key(ref, 'Length1', str(len(fixed)))
    if not cff:
        doc.subset_fonts()
        return
    from cff_subset import protected_programs
    programs = dict(protected_programs(doc,cff,written))
    if seen or cff-programs.keys():
        doc.subset_fonts()
    for stream,subset in programs.items():
        doc.update_stream(stream,subset)
        doc.xref_set_key(stream,'Length1',str(len(subset)))
    # The native subsetter can coalesce same-name programs even when the
    # original CID sets differ. Restoring the CharStrings alone leaves a
    # descriptor pointing at its neighbour's program, painting blank ink.
    for descriptor,(stream,ref) in descriptors.items():
        if stream in programs and doc.xref_get_key(descriptor,'FontFile3') != ('xref',ref):
            doc.xref_set_key(descriptor,'FontFile3',ref)


def cid_widths(cid):
    """Decode bounded PDF horizontal CID widths, including both /W forms."""
    default = float(cid.get('/DW', 1000))
    if not math.isfinite(default):
        raise ValueError('PDF 默认字宽无效')
    raw = cid.get('/W', [])
    raw = raw.get_object() if hasattr(raw, 'get_object') else raw
    if not isinstance(raw, (list, tuple)) or len(raw) > 3 * 65536:
        raise ValueError('PDF CID 字宽表过大或无效')
    def integer(value):
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError('PDF CID 必须是整数')
        return value
    widths = {}
    i = 0; budget = 0
    while i < len(raw):
        first = integer(raw[i]); value = raw[i + 1]; i += 2
        value = value.get_object() if hasattr(value, 'get_object') else value
        if isinstance(value, (list, tuple)):
            values = value
        else:
            last = integer(value)
            if not 0 <= first <= last <= 65535:
                raise ValueError('PDF CID 字宽范围无效')
            values = [raw[i]] * (last - first + 1); i += 1
        if not 0 <= first <= first + len(values) - 1 <= 65535:
            raise ValueError('PDF CID 字宽范围无效')
        budget += len(values)
        if budget > 65536:
            raise ValueError('PDF CID 字宽表重复范围过多')
        for offset, width in enumerate(values):
            width = float(width); code = first + offset
            if not math.isfinite(width) or code in widths and widths[code] != width:
                raise ValueError('PDF CID 字宽不一致')
            widths[code] = width
    return default, widths


def restore_cid_advances(blob, cid, mapping, gid_map=None):
    """Recover only unusable zero widths from authoritative PDF CID metrics.

    This repairs PDFs already emitted by the affected subsetter. No width is
    inferred from a name, bounding box or another installed font. Positive
    embedded advances and zero-width combining/control/space glyphs are kept.
    Conflicting CID widths for one GID cannot be represented by one hmtx entry
    and remain unavailable to editing instead of being guessed.
    """
    if blob[:4] not in MAGIC:
        return blob
    parts = tables(blob)
    if b'glyf' not in parts:
        return blob
    raw, number, count = metric_table(parts)
    wanted = {gid for cp, gid in mapping.items() if 0 < gid < count
              and not struct.unpack_from('>H', raw, 4 * min(gid, number-1))[0]
              and unicodedata.category(chr(cp))[0] not in ('M', 'Z', 'C')}
    if not wanted:
        return blob
    full = metrics(parts)
    default, widths = cid_widths(cid)
    candidates = {gid: set() for gid in wanted}
    if gid_map is None:
        for gid in wanted:
            candidates[gid].add(widths.get(gid, default))
    else:
        if len(gid_map) % 2 or len(gid_map) > 131072:
            raise ValueError('PDF CID 字形映射无效')
        for code in range(len(gid_map) // 2):
            gid = int.from_bytes(gid_map[2 * code:2 * code + 2], 'big')
            if gid in candidates:
                candidates[gid].add(widths.get(code, default))
    units = struct.unpack_from('>H', parts[b'head'], 18)[0]
    changed = False
    for gid, values in candidates.items():
        if len(values) != 1:
            continue
        advance = values.pop() * units / 1000
        # A PDF float must represent an integral TrueType design unit. Avoid
        # silently rounding unrelated/ambiguous PDF-only spacing into a font.
        if not 0 < advance <= 65535 or abs(advance - round(advance)) > .001:
            continue
        full[gid] = (round(advance), full[gid][1]); changed = True
    return write_metrics(blob, parts, full) if changed else blob
