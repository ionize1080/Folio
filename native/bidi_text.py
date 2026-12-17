"""Unicode bidirectional runs for editing and searchable text.

Keep the user's logical string. Only the visual positions are permuted. On
Windows use the system ICU implementation of UAX #9 (ubidi.h), without a
wheel or additional runtime DLL. Offsets in the editor and ICU are UTF-16.
"""
import ctypes as C
from functools import lru_cache
import os
import re
import unicodedata

# Fast negative test on long Latin and CJK documents. This is not used to
# assign direction to numbers, combining marks, or neutral punctuation.
SCRIPT = re.compile(r'[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\U0001ee00-\U0001eeff]')
ARABIC = re.compile(r'[\u0600-\u06ff\u0750-\u077f\u0870-\u08ff]')


@lru_cache(maxsize=1)
def _icu():
    if os.name != 'nt':
        return None
    # LOAD_LIBRARY_SEARCH_SYSTEM32. Never resolve a DLL from the working
    # directory of an opened document.
    for name in ('icu.dll', 'icuuc.dll'):
        try:
            lib = C.CDLL(name, winmode=0x800)
            for symbol, result, args in (
                ('ubidi_open', C.c_void_p, []),
                ('ubidi_close', None, [C.c_void_p]),
                ('ubidi_setPara', None, [C.c_void_p, C.c_void_p, C.c_int32, C.c_uint8,
                                        C.c_void_p, C.POINTER(C.c_int32)]),
                ('ubidi_getLevels', C.POINTER(C.c_uint8), [C.c_void_p, C.POINTER(C.c_int32)]),
            ):
                proc = getattr(lib, symbol)
                proc.argtypes, proc.restype = args, result
            return lib
        except (OSError, AttributeError):
            continue
    return None


def levels(text, base=None):
    """Resolved embedding level at each UTF-16 unit. None chooses first strong."""
    raw = text.encode('utf-16-le')
    length = len(raw) // 2
    if length == 0:
        return b''
    icu = _icu()
    if icu:
        state = icu.ubidi_open()
        if state:
            try:
                status = C.c_int32()
                buffer = C.create_string_buffer(raw)
                icu.ubidi_setPara(state, buffer, length, 0xfe if base is None else int(base),
                                  None, C.byref(status))
                if status.value <= 0:
                    result = icu.ubidi_getLevels(state, C.byref(status))
                    if result and status.value <= 0:
                        return C.string_at(result, length)
            finally:
                icu.ubidi_close(state)
    # Portable fallback for single-script lines on systems without ICU.
    # Do not mirror digits or Latin words in a right-to-left paragraph.
    classes = [unicodedata.bidirectional(c) for c in text]
    if base is None:
        base = next((int(t != 'L') for t in classes if t in ('L', 'R', 'AL')), 0)
    out = bytearray()
    for c, t in zip(text, classes):
        if t in ('R', 'AL'):
            level = 1
        elif t in ('L', 'EN', 'AN'):
            level = 2 if base else 0
        elif t == 'NSM' and out:
            level = out[-1]
        else:
            level = int(base)
        out.extend([level] * (2 if ord(c) > 65535 else 1))
    return bytes(out)


def runs(text, base=None):
    """Logical run boundaries, level and left-to-right visual run index."""
    resolved = levels(text, base)
    parts = []
    offset = 0
    for pos, char in enumerate(text):
        level = resolved[offset]
        if not parts or level != parts[-1][2]:
            parts.append([pos, pos + 1, level])
        else:
            parts[-1][1] += 1
        offset += 2 if ord(char) > 65535 else 1
    # UAX #9 L2. Reverse each contiguous sequence down to the lowest odd
    # level. Boundaries are scalar boundaries, never split a surrogate pair.
    order = list(range(len(parts)))
    for level in range(max(resolved, default=0), 0, -1):
        start = 0
        while start < len(order):
            if parts[order[start]][2] < level:
                start += 1
                continue
            end = start + 1
            while end < len(order) and parts[order[end]][2] >= level:
                end += 1
            order[start:end] = reversed(order[start:end])
            start = end
    for visual, logical in enumerate(order):
        parts[logical].append(visual)
    return parts


