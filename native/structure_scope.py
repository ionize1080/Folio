"""Validate a contiguous tagged-text replacement without rewriting the tag tree.

Word may give every font/script run its own MCID inside one P or heading.
The replacement uses a paragraph-owned MCID at its original logical position
when available. Other selected scopes remain empty, retaining ParentTree links.
"""
def dereference(value):
    return value.get_object() if hasattr(value, 'get_object') else value


def number_tree(node, key, seen=None):
    node = dereference(node)
    seen = set() if seen is None else seen
    if not isinstance(node, dict) or id(node) in seen:
        return None
    seen.add(id(node))
    values = dereference(node.get('/Nums', []))
    for i in range(0, len(values) - 1, 2):
        if values[i] == key:
            return dereference(values[i + 1])
    for child in dereference(node.get('/Kids', [])):
        item = dereference(child)
        limits = dereference(item.get('/Limits')) if isinstance(item,dict) else None
        if (isinstance(limits,(list,tuple)) and len(limits)==2 and isinstance(key,int)
                and all(isinstance(n,int) for n in limits) and limits[0] <= limits[1]
                and not limits[0] <= key <= limits[1]):
            continue
        result = number_tree(child, key, seen)
        if result is not None:
            return result
    return None


# A producer may map its custom roles to standard PDF structure types. Explicit
# standard types already determine semantics and cannot be redefined by RoleMap.
STANDARD_ROLES = frozenset(
    ("/" + name) for name in
    "Document DocumentFragment Part Art Sect Div BlockQuote Caption TOC TOCI Index "
    "NonStruct Private P H H1 H2 H3 H4 H5 H6 H7 H8 H9 H10 L LI Lbl LBody Table "
    "TR TH TD THead TBody TFoot Span Quote Note Reference BibEntry Code Link Annot "
    "Ruby RB RT RP Warichu WT WP Figure Formula Form Aside FENote Title Em Strong "
    "Sub Artifact".split()
)


def resolved_role(owner, role_map):
    # A malformed name in an unrelated tag must not prevent opening a page.
    # Do not assign an editable paragraph identity to an undecodable role.
    try:
        role = str(owner.get('/S', ''))
    except UnicodeDecodeError:
        return ''
    visited = set()
    while role_map and role.startswith('/') and role not in STANDARD_ROLES:
        if role in visited or len(visited) >= 32:
            return ''
        visited.add(role)
        try:
            role = str(role_map.get(role, ''))
        except UnicodeDecodeError:
            return ''
    return role


def block_owner(owner, role_map=None, dictionary_type=dict):
    """Find the editable paragraph owner using either pypdf or pikepdf objects."""
    if not isinstance(role_map, dictionary_type):
        role_map = None
    for _ in range(32):
        owner = dereference(owner)
        if not isinstance(owner, dictionary_type):
            return None
        if any(key in owner for key in ('/ActualText', '/Alt', '/E')):
            return None
        role = resolved_role(owner, role_map)
        if role in ('/P', '/H', '/H1', '/H2', '/H3', '/H4', '/H5', '/H6'):
            return owner
        if role not in ('/Span', '/NonStruct'):
            return None
        # A raised footnote or another attributed inline has its own
        # layout/semantics. Its MCID must not be emptied into the paragraph.
        if '/A' in owner or '/C' in owner:
            return None
        owner = owner.get('/P')
    return None


def protected_owner(owner, role_map, dictionary_type=dict):
    """Check for semantics that an ordinary paragraph rewrite cannot update."""
    if not isinstance(role_map, dictionary_type):
        role_map = None
    for _ in range(32):
        owner = dereference(owner)
        if not isinstance(owner, dictionary_type) or '/S' not in owner:
            return False
        if resolved_role(owner, role_map) == '/Link' or any(k in owner for k in ('/ActualText', '/Alt', '/E')):
            return True
        owner = owner.get('/P')
    return True


