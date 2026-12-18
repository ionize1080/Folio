"""Associate existing bookmarks with files selected in the desktop picker."""
import re
import unicodedata
from pathlib import PurePosixPath

import pikepdf as p
from pikepdf import Dictionary as D, Name as N, Array as A

from contents_bundle import MAX_ITEMS, outlines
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


def _link(pdf, args):
    files, targets = args["files"], args["targets"]
    if not files or len(files) > 1000 or not targets or len(targets) > MAX_ITEMS:
        raise ValueError(_STALE)
    specs = [_spec(pdf, f) for f in files]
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
            if document:
                action = D(S=N.GoToR, F=spec, D=A([page-1, N.Fit]))
                if args.get("newWindow"):
                    action.NewWindow = True
            else:
                # Never copy platform-specific options or command arguments.
                action = D(S=N.Launch, F=spec)
            actions[key] = pdf.make_indirect(action)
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
