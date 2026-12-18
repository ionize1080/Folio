"""Label verified source glyphs without repainting their text objects.

Use a private alias of the original font dictionary for the reviewed shows.
Other pages and unselected uses of that same font retain their own mappings.
"""
from pypdf.generic import NameObject, DictionaryObject, DecodedStreamObject
from indexed_outlines import label_face
from text_semantics import paragraph_operations


def _labels(entries):
    lines = [
        '/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap',
        '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
        '/CMapName /Folio-Review-UCS def', '/CMapType 2 def',
        '1 begincodespacerange', '<00> <FF>', 'endcodespacerange',
    ]
    pairs = sorted(entries.items())
    for start in range(0, len(pairs), 100):
        group = pairs[start:start+100]
        lines.append(f'{len(group)} beginbfchar')
        for code, label in group:
            lines.append(f'<{code:02X}> <{label.encode("utf-16-be").hex().upper()}>')
        lines.append('endbfchar')
    lines.extend(['endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end', ''])
    stream = DecodedStreamObject()
    stream.set_data('\n'.join(lines).encode('ascii'))
    return stream


def _font_states(stream):
    current, stack, fonts = None, [], {}
    for i, (args, op) in enumerate(stream.operations):
        if op == b'q':
            stack.append(current)
        elif op == b'Q':
            current = stack.pop() if stack else None
        elif op == b'gs':
            current = None
        elif op == b'Tf' and len(args) == 2:
            current = args
        elif op in (b'Tj', b'TJ'):
            fonts[i] = current
    return fonts


def _preserved(model, old):
    if (not old or not model.get('text') or model.get('text') != old.get('text')
            or model.get('softBreaks', []) != old.get('softBreaks', [])
            or model.get('frame') != old.get('frame') or model.get('layoutMode') == 'reflow'
            or model.get('columns', 1) != 1 or model.get('direction') == 'rtl'
            or model.get('layerOrder') is not None or any(model.get(k) for k in (
                'frames','rotation','frameTransform','editedFrame','behindPage','tableGrowth',
                'latinFontKey','cjkFontKey'))):
        return False
    if any(model.get(k) != v for k, v in old.get('settings', {}).items()):
        return False
    runs, ri = model.get('runs', []), 0
    for g in old.get('glyphs', []):
        if g.get('synthetic'):
            if not g['text'].isspace():
                return False
            continue
        while ri < len(runs) and runs[ri]['end'] <= g['start']:
            ri += 1
        if ri >= len(runs) or not (runs[ri]['start'] <= g['start'] < g['end'] <= runs[ri]['end']):
            return False
        if {k:v for k,v in runs[ri].items() if k not in ('start','end')} != g['style']:
            return False
    return True


