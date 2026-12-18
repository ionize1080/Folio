"""Give separate PDF copies a shared navigation group without opening any action."""
import hashlib
import json
import re
from pathlib import Path

import pikepdf as p
from pikepdf import Array as A, Dictionary as D, Name as N

from contents_bundle import MAX_ITEMS, actions
from pdf_standards import _save_pikepdf


def _possible_signature(pdf):
    if "/Perms" in pdf.Root:
        return True
    # A signature value can be a direct dictionary. /FT is inheritable and
    # the terminal field need not specify it a second time.
    form = pdf.Root.get("/AcroForm")
    fields = form.get("/Fields") if isinstance(form, D) else None
    if isinstance(fields, A):
        pending = [(field, False) for field in fields]
        seen = set()
        while pending:
            field, inherited = pending.pop()
            if not isinstance(field, D):
                continue
            signature = field.FT == N.Sig if "/FT" in field else inherited
            if signature and "/V" in field:
                return True
            if field.is_indirect:
                key = (field.objgen, signature)
                if key in seen:
                    continue
                seen.add(key)
            kids = field.get("/Kids")
            if isinstance(kids, A):
                pending.extend((child, signature) for child in kids)
    # The signature need not be reachable through the form field tree.
    for obj in pdf.objects:
        if isinstance(obj, D) and (obj.get("/Type") in (N.Sig, N.DocTimeStamp)
                or "/ByteRange" in obj or (obj.get("/FT") == N.Sig and "/V" in obj)):
            return True
    return False


def _inventory(pdf):
    """Count visible items under ISO 32000-2 12.3.3, ignoring stale root counts."""
    root = pdf.Root.get("/Outlines")
    top, seen, visible = [], set(), 0
    if root is None:
        return top, 0, 0
    if not isinstance(root, D) or not root.is_indirect:
        raise ValueError("书签树结构异常")
    todo = [(root.get("/First"), True, True)]
    while todo:
        item, shown, first_level = todo.pop()
        if item is None:
            continue
        if (not isinstance(item, D) or not item.is_indirect or item.objgen in seen
                or item.objgen == root.objgen or len(seen) >= MAX_ITEMS):
            raise ValueError("书签树结构异常")
        seen.add(item.objgen)
        if first_level:
            top.append(item)
        visible += int(shown)
        count = item.get("/Count", 0)
        todo.append((item.get("/Next"), shown, first_level))
        todo.append((item.get("/First"), shown and type(count) is int and count > 0, False))
    # A few producers use the final descendant, or leave /Last on an
    # earlier sibling. Rebuild that pointer only if its target is already
    # reachable, or an otherwise empty outline points back to itself.
    if "/Last" in root:
        empty = not top and root.get("/Count", 0) == 0 and root.Last.objgen == root.objgen
        if not empty and root.Last.objgen not in seen:
            raise ValueError("书签树结构异常")
    for node in top:
        if "/Prev" in node and node.Prev.objgen not in seen:
            raise ValueError("书签树结构异常")
        if "/Parent" in node and node.Parent.objgen != root.objgen:
            raise ValueError("书签树结构异常")
    return top, len(seen), visible


def _digest(title, parts):
    data = json.dumps([title, parts], ensure_ascii=True, separators=(",", ":"))
    return "1:" + hashlib.sha256(data.encode("ascii")).hexdigest()


