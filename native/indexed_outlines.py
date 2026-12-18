"""Keep addressable outlines for OCR review of unlabelled simple fonts.

ISO 32000-2 9.6.5 and 9.10.2 distinguish glyph selection from Unicode.
A Differences name such as /G9A can prove which glyph the page paints,
but not the character it denotes. Internal slots never become page text.
"""
import hashlib
import re
import unicodedata
from pathlib import Path

_BASE = 0xE000


def _labels(font):
    if font.get('/Subtype') != '/Type1':
        return {}
    encoding = font.get('/Encoding')
    if hasattr(encoding, 'get_object'):
        encoding = encoding.get_object()
    if not isinstance(encoding, dict):
        return {}
    diff = encoding.get('/Differences')
    if hasattr(diff, 'get_object'):
        diff = diff.get_object()
    if not isinstance(diff, list) or len(diff) > 512:
        return {}
    slots = {}
    code = None
    for part in diff:
        if isinstance(part, int):
            if not 0 <= part < 256:
                return {}
            code = int(part)
            continue
        if code is None or code > 255 or code in slots:
            return {}
        name = str(part)
        if not re.fullmatch('/G[0-9A-Fa-f]{2}', name) or int(name[2:], 16) != code:
            return {}
        slots[code] = name[1:]
        code += 1
    return slots


def _publish(blob, name, slots):
    from font_match import CACHE
    from font_cache import publish_font
    from browser_fonts import BROWSER_READY_VERSION
    key = hashlib.sha256(blob).hexdigest()[:32]
    publish_font(CACHE, key, blob, {
        'name': name, 'coverage': sorted(slots), 'coverageVersion': 3,
        'browserReadyVersion': BROWSER_READY_VERSION,
    })
    return key


def declared(font, blob, parse_unicode):
    """Resolve a Type 1C Differences table with explicit Unicode labels."""
    from browser_fonts import read_cff
    slots = _labels(font)
    if not slots:
        return None
    cmap, _ = parse_unicode(font)
    if not cmap:
        return None
    _, top = read_cff(blob)
    index = {glyph: gid for gid, glyph in enumerate(top.charset)}
    if hasattr(top, 'ROS') or len(index) != len(top.charset):
        return None
    mapping = {}
    for code, name in slots.items():
        ch = cmap.get(chr(code))
        if not isinstance(ch, str) or len(ch) != 1 or not index.get(name):
            continue
        if mapping.setdefault(ord(ch), index[name]) != index[name]:
            return None
    return mapping or None


def capture(font, blob, ext, name):
    """Prepare a glyph-only face without advertising an editable font."""
    from font_match import prepared_font, populated_coverage
    slots = _labels(font)
    if not slots or not blob or len(blob) > 16*1024*1024 or '/ToUnicode' in font:
        return None
    if ext == 'cff':
        from browser_fonts import read_cff
        _, top = read_cff(blob)
        if hasattr(top, 'ROS'):
            return None
        index = {glyph: gid for gid, glyph in enumerate(top.charset)}
        if len(index) != len(top.charset):
            return None
        codes = {_BASE + code: index[label] for code, label in slots.items() if index.get(label)}
        if not codes:
            return None
        program = prepared_font(blob, codes)
        coverage = codes.keys()
    elif ext in ('pfa', 'pfb'):
        from type1_restore import restore_type1
        file = font['/FontDescriptor']['/FontFile']
        sizes = tuple(int(file.get(k, -1)) for k in ('/Length1','/Length2','/Length3'))
        labels = {chr(c): chr(_BASE + c) for c in slots}
        program, coverage = restore_type1(blob, labels, name, sizes, font.get('/Encoding'))
        program = prepared_font(program)
    else:
        return None
    import fitz
    face = fitz.Font(fontbuffer=program)
    coverage = populated_coverage(program, {c for c in coverage if face.has_glyph(c)})
    if not coverage:
        return None
    return _publish(program, name, coverage), {cp-_BASE for cp in coverage}