def _replay(stream, mapped, desc, indices, cache):
    """Keep the logical reading order of a line interrupted by other ink.

    Paint the reviewed shows at one end with their exact original text
    positions. Rewind the line matrix if needed. Removing any advance
    is safe only when the following show resets its origin. This also keeps
    the font, leading and every non-selected show at their original values.
    """
    from content import crossed_paints
    ops = stream.operations
    first, last = mapped[indices[0]], mapped[indices[-1]]
    positions = {mapped[i]['at'] for i in indices}
    if (len(indices) > 1024 or last['at'] - first['at'] > 8192 or not last.get('end')
            or any(desc[i].get('renderMode') != 0 or mapped[i].get('complexGraphics')
                   or mapped[i].get('invalidTransform') for i in indices)):
        return None
    # PDFium sorts neighbouring objects sharing a baseline by x. If a
    # different column continues the first line, emit this paragraph first.
    # For a preceding column on the new line emit it after that column.
    first_gap = next(((i, j) for i, j in zip(indices, indices[1:]) if j > i + 1), None)
    if not first_gap:
        return None
    before_gap, after_gap = first_gap
    a = desc[before_gap].get('bounds')
    b = desc[after_gap].get('bounds')
    side = desc[before_gap + 1].get('bounds')
    if not (a and b and side):
        return None
    def same_row(x, y):
        return max(x[1], y[1]) < min(x[3], y[3])
    anchor = first['at'] if same_row(a, side) else last['at']
    if any(crossed_paints(mapped, desc, set(indices), set(), anchor, cache)):
        return None
    start = first['at']
    while start > first['begin'] and last['at'] - start < 8192 and ops[start][1] != b'Tm':
        start -= 1
    if ops[start][1] != b'Tm':
        return None

    # Cross only an isolated raster paint whose clip and transform
    # are enclosed in balanced q/Q. A Do invoking a Form or a clipping
    # operation that reaches the next text object is not interchangeable.
    boundary = resume = reset_word = None
    if first['begin'] != last['begin']:
        boundary = first['end']
        if (not boundary or last['begin'] - boundary not in (5, 10)
                or boundary - first['begin'] > 8192
                or first.get('clipBounds') != last.get('clipBounds')):
            return None
        gap = [op for _, op in ops[boundary+1:last['begin']]]
        reopen = last['begin']
        prefix = first['begin'] + 1
        if gap == [b'q', b'cm', b'INLINE IMAGE', b'Q']:
            if ops[prefix][1] != b'gs' or ops[prefix] != ops[reopen+1]:
                return None
            prefix += 1
            resume = reopen + 1
        elif (gap == [b'q', b're', b'W', b'n', b'q', b'cm', b'Do', b'Q', b'Q']
              and mapped[before_gap+1].get('type') == 'image'
              and mapped[before_gap+1].get('at') == boundary + 7
              and desc[before_gap+1].get('type') == 'image'):
            resume = reopen
            # Leave the original Tw in place. The selected one-byte shows
            # cannot observe its value unless a selected byte was 0x20.
            if (ops[boundary-1] == ([0], b'Tw') and
                    all(g.get('reviewCode') not in (None, 32)
                        for i in indices for g in desc[i]['glyphs'])):
                reset_word = boundary - 1
        else:
            return None
        if any(op not in (b'Tm', b'Td', b'TD', b'Tf', b'Tj', b'TJ')
               and not (op == b'Tr' and args == [0]) for args, op in ops[prefix:start]):
            return None
        # A clipping text mode takes effect at ET, not when its glyphs draw.
        if any(desc[j].get('renderMode', 7) >= 4
               for j in range(indices[0], -1, -1)
               if mapped[j].get('begin') == first['begin']):
            return None

    # Td is relative to the text *line* matrix, independent of Tj advance.
    # On the additional pass TD must not change leading. Leave the original
    # TD in the source stream to perform that state change at the right time.
    recipe, pending = [], []
    positioned = reset = False
    for j in range(start, last['at'] + 1):
        args, op = ops[j]
        if boundary is not None and boundary <= j <= resume:
            positioned = reset = False
            pending = []
        elif op in (b'Tm', b'Td', b'TD'):
            if op == b'Tm':
                pending = []
                positioned = True
            if not positioned:
                return None
            pending.append((args, b'Td' if op == b'TD' else op))
            reset = True
        elif op in (b'Tj', b'TJ'):
            if j in positions:
                if not reset:
                    return None
                recipe.extend(pending)
                pending = []
                recipe.append(j)
            elif recipe and not reset:
                return None
            reset = False
        elif op == b'Tf' or (op == b'Tr' and args == [0]) or j == reset_word:
            continue
        else:
            return None
    if [v for v in recipe if isinstance(v, int)] != sorted(positions):
        return None
    for j in range(last['at'] + 1, min(last['end'] + 1, last['at'] + 8193)):
        op = ops[j][1]
        if op in (b'Tj', b'TJ'):
            return None
        if op in (b'Tm', b'Td', b'TD', b'T*', b"'", b'"', b'ET'):
            return anchor, recipe
    return None


def _markers(model, parts):
    """Mark each contiguous span without enclosing other page content."""
    import secrets
    from pypdf.generic import TextStringObject
    if len(parts) == 1:
        return [paragraph_operations([], model['text'], model.get('softBreaks', []))]
    # Every span is valid on its own, including if an external editor later
    # removes or duplicates one span. Newlines belong to the preceding run.
    series = secrets.token_hex(16)
    text = model['text']
    breaks = set(model.get('softBreaks', []))
    markers = []
    cursor = 0
    for i, (_, _, start) in enumerate(parts):
        end = parts[i+1][2] if i+1 < len(parts) else len(text)
        offsets, base = [], cursor
        for ch in text[start:end]:
            if cursor in breaks:
                offsets.append(cursor-base)
            cursor += 2 if ord(ch)>0xffff else 1
        begin, finish = paragraph_operations([], text[start:end], offsets)
        begin[0][1][NameObject('/FolioSeries')] = TextStringObject(f'{series}.{i}.{len(parts)}')
        markers.append((begin,finish))
    return markers


