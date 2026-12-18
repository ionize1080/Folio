"""Subset a page tree in place, retaining the identities of surviving pages.

The outline has already been filtered by the editor. Removing a page is not
redaction. Attachments, resources shared with kept pages and metadata remain.
"""
import pikepdf as p
from pikepdf import Array as A, Dictionary as D, Name as N

from bookmark_binding import _possible_signature
from bookmark_sources import _resolve_destinations
from pdf_standards import _save_pikepdf


def _array(value):
    return value if isinstance(value, A) else ()


def _ref(obj):
    return getattr(obj, "objgen", None)


def _discard(obj, key):
    if key in obj:
        del obj[key]


def survey(pdf):
    # Markup without a popup can still be meaningful, e.g. a pen stroke.
    # Widgets, popups and links alone do not make a page a review page.
    comments, highlights, marks = [], [], []
    for n, page in enumerate(pdf.pages, 1):
        has_comment = has_highlight = has_mark = False
        for annotation in _array(page.obj.get("/Annots")):
            if not isinstance(annotation, D):
                continue
            kind = str(annotation.get("/Subtype"))
            if kind in ("/Widget", "/Link", "/Popup", "/Screen", "/Movie", "/Sound", "/3D"):
                continue
            if kind in ("/Highlight", "/Underline", "/StrikeOut", "/Squiggly"):
                has_mark = True
                has_highlight |= kind == "/Highlight"
            else:
                has_comment = True
            if str(annotation.get("/Contents", "")).strip() or "/RC" in annotation:
                has_comment = True
        if has_comment:
            comments.append(n)
        if has_highlight:
            highlights.append(n)
        if has_mark:
            marks.append(n)
    return dict(comments=comments, highlights=highlights, marks=marks, signed=_possible_signature(pdf))


def _tree(node, key, keep, root=True, seen=None, depth=0):
    """Prune only the affected name/number tree leaves. Never decode keys."""
    if not isinstance(node, D):
        return None
    if seen is None:
        seen = set()
    if depth > 64 or (node.is_indirect and node.objgen in seen):
        raise ValueError("名称树或编号树的层级异常")
    if node.is_indirect:
        seen.add(node.objgen)
    pairs = node.get(key)
    children = node.get("/Kids")
    if isinstance(pairs, A):
        if len(pairs) % 2:
            raise ValueError("名称树或编号树缺少值")
        selected = []
        for i in range(0, len(pairs), 2):
            if keep(pairs[i], pairs[i + 1]):
                selected.extend((pairs[i], pairs[i + 1]))
        if not selected:
            return None
        if len(selected) != len(pairs):
            node[key] = A(selected)
        limits = [selected[0], selected[-2]]
    elif isinstance(children, A):
        remaining = []
        bounds = []
        for child in children:
            span = _tree(child, key, keep, False, seen, depth + 1)
            if span:
                remaining.append(child)
                bounds.append(span)
        if not remaining:
            return None
        if len(remaining) != len(children):
            node.Kids = A(remaining)
        limits = [bounds[0][0], bounds[-1][1]]
    else:
        return None
    if not root or "/Limits" in node:
        node.Limits = A(limits)
    return limits


def _prune_tree(parent, name, key, keep):
    if isinstance(parent, D) and name in parent and not _tree(parent[name], key, keep):
        del parent[name]


def _content_ids(obj):
    # A few assemblers copy a page dictionary, but leave links or /P pointing
    # to the old dictionary. Require identical, nonempty indirect content
    # references and a unique page, never a visual or page-size guess.
    content = obj.get("/Contents")
    parts = list(content) if isinstance(content, A) else [content]
    if not parts or any(not isinstance(v, p.Stream) or not v.is_indirect for v in parts):
        return None
    return tuple(v.objgen for v in parts)


