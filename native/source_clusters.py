"""Reflow imported, visibly painted hyphens and legacy ligature mappings.

A PDF code can designate a single outline and several Unicode scalars. Never
project user-entered controls or infer a character from the font name. Only
unchanged source tokens with matching original glyphs and font are eligible.
"""
import base64
import re
import unicodedata

from ligatures import LIGATURES, cluster, variation_selector


def project_show(op, args, encoding, decoded, logical):
    """Keep a replacement with extra scalars on its single source glyph.

    A line-wide ActualText around a multi-scalar substitution can duplicate
    neighbouring letters in readers. Keep all kerning adjustments in order
    and preserve the exact strings on either side of each affected code.
    Only handle generated Identity-H streams with verified two-byte codes.
    """
    from pypdf.generic import (NameObject, TextStringObject, ByteStringObject,
                               DictionaryObject, ArrayObject)
    codec, cmap = encoding
    if codec != 'utf-16-be' or op not in (b'Tj', b'TJ'):
        return None
    items = args[0] if op == b'TJ' else args
    result, pending = [], []
    cursor = 0
    def flush():
        if pending:
            result.append(([ArrayObject(pending)], b'TJ'))
            pending.clear()
    for item in items:
        if not isinstance(item, (str, bytes)):
            pending.append(item)
            continue
        data = item.original_bytes if isinstance(item, TextStringObject) else bytes(item)
        if len(data) % 2:
            return None
        start = 0
        for i in range(0, len(data), 2):
            code = chr(int.from_bytes(data[i:i+2], 'big'))
            chars = cmap.get(code)
            if not chars or not decoded.startswith(chars, cursor):
                return None
            wanted = ''.join(logical[cursor:cursor+len(chars)])
            cursor += len(chars)
            if wanted == chars:
                continue
            if i > start:
                pending.append(ByteStringObject(data[start:i]))
            flush()
            props = DictionaryObject({NameObject('/ActualText'): TextStringObject(wanted)})
            result.append(([NameObject('/Span'), props], b'BDC'))
            result.append(([ByteStringObject(data[i:i+2])], b'Tj'))
            result.append(([], b'EMC'))
            start = i+2
        if start < len(data):
            pending.append(ByteStringObject(data[start:]))
    flush()
    return result if cursor == len(decoded) else None


def source_projection(m):
    old = m.get('originalLayout')
    text = m['text']
    if not old or not re.search('[\x80-\x9f\xad\ufe00-\ufe0f\U000e0100-\U000e01ef]', text):
        return None
    from original_layout import _edit_mapping
    from font_match import load_font
    import fitz
    source = old.get('text', '')
    glyphs = old.get('glyphs', [])
    if len(glyphs) != len(source) or any(g.get('text') != c for g, c in zip(glyphs, source)):
        return None
    mapping = _edit_mapping(source, text)[0]
    inherited = [{**g, **g.get('style', {})} for g in glyphs]
    runs = sorted(m.get('runs', []), key=lambda r: r['start'])
    ri = pos = 0
    offsets = [0]
    inverse = [0]
    tokens = []
    fonts = {}
    shared_dash = {}
    changed = False
    i = 0
    while i < len(text):
        c = text[i]
        j = mapping[i]
        count, scalar = 1, c
        while ri < len(runs) and runs[ri]['end'] <= pos:
            ri += 1
        run = runs[ri] if ri < len(runs) and runs[ri]['start'] <= pos else m
        script = 'latinFontKey' if ord(c)<0x300 else 'cjkFontKey'
        key = run.get(script, m.get(script)) or run.get('fontKey') or m.get('fontKey')
        if (j is not None and key and inherited[j].get('fontKey') == key and
                not inherited[j].get('synthetic') and (c in ('\xad', 'f', 's') or
                (i+1<len(text) and variation_selector(text[i+1])))):
            if key not in fonts:
                fonts[key] = load_font(key)
            font = fonts[key]
            if font and c == '\xad' and glyphs[j].get('w', 0) > 0 and glyphs[j].get('h', 0) > 0:
                # Story hides a discretionary hyphen. Use a visible hyphen
                # only if this precise face maps both codes to the same GID.
                if key not in shared_dash:
                    face = fitz.Font(fontfile=font['path'])
                    shared_dash[key] = face.has_glyph(45) == face.has_glyph(173) != 0
                if shared_dash[key]:
                    scalar = '-'
            elif font and c != '\xad':
                paint, logical, size = cluster(inherited, j, font['coverage'])
                units = len(logical.encode('utf-16-le'))//2
                if (size > 1 and (128 <= ord(logical[-1]) < 160 or variation_selector(logical[-1])) and
                        text[i:i+size] == logical and mapping[i:i+size] == list(range(j, j+size)) and
                        run.get('end', 2**31) >= pos+units and
                        (run is not m or ri == len(runs) or runs[ri]['start'] >= pos+units) and
                        not (run.get('cjkFontKey') or m.get('cjkFontKey'))):
                    count, scalar = size, paint
        logical = text[i:i+count]
        changed |= logical != scalar
        tokens.append((scalar, logical))
        size = 2 if ord(scalar) > 0xffff else 1
        units = len(logical.encode('utf-16-le'))//2 if count > 1 else size
        offsets.extend([offsets[-1]] * (units-size))
        for k in range(size):
            offsets.append(offsets[-1]+1)
            inverse.append(pos + (units if k==size-1 else k+1))
        pos += units
        i += count
    if not changed:
        return None
    physical = {**m, 'text': ''.join(c for c, _ in tokens),
                'originalLayout': None, 'fastLayout': None,
                'softBreaks': [offsets[n] for n in m.get('softBreaks', [])],
                'runs': [{**r, 'start': offsets[r['start']], 'end': offsets[r['end']]} for r in runs]}
    return physical, tokens, inverse


def restore_projection(result, tokens, inverse):
    """Restore UTF-16 offsets and exact source semantics on the generated PDF."""
    if isinstance(result.get('anchors'), dict):
        result['anchors'] = {str(inverse[int(k)]): v for k, v in result['anchors'].items()}
    for key in ('glyphs', 'fallbackDetails'):
        for item in result.get(key, []):
            for field in ('start', 'end', 'offset'):
                if field in item:
                    item[field] = inverse[item[field]]
    if not result.get('mappingComplete') or result.get('overflow'):
        return result
    from text_semantics import mark_shows
    # Generated ToUnicode expands the Latin presentation forms. Represent
    # any trailing C1 code on the same show, without adding fallback ink.
    expected = []
    actual = []
    for c, logical in tokens:
        rendered = unicodedata.normalize('NFKC', c) if c in LIGATURES.values() else c
        if len(rendered) > 1 and logical.startswith(rendered):
            actual.extend([*rendered[:-1], logical[len(rendered)-1:]])
        elif len(rendered) == 1:
            actual.append(logical)
        else:
            actual.extend(rendered)
        expected.append(rendered)
    blob = base64.b64decode(result['fragment'])
    repaired = mark_shows(blob, ''.join(expected), actual)
    if repaired is None:
        result.update(mappingComplete=False, mappingReason='原字体的连字或连字符无法可靠对应，草稿已保留')
    else:
        result['fragment'] = base64.b64encode(repaired).decode()
    return result
