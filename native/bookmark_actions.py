"""Convert selected file references into HTTP(S) actions on a PDF copy.

The source path is a PDF file specification, never an instruction to open a
file. No path is resolved on this machine and no resource is requested.
"""
from decimal import Decimal
import re
from urllib.parse import quote, quote_from_bytes, unquote, urlsplit

import pikepdf as p
from pikepdf import Array as A, Dictionary as D, Name as N

from bookmark_binding import _possible_signature
from pdf_standards import _save_pikepdf


_UNSAFE = re.compile(r"[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]")
_BAD_BASE = "请输入不含账号、查询或片段的 HTTP 或 HTTPS 根网址"


def web_root(text):
    text = str(text or "").strip()
    try:
        if not text or len(text) > 4096 or _UNSAFE.search(text) or any(c in text for c in "\\?#"):
            raise ValueError
        url = urlsplit(text)
        if (url.scheme not in ("https", "http") or not url.hostname or "@" in url.netloc
                or "%" in url.netloc or url.netloc.endswith(":")):
            raise ValueError
        host = url.hostname.encode("idna").decode("ascii").lower()
        if ":" in host:
            host = "[" + host + "]"
        elif (not re.fullmatch(r"[a-z0-9._-]+", host) or ".." in host or host.startswith(".")):
            raise ValueError
        port = "" if url.port is None else ":" + str(url.port)
        parts = []
        for item in url.path.strip("/").split("/"):
            segment = unquote(item, errors="strict")
            if segment in (".", "..") or _UNSAFE.search(segment) or any(c in segment for c in "/\\"):
                raise ValueError
            if segment:
                parts.append(quote(segment, safe=""))
        return url.scheme + "://" + host + port + "/" + "".join(x + "/" for x in parts)
    except (ValueError, UnicodeError):
        raise ValueError(_BAD_BASE) from None


def file_spec(spec):
    """7.11.3. Prefer UF and leave embedded files and other file systems intact."""
    if isinstance(spec, D):
        if any(k in spec for k in ("/FS", "/EF", "/RF", "/EP")):
            return ""
        spec = spec.get("/UF", spec.get("/F"))
    if not isinstance(spec, p.String):
        return ""
    path = str(spec)
    if not path or len(path) > 4096 or _UNSAFE.search(path):
        return ""
    return path


def path_parts(path):
    # Accept DOS spelling in legacy PDFs and the corresponding /C/... path.
    path = path.replace("\\", "/")
    drive = re.match(r"^/?([a-zA-Z]):(?:/|$)", path)
    if drive:
        path = "/" + drive[1].upper() + "/" + path[drive.end():]
    if ":" in path or _UNSAFE.search(path):
        raise ValueError
    prefix = "//" if path.startswith("//") else "/" if path.startswith("/") else ""
    parts = []
    for segment in path.split("/"):
        if segment in ("", "."):
            continue
        if segment == ".." and parts and parts[-1] != "..":
            parts.pop()
        else:
            parts.append(segment)
    return prefix, parts


def _match_path(path, root, basename):
    prefix, segments = path_parts(path)
    if not segments or path.endswith(("/", "\\")) or segments[-1] == "..":
        return []
    if basename:
        return segments[-1:]
    if root is not None:
        start, folders = root
        if start != prefix or len(segments) <= len(folders):
            return []
        # Windows drive and UNC paths are normally case-insensitive.
        fold = start == "//" or start == "/" and folders and re.fullmatch("[a-zA-Z]", folders[0])
        if any(a != b and (not fold or a.casefold() != b.casefold()) for a, b in zip(segments, folders)):
            return []
        segments = segments[len(folders):]
    elif prefix:
        return []
    return [] if ".." in segments else segments


def _number(value):
    if type(value) not in (int, Decimal) or abs(value) > 1e10:
        raise ValueError
    result = format(Decimal(value), "f")
    return result.rstrip("0").rstrip(".") if "." in result else result