@lru_cache(maxsize=96)
def arabic_forms(path):
    """A CID subset can have all Arabic letters but none of their joining rules."""
    from fontTools.ttLib import TTFont, TTLibError
    try:
        with TTFont(path, lazy=True) as font:
            if 'GSUB' not in font:
                return False
            records = font['GSUB'].table.FeatureList.FeatureRecord
            return {'init', 'medi', 'fina'} <= {f.FeatureTag for f in records}
    except (OSError, TTLibError, ValueError, KeyError, AttributeError):
        return False


def annotate(glyphs, text, rtl):
    """Set insertion direction per glyph, including LTR numbers in RTL lines."""
    resolved = levels(text, rtl)
    for g in glyphs:
        if g['start'] < len(resolved):
            g['rtl'] = bool(resolved[g['start']] % 2)


def logical_map(blob, text, rtl):
    """Restore logical Unicode values in a newly shaped Story PDF only.

    A font may map the contextual and isolated shapes of an Arabic letter to
    different presentation code points. Resolve each painted CID against the
    input in order. A ligature can correspond to multiple UTF-16 units. Only
    change the map when *all* occurrences of a code agree. The font program,
    text operators, advances and original PDF remain untouched.
    """
    import io
    import fitz
    from pypdf import PdfReader
    from pypdf.generic import ContentStream
    from pypdf._cmap import get_encoding
    from fontTools.unicodedata.Mirrored import MIRRORED
    from cid_variants import identity_codes
    from content import TEXT
    from shaped_cmaps import _bfchar
    reader = PdfReader(io.BytesIO(blob))
    page = reader.pages[0]
    fonts = page['/Resources'].get('/Font')
    if not fonts:
        return blob
    fonts = fonts.get_object()
    stream = ContentStream(page.get('/Contents'), reader)
    by_font, maps, changes = {}, {}, set()
    resolved = levels(text, rtl)
    offsets = [0]
    for ch in text:
        offsets.append(offsets[-1] + (2 if ord(ch) > 65535 else 1))
    cursor, current, stack = 0, None, []
    for args, op in stream.operations:
        if op == b'q':
            stack.append(current)
        elif op == b'Q':
            current = stack.pop() if stack else None
        elif op == b'Tf':
            current = args[0]
        elif op in TEXT:
            if current not in by_font:
                font = fonts[current]
                if (font.get('/Subtype') != '/Type0' or font.get('/Encoding') != '/Identity-H'
                        or '/ToUnicode' not in font):
                    return blob
                by_font[current] = font.raw_get('/ToUnicode').idnum, get_encoding(font)[1]
            ref, decoded = by_font[current]
            pairs = maps.setdefault(ref, {})
            for gid in identity_codes((args, op)):
                value = decoded.get(chr(gid))
                if not value or not gid or value == '\ufffd':
                    return blob
                target = value
                if not value.isspace():
                    while cursor < len(text) and text[cursor].isspace():
                        cursor += 1
                    if cursor == len(text):
                        return blob
                    ch = text[cursor]
                    if not text.startswith(value, cursor):
                        expanded = unicodedata.normalize('NFKC', value)
                        if expanded and text.startswith(expanded, cursor):
                            target = expanded
                        elif (resolved[offsets[cursor]] % 2 and
                              MIRRORED.get(ord(ch)) == ord(value[0]) and len(value) == 1):
                            target = ch
                        elif value in ('-', '\xad') and ch in ('-', '\xad'):
                            target = ch
                        else:
                            return blob
                        changes.add(ref)
                    cursor += len(target)
                if pairs.setdefault(gid, target) != target:
                    return blob
    if text[cursor:].strip() or not changes:
        return blob
    with fitz.open(stream=blob, filetype='pdf') as doc:
        for ref in changes:
            data = doc.xref_stream(ref)
            header, body, trailer = data.partition(b'endcodespacerange')
            if not body or trailer.count(b'endcmap') != 1:
                return blob
            ending = trailer[trailer.index(b'endcmap'):]
            doc.update_stream(ref, header + body + b'\n' + _bfchar(maps[ref]) + ending)
        return doc.tobytes()