def _clean_actions(pdf, removed, originals):
    resolve = _resolve_destinations(pdf)
    page_ids = {o.objgen for o in originals}
    aliases = {}
    bad_names = set()
    def missing(dest):
        if isinstance(dest, D):
            dest = dest.get("/D")
        if isinstance(dest, A):
            if not len(dest):
                return False
            obj = dest[0]
            if _ref(obj) in removed:
                return True
            if isinstance(obj, D) and obj.get("/Type") == N.Page and obj.objgen not in page_ids:
                if not aliases:
                    for page in originals:
                        key = _content_ids(page)
                        if key:
                            aliases[key] = None if key in aliases else page
                target = aliases.get(_content_ids(obj))
                if target is None or target.objgen in removed:
                    return True
                dest[0] = target
            return False
        if not isinstance(dest, (p.Name, p.String)):
            return False
        if (str(dest) if isinstance(dest, p.Name) else bytes(dest)) in bad_names:
            return True
        hit = resolve(dest)
        return bool(hit and pdf.pages[hit["page"] - 1].objgen in removed)

    legacy = pdf.Root.get("/Dests")
    if isinstance(legacy, D):
        for key, dest in list(legacy.items()):
            if missing(dest):
                bad_names.add(str(key))
                del legacy[key]
    def keep_name(k, v):
        if not missing(v):
            return True
        if isinstance(k, p.String):
            bad_names.add(bytes(k))
        return False
    _prune_tree(pdf.Root.get("/Names"), "/Dests", "/Names", keep_name)

    # A numeric destination in a GoToR is a page of a different document.
    # Drop a broken local action with its continuation, never promote the
    # continuation (which might launch an external file) to primary action.
    visited = set()
    def usable(action, depth=0):
        if not isinstance(action, D):
            return True
        if action.get("/S") == N.GoTo and missing(action.get("/D")):
            return False
        if depth > 64 or (action.is_indirect and action.objgen in visited):
            return True
        if action.is_indirect:
            visited.add(action.objgen)
        nxt = action.get("/Next")
        if isinstance(nxt, A):
            tail = [a for a in nxt if usable(a, depth + 1)]
            if not tail:
                del action["/Next"]
            elif len(tail) < len(nxt):
                action.Next = A(tail)
        elif isinstance(nxt, D) and not usable(nxt, depth + 1):
            del action["/Next"]
        return True

    def clean(obj):
        if "/Dest" in obj and missing(obj.Dest):
            del obj["/Dest"]
            return False
        if "/A" in obj and not usable(obj.A):
            del obj["/A"]
            return False
        extra = obj.get("/AA")
        if isinstance(extra, D):
            for k, action in list(extra.items()):
                if not usable(action):
                    del extra[k]
        return True

    initial = pdf.Root.get("/OpenAction")
    if (not usable(initial) if isinstance(initial, D) else missing(initial)):
        _discard(pdf.Root, "/OpenAction")
    clean(pdf.Root)
    # Outline relationships are handled by the flat editor model before
    # serialization. Check retained actions, including chained navigation.
    outlines = pdf.Root.get("/Outlines")
    todo = [outlines.get("/First")] if isinstance(outlines, D) else []
    seen = set()
    while todo:
        node = todo.pop()
        if not isinstance(node, D) or node.objgen in seen:
            continue
        seen.add(node.objgen)
        clean(node)
        todo.extend([node.get("/First"), node.get("/Next")])
    return clean


def _filter_form(pdf, discarded, clean, pages, live):
    form = pdf.Root.get("/AcroForm")
    # Extracted pages from some form editors carry their original widget
    # parent and siblings but have no /AcroForm. Follow only parents of
    # widgets on surviving pages. Do not import missing sibling pages.
    fields = list(_array(form.get("/Fields"))) if isinstance(form, D) else []
    roots = {_ref(field) for field in fields}
    widgets = []
    for page in pages:
        for a in _array(page.get("/Annots")):
            if not isinstance(a, D) or a.get("/Subtype") != N.Widget or not a.is_indirect:
                continue
            widgets.append(a)
            field, ancestors = a, set()
            while isinstance(field.get("/Parent"), D) and field.Parent.is_indirect:
                if field.objgen in ancestors or len(ancestors) >= 96:
                    raise ValueError("表单字段的层级异常")
                ancestors.add(field.objgen)
                field = field.Parent
            if field.objgen not in roots and ("/FT" in field or "/Kids" in field):
                roots.add(field.objgen)
                fields.append(field)
    if not isinstance(form, D):
        if not fields:
            return
        form = pdf.make_indirect(D())
        pdf.Root.AcroForm = form
        fonts = D()
        for widget in widgets:
            ap = widget.get("/AP")
            normal = ap.get("/N") if isinstance(ap, D) else None
            resources = normal.get("/Resources") if isinstance(normal, p.Stream) else None
            available = resources.get("/Font") if isinstance(resources, D) else None
            if isinstance(available, D):
                for key, font in available.items():
                    if key not in fonts:
                        fonts[key] = font
        if "/Helv" not in fonts:
            fonts.Helv = pdf.make_indirect(D(Type=N.Font, Subtype=N.Type1,
                                             BaseFont=N.Helvetica, Encoding=N.WinAnsiEncoding))
        form.DR = D(Font=fonts)
        form.DA = p.String("/Helv 0 Tf 0 g")
    checked = set()
    def keep(field, depth=0):
        if not isinstance(field, D):
            return True
        if field.objgen in discarded:
            return False
        if (field.get("/Subtype") == N.Widget and field.is_indirect and
                field.objgen not in live and isinstance(field.get("/P"), D)):
            discarded.add(field.objgen)
            return False
        if depth > 96 or (field.is_indirect and field.objgen in checked):
            return True
        if field.is_indirect:
            checked.add(field.objgen)
        kids = field.get("/Kids")
        if isinstance(kids, A) and len(kids):
            retained = [child for child in kids if keep(child, depth + 1)]
            if not retained:
                if field.is_indirect:
                    discarded.add(field.objgen)
                return False
            if len(retained) != len(kids):
                field.Kids = A(retained)
        clean(field)
        return True
    form.Fields = A([f for f in fields if keep(f)])
    if isinstance(form.get("/CO"), A):
        form.CO = A([f for f in form.CO if _ref(f) not in discarded])

