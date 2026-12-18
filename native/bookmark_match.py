"""Create or associate bookmarks with files selected in the desktop picker."""
import re
import unicodedata
from pathlib import PurePosixPath

import pikepdf as p
from pikepdf import Dictionary as D, Name as N, Array as A

from contents_bundle import MAX_ITEMS, outlines
from bookmark_binding import _inventory, _chain
from pdf_standards import _save_pikepdf


_DOCUMENTS = set("pdf doc docx xls xlsx ppt pptx odt ods odp rtf txt csv md jpg jpeg png tif tiff webp bmp gif".split())
_STALE = "书签或目标文件已变化，请重新匹配"


def _inspect(path):
    try:
        with p.open(path) as pdf:
            pages = len(pdf.pages)
            return dict(pages=pages, invalid=not pages)
    except p.PasswordError:
        return dict(locked=True)
    except (OSError, p.PdfError, ValueError, RuntimeError, OverflowError):
        return dict(invalid=True)


def _title(value):
    # Match the display text. The source title string and language spans survive.
    return unicodedata.normalize("NFC", re.sub(r"\x1b[a-zA-Z]{2}(?:[a-zA-Z]{2})?\x1b", "", str(value)))


def _spec(pdf, f):
    path = f["file"]
    ext = PurePosixPath(path).suffix.lower().lstrip(".")
    if (not path or path.startswith("/") or ext not in _DOCUMENTS or len(path) > 2048
            or re.search(r'[:\\*?"<>|\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]', path)):
        raise ValueError("关联文件路径无效或过长")
    return pdf.make_indirect(D(Type=N.Filespec, F=p.String(path),
                               UF=p.String(b"\xfe\xff"+path.encode("utf-16-be")))), ext == "pdf"


def _action(pdf, spec, document, page, new_window):
    if document:
        action = D(S=N.GoToR, F=spec, D=A([page-1, N.Fit]))
        if new_window:
            action.NewWindow = True
    else:
        # Never copy platform-specific options or command arguments.
        action = D(S=N.Launch, F=spec)
    return pdf.make_indirect(action)


def _append(pdf, args, specs):
    files, targets = args["files"], args["targets"]
    top, total, visible = _inventory(pdf)
    if total != args["total"] or len(targets) != len(files):
        raise ValueError(_STALE)
    root = pdf.Root.get("/Outlines")
    if root is None:
        root = pdf.make_indirect(D(Type=N.Outlines))
        pdf.Root.Outlines = root
    groups = {(): (root, top)}
    title = args.get("group", "")
    prefix = (title,) if title else ()
    used = set()
    count = 0

    def add(parent, label):
        nonlocal count
        count += 1
        if (total + count > MAX_ITEMS or not isinstance(label, str) or not label.strip()
                or len(label) > 1024 or re.search(r"[\x00-\x1f\x7f-\x9f]", label)):
            raise ValueError(_STALE)
        entry = pdf.make_indirect(D(Title=p.String(label)))
        groups[parent][1].append(entry)
        return entry

    for row in targets:
        idx, page = row["fileIndex"], row["page"]
        if (type(idx) is not int or not 0 <= idx < len(files) or idx in used
                or type(page) is not int or not 1 <= page <= files[idx]["pages"]):
            raise ValueError(_STALE)
        used.add(idx)
        path = ()
        folders = files[idx].get("folders", [])
        if not isinstance(folders, list) or len(folders) > 128:
            raise ValueError(_STALE)
        for folder in prefix + tuple(folders):
            key = path + (folder,)
            if key not in groups:
                group = add(path, folder)
                group.F = 2
                groups[key] = (group, [])
            path = key
        item = add(path, row["title"])
        item.A = _action(pdf, *specs[idx], page, args.get("newWindow"))

    # Child groups are created after their parents. Compute visible counts
    # bottom-up without expanding collapsed branches in the original file.
    for key in reversed(groups):
        node, children = groups[key]
        _chain(node, children)
        if key:
            node.Count = sum(1 + c.get("/Count", 0) for c in children)
    root.Count = visible + count
    if not total and "/PageMode" not in pdf.Root:
        pdf.Root.PageMode = N.UseOutlines
    result = _save_pikepdf(pdf, output=args["output"], keep_streams=True, min_version="1.7", count=len(used))
    with p.open(args["output"], access_mode=p.AccessMode.mmap) as check:
        saved_top, actual, shown = _inventory(check)
        if (actual != total + count or len(saved_top) != len(top)
                or shown != visible + count or shown != check.Root.Outlines.Count):
            raise ValueError("跨文件书签校验失败")
    return result


def _link(pdf, args):
    files, targets = args["files"], args["targets"]
    if not files or len(files) > 1000 or not targets or len(targets) > MAX_ITEMS:
        raise ValueError(_STALE)
    specs = [_spec(pdf, f) for f in files]
    if args.get("append") is True:
        return _append(pdf, args, specs)
    nodes = [node for node, _ in outlines(pdf, [MAX_ITEMS])]
    if len(nodes) != args["total"]:
        raise ValueError(_STALE)
    seen, actions = set(), {}
    for row in targets:
        idx, file, page = row["index"], row["fileIndex"], row["page"]
        if (type(idx) is not int or not 0 <= idx < len(nodes) or idx in seen
                or type(file) is not int or not 0 <= file < len(files)
                or type(page) is not int or not 1 <= page <= files[file]["pages"]):
            raise ValueError(_STALE)
        seen.add(idx)
        item = nodes[idx]
        old = item.get("/A")
        if (_title(item.get("/Title", "")) != _title(row["title"])
                or (old is not None and (not isinstance(old,D) or "/Next" in old
                    or old.get("/S") not in (N.GoTo, N.GoToR, N.URI, N.Launch) or "/Dest" in item))):
            raise ValueError(_STALE)
        spec, document = specs[file]
        key = (file, page)
        if key not in actions:
            actions[key] = _action(pdf, spec, document, page, args.get("newWindow"))
        if "/Dest" in item:
            del item["/Dest"]
        if isinstance(item.get("/N"), A):
            del item["/N"]
        item.A = actions[key]
    return _save_pikepdf(pdf, output=args["output"], keep_streams=True, min_version="1.7", count=len(seen))


def process(args):
    if args.get("mode") == "inspect":
        return dict(files=[_inspect(path) for path in args["files"]])
    if args.get("mode") != "save":
        raise ValueError("未知书签操作")
    with p.open(args["input"], access_mode=p.AccessMode.mmap) as pdf:
        return _link(pdf, args)
