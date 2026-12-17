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


def patch(writer, page, stream, mapped, desc, flow, cache):
    """Return replacements only for an unchanged one-to-one transcription."""
    from content import raw_strings, _page_resources
    model = flow.get('model') or {}
    old = model.get('originalLayout')
    if not model.get('reviewedShapes') or not _preserved(model, old):
        return None
    indices = [o['index'] for o in flow['sources']]
    if not indices or indices != list(range(indices[0],indices[0]+len(indices))):
        return None
    if 'reviewTf' not in cache:
        cache['reviewTf'] = _font_states(stream)
    current = cache['reviewTf']
    resources = _page_resources(page)
    fonts = resources['/Font']
    glyphs = [g for g in old['glyphs'] if not g.get('synthetic')]
    if ''.join(g['text'] for g in old['glyphs']) != model['text']:
        return None
    at, names, codes, seen = 0, {}, {}, {}
    first, last = mapped[indices[0]], mapped[indices[-1]]
    if (first.get('begin') is None or first['begin'] != last.get('begin') or
            first['at'] > last['at'] or last['at']-first['at'] > 200000):
        return None
    for _, op in stream.operations[first['at']:last['at']+1]:
        if op in (b'BDC',b'BMC',b'EMC',b'BT',b'ET',b'q',b'Q',b'gs'):
            return None
    for idx in indices:
        entry, obj = mapped[idx], desc[idx]
        position = entry['at']
        if (not current.get(position) or entry.get('begin') != first['begin']
                or any(k in entry for k in ('flowGroup','keepAlternative','actualText'))
                or entry.get('structureScopes') or entry.get('semanticScopes')
                or 'formScope' in obj or not obj.get('glyphs')):
            return None
        name, _ = current[position]
        if name not in fonts or '/ToUnicode' in fonts[name]:
            return None
        names[position] = name
        slots = codes.setdefault(name, {})
        for g in obj['glyphs']:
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
    begin, end = paragraph_operations([], model['text'], model.get('softBreaks', []))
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
        args, op = stream.operations[position]
        result[position] = [
            ([aliases[name], current[position][1]], b'Tf'),
            ([raw_strings(v) for v in args], op), (current[position], b'Tf'),
        ]
    result[first['at']].insert(0, begin)
    result[last['at']].append(end)
    return result