def _filter_structure(pdf, removed, discarded, indexes):
    tree = pdf.Root.get("/StructTreeRoot")
    if not isinstance(tree, D):
        return
    visited = set()

    def keep(obj, inherited=None, depth=0):
        if depth > 192:
            raise ValueError("结构树的层级异常")
        if isinstance(obj, A):
            values = []
            for item in obj:
                child = keep(item, inherited, depth + 1)
                if child is not None:
                    values.append(child)
            return A(values) if values else None
        if not isinstance(obj, D):
            return None if inherited in removed else obj
        if obj.is_indirect:
            if obj.objgen in visited:
                return None if obj.objgen in discarded else obj
            visited.add(obj.objgen)
        pg = _ref(obj.get("/Pg")) or inherited
        if obj.get("/Type") in (N.OBJR, N.MCR):
            return None if pg in removed or _ref(obj.get("/Obj")) in discarded else obj
        kids = obj.get("/K")
        if kids is not None:
            remaining = keep(kids, pg, depth + 1)
            if remaining is None:
                if obj.is_indirect:
                    discarded.add(obj.objgen)
                return None
            obj.K = remaining
        elif pg in removed:
            if obj.is_indirect:
                discarded.add(obj.objgen)
            return None
        if pg in removed:
            _discard(obj, "/Pg")
        return obj

    if "/K" in tree:
        result = keep(tree.K)
        if result is not None:
            tree.K = result
        else:
            del tree["/K"]
    _prune_tree(tree, "/ParentTree", "/Nums",
                lambda k, v: k not in indexes and _ref(v) not in discarded)
    _prune_tree(tree, "/IDTree", "/Names", lambda k, v: _ref(v) not in discarded)


def subset(pdf, order, password="", output=None):
    """Retain a nonempty, strictly increasing list of one-based page numbers."""
    from bookmark_output import _labels
    count = len(pdf.pages)
    if (not isinstance(order, list) or not order or len(order) > count or
            any(type(k) is not int or k < 1 or k > count for k in order) or
            any(a >= b for a, b in zip(order, order[1:]))):
        raise ValueError("保留的页码必须按原页序排列且不能重复")
    signed = _possible_signature(pdf)
    objects = [page.obj for page in pdf.pages]
    if len({obj.objgen for obj in objects}) != count:
        raise ValueError("存在重复的页面引用，无法安全重排")
    kept = [objects[i - 1] for i in order]
    retained_ids = {obj.objgen for obj in kept}
    removed = {obj.objgen for obj in objects} - retained_ids
    if not removed and not any(isinstance(item, D) and item.get("/Type") == N.Page
                               and item.objgen not in retained_ids for item in pdf.objects):
        return _save_pikepdf(pdf, password=password, output=output, signed=signed, keep_streams=True)
    if "/PageLabels" in pdf.Root:
        _labels(pdf, order)
    clean = _clean_actions(pdf, removed, objects)
    discarded, live, indexes, used = set(), set(), set(), set()
    dropped_links = 0
    for obj in objects:
        gone = obj.objgen in removed
        key = obj.get("/StructParents")
        if type(key) is int:
            (indexes if gone else used).add(key)
        if not gone:
            clean(obj)
        annots = _array(obj.get("/Annots"))
        remaining = []
        for a in annots:
            if not isinstance(a, D):
                remaining.append(a)
                continue
            drop = gone
            if not gone and not clean(a) and a.get("/Subtype") == N.Link:
                drop = True
                dropped_links += 1
            if a.is_indirect:
                (discarded if drop else live).add(a.objgen)
            key = a.get("/StructParent")
            if type(key) is int:
                (indexes if drop else used).add(key)
            if not drop:
                if "/P" in a and _ref(a.P) != obj.objgen:
                    a.P = obj
                remaining.append(a)
        if not gone and len(remaining) < len(annots):
            obj.Annots = A(remaining)
    discarded.difference_update(live)
    _filter_form(pdf, discarded, clean, kept, live)
    _filter_structure(pdf, removed, discarded, indexes - used)
    # Old producers sometimes leave private references to pages outside the
    # normal action, field or structure trees. Keep those references from
    # pulling the old page contents and annotations into the saved subset.
    root = pdf.Root.Pages
    for page in kept:
        page.Parent = root
    root.Kids = A(kept)
    root.Count = len(kept)
    for obj in objects:
        if obj.objgen in removed:
            for name in list(obj.keys()):
                del obj[name]
    # qpdf caches getAllPages() until reopen. Verify the reopened page count
    # against our new tree rather than the cached input count.
    return _save_pikepdf(pdf, password=password, output=output, expected_pages=len(kept),
                         signed=signed, removedLinks=dropped_links, keep_streams=True)