def restore_run(entry, obj, decoded):
    """Restore one logical RTL show if decoding and glyph geometry agree.

    Some PDF readers reverse the characters of each word even when a TJ
    already runs from right to left. The element signature stays unchanged.
    Never infer ownership from extracted strings alone.
    """
    if not isinstance(decoded, str) or not decoded.strip() or entry.get('actualText') not in (None, decoded):
        return
    text = obj.get('text') or ''
    glyphs = obj.get('glyphs')
    m = obj.get('matrix')
    if not glyphs or not m:
        return
    if entry.get('flowGroup') is not None and (entry.get('flowFrame') or {}).get('transform'):
        # A placed paragraph still runs along the actual text matrix. Use
        # that measured axis for both order and the single-baseline check.
        from math import hypot
        norm = hypot(m[0], m[1])
        if norm < .0001:
            return
        dx, dy = m[0]/norm, -m[1]/norm
    else:
        if m[0] <= 0 or abs(m[1]) > .001 or abs(m[2]) > .001:
            return
        dx, dy = 1, 0
    x, y = glyphs[0]['originX'], glyphs[0]['baseline']
    if any(abs(dx*(g['baseline']-y)-dy*(g['originX']-x))>.1 for g in glyphs):
        return
    # Story separates opposite-direction runs into independent text shows.
    # Do not reorder numbers or a mixed imported string as a single run.
    if any(unicodedata.bidirectional(c) in ('L', 'EN', 'AN', 'RLO', 'LRO', 'LRE', 'RLE')
           for c in decoded):
        return
    expected = ''.join(unicodedata.normalize('NFKC', c)
                       if '\ufb1d' <= c <= '\ufdff' or '\ufe70' <= c <= '\ufefc' else c
                       for c in decoded)
    from fontTools.unicodedata.Mirrored import MIRRORED
    from content import _MIRRORED_PUNCTUATION
    def equivalent(g, c):
        return (g['text'] == c or g['text'] == c.translate(_MIRRORED_PUNCTUATION)
                or len(g['text']) == 1 and MIRRORED.get(ord(c)) == ord(g['text']))
    ordered = sorted(reversed(glyphs), key=lambda g: -(dx*g['originX']+dy*g['baseline']))
    if entry.get('flowDirection') == 'rtl' and entry.get('flowScope'):
        # Consecutive PDF spaces can share an origin or collapse during
        # extraction. The enclosing paragraph keeps the exact whitespace.
        # Match every other character and let the editor restore the spaces.
        visible = [g for g in ordered if not g['text'].isspace()]
        value = ''.join(expected.split())
        if (value and len(visible) == len(value) and
                all(equivalent(g, c) for g,c in zip(visible, value))
                and (len(ordered) != len(expected) or
                     any(g['text'].isspace() != c.isspace() for g,c in zip(ordered,expected)))):
            obj['glyphs'] = [{**g, 'text': c} for g,c in zip(visible, value)]
            obj['text'] = expected
            return
    if len(ordered) > len(expected):
        first, end = 0, len(ordered)
        while first < end-len(expected) and ordered[first]['text'] == ' ':
            first += 1
        while end-first > len(expected) and ordered[end-1]['text'] == ' ':
            end -= 1
        ordered = ordered[first:end]
    if len(ordered) != len(expected):
        return
    if not all(equivalent(g, c) for g, c in zip(ordered, expected)):
        # Imported publishers' files often put the codes in physical
        # left-to-right order. In a word split into separate text objects
        # PDFium can reverse only some of those fragments. Check the entire
        # physical order before reversing *clusters*, never their contents.
        if entry.get('flowGroup') is not None or entry.get('actualText') is not None:
            return
        from itertools import groupby
        clusters = [list(group) for _, group in groupby(ordered, key=lambda g: g['originX'])]
        physical = [g for group in reversed(clusters) for g in group]
        if not all(equivalent(g, c) for g, c in zip(physical, expected)):
            return
        # Preserve the logical order of the characters sharing a ligature.
        chars = iter(expected)
        parts = [''.join(next(chars) for _ in group) for group in reversed(clusters)]
        logical = ''.join(reversed(parts))
        # Some producers already store mirrored bracket code points in the
        # physical string. Prefer a balanced pair if only one order is valid.
        def balanced(value):
            stack = []
            for c in value:
                if c in '([{':
                    stack.append(c.translate(MIRRORED))
                elif c in ')]}' and (not stack or stack.pop() != c):
                    return False
            return not stack
        expected = logical.translate(MIRRORED)
        if not balanced(expected) and balanced(logical):
            expected = logical
    if text != expected or glyphs != ordered:
        obj['glyphs'] = [{**g, 'text': c} for g, c in zip(ordered, expected)]
        obj['text'] = expected