def rejoin(parts):
    """Join complete, ordered series only. Never infer ownership over gaps."""
    import re
    groups = {}
    for token,mark in parts:
        if (not isinstance(token,str) or len(token)>44 or
                not re.fullmatch(r'[0-9a-f]{32}\.[0-9]{1,5}\.[0-9]{1,5}',token)):
            continue
        key, pos, total = token.split('.')
        groups.setdefault(key,[]).append((int(pos),int(total),mark))
    for items in groups.values():
        if not 2<=len(items)<=4096 or any(i!=n or total!=len(items)
                for n,(i,total,_) in enumerate(items)):
            continue
        if any(not m['objects'] or m['flowSoftBreaks'] is None or not m['flowText']
                or m['mcid'] is not None or m['text'] is not None or m['insideOwned']
                or any(o['type']!='text' or o.get('flowGroup')!=m['at'] or
                       o.get('structureScopes') or o.get('semanticScopes')
                       for o in m['objects']) for _,_,m in items):
            continue
        length = sum(len(m['flowText']) for _,_,m in items)
        count = sum(len(m['objects']) for _,_,m in items)
        if length>32768 or length*count>8*1024*1024:
            continue
        text = ''.join(m['flowText'] for _,_,m in items)
        offset, breaks = 0, []
        for _,_,m in items:
            breaks.extend(offset+p for p in m['flowSoftBreaks'])
            offset += len(m['flowText'].encode('utf-16-le'))//2
        for _,_,m in items:
            for obj in m['objects']:
                obj.update(flowGroup=items[0][2]['at'], flowText=text, flowSoftBreaks=breaks)


def _number_in_reading_order(operation, font, obj, text):
    """Reverse a backwards-painted page number without changing its advance.

    A TJ array can move *left* after each glyph. Preserve every source byte
    and its precise position, including the displacement after the final
    digit. Require integral font widths to avoid reader-specific rounding.
    Fractional TJ adjustments remain exact decimal values.
    """
    from decimal import Decimal
    from pypdf.generic import ArrayObject, ByteStringObject, FloatObject, NumberObject
    from text_advance import font_metrics
    args, op = operation
    glyphs = obj['glyphs']
    matrix = obj.get('matrix', ())
    if (op != b'TJ' or len(args) != 1 or not isinstance(args[0], ArrayObject)
            or len(args[0]) > 32 or len(matrix) != 6 or matrix[0] <= 0 or matrix[3] <= 0
            or matrix[1] or matrix[2] or obj.get('verticalMetrics')
            or not text.isascii() or not text.isdecimal()
            or not 2 <= len(text) == len(glyphs) <= 8
            or obj.get('charSpacing') or obj.get('wordSpacing')
            or font.get('/Subtype') != '/Type1' or '/Widths' not in font
            or obj.get('renderMode') != 0):
        return None
    if any(a['originX'] <= b['originX'] or b['x'] + b['w'] > a['x'] + .005
           or abs(a['baseline'] - b['baseline']) > .005
           for a, b in zip(glyphs, glyphs[1:])):
        return None
    try:
        _, widths, _ = font_metrics(font)
    except (TypeError, ValueError, OverflowError):
        return None

    def delta(value):
        return NumberObject(int(value)) if value == int(value) else FloatObject(str(value))

    slots = []
    pen = 0
    for value in args[0]:
        if isinstance(value, (str, bytes)):
            data = value.original_bytes if isinstance(value, str) else bytes(value)
            if (len(data) != 1 or len(slots) >= len(glyphs)
                    or glyphs[len(slots)].get('reviewCode') != data[0]):
                return None
            width = widths.get(data[0])
            if not width or not width.is_integer() or not 0 < width < 10000:
                return None
            if slots and pen >= slots[-1][0]:
                return None
            slots.append((pen, ByteStringObject(data), int(width)))
            pen += int(width)
        elif isinstance(value, (int, FloatObject)) and abs(value) < 10000:
            pen -= Decimal(str(value))
        else:
            return None
    if len(slots) != len(glyphs):
        return None
    end, pen = pen, 0
    result = ArrayObject()
    for x, data, width in reversed(slots):
        if pen != x:
            result.append(delta(pen - x))
        result.append(data)
        pen = x + width
    if pen != end:
        result.append(delta(pen - end))
    return [result], op