def fragment(action):
    # 12.6.4.3 numbers pages from zero. Annex O.2 numbers them from one.
    if action.S == N.Launch:
        return "", False
    dest = action.get("/D")
    if "/SD" in action:
        sd = action.SD
        if isinstance(sd, A) and len(sd) and isinstance(sd[0], p.String) and bytes(sd[0]):
            return "#structelem=" + quote_from_bytes(bytes(sd[0]), safe=""), True
        raise ValueError
    if isinstance(dest, (N, p.String)):
        data = bytes(dest)[1:] if isinstance(dest, N) else bytes(dest)
        if not data or len(data) > 4096:
            raise ValueError
        return "#nameddest=" + quote_from_bytes(data, safe=""), False
    if (not isinstance(dest, A) or len(dest) < 2 or type(dest[0]) is not int
            or not 0 <= dest[0] < 2**31 or not isinstance(dest[1], N)):
        raise ValueError
    result = "#page=" + str(dest[0] + 1)
    mode = str(dest[1])[1:]
    if mode in ("Fit", "FitB"):
        return result + "&view=" + mode, False
    if mode in ("FitH", "FitV", "FitBH", "FitBV"):
        position = "" if len(dest) < 3 or dest[2] is None else "," + _number(dest[2])
        return result + "&view=" + mode + position, False
    if mode == "XYZ":
        # Zoom offsets use a top-left origin. The remote page's geometry is
        # unknown. Keep the zoom and report omitted offsets in the preview.
        if len(dest) >= 5 and dest[4] is not None and dest[4] > 0:
            result += "&zoom=" + _number(dest[4] * 100)
        return result, any(dest[i] is not None for i in range(2, min(4, len(dest))))
    if mode == "FitR":
        return result, True
    raise ValueError


def _owners(pdf, scope):
    from contents_bundle import MAX_ITEMS, outlines
    if scope in ("both", "bookmarks"):
        for node, depth in outlines(pdf, [MAX_ITEMS]):
            yield node, None, depth
    if scope in ("both", "links"):
        seen = set()
        for number, page in enumerate(pdf.pages, 1):
            annots = page.obj.get("/Annots")
            if not isinstance(annots, A):
                continue
            for item in annots:
                if not isinstance(item, D) or item.get("/Subtype") != N.Link:
                    continue
                if item.is_indirect:
                    if item.objgen in seen:
                        continue
                    seen.add(item.objgen)
                yield item, number, 0


def convert_files(pdf, opts, password="", output=None):
    base = web_root(opts.get("webRoot"))
    flat = bool(opts.get("flatten"))
    prefix = str(opts.get("fileRoot") or "").strip()
    try:
        root = path_parts(prefix) if prefix and not flat else None
    except ValueError:
        raise ValueError("原文件夹应为目录路径，不能是网址") from None
    scope = opts.get("scope", "both")
    if scope not in ("both", "bookmarks", "links"):
        raise ValueError("处理范围无效")
    preview = opts.get("preview")
    items = []
    bookmarks = links = unmatched = unsupported = partial = 0
    for owner, page, depth in _owners(pdf, scope):
        action = owner.get("/A")
        if not isinstance(action, D) or action.get("/S") not in (N.Launch, N.GoToR):
            continue
        # The same action can be shared with an unrelated OpenAction, outline
        # or annotation. Only replace the selected owner's reference.
        if ("/Dest" in owner or "/Next" in action or any(k in action for k in ("/Win", "/Unix", "/Mac"))
                or (action.S == N.Launch and any(k in action for k in ("/P", "/O", "/D")))):
            unsupported += 1
            continue
        path = file_spec(action.get("/F"))
        if not path:
            unsupported += 1
            continue
        if opts.get("pdfOnly", True) and not path.lower().endswith(".pdf"):
            unmatched += 1
            continue
        try:
            segments = _match_path(path, root, flat)
            if not segments:
                unmatched += 1
                continue
            url = base + "/".join(quote(part, safe="") for part in segments)
            if opts.get("keepTarget", True):
                target, simplified = fragment(action)
                url += target
                partial += int(simplified)
        except (TypeError, ValueError, OverflowError):
            unsupported += 1
            continue
        if page is None:
            bookmarks += 1
        else:
            links += 1
        if preview:
            if len(items) < 120:
                title = owner.get("/Title" if page is None else "/Contents")
                items.append(dict(title=str(title)[:512] if isinstance(title, p.String) else "",
                                  path=path, url=url, page=page, depth=depth))
        else:
            owner.A = D(S=N.URI, URI=p.String(url.encode("ascii")))
    stats = dict(count=bookmarks+links, bookmarks=bookmarks, links=links, items=items, partial=partial,
                 skipped=unmatched+unsupported, unmatched=unmatched, unsupported=unsupported)
    if preview or not stats["count"]:
        return dict(stats, signed=_possible_signature(pdf))
    return _save_pikepdf(pdf, password=password, output=output, keep_streams=True, **stats)