def attach(obj, entry, operation, evidence):
    if (not obj.get('flowEditable') or obj.get('fontKey') or entry.get('semanticScopes')
            or entry.get('structureScopes') or 'flowGroup' in entry):
        return
    args, op = operation
    parts = args[0] if op == b'TJ' else [args[-1]]
    raw = b''.join(item.original_bytes if isinstance(item, str) else bytes(item)
                   for item in parts if isinstance(item, (str, bytes)))
    key, codes = evidence
    glyphs = obj.get('glyphs', [])
    if not raw or len(glyphs) < len(raw) or not all(c in codes for c in raw):
        return
    # PDFium inserts spaces inside widely tracked TJ runs. Only remove
    # generated, unpainted separators between slots, never a source byte.
    # Keep the raw signature and every actual glyph's origin unchanged.
    if len(glyphs) > len(raw) and op == b'TJ' and b' ' not in raw:
        glyphs = [g for i, g in enumerate(glyphs) if not (
            0 < i < len(glyphs)-1 and g.get('generatedSpace') and g['text'] == ' '
            and g.get('w') == g.get('h') == 0
            and glyphs[i-1]['text'] != ' ' and glyphs[i+1]['text'] != ' ')]
    # GetText may additionally append one virtual space between objects.
    extracted = ''.join(g['text'] for g in obj['glyphs'])
    expected = raw.decode('latin-1')
    if (len(raw) != len(glyphs) or obj['text'] not in (extracted, extracted + ' ')
            or any(g.get('text') != chr(c) for g,c in zip(glyphs, raw))):
        return
    if glyphs is not obj['glyphs']:
        obj['text'] = expected + obj['text'][len(extracted):]
        obj['glyphs'] = glyphs
    for g, code in zip(glyphs, raw):
        g['reviewKey'] = key
        g['reviewCode'] = code
    obj['fontFallback'] = '原字形没有文字映射，可识别并核对本段'


def label_face(key, pairs):
    """Only use one-to-one transcriptions confirmed in the review dialog."""
    from font_match import load_font, prepared_font, populated_coverage
    from font_cache import read_cache_bytes
    import fitz
    old = load_font(key)
    if (not old or not old['coverage'] or len(old['coverage']) > 256 or
            not all(_BASE <= v < _BASE+256 for v in old['coverage'])):
        raise ValueError('缺少原字形')
    if not isinstance(pairs, list) or not 0 < len(pairs) <= 256:
        raise ValueError('字形数量无效')
    data = read_cache_bytes(Path(old['path']))
    if hashlib.sha256(data).hexdigest()[:32] != key:
        raise ValueError('原字形数据已更改')
    original = fitz.Font(fontbuffer=data)
    mapping, slots = {}, set()
    for pair in pairs:
        if not isinstance(pair, list) or len(pair) != 2:
            raise ValueError('字形对应关系无效')
        code, text = pair
        if (type(code) is not int or _BASE+code not in old['coverage'] or code in slots or
                not isinstance(text, str) or len(text) != 1 or unicodedata.category(text)[0] in 'CMZ'
                or ord(text) in mapping):
            raise ValueError('字形对应关系无效')
        gid = original.has_glyph(_BASE+code)
        if not gid:
            raise ValueError('缺少原字形')
        slots.add(code)
        mapping[ord(text)] = gid
    blob = prepared_font(data, mapping)
    restored = fitz.Font(fontbuffer=blob)
    if (any(restored.has_glyph(cp) != gid for cp, gid in mapping.items()) or
            set(populated_coverage(blob, set(mapping))) != set(mapping)):
        raise ValueError('字形对应关系无效')
    return _publish(blob, old['name'], mapping)


def process(args):
    faces = args.get('faces')
    if not isinstance(faces, list) or not 1 <= len(faces) <= 128:
        raise ValueError('字体数量无效')
    keys = []
    for face in faces:
        if not isinstance(face, dict):
            raise ValueError('字形对应关系无效')
        keys.append(label_face(face.get('key'), face.get('pairs')))
    return {'keys': keys}
