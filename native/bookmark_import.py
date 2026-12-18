"""Import local destinations into a new PDF copy, never executing bookmark actions."""
from collections import defaultdict
from decimal import Decimal
import re

import pikepdf as p
from pikepdf import Array as A, Dictionary as D, Name as N

from bookmark_output import valid_destination
from contents_bundle import MAX_ITEMS
from pdf_standards import _save_pikepdf


def _structure(rows, pages):
    # The exchange worker sends preorder rows. Only headings or explicit local
    # destinations cross the native boundary, including resolved named views.
    parents, path = [], []
    children = defaultdict(list)
    for i, row in enumerate(rows):
        if not isinstance(row, list) or len(row) != 7:
            raise ValueError("书签数据无效")
        depth, title, page, mode, args, flags, color = row
        if (type(depth) is not int or not 0 <= depth <= len(path)
                or not isinstance(title, str) or len(title) > 32768
                or type(flags) is not int or not 0 <= flags < 8
                or not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color)):
            raise ValueError("书签数据无效")
        if page is None:
            if mode is not None or args != []:
                raise ValueError("跳转目标无效")
        elif not valid_destination(page, pages, mode, args):
            raise ValueError("跳转目标无效")
        del path[depth:]
        parent = path[-1] if path else -1
        parents.append(parent)
        children[parent].append(i)
        path.append(i)
    counts = [0] * (len(rows) + 1)
    for i in reversed(range(len(rows))):
        if not rows[i][5] & 4:
            counts[i] = -counts[i]
        counts[parents[i]] += 1 + max(0, counts[i])
    return children, counts


def _same(item, row, count, pages):
    _, title, page, mode, args, flags, color = row
    if ("/A" in item or str(item.Title) != title or item.get("/F", 0) != flags & 3
            or item.get("/Count", 0) != count
            or [round(float(c)*255) for c in item.C] != list(bytes.fromhex(color[1:]))):
        return False
    if page is None:
        return "/Dest" not in item
    dest = item.Dest
    if (len(dest) != len(args) + 2 or dest[0].objgen != pages[page-1].objgen
            or dest[1] != N("/" + mode)):
        return False
    for j, expected in enumerate(args, 2):
        actual = dest[j]
        if (actual is None) != (expected is None):
            return False
        if expected is not None and abs(float(actual) - expected) > 1e-7:
            return False
    return True


def write_import(pdf, args, info, top):
    from bookmark_binding import _chain, _inventory
    rows, options = args["imported"], args["options"]
    position = options.get("position")
    if position not in ("append", "prepend", "replace"):
        raise ValueError("插入位置无效")
    replace = position == "replace"
    previous = 0 if replace else info["bookmarks"]
    if not isinstance(rows, list) or not rows or len(rows) + previous > MAX_ITEMS:
        raise ValueError("书签数量无效（最多 200,000 条）")
    children, counts = _structure(rows, len(pdf.pages))
    if replace:
        top = []
    root = pdf.Root.get("/Outlines")
    if root is None or replace:
        root = pdf.make_indirect(D(Type=N.Outlines))
        pdf.Root.Outlines = root
    pages = [page.obj for page in pdf.pages]
    items = []
    for i, (_, title, page, mode, coords, flags, color) in enumerate(rows):
        node = pdf.make_indirect(D(Title=p.String(title)))
        if flags & 3:
            node.F = flags & 3
        node.C = A([n / 255 for n in bytes.fromhex(color[1:])])
        if page is not None:
            # Preserve fractional coordinates beyond pikepdf's default
            # float precision. Zero and null have different PDF meanings.
            values = [Decimal(str(v)) if type(v) is float else v for v in coords]
            node.Dest = A([pages[page-1], N("/" + mode), *values])
        if counts[i]:
            node.Count = counts[i]
        items.append(node)
    for parent, indices in children.items():
        if parent >= 0:
            _chain(items[parent], [items[i] for i in indices])
    at = len(top) if position == "append" else 0
    top[at:at] = [items[i] for i in children[-1]]
    _chain(root, top)
    root.Count = counts[-1] + (0 if replace else info["visible"])
    if options.get("show") is True:
        pdf.Root.PageMode = N.UseOutlines
    result = _save_pikepdf(pdf, output=args["output"], min_version="1.4", keep_streams=True)
    # Validate the published tree and every imported target after reopening.
    with p.open(args["output"]) as saved:
        roots, total, visible = _inventory(saved)
        if (total != previous + len(rows) or visible != saved.Root.Outlines.Count
                or len(roots) != len(top)):
            raise ValueError("批量书签校验失败")
        pages = [page.obj for page in saved.pages]
        todo = [(roots[at+j], idx, saved.Root.Outlines) for j, idx in enumerate(children[-1])]
        while todo:
            item, i, parent = todo.pop()
            if (not isinstance(item, D) or item.Parent.objgen != parent.objgen
                    or not _same(item, rows[i], counts[i], pages)):
                raise ValueError("批量书签校验失败")
            child = item.get("/First")
            for idx in children.get(i, ()):
                if not isinstance(child, D):
                    raise ValueError("批量书签校验失败")
                todo.append((child, idx, item))
                child = child.get("/Next")
            if child is not None:
                raise ValueError("批量书签校验失败")
    return {**result, "imported":len(rows)}