def frame_hint(blob, model):
    """Save the frame used by the layout engine, with a physical witness.

    An ink box ends before a glyph's side bearing. Treating that edge as the
    right edge of a paragraph after every edit causes cumulative drift. A
    measured origin lets the reader disregard stale hints after a transform.
    """
    import fitz
    frame = model.get('frame')
    if not frame or model.get('cell') or model.get('frames') or model.get('columns', 1) != 1:
        return None
    with fitz.open(stream=blob, filetype='pdf') as doc:
        first = next((origin for span in doc[0].get_texttrace()
                      for cp, gid, origin, _ in span['chars'] if gid > 0 and not chr(cp).isspace()), None)
    if not first:
        return None
    return [model['pageWidth'], model['pageHeight'],
            frame['x'], frame['y'], frame['width'], frame['height'],
            model['lineHeight'], model.get('firstIndent', 0), *first]


def read_hint(properties):
    """Only pass bounded numeric values from a PDF to the text editor."""
    import math
    from pypdf.generic import ArrayObject, FloatObject, NumberObject
    values = properties.get('/FolioFrame')
    align = properties.get('/FolioAlign')
    if (not isinstance(values, ArrayObject) or len(values) != 10
            or not all(isinstance(v, (FloatObject, NumberObject)) and math.isfinite(v)
                       and -28800 <= v <= 28800 for v in values)
            or align not in ('/left', '/right', '/center', '/justify')):
        return None
    hint = {'values': list(map(float, values)), 'align': str(align)[1:]}
    if '/FolioTransform' in properties:
        from frame_transform import read_parameters
        transform = read_parameters(properties['/FolioTransform'])
        if not transform:
            return None
        hint['transform'] = transform
        wrap = properties.get('/FolioWrap')
        if (isinstance(wrap, ArrayObject) and len(wrap)==2 and
                isinstance(wrap[0],NumberObject) and isinstance(wrap[1],(FloatObject,NumberObject))):
            from frame_transform import valid_wrap
            if 1 <= wrap[0] <= 200000 and 0 < wrap[1] <= 14400:
                values = [int(wrap[0]),float(wrap[1])]
                if valid_wrap(values):
                    hint['wrap'] = values
    return hint


def verified_mark(obj, actual, decoded):
    """Verify a reversed ActualText sequence for one accented RTL cluster.

    PDFium can reverse the entire sequence or move a group of accents
    together before the letter. For a lam-alef ligature, the decoded base
    must keep the same two letters in order. Every box must share an origin.
    """
    if (not isinstance(actual, str) or not 2 <= len(actual) <= 6
            or not isinstance(decoded, str) or not actual.startswith(decoded)
            or not ((len(decoded) == 1 and unicodedata.bidirectional(decoded) in ('R', 'AL'))
                    or re.fullmatch('\u0644[\u0622\u0623\u0625\u0627]', decoded))):
        return False
    accents = actual[len(decoded):]
    visible = (obj.get('text') or '').strip()
    if (not accents or not all(unicodedata.bidirectional(c) == 'NSM' for c in accents)
            or (visible != accents + decoded and (len(decoded) != 1 or visible[::-1] != actual))):
        return False
    gs = obj.get('glyphs') or []
    if ''.join(g['text'] for g in gs).strip() != visible or any(
                     abs(g['baseline'] - gs[0]['baseline']) > .05 or
                     abs(g['originX'] - gs[0]['originX']) > .05 for g in gs):
        return False
    obj['text'] = actual
    obj.pop('glyphs', None)
    return True