def patch(writer, page, stream, mapped, desc, flow, cache):
    """Return replacements only for an unchanged one-to-one transcription."""
    from content import raw_strings, _page_resources
    model = flow.get('model') or {}
    old = model.get('originalLayout')
    if not model.get('reviewedShapes') or not _preserved(model, old):
        return None
    indices = [o['index'] for o in flow['sources']]
    if not indices or any(x>=y for x,y in zip(indices,indices[1:])):
        return None
    if 'reviewTf' not in cache:
        cache['reviewTf'] = _font_states(stream)
    current = cache['reviewTf']
    resources = _page_resources(page)
    fonts = resources['/Font']
    slots = [(g,i) for i,g in enumerate(old['glyphs']) if not g.get('synthetic')]
    glyphs = [g for g,_ in slots]
    origins = [i for _,i in slots]
    if ''.join(g['text'] for g in old['glyphs']) != model['text']:
        return None
    at, names, codes, seen = 0, {}, {}, {}
    parts, reordered = [], {}
    previous = None
    for idx in indices:
        entry, obj = mapped[idx], desc[idx]
        position = entry['at']
        if (not current.get(position) or entry.get('begin') is None
                or any(k in entry for k in ('flowGroup','keepAlternative','actualText'))
                or entry.get('structureScopes') or entry.get('semanticScopes')
                or 'formScope' in obj or not obj.get('glyphs')):
            return None
        if at >= len(glyphs) or (previous is not None and position <= mapped[previous]['at']):
            return None
        if previous is None or previous+1 != idx or mapped[previous]['begin']!=entry['begin']:
            parts.append([position,position,origins[at]])
        else:
            if position - parts[-1][1] > 200000:
                return None
            for _,op in stream.operations[parts[-1][1]+1:position]:
                if op in (b'BDC',b'BMC',b'EMC',b'BT',b'ET',b'q',b'Q',b'gs'):
                    return None
            parts[-1][1]=position
        previous=idx
        name, _ = current[position]
        if name not in fonts or '/ToUnicode' in fonts[name]:
            return None
        names[position] = name
        slots = codes.setdefault(name, {})
        source_glyphs = obj['glyphs']
        if len(indices) == 1 and abs(source_glyphs[0]['originX'] - glyphs[0]['originX']) > .005:
            order = _number_in_reading_order(stream.operations[position], fonts[name], obj, model['text'])
            if not order:
                return None
            reordered[position] = order
            source_glyphs = reversed(source_glyphs)
        for g in source_glyphs:
            key, code = g.get('reviewKey'), g.get('reviewCode')
            if not key or code is None or at >= len(glyphs):
                return None
            placed = glyphs[at]
            at += 1
            label = placed['text']
            if (abs(g['originX']-placed['originX']) > .005 or
                    abs(g['baseline']-placed['baseline']) > .005 or
                    slots.setdefault(code, label) != label):
                return None
            face = (key, placed['style'].get('fontKey'))
            if seen.setdefault(face, {}).setdefault(code, label) != label:
                return None
    if at != len(glyphs) or len(names) != len(indices) or len(seen) > 128:
        return None
    # Do not trust a project-supplied font key or a correspondence on its
    # own. Rebuild against the inspected source and compare the full face.
    verified = cache.setdefault('reviewFaces', {})
    for (key, proposed), labels in seen.items():
        identity = key, tuple(sorted(labels.items()))
        if identity not in verified:
            try:
                verified[identity] = label_face(key, [[c,s] for c,s in labels.items()])
            except (ValueError, OSError):
                # A missing cache entry must not discard an already laid
                # out paragraph. Compose its validated fragment as usual.
                return None
        if verified[identity] != proposed:
            return None
    if len(parts)>4096 or (len(parts)>1 and len(indices)*len(model['text'])>8*1024*1024):
        return None
    replay = _replay(stream, mapped, desc, indices, cache) if len(parts)>1 else None
    markers = _markers(model, parts[:1] if replay else parts)
    used = cache.setdefault('reviewAliases', {})
    # Never add entries to an inherited/shared dictionary. Reuse our
    # private copy only while it is still this page's active font table.
    if cache.get('reviewFontTable') is not fonts:
        resources = DictionaryObject(dict(resources))
        fonts = DictionaryObject(dict(fonts))
        resources[NameObject('/Font')] = fonts
        page[NameObject('/Resources')] = resources
        cache['reviewFontTable'] = fonts
    aliases = {}
    for name, slots in codes.items():
        identity = (name, tuple(sorted(slots.items())))
        alias = used.get(identity)
        if alias is None or alias not in fonts:
            i = len(used)
            alias = NameObject(f'/FolioRead{i}')
            while alias in fonts:
                i += 1
                alias = NameObject(f'/FolioRead{i}')
            font = DictionaryObject(dict(fonts[name]))
            font[NameObject('/ToUnicode')] = writer._add_object(_labels(slots))
            fonts[alias] = writer._add_object(font)
            used[identity] = alias
        aliases[name] = alias
    result = {}
    for position, name in names.items():
        args, op = reordered.get(position, stream.operations[position])
        result[position] = [
            ([aliases[name], current[position][1]], b'Tf'),
            ([raw_strings(v) for v in args], op), (current[position], b'Tf'),
        ]
    if replay:
        anchor, replay = replay
        begin, end = markers[0]
        ordered = [begin]
        for item in replay:
            if isinstance(item,int):
                ordered.extend(result[item])
                result[item]=[]
            else:
                ordered.append(item)
        first = parts[0][0]
        result[anchor] = ordered + [end]
        if anchor == first:
            result[first].extend(replay[:replay.index(first)])
            result[first].append((current[first], b'Tf'))
        return result
    for (start, stop, _), (begin, end) in zip(parts, markers):
        result[start].insert(0, begin)
        result[stop].append(end)
    return result