def _uri_text(value):
    if not isinstance(value, p.String):
        return ""
    data = bytes(value)
    if len(data) > 32768:
        return ""
    if data.startswith(b"\xfe\xff"):
        return str(value)
    try:
        return data.decode("utf-8-sig")
    except UnicodeError:
        return str(value)


def link_target(pdf, action, repair=False):
    """Return only the data needed to rebuild a simple external destination."""
    from urllib.parse import urljoin
    from bookmark_sources import MODES, view_args
    kind = action.get("/S")
    if "/Next" in action:
        return
    if kind == N.URI:
        if action.get("/IsMap"):
            return
        uri = _uri_text(action.get("/URI")).rstrip("\x00").strip()
        if not uri or _UNSAFE.search(uri) or "\\" in uri:
            return
        catalog_uri = pdf.Root.get("/URI")
        try:
            if isinstance(catalog_uri, D):
                uri = urljoin(_uri_text(catalog_uri.get("/Base")), uri)
            repaired = False
            if repair:
                # Only a bare DNS-like host or an explicit HTTP scheme missing
                # its slashes. Never reinterpret e-mail, file paths or scripts.
                match = re.fullmatch(r"(?:(https?):/{0,1})?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+"
                                     r"([a-z]{2,24})(?::\d+)?(?:[/?#][^\s]*)?)", uri, re.I | re.ASCII)
                if match and match[3].lower() not in {"pdf","txt","zip","png","jpg","html","htm","doc","docx","xml"}:
                    uri = (match[1] or "https") + "://" + match[2]
                    repaired = True
            parsed = urlsplit(uri)
            if parsed.scheme in ("tel", "mailto") and parsed.path and not parsed.netloc and len(uri) <= 8192:
                return dict(kind="external", external=True, actionType="URI", uri=uri)
            if (len(uri) > 8192 or parsed.scheme not in ("https", "http", "ftp")
                    or "@" in parsed.netloc or not parsed.hostname or parsed.port == 0
                    or any(c.isspace() for c in parsed.netloc) or _UNSAFE.search(uri) or "\\" in uri):
                return
            parsed.hostname.encode("idna")
        except (ValueError, UnicodeError):
            return
        return dict(kind="external", external=True, actionType="URI", uri=uri,
                    **({"repaired": True} if repaired else {}))
    if kind != N.GoToR or "/SD" in action:
        return
    file = file_spec(action.get("/F"))
    if not file.lower().endswith(".pdf") or len(file) > 2048 or re.search(r'[:*?"<>|]', file):
        return
    if file.startswith(("/", "\\")):
        return
    d = action.get("/D")
    if isinstance(d, p.String) and 0 < len(bytes(d)) <= 4096:
        destination = dict(bytes=list(bytes(d)))
    elif isinstance(d, N) and re.fullmatch(r"[\x20-\x7e]{1,1024}", str(d)[1:]) and "#" not in str(d):
        destination = dict(legacy=str(d)[1:])
    elif (isinstance(d, A) and len(d) >= 2 and type(d[0]) is int and 0 <= d[0] < 2**31
          and isinstance(d[1], N) and (mode := str(d[1])[1:]) in MODES):
        args = view_args(d, mode)
        if args is None:
            return
        destination = dict(page=d[0]+1, mode=mode, args=args)
    else:
        return
    remote = dict(file=file, destination=destination)
    if type(action.get("/NewWindow")) is bool:
        remote["newWindow"] = action.NewWindow
    return dict(kind="external", external=True, actionType="GoToR", remote=remote)