def recover_repeated_runs(mapped, descriptions, decoded, codes):
    """Recover visible, repeated labels suppressed by PDFium's duplicate filter.

    A printed line in a tight table can be mistaken for an overprint of the
    previous line. Require another, independently extracted instance with the
    same font resource, original character codes and matching ink dimensions.
    Never take ownership of a real overprint or copy a neighbour's positions.
    """
    missing = {}
    for entry, obj in zip(mapped, descriptions):
        at = entry['at']
        if (obj.get('text') or not entry.get('structureScopes') or
                entry.get('semanticScopes') or entry.get('flowScope') or
                not decoded.get(at, '').strip() or obj.get('renderMode') not in (0, 2)):
            continue
        obj['omittedTaggedInk'] = True
        if (at in codes and obj.get('simpleText') and not entry.get('complexGraphics')
                and not entry.get('keepAlternative') and decoded[at].isprintable()):
            missing.setdefault(codes[at], []).append(obj)
    if not missing:
        return
    peers = {}
    for entry, obj in zip(mapped, descriptions):
        at = entry['at']
        key = codes.get(at)
        if key in missing and obj.get('text') == decoded[at] and obj.get('renderMode') in (0, 2):
            peers.setdefault(key, []).append(obj)
    for key, targets in missing.items():
        matches = peers.get(key, [])
        if not matches or len(matches) + len(targets) > 128:
            continue
        for obj in targets:
            x, y, r, t = obj['bounds']
            w, h = r-x, t-y
            if min(w, h) < .5:
                continue
            verified = False
            for other in matches + targets:
                if other is obj:
                    continue
                a, b, c, d = other['bounds']
                if abs(a-x) < w*.8 and abs(b-y) < h*.8:
                    verified = False
                    break
                if other.get('text') and abs(c-a-w) < .15 and abs(d-b-h) < .15:
                    verified = True
            if verified:
                obj['text'] = matches[0]['text']
                obj.pop('glyphs', None)
                obj.pop('omittedTaggedInk')


def annotate_paragraphs(page, mapped, descriptions):
    """Mark contiguous editable segments of actual P/heading elements."""
    def contiguous():
        previous = None
        groups = []
        for entry, description in zip(mapped, descriptions):
            owner = description.get('structureParagraph')
            if owner is None:
                if (description.get('type') != 'text' or description.get('text', '').strip()
                        or description.get('omittedTaggedInk')):
                    previous = None
                continue
            if owner != previous:
                groups.append([])
            groups[-1].append((description,entry['structureScopes'][0]))
            description['structureOwner'] = owner
            previous = owner
        segment = -1
        for group in groups:
            # Match validate_scopes. A section number and title can use the
            # paragraph's own MCID. Two language spans with no direct owner
            # must remain independent, retaining their common alignment lane.
            has_direct = any(tag['mcid'] in direct for _,tag in group)
            language = None
            for description,tag in group:
                current = '' if has_direct else tag.get('language','')
                if language != current:
                    segment += 1
                description['structureParagraph'] = segment
                language = current
    document=page.pdf or getattr(page.indirect_reference,'pdf',None)
    root=document.root_object if document is not None else {}
    tree=dereference(root.get('/StructTreeRoot',{}))
    if not isinstance(tree,dict):return
    parents=number_tree(tree.get('/ParentTree'),page.get('/StructParents'))
    hints = {int(a): int(b) for a, b in page.get('/FolioInspectionParagraphs', [])}
    direct = set() if isinstance(parents,(list,tuple)) else set(page.get('/FolioInspectionDirect',[]))
    role_map = dereference(tree.get('/RoleMap', {}))
    owners = {}
    by_mcid = {}
    for entry, description in zip(mapped, descriptions):
        tags = entry.get('structureScopes', [])
        if not tags or not description.get('flowEditable'):
            continue
        if description.get('omittedTaggedInk'):
            continue
        for tag in tags:
            mcid = tag['mcid']
            if mcid not in by_mcid:
                group = hints.get(mcid) if not isinstance(parents, (list, tuple)) else None
                if isinstance(parents, (list, tuple)) and 0 <= mcid < len(parents):
                    element = parents[mcid]
                    if protected_owner(element, role_map):
                        group = -1
                    else:
                        owner = block_owner(element, role_map)
                        if owner is not None:
                            group = owners.setdefault(id(owner), len(owners))
                            if dereference(element) is owner:
                                direct.add(mcid)
                by_mcid[mcid] = group
            # An ActualText on a tagged wrapper belongs to its external semantic
            # tree. Folio-generated inner ActualText glyphs have different scopes.
            tagged_alternative = any(alt['at'] == tag['at'] for alt in entry.get('semanticScopes', ()))
            if by_mcid[mcid] == -1 or tagged_alternative:
                description['flowEditable'] = False
                description['tagEditProtection'] = '链接或替代文字具有独立标签语义，需保留原范围'
                description['reason'] = description['tagEditProtection']
                break
        # A nested, one-show /Span can supply the exact text of a single
        # glyph in a larger tagged paragraph. check_editable has verified
        # its text and exclusive ownership. Keep its parent's reading range,
        # so it cannot get grouped with a glyph from an unrelated MCID.
        if len(tags) == 1 and description.get('flowEditable') and (
                not entry.get('semanticScopes') or 'flowGroup' not in entry) and all(
                alt['count']==1 and tags[0]['at'] < alt['at'] < alt['end'] < tags[0]['end']
                for alt in entry.get('semanticScopes', ())):
            group = by_mcid[tags[0]['mcid']]
            if group is not None:
                description['structureParagraph'] = group
            elif (tree or '/StructParents' in page) and tags[0].get('at') is not None:
                # An attributed span (for example, a table run beside a
                # hyperlink) cannot be absorbed into its parent paragraph.
                # Bound the selection to that actual marked-content range.
                # Its identifier may be reused on malformed input.
                description['structureRange'] = tags[0]['at']
            else:
                # Extracted pages can retain marks without a structure tree.
                # Keep geometric grouping but do not merge disjoint runs.
                description['detachedMarkedRange'] = True
    contiguous()