def _owned(group, first_page):
    """Refresh only our untouched header and simple, unchanged leaf actions."""
    stamp = group.get("/FolioNavigation")
    if not isinstance(stamp, p.String):
        return 0
    common = {"/Title", "/Parent", "/Prev", "/Next", "/F"}
    try:
        if (set(group.keys()) - common - {"/FolioNavigation", "/First", "/Last", "/Count"}
                or group.get("/F") != 2 or type(group.get("/Count")) is not int):
            return 0
        parts, link, previous = [], group.First, None
        while link is not None:
            if (len(parts) >= 100 or not isinstance(link, D) or not link.is_indirect
                    or link.Parent.objgen != group.objgen or not isinstance(link.Title, p.String)
                    or (previous is None and "/Prev" in link)
                    or (previous is not None and link.Prev.objgen != previous.objgen)):
                return 0
            if "/Dest" in link:
                if (set(link.keys()) - common - {"/Dest"} or link.get("/F") != 2
                        or not isinstance(link.Dest, A) or len(link.Dest) != 2
                        or link.Dest[0].objgen != first_page.objgen or link.Dest[1] != N.Fit):
                    return 0
                spec, new_window = "", False
            else:
                if set(link.keys()) - common - {"/A"} or "/F" in link:
                    return 0
                action = link.A
                if (not isinstance(action, D) or set(action.keys()) - {"/S", "/D", "/F", "/NewWindow"}
                        or action.S != N.GoToR or action.D != A([0, N.Fit])
                        or not isinstance(action.F, D) or action.F.Type != N.Filespec
                        or set(action.F.keys()) != {"/Type", "/F", "/UF"}
                        or not isinstance(action.F.F, p.String) or not isinstance(action.F.UF, p.String)
                        or str(action.F.F) != str(action.F.UF)
                        or ("/NewWindow" in action and action.NewWindow is not True)):
                    return 0
                spec, new_window = str(action.F.UF), action.get("/NewWindow", False)
            parts.append([str(link.Title), spec, new_window])
            previous, link = link, link.get("/Next")
        if (not parts or previous.objgen != group.Last.objgen or abs(group.Count) != len(parts)
                or str(stamp) != _digest(str(group.Title), parts)):
            return 0
        return len(parts)
    except (AttributeError, TypeError, ValueError, KeyError, p.PdfError):
        return 0


def _inspect(pdf):
    if not len(pdf.pages):
        return {"status": "invalid"}, []
    info = {"pages": len(pdf.pages)}
    if pdf.is_encrypted:
        return {**info, "status": "locked"}, []
    if _possible_signature(pdf):
        return {**info, "status": "signed"}, []
    try:
        top, total, visible = _inventory(pdf)
    except (ValueError, AttributeError, TypeError):
        return {**info, "status": "outline"}, []
    previous = [i for i, entry in enumerate(top) if _owned(entry, pdf.pages[0].obj)]
    return {**info, "status":"ready", "bookmarks":total, "visible":visible,
            "previous":previous[0] if len(previous) == 1 else None}, top


def _chain(parent, children):
    parent.First, parent.Last = children[0], children[-1]
    for i, item in enumerate(children):
        item.Parent = parent
        if i:
            item.Prev = children[i-1]
        elif "/Prev" in item:
            del item.Prev
        if i+1 < len(children):
            item.Next = children[i+1]
        elif "/Next" in item:
            del item.Next