def attach_marks(objects, *, mapped=None, decoded_runs=None, verified=None):
    """Prevent duplicate accents across adjacent shows in tagged originals.

    Some publishers emit an accent as its own raised glyph and repeat it in
    the Unicode mapping of the underlying letter. Keep both source indices,
    one copy of the combining sequence and the original optical positions.
    """
    for i, mark in enumerate(objects):
        if i+1 >= len(objects) or not mark.get('flowEditable') or not mark.get('glyphs'):
            continue
        value = (mark.get('text') or '').strip()
        if not (0 < len(value) <= 5 and SCRIPT.search(value) and
                all(unicodedata.bidirectional(c) == 'NSM' for c in value)):
            continue
        base = objects[i+1]
        if (not base.get('flowEditable') or mark.get('textGroup') is None
                or mark.get('flowGroup') is not None or base.get('flowGroup') is not None
                or mark.get('tagEditProtection') or base.get('tagEditProtection')
                or any(mark.get(k) != base.get(k) for k in ('textGroup', 'clipBounds', 'formScope',
                                                            'structureParagraph', 'structureRange'))):
            continue
        letters = (base.get('text') or '').rstrip()
        x, y, right, top = base['bounds']
        mx, my, mr, mt = mark['bounds']
        size = abs(base['matrix'][3] * base['size'])
        if (size <= 0 or abs(mark['matrix'][5] - base['matrix'][5]) > size*.9
                or mr < x-size*.18 or mx > min(right, x+size) or mr-mx > size
                or max(my-top, y-mt) > size*.6):
            continue
        gs = base.get('glyphs', [])
        # Some fonts map a CID to a letter followed by an accent. PDFium
        # can emit them in the opposite order at the exact same origin.
        # Require both that decoded pair and its separately painted accent.
        decoded = decoded_runs.get(mapped[i+1]['at']) if mapped and decoded_runs else None
        twin = (len(value) == 1 and len(letters) > 1 and letters[-2] == value
                and unicodedata.bidirectional(letters[-1]) == 'AL'
                and isinstance(decoded, str) and decoded.startswith(letters[-1] + value)
                and len(gs) == len(letters) and gs[-2]['text'] == value
                and gs[-1]['text'] == letters[-1]
                and abs(gs[-2]['originX'] - gs[-1]['originX']) < .01
                and abs(gs[-2]['baseline'] - gs[-1]['baseline']) < .01)
        if not twin and (not letters.endswith(value) or len(letters) <= len(value)):
            continue
        bare = letters[:-2] + letters[-1] if twin else letters[:-len(value)]
        checked = verified and i+1 in verified
        if not checked and unicodedata.bidirectional(bare[-1]) not in ('R','AL'):
            continue
        if gs:
            if ''.join(g['text'] for g in gs).rstrip() != letters:
                continue
            body = gs[:-2] + gs[-1:] if twin else gs[:len(bare)]
            if (not body or ''.join(g['text'] for g in body) != bare or
                    abs(body[-1]['originX']-mark['glyphs'][0]['originX']) > size*.8):
                continue
            base['glyphs'] = body
        elif len(bare) == 1:
            # Single original glyph, independently decoded above.
            baseline = mark['glyphs'][0]['baseline'] + mark['matrix'][5] - base['matrix'][5]
            base['glyphs'] = [dict(text=bare, originX=base['matrix'][4], baseline=baseline,
                                   x=x, y=baseline+base['matrix'][5]-top, w=right-x, h=top-y)]
        elif not checked:
            continue
        mark['text'] = value + base['text'][len(letters):]
        base['text'] = bare
        mark['rtlBase'] = base['index']
        base['rtlMark'] = mark['index']


def visual_order(sources, descriptions, model):
    """Check an RTL visual permutation before accepting a partial marked span."""
    if (not model or model.get('direction') != 'rtl' or model.get('rotation')
            or model.get('writingMode') != 'horizontal-tb'):
        return False
    previous = None
    has_letter = False
    for source in sources:
        obj = descriptions[source['index']]
        if 'rtlBase' in obj:
            if not previous or previous['index'] != obj['rtlBase']:
                return False
            continue
        m = obj.get('matrix')
        if not m or m[0] <= 0 or m[3] <= 0 or abs(m[1]) > .001 or abs(m[2]) > .001:
            return False
        if any(unicodedata.bidirectional(c) in ('R','AL') for c in obj.get('text','')):
            has_letter = True
        if previous:
            size = abs(m[3]*obj['size'])
            dy = previous['matrix'][5] - m[5]
            if dy < -size*.22 or (abs(dy) < size*.25 and obj['bounds'][2] > previous['bounds'][2] + .1):
                return False
        previous = obj
    return has_letter