def validate_scopes(page, stream, raw_objects, mapped, sources, model=None, descriptions=None, *, page_cache=None):
    from content import decoded_texts
    entries = [mapped[s['index']] for s in sources]
    scopes = {}
    for entry in entries:
        tags = entry.get('structureScopes', [])
        if len(tags) != 1:
            raise ValueError('标签文字须在完整且不嵌套的 MCID 范围内编辑，草稿已保留')
        scope = tags[0]
        scopes[(scope['at'], scope['end'], scope['mcid'])] = scope
    scopes = sorted(scopes.values(), key=lambda s: s['at'])
    selected = {entry['at'] for entry in entries}
    decoded = page_cache.get('decoded') if page_cache is not None else None
    if decoded is None:decoded = decoded_texts(page, stream)
    harmless = lambda entry: entry['type'] == 'text' and not decoded.get(entry['at'], '?').strip()
    # A producer may use one MCID for several visually separate paragraphs.
    # Replacing a contiguous subset is safe when the replacement stays inside
    # the existing wrapper and contains exactly the selected source text. No
    # tag, ownership or neighbouring text is removed or relocated in this case.
    partial=shared=False
    matches=False
    first=min(selected);last=max(selected)
    if model and descriptions:
        compact=lambda text: ''.join(text.split())
        original=(model.get('originalLayout') or {}).get('text','')
        if not model.get('originalLayout') and isinstance(model.get('taggedSourceText'), str):
            from bidi_text import visual_order
            if (visual_order(sources, descriptions, model)
                    and all(descriptions[s['index']].get('structureParagraph') is not None
                            for s in sources)):
                original = model['taggedSourceText']
        captured=''.join(descriptions[s['index']].get('text','') for s in sources)
        matches = bool(compact(original) and compact(original) == compact(captured))

    def last_line_site(scope, selected_entries):
        """Split only the final BT when it also contains a following line."""
        from text_advance import text_line_site
        tail = max(selected_entries, key=lambda e:e['at'])
        last_run = [e for e in selected_entries if e.get('begin') == tail.get('begin')]
        if len(last_run) != len(selected_entries):
            if any(e.get('begin') is None or e.get('end') is None
                   or not scope['at'] < e['begin'] < e['at'] < e['end'] < scope['end']
                   or e.get('semanticScopes') or e.get('flowScope') for e in selected_entries):
                return None
            lo = min(e['at'] for e in selected_entries)
            if any(e['at'] not in selected and not harmless(e) for e in raw_objects
                   if lo < e['at'] < tail['at']):
                return None
        return text_line_site(stream, last_run, scope,
                              page_cache.get('advances') if page_cache else None, page=page)

    if len(scopes)==1:
        scope=scopes[0]
        if matches and all(e.get('end') is not None for e in entries):
            inside = all(scope['at'] < e['end'] < scope['end'] for e in entries)
            def unselected(lo, hi):
                return any(entry['type']=='text' and entry['at'] not in selected and not harmless(entry)
                           for entry in raw_objects if lo <= entry['at'] <= hi)
            consecutive = not unselected(first, last)
            partial = inside and consecutive and not unselected(last + 1, max(e['end'] for e in entries))
            if not partial and consecutive and any(
                    entry['at'] not in selected and not harmless(entry) for entry in raw_objects
                    if scope['at'] < entry['at'] < scope['end']):
                site = last_line_site(scope, entries)
                if site:
                    scopes[0] = {**scope, 'lineSite': site}
                    partial = True
    for scope in scopes:
        members = [entry for entry in raw_objects if scope['at'] < entry['at'] < scope['end']]
        if len(members) != scope['count']:
            raise ValueError('带标签文字需选择完整 MCID 范围，草稿已保留')
        if not partial and any(entry['at'] not in selected and not harmless(entry) for entry in members):
            # Word can split an otherwise continuous paragraph at a rule,
            # with both lines and that rule sharing one boundary MCID. The
            # boundary must stay in place for the adjacent line. Only allow
            # a contiguous run verified against the original layout, with a
            # common verified block owner and an insertion site below.
            # RTL lines are often painted in reverse. The independent text
            # match and geometric order are both required. Contiguity, block
            # ownership and an in-place insertion site are still checked.
            from bidi_text import visual_order
            if (len(scopes)<2 or not matches or scope not in (scopes[0],scopes[-1])
                    or len(entries)!=len(selected) or
                    ([e['at'] for e in entries]!=sorted(selected) and
                     not visual_order(sources,descriptions,model))):
                raise ValueError('带标签文字需选择完整 MCID 范围，草稿已保留')
            shared=True
    if len(scopes) == 1:
        return scopes, scopes[0]
    if any(a['end'] >= b['at'] for a, b in zip(scopes, scopes[1:])):
        raise ValueError('嵌套 MCID 范围需分别编辑，草稿已保留')
    left,right=(first,last) if shared else (scopes[0]['at'],scopes[-1]['end'])
    if any(entry['at'] not in selected and not harmless(entry) for entry in raw_objects
           if left < entry['at'] < right):
        raise ValueError('MCID 范围之间含其他内容，需分别编辑，草稿已保留')
    languages = set()
    for scope in scopes:
        args, op = stream.operations[scope['at']]
        properties = args[1] if op == b'BDC' and len(args) > 1 else {}
        if isinstance(properties, str):
            properties = dereference(page['/Resources'].get('/Properties', {})).get(properties, {})
        properties = dereference(properties)
        if any(key in properties for key in ('/ActualText', '/Alt', '/E')):
            raise ValueError('替代文字语义范围需分别编辑，草稿已保留')
        languages.add(str(dereference(properties.get('/Lang', ''))).casefold())
    root = page.pdf.root_object
    # Extracted pages sometimes retain MCIDs after their entire tag tree was
    # removed. They have no structure owner to transfer or invalidate; keep the
    # identifiers and wrappers, still requiring complete contiguous text.
    if '/StructTreeRoot' not in root and '/StructParents' not in page and not dereference(root.get('/MarkInfo', {})).get('/Marked'):
        if shared:raise ValueError('标签 ParentTree 无法验证，草稿已保留')
        if len(languages) != 1:
            raise ValueError('不同语言标记范围需分别编辑，草稿已保留')
        return scopes, scopes[0]
    tree = dereference(root.get('/StructTreeRoot', {}))
    parents = page_cache.get('parents') if page_cache is not None else None
    if parents is None:
        parents=number_tree(tree.get('/ParentTree'),page.get('/StructParents'))
        if page_cache is not None:page_cache['parents']=parents
    if not isinstance(parents, list):
        raise ValueError('标签 ParentTree 无法验证，草稿已保留')
    owners = []
    for scope in scopes:
        mcid = scope['mcid']
        if not 0 <= mcid < len(parents):
            raise ValueError('标签 MCID 缺少 ParentTree 所有权，草稿已保留')
        owner = block_owner(parents[mcid], dereference(tree.get('/RoleMap', {})))
        if owner is None:
            raise ValueError('链接、替代文字或复杂标签范围需分别编辑，草稿已保留')
        owners.append(owner)
    if any(owner is not owners[0] for owner in owners[1:]):
        raise ValueError('多个 MCID 不属于同一语义段落，需分别编辑，草稿已保留')
    # Prefer a run owned directly by P/H rather than an inline English Span
    # containing just a section number. All other runs become empty; the whole
    # replacement inherits the original paragraph's semantic role/language.
    direct = next((s for s in scopes if dereference(parents[s['mcid']]) is owners[0]), None)
    if direct is None and len(languages) != 1:
        raise ValueError('不同语言标记范围需分别编辑，草稿已保留')
    if shared:
        # Keep every BDC/EMC pair where it was. Insert after the original ET
        # of a paragraph-owned run, without moving across another paint or
        # losing the clipping, graphics or language state at that position.
        for scope in reversed(scopes):
            if direct and dereference(parents[scope['mcid']]) is not owners[0]:
                continue
            local = [e for e in entries if scope['at'] < e['at'] < scope['end']]
            run=max(local,key=lambda e:e['at'])
            site=run.get('end')
            if site is None or not run['at'] < site < scope['end'] or stream.operations[site][1] != b'ET':
                continue
            if any(e['at'] not in selected and not harmless(e) for e in raw_objects if run['at'] < e['at'] < site):
                split = last_line_site(scope, local)
                if split:
                    return scopes, {**scope, 'lineSite': split}
                continue
            return scopes,{**scope,'inPlaceSite':site}
        raise ValueError('带标签文字需选择完整 MCID 范围，草稿已保留')
    return scopes, direct or scopes[0]