def _write(pdf, args, info, top):
    files, index, options = args["files"], args["index"], args["options"]
    if (not 2 <= len(files) <= 100 or type(index) is not int or not 0 <= index < len(files)
            or any(not re.fullmatch(r'[^\\/:*?"<>|\x00-\x1f]+\.pdf', item["file"], re.I)
                   or not item["title"].strip() for item in files)):
        raise ValueError("跨文件导航参数无效")
    root = pdf.Root.get("/Outlines")
    if root is None:
        root = pdf.make_indirect(D(Type=N.Outlines))
        pdf.Root.Outlines = root
    visible, total = info["visible"], info["bookmarks"]
    updated = options["update"] and info["previous"] is not None
    if updated:
        old = top.pop(info["previous"])
        total -= abs(old.Count) + 1
        visible -= 1 + max(0, old.Count)
    if total + 1 + len(files) > MAX_ITEMS:
        raise ValueError("书签数量无效（最多 200,000 条）")
    title = options["title"]
    new_window = options.get("newWindow") is True
    # Remote explicit destinations begin with a zero-based page integer.
    # The active file instead uses its own page object and no file action.
    entries = [dict(page=1 if i != index else None, fileIndex=i, mode="Fit", args=[])
               for i in range(len(files))]
    actions(pdf, files, entries, new_window)
    parts, children = [], []
    for i, (file, row) in enumerate(zip(files, entries)):
        child = pdf.make_indirect(D(Title=p.String(file["title"])))
        if i == index:
            child.Dest = A([pdf.pages[0].obj, N.Fit])
            child.F = 2
        else:
            child.A = row["action"]
        parts.append([file["title"], file["file"] if i != index else "", i != index and new_window])
        children.append(child)
    group = pdf.make_indirect(D(Title=p.String(title), F=2, Count=len(children),
                                FolioNavigation=p.String(_digest(title, parts))))
    _chain(group, children)
    at = len(top) if options.get("last") else 0
    top.insert(at, group)
    _chain(root, top)
    root.Count = visible + len(children) + 1
    if options.get("show"):
        pdf.Root.PageMode = N.UseOutlines
    result = _save_pikepdf(pdf, output=args["output"], min_version="1.7", keep_streams=True)
    # Do not publish a folder if the writer lost an existing bookmark, moved
    # a jump or changed the Unicode file specification.
    with p.open(args["output"]) as saved:
        entries, actual, shown = _inventory(saved)
        if (actual != total + len(children) + 1 or shown != saved.Root.Outlines.Count
                or len(entries) != len(top) or _owned(entries[at], saved.pages[0].obj) != len(children)):
            raise ValueError("跨文件书签校验失败")
    return {**result, "updated":updated, "links":len(children)-1}


def _control_targets(pdf, args, info):
    if args.get("labels") is True and "/PageLabels" in pdf.Root:
        # No guessing physical page numbers when a logical label tree is
        # malformed or too large to transfer with a batch preview.
        info["labels"] = False
        try:
            from pdf_standards import _read_page_label_ranges, format_page_label
            ranges = _read_page_label_ranges(pdf)
            if ranges and len(pdf.pages) <= 200000:
                labels, index, total = [], 0, 0
                for page in range(1, len(pdf.pages)+1):
                    while index+1 < len(ranges) and ranges[index+1]["startPage"] <= page:
                        index += 1
                    entry = ranges[index]
                    delta = page - entry["startPage"]
                    label = str(page) if delta < 0 else format_page_label(
                        entry["style"], entry["start"] + delta, entry["prefix"])
                    total += len(label)
                    if total > 4194304:
                        break
                    labels.append(label)
                else:
                    info["labels"] = labels
        except (p.PdfError, ValueError, TypeError, OverflowError, RuntimeError):
            pass
    if args.get("resolveNames") is True and ("/Dests" in pdf.Root or "/Names" in pdf.Root):
        from bookmark_sources import _resolve_destinations
        catalog = []
        try:
            _resolve_destinations(pdf, catalog)
            info["reserved"] = catalog
        except (p.PdfError, ValueError, TypeError, OverflowError, RuntimeError):
            pass


def process(args):
    preview = "output" not in args
    repair = args.get("repairXref") is True and (preview or "imported" in args)
    source = Path(args["input"])
    if repair:
        import io
        from qpdf_tools import _rebuild_xref
        source = io.BytesIO()
        _rebuild_xref(args, buffer=source)
    try:
        with p.open(source, attempt_recovery=not repair) as pdf:
            info, top = _inspect(pdf)
            if repair:
                info["repaired"] = True
            if preview:
                if info["status"] == "ready":
                    _control_targets(pdf, args, info)
                return info
            if info["status"] != "ready":
                raise ValueError("源文件已更改，请重新预览")
            if "imported" in args:
                from bookmark_import import write_import
                return write_import(pdf, args, info, top)
            return _write(pdf, args, info, top)
    except p.PasswordError:
        if preview:
            return {"status":"locked"}
        raise
    except p.PdfError:
        if preview:
            if not repair and args.get("checkIndex") is True:
                from qpdf_tools import can_rebuild_xref
                return {"status":"invalid", "canRepair":can_rebuild_xref(source)}
            return {"status":"invalid"}
        raise
    except OSError:
        if preview:
            return {"status":"invalid"}
        raise
