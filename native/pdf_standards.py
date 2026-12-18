"""ISO 32000-2:2020 & ISO 32000-1:2008 document standards utilities.

Implements:
- Page Labels number trees (ISO 32000-2 §12.4.2, Table 161)
- Viewer Preferences, PageLayout, PageMode & OpenAction (§12.2, §7.7.2)
- Embedded Files & Associated Files /AF (§7.11, §14.13, PDF20_AN002-AF)
- True Content Redaction & Document Sanitization (§12.5.6.23, §14.3.2)
- Digital Signature & ByteRange Inspection (§12.8, Table 255)
- Annotations & Comments Summary / Export (§12.5)
- Form & Annotation Flattening (§12.5, §12.7)
- Document Standards & Health Summary
"""
import base64
import csv
import hashlib
import io
import mimetypes
import re
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import fitz
import pikepdf
from associated_files import (archive_part, arrays as association_arrays,
                              comparison_name, distinct_name, unlink as unlink_associations)

MAX_ATTACHMENT_BYTES = 64 * 1024 * 1024
MAX_EXPORT_BYTES = 256 * 1024 * 1024
MAX_OUTPUT_PDF_BYTES = 160 * 1024 * 1024

VALID_LABEL_STYLES = ("D", "R", "r", "A", "a", "")
VALID_PAGE_LAYOUTS = (
    "SinglePage",
    "OneColumn",
    "TwoColumnLeft",
    "TwoColumnRight",
    "TwoPageLeft",
    "TwoPageRight",
)
VALID_PAGE_MODES = (
    "UseNone",
    "UseOutlines",
    "UseThumbs",
    "FullScreen",
    "UseOC",
    "UseAttachments",
)
VALID_DIRECTIONS = ("L2R", "R2L")
VALID_NON_FS_MODES = ("UseNone", "UseOutlines", "UseThumbs", "UseOC")
VALID_PRINT_SCALINGS = ("AppDefault", "None")
VALID_DUPLEX = ("Simplex", "DuplexFlipShortEdge", "DuplexFlipLongEdge")
VALID_AF_RELATIONSHIPS = (
    "Source",
    "Data",
    "Alternative",
    "Supplement",
    "EncryptedPayload",
    "FormData",
    "Schema",
    "Unspecified",
)

PII_PATTERNS = {
    "email": r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}",
    "phone": r"(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d{9}(?!\d)|(?<!\d)(?:\+1[-\s]?)?\(?\d{3}\)?[-\s.]\d{3}[-\s.]\d{4}(?!\d)",
    "idcard": r"(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)",
    "bankcard": r"(?<!\d)(?:4\d{12}(?:\d{3})?|5[1-5]\d{14}|62\d{14,17})(?!\d)",
}


MAX_LABEL_DIGITS = 65_536


def _to_roman(n):
    if n < 1 or n // 1000 > MAX_LABEL_DIGITS:
        return str(n)
    table = (
        (1000, "M"), (900, "CM"), (500, "D"), (400, "CD"),
        (100, "C"), (90, "XC"), (50, "L"), (40, "XL"),
        (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I"),
    )
    out = []
    for value, sym in table:
        count, n = divmod(n, value)
        out.append(sym * count)
    return "".join(out)


def _to_alpha(n):
    """ISO 32000-2 §12.4.2: A-Z for 1..26, AA-ZZ for 27..52, AAA-ZZZ, etc."""
    if n < 1:
        return ""
    idx = (n - 1) % 26
    repeat = ((n - 1) // 26) + 1
    # Bound materialisation of untrusted /St values. Never alias an earlier label.
    return chr(65 + idx) * repeat if repeat <= MAX_LABEL_DIGITS else str(n)


def format_page_label(style, value, prefix=""):
    prefix = prefix or ""
    if not style:
        return prefix
    if style == "D":
        num = str(value)
    elif style == "R":
        num = _to_roman(value)
    elif style == "r":
        num = _to_roman(value).lower()
    elif style == "A":
        num = _to_alpha(value)
    elif style == "a":
        num = _to_alpha(value).lower()
    else:
        num = str(value)
    return prefix + num


def _save_pikepdf(pdf, password="", *, min_version="", output=None, keep_streams=False, expected_pages=None, **info):
    count = len(pdf.pages) if expected_pages is None else expected_pages
    options = {"encryption": bool(pdf.is_encrypted)}
    if keep_streams:
        # Outline-only operations must not repair or reserialize a source
        # XMP packet, or decode page streams just to add navigation.
        options.update(fix_metadata_version=False, stream_decode_level=pikepdf.StreamDecodeLevel.none)
    if min_version:
        options["min_version"] = min_version
    if output:
        # NativeBridge owns this fresh temporary file. The renderer never
        # provides a path. Verify the complete PDF before offering a copy.
        path = Path(output)
        with path.open("xb") as stream:
            pdf.save(stream, **options)
            size = stream.tell()
        if size > 1024**3:
            raise ValueError("保存文件大小无效")
        with pikepdf.open(path, password=password) as check:
            if len(check.pages) != count:
                raise ValueError("页数校验失败")
        return {"pdfCopy": True, "extension": "pdf", "size": size, "pages": count, **info}
    buf = io.BytesIO()
    pdf.save(buf, **options)
    data = buf.getvalue()
    if len(data) > MAX_OUTPUT_PDF_BYTES:
        raise ValueError("结果超过 160 MB")
    with pikepdf.open(io.BytesIO(data), password=password) as check:
        if len(check.pages) != count:
            raise ValueError("页数校验失败")
    return {
        "bytes": base64.b64encode(data).decode("ascii"),
        "extension": "pdf",
        "size": len(data),
        "pages": count,
        **info,
    }


def _safe_filename(name, fallback="attachment.bin"):
    raw = Path(str(name or "").replace("\\", "/")).name.strip()
    raw = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", raw).strip(" .")
    if not raw:
        return fallback
    if re.fullmatch(r"(?i)(con|prn|aux|nul|(?:com|lpt)[1-9¹²³])", raw.split(".")[0].rstrip()):
        raw = "_" + raw
    suffix = Path(raw).suffix[:32]
    return (Path(raw).stem[:180-len(suffix)] + suffix).rstrip(" .") or fallback


def _pdf_date_now():
    return datetime.now(timezone.utc).strftime("D:%Y%m%d%H%M%SZ")


def _parse_pdf_date(raw):
    if not raw:
        return ""
    s = str(raw).strip()
    # §7.9.4. Preserve malformed source text (especially signature times).
    # Accept PDF 1.7's final apostrophe and common compact numeric offsets.
    m = re.fullmatch(
        r"D:([0-9]{4}(?:[0-9]{2}){0,5})(?:(Z|[+-])(?:([0-9]{2})'?(?:([0-9]{2})'?)?)?)?", s
    )
    if not m:
        return s
    digits, sign, hours, minutes = m.groups()
    components = [int(digits[:4]), 1, 1, 0, 0, 0]
    for i in range(4, len(digits), 2):
        components[i // 2 - 1] = int(digits[i:i + 2])
    try:
        value = datetime(*components).isoformat(sep=" ")
    except ValueError:
        return s
    if not sign:
        return value
    h, m = int(hours or 0), int(minutes or 0)
    if len(digits) != 14 or h > 23 or m > 59:
        return s
    if sign == "Z":
        return s if h or m else value + " Z"
    return f"{value} {sign}{h:02}:{m:02}" if hours is not None else s


def _hex_color(raw):
    if not raw:
        return ""
    try:
        vals = [float(v) for v in raw]
    except Exception:
        return ""
    if len(vals) == 3:
        r, g, b = [max(0, min(255, round(c * 255))) for c in vals]
        return f"#{r:02x}{g:02x}{b:02x}"
    if len(vals) == 1:
        v = max(0, min(255, round(vals[0] * 255)))
        return f"#{v:02x}{v:02x}{v:02x}"
    if len(vals) == 4:
        c, m, y, k = vals
        r = max(0, min(255, round(255 * (1 - c) * (1 - k))))
        g = max(0, min(255, round(255 * (1 - m) * (1 - k))))
        b = max(0, min(255, round(255 * (1 - y) * (1 - k))))
        return f"#{r:02x}{g:02x}{b:02x}"
    return ""


def _parse_hex_rgb(color_str):
    s = str(color_str or "#000000").strip().lstrip("#")
    if len(s) == 3 and re.fullmatch(r"[0-9a-fA-F]{3}", s):
        s = "".join(ch * 2 for ch in s)
    if not re.fullmatch(r"[0-9a-fA-F]{6}", s):
        return (0.0, 0.0, 0.0)
    return (int(s[0:2], 16) / 255.0, int(s[2:4], 16) / 255.0, int(s[4:6], 16) / 255.0)


def _walk_number_tree(node, out, seen, depth=0):
    if depth > 64 or not isinstance(node, pikepdf.Dictionary):
        return
    ident = node.objgen
    if ident != (0, 0):
        if ident in seen:
            return
        seen.add(ident)
    nums = node.get("/Nums")
    if isinstance(nums, pikepdf.Array):
        for i in range(0, len(nums) - 1, 2):
            key = nums[i]
            if type(key) is int and isinstance(nums[i + 1], pikepdf.Dictionary):
                out.setdefault(key, nums[i + 1])
    kids = node.get("/Kids")
    if isinstance(kids, pikepdf.Array):
        for kid in kids:
            _walk_number_tree(kid, out, seen, depth + 1)


def _walk_name_tree(node, out, seen, depth=0, *, byte_keys=False):
    if depth > 64 or not isinstance(node, pikepdf.Dictionary):
        return
    ident = node.objgen
    if ident != (0, 0):
        if ident in seen:
            return
        seen.add(ident)
    names = node.get("/Names")
    if isinstance(names, pikepdf.Array):
        for i in range(0, len(names) - 1, 2):
            try:
                key=names[i]
                if byte_keys and not isinstance(key,pikepdf.String):
                    continue
                out.append((bytes(key) if byte_keys else str(key), names[i + 1]))
            except Exception:
                continue
    kids = node.get("/Kids")
    if isinstance(kids, pikepdf.Array):
        for kid in kids:
            _walk_name_tree(kid, out, seen, depth + 1, byte_keys=byte_keys)


def _read_page_label_ranges(pdf):
    tree = pdf.Root.get("/PageLabels")
    if not isinstance(tree, pikepdf.Dictionary):
        return []
    entries = {}
    _walk_number_tree(tree, entries, set())
    page_count = len(pdf.pages)
    ranges = []
    for idx in sorted(entries.keys()):
        if idx < 0 or idx >= page_count:
            continue
        d = entries[idx]
        if not isinstance(d, pikepdf.Dictionary):
            continue
        style = str(d.S)[1:] if isinstance(d.get("/S"), pikepdf.Name) else ""
        if style not in VALID_LABEL_STYLES:
            style = ""
        prefix = str(d.P) if isinstance(d.get("/P"), pikepdf.String) else ""
        start = d.get("/St")
        if type(start) is not int or start < 1:
            start = 1
        ranges.append({
            "startPage": idx + 1,
            "style": style,
            "prefix": prefix,
            "start": start,
        })
    return ranges


def _preview_page_labels(ranges, page_count, limit=200):
    if not ranges:
        return [str(i) for i in range(1, min(page_count, limit) + 1)]
    sorted_ranges = sorted(ranges, key=lambda r: r["startPage"])
    labels = []
    r_idx = 0
    for page in range(1, min(page_count, limit) + 1):
        while r_idx + 1 < len(sorted_ranges) and sorted_ranges[r_idx + 1]["startPage"] <= page:
            r_idx += 1
        cur = sorted_ranges[r_idx]
        if page < cur["startPage"]:
            labels.append(str(page))
        else:
            val = cur["start"] + (page - cur["startPage"])
            labels.append(format_page_label(cur["style"], val, cur["prefix"]))
    return labels


def page_labels(args):
    """ISO 32000-2 §12.4.2 Page Labels inspect & set."""
    o = args.get("options") or {}
    op = o.get("operation", "inspect")
    pw = o.get("password", "")
    with pikepdf.open(args["input"], password=pw) as pdf:
        page_count = len(pdf.pages)
        if op == "inspect":
            ranges = _read_page_label_ranges(pdf)
            return {
                "pages": page_count,
                "ranges": ranges,
                "preview": _preview_page_labels(ranges, page_count),
            }
        if op == "set":
            raw_ranges = o.get("ranges")
            if not isinstance(raw_ranges, list) or len(raw_ranges) > 500:
                raise ValueError("页码标签分段列表无效（最多 500 段）")
            if not raw_ranges:
                if "/PageLabels" in pdf.Root:
                    del pdf.Root["/PageLabels"]
                return _save_pikepdf(pdf, password=pw, ranges=[], preview=_preview_page_labels([], page_count))
            cleaned = []
            seen_pages = set()
            for item in raw_ranges:
                if not isinstance(item, dict):
                    raise ValueError("分段格式无效")
                sp = item.get("startPage")
                if type(sp) is not int or not 1 <= sp <= page_count:
                    raise ValueError(f"起始页码无效：{sp}")
                if sp in seen_pages:
                    raise ValueError(f"起始页码重复：第 {sp} 页")
                seen_pages.add(sp)
                style = str(item.get("style", "D") or "")
                if style not in VALID_LABEL_STYLES:
                    raise ValueError(f"不支持的编号样式：{style}")
                prefix = str(item.get("prefix", "") or "")
                if len(prefix) > 64:
                    raise ValueError("前缀长度不能超过 64 字符")
                start = item.get("start", 1)
                if type(start) is not int or start < 1 or start > 1_000_000:
                    raise ValueError("起始编号须为 ≥ 1 的整数")
                cleaned.append({"startPage": sp, "style": style, "prefix": prefix, "start": start})
            cleaned.sort(key=lambda r: r["startPage"])
            if cleaned[0]["startPage"] != 1:
                raise ValueError("根据 ISO 32000-2 §12.4.2，第一段必须从第 1 页开始")
            nums = pikepdf.Array()
            for r in cleaned:
                d = pikepdf.Dictionary(Type=pikepdf.Name.PageLabel)
                if r["style"]:
                    d[pikepdf.Name("/S")] = pikepdf.Name("/" + r["style"])
                if r["prefix"]:
                    d[pikepdf.Name("/P")] = pikepdf.String(r["prefix"])
                if r["start"] != 1:
                    d[pikepdf.Name("/St")] = r["start"]
                nums.append(r["startPage"] - 1)
                nums.append(d)
            pdf.Root[pikepdf.Name.PageLabels] = pikepdf.Dictionary(Nums=nums)
            return _save_pikepdf(
                pdf,
                password=pw,
                ranges=cleaned,
                preview=_preview_page_labels(cleaned, page_count),
            )
    raise ValueError("未知页码标签操作")


def viewer_preferences(args):
    """ISO 32000-2 §12.2 & §7.7.2 Viewer Preferences, PageLayout, PageMode, OpenAction."""
    o = args.get("options") or {}
    op = o.get("operation", "inspect")
    pw = o.get("password", "")
    with pikepdf.open(args["input"], password=pw) as pdf:
        page_ids = {page.obj.objgen: i + 1 for i, page in enumerate(pdf.pages)}
        if op == "inspect":
            vp = pdf.Root.get("/ViewerPreferences")
            vp = vp if isinstance(vp, pikepdf.Dictionary) else {}
            open_page = None
            oa = pdf.Root.get("/OpenAction")
            if isinstance(oa, pikepdf.Array) and len(oa) >= 1:
                first = oa[0]
                if hasattr(first, "objgen") and first.objgen in page_ids:
                    open_page = page_ids[first.objgen]
            elif isinstance(oa, pikepdf.Dictionary) and str(oa.get("/S", "")) == "/GoTo":
                d = oa.get("/D")
                if isinstance(d, pikepdf.Array) and len(d) >= 1 and hasattr(d[0], "objgen"):
                    open_page = page_ids.get(d[0].objgen)
            return {
                "pages": len(pdf.pages),
                "pageLayout": str(pdf.Root.get("/PageLayout", "")).lstrip("/"),
                "pageMode": str(pdf.Root.get("/PageMode", "")).lstrip("/"),
                "openPage": open_page,
                "direction": str(vp.get("/Direction", "L2R")).lstrip("/"),
                "displayDocTitle": bool(vp.get("/DisplayDocTitle", False)),
                "hideToolbar": bool(vp.get("/HideToolbar", False)),
                "hideMenubar": bool(vp.get("/HideMenubar", False)),
                "hideWindowUI": bool(vp.get("/HideWindowUI", False)),
                "fitWindow": bool(vp.get("/FitWindow", False)),
                "centerWindow": bool(vp.get("/CenterWindow", False)),
                "nonFullScreenPageMode": str(vp.get("/NonFullScreenPageMode", "")).lstrip("/"),
                "printScaling": str(vp.get("/PrintScaling", "")).lstrip("/"),
                "duplex": str(vp.get("/Duplex", "")).lstrip("/"),
            }
        if op == "set":
            layout = str(o.get("pageLayout", "") or "")
            if layout:
                if layout not in VALID_PAGE_LAYOUTS:
                    raise ValueError(f"页面布局无效：{layout}")
                pdf.Root[pikepdf.Name.PageLayout] = pikepdf.Name("/" + layout)
            elif "/PageLayout" in pdf.Root and "pageLayout" in o:
                del pdf.Root["/PageLayout"]

            mode = str(o.get("pageMode", "") or "")
            if mode:
                if mode not in VALID_PAGE_MODES:
                    raise ValueError(f"页面模式无效：{mode}")
                pdf.Root[pikepdf.Name.PageMode] = pikepdf.Name("/" + mode)
            elif "/PageMode" in pdf.Root and "pageMode" in o:
                del pdf.Root["/PageMode"]

            vp = pdf.Root.get("/ViewerPreferences")
            if not isinstance(vp, pikepdf.Dictionary):
                vp = pikepdf.Dictionary()
                pdf.Root[pikepdf.Name.ViewerPreferences] = vp

            for field, key in (
                ("displayDocTitle", "/DisplayDocTitle"),
                ("hideToolbar", "/HideToolbar"),
                ("hideMenubar", "/HideMenubar"),
                ("hideWindowUI", "/HideWindowUI"),
                ("fitWindow", "/FitWindow"),
                ("centerWindow", "/CenterWindow"),
            ):
                if field in o:
                    val = bool(o[field])
                    if val:
                        vp[pikepdf.Name(key)] = True
                    elif key in vp:
                        del vp[key]

            for field, key, allowed in (
                ("direction", "/Direction", VALID_DIRECTIONS),
                ("nonFullScreenPageMode", "/NonFullScreenPageMode", VALID_NON_FS_MODES),
                ("printScaling", "/PrintScaling", VALID_PRINT_SCALINGS),
                ("duplex", "/Duplex", VALID_DUPLEX),
            ):
                if field in o:
                    val = str(o[field] or "")
                    if val:
                        if val not in allowed:
                            raise ValueError(f"{field} 参数无效：{val}")
                        vp[pikepdf.Name(key)] = pikepdf.Name("/" + val)
                    elif key in vp:
                        del vp[key]

            if len(vp) == 0 and "/ViewerPreferences" in pdf.Root:
                del pdf.Root["/ViewerPreferences"]

            if "openPage" in o:
                op_page = o["openPage"]
                if op_page in (None, "", 0):
                    if "/OpenAction" in pdf.Root:
                        del pdf.Root["/OpenAction"]
                else:
                    if type(op_page) is not int or not 1 <= op_page <= len(pdf.pages):
                        raise ValueError("打开起始页码无效")
                    pdf.Root[pikepdf.Name.OpenAction] = pikepdf.Array([
                        pdf.pages[op_page - 1].obj,
                        pikepdf.Name.Fit,
                    ])

            return _save_pikepdf(pdf, password=pw)
    raise ValueError("未知初始视图操作")


def _extract_filespec_info(fspec, source, key_name="", page=None):
    if not isinstance(fspec, pikepdf.Dictionary):
        return None
    ef = fspec.get("/EF")
    if not isinstance(ef, pikepdf.Dictionary):
        return None
    stream = ef.get("/UF")
    if not isinstance(stream, pikepdf.Stream):
        stream = ef.get("/F")
    if not isinstance(stream, pikepdf.Stream):
        return None
    filename = str(fspec.get("/UF") or fspec.get("/F") or key_name or "attachment.bin")
    params = stream.get("/Params")
    params = params if isinstance(params, pikepdf.Dictionary) else {}
    size = None
    # Listing attachments must not decompress untrusted or large streams.
    declared = params.get("/Size")
    if not stream.get("/Filter") and type(stream.get("/Length")) is int:
        size = max(0,stream["/Length"])
    elif type(declared) is int and declared >= 0:
        size = declared
    subtype = str(stream.get("/Subtype", "")).lstrip("/")
    # pikepdf decodes PDF name escapes. Tolerate double-escaped legacy names.
    mime = subtype if "/" in subtype else subtype.replace("#2F", "/").replace("#2f", "/")
    checksum = ""
    if "/CheckSum" in params:
        try:
            raw_cs = bytes(params["/CheckSum"])
            checksum = raw_cs.hex()
        except Exception:
            checksum = ""
    mod_date = _parse_pdf_date(params.get("/ModDate") or params.get("/CreationDate") or "")
    rel = str(fspec.get("/AFRelationship", "")).lstrip("/")
    desc = str(fspec.get("/Desc", "")) if "/Desc" in fspec else ""
    obj_id = f"{fspec.objgen[0]}:{fspec.objgen[1]}" if fspec.objgen != (0, 0) else ""
    return {
        "id": f"{source}:{key_name or obj_id or filename}",
        "name": key_name or filename,
        "filename": filename,
        "source": source,
        "page": page,
        "size": size,
        "mimeType": mime or (mimetypes.guess_type(filename)[0] or "application/octet-stream"),
        "description": desc,
        "relationship": rel,
        "modDate": mod_date,
        "checksum": checksum,
        "objId": obj_id,
        "locations": [],
        "_links": [],
        "_stream": stream,
    }


def _collect_attachments(pdf):
    items = []
    seen_obj = {}
    names_dict = pdf.Root.get("/Names")
    if isinstance(names_dict, pikepdf.Dictionary):
        ef_tree = names_dict.get("/EmbeddedFiles")
        if isinstance(ef_tree, pikepdf.Dictionary):
            pairs = []
            _walk_name_tree(ef_tree, pairs, set())
            for k, val in pairs:
                info = _extract_filespec_info(val, "embedded", key_name=k)
                if info:
                    items.append(info)
                    if info["objId"]:
                        seen_obj[info["objId"]] = info

    for source, path, page, owner, prop, af in association_arrays(pdf):
        for idx, spec in enumerate(af):
            info = _extract_filespec_info(spec, source, key_name=f"{path}-{idx+1}",page=page)
            if not info:
                continue
            existing = seen_obj.get(info["objId"])
            if existing is None:
                existing = info
                items.append(existing)
                if info["objId"]:
                    seen_obj[info["objId"]] = existing
            existing["_links"].append((owner,prop,af,idx,spec.objgen))
            location = {"source":source, "page":page}
            if location not in existing["locations"]:
                existing["locations"].append(location)

    for p_idx, page in enumerate(pdf.pages):
        annots = page.get("/Annots")
        if not isinstance(annots, pikepdf.Array):
            continue
        for a_idx, ref in enumerate(annots):
            if not isinstance(ref, pikepdf.Dictionary):
                continue
            if str(ref.get("/Subtype", "")) != "/FileAttachment":
                continue
            fs = ref.get("/FS")
            info = _extract_filespec_info(fs, "annotation", key_name=f"p{p_idx + 1}-a{a_idx + 1}", page=p_idx + 1)
            if info:
                if not info["description"] and "/Contents" in ref:
                    info["description"] = str(ref.get("/Contents", ""))
                items.append(info)
    return items


def _pick_attachment(items, options):
    key = options.get("id")
    if key:
        return next((item for item in items if item["id"] == key), None)
    name = options.get("name")
    return next((item for item in items if item["name"] == name), None)


def _attachment_data(item, remaining):
    if item["size"] is not None and item["size"] > remaining:
        raise ValueError("提取附件总大小超过 256 MB")
    data = item["_stream"].read_bytes()
    if len(data) > remaining:
        raise ValueError("提取附件总大小超过 256 MB")
    return data


def attachments(args):
    """ISO 32000-2 §7.11 & §14.13 Embedded & Associated Files manager."""
    o = args.get("options") or {}
    op = o.get("operation", "list")
    pw = o.get("password", "")
    with pikepdf.open(args["input"], password=pw) as pdf:
        if op == "list":
            items = _collect_attachments(pdf)
            public = [{k: v for k, v in it.items() if not k.startswith("_")} for it in items]
            return {"attachments": public, "total": len(public), "pages": len(pdf.pages),
                    "associationRequired": archive_part(pdf)=="3"}

        if op == "extract":
            items = _collect_attachments(pdf)
            if o.get("all"):
                if not items:
                    raise ValueError("文档中没有可提取的附件")
                buf = io.BytesIO()
                used = set()
                remaining = MAX_EXPORT_BYTES
                with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
                    for it in items:
                        data = _attachment_data(it,remaining)
                        remaining -= len(data)
                        arc = distinct_name(_safe_filename(it["filename"]),used)
                        zf.writestr(arc, data)
                        if buf.tell() > MAX_EXPORT_BYTES:
                            raise ValueError("提取附件总大小超过 256 MB")
                return {
                    "bytes": base64.b64encode(buf.getvalue()).decode("ascii"),
                    "extension": "zip",
                    "count": len(items),
                    "size": buf.tell(),
                }
            chosen = _pick_attachment(items,o)
            if chosen is None:
                raise ValueError("未找到指定附件")
            data = _attachment_data(chosen,MAX_EXPORT_BYTES)
            safe_name = _safe_filename(chosen["filename"])
            ext = Path(safe_name).suffix.lstrip(".").lower() or "bin"
            return {
                "bytes": base64.b64encode(data).decode("ascii"),
                "filename": safe_name,
                "extension": ext,
                "size": len(data),
                "mimeType": chosen["mimeType"],
            }

        if op == "add":
            filename = _safe_filename(o.get("filename") or o.get("name") or "")
            if not filename or filename == "attachment.bin" and not o.get("filename"):
                raise ValueError("请提供有效的文件名")
            raw_b64 = o.get("data")
            if not isinstance(raw_b64, str):
                raise ValueError("请提供附件内容")
            data = base64.b64decode(raw_b64, validate=True)
            if len(data) > MAX_ATTACHMENT_BYTES:
                raise ValueError("单个附件最大 64 MB")
            desc = str(o.get("description", "") or "")[:1000]
            mime = str(o.get("mimeType") or mimetypes.guess_type(filename)[0] or "application/octet-stream")
            if not re.fullmatch(r"[A-Za-z0-9!#$&^_.+-]{1,127}/[A-Za-z0-9!#$&^_.+-]{1,127}",mime):
                mime = "application/octet-stream"
            rel = str(o.get("relationship", "Unspecified") or "Unspecified")
            if rel not in VALID_AF_RELATIONSHIPS:
                raise ValueError(f"无效的 AFRelationship：{rel}")
            key_name = str(o.get("name") or filename)
            used = {comparison_name(str(key)) for key in pdf.attachments}
            if key_name == filename:
                filename = key_name = distinct_name(filename,used)
            else:
                key_name = distinct_name(key_name,used)
            spec = pikepdf.AttachedFileSpec(
                pdf,
                data,
                description=desc,
                filename=filename,
                mime_type=mime,
                relationship=pikepdf.Name("/" + rel),
            )
            # Ensure ISO 32000-2 §7.11.4.2 /Params carries MD5 CheckSum & ModDate.
            ef_stream = spec.obj.get("/EF", {}).get("/F")
            if isinstance(ef_stream, pikepdf.Stream):
                params = ef_stream.get("/Params")
                if not isinstance(params, pikepdf.Dictionary):
                    params = pikepdf.Dictionary()
                    ef_stream[pikepdf.Name.Params] = params
                params[pikepdf.Name.Size] = len(data)
                params[pikepdf.Name.ModDate] = pikepdf.String(_pdf_date_now())
                params[pikepdf.Name.CheckSum] = pikepdf.String(hashlib.md5(data).digest())
            # PDF/A-3 uses the PDF 1.7 extension and requires AF for all
            # embedded files. Ordinary PDF documents use the PDF 2.0 entries.
            is_a3 = archive_part(pdf) == "3"
            associated = is_a3 or o.get("associate", True)
            if not associated:
                del spec.obj["/AFRelationship"]
            pdf.attachments[key_name] = spec
            if associated:
                number = o.get("page")
                if number is not None and (type(number) is not int or not 1 <= number <= len(pdf.pages)):
                    raise ValueError("关联页码超出文档范围")
                owner = pdf.Root if number is None else pdf.pages[number-1].obj
                af = owner.get("/AF")
                if not isinstance(af, pikepdf.Array):
                    af = pikepdf.Array()
                    owner[pikepdf.Name.AF] = af
                af.append(spec.obj)
            return _save_pikepdf(pdf, password=pw, min_version="2.0" if associated and not is_a3 else "1.7",
                                 added=key_name, attachmentSize=len(data))

        if op == "remove":
            # Match the row identifier before its display name. An annotation
            # named p1-a1 must not delete a name-tree entry named p1-a1.
            items = _collect_attachments(pdf)
            chosen = _pick_attachment(items,o)
            if chosen is None:
                raise ValueError("未找到要删除的附件")
            source = chosen["source"]
            if source == "embedded":
                # QPDF's embedded-file convenience API nulls the object in
                # place. Only erase the name-tree key so other aliases, AF
                # references and annotation /FS entries remain usable.
                tree = pikepdf.NameTree(pdf.Root.Names.EmbeddedFiles)
                del tree[chosen["name"]]
                if chosen["objId"] and any(
                    row is not chosen and row["source"] == "embedded" and row["objId"] == chosen["objId"]
                    for row in items
                ):
                    return _save_pikepdf(pdf, password=pw, removed=chosen["name"])
            elif source == "annotation":
                match = re.fullmatch(r"annotation:p(\d+)-a(\d+)",chosen["id"])
                p_idx,a_idx = (int(k)-1 for k in match.groups())
                annots = pdf.pages[p_idx].Annots
                target = annots[a_idx]
                popup = target.get("/Popup")
                drop = {a_idx}
                if isinstance(popup,pikepdf.Dictionary) and popup.objgen!=(0,0):
                    drop.update(i for i,ref in enumerate(annots) if isinstance(ref,pikepdf.Dictionary)
                                and ref.objgen==popup.objgen and ref.get("/Subtype")==pikepdf.Name.Popup)
                for i in sorted(drop,reverse=True):
                    del annots[i]
            unlink_associations(chosen["_links"])
            return _save_pikepdf(pdf, password=pw, removed=chosen["name"])
    raise ValueError("未知附件操作")


def _find_regex_rects(page, pattern):
    """Find bounding boxes for regex matches on a page by mapping words to text offsets."""
    words = page.get_text("words") or []
    if not words:
        return []
    # Group words by (block, line) so regex does not jump across unrelated blocks.
    lines = {}
    for w in words:
        key = (w[5], w[6])
        lines.setdefault(key, []).append(w)
    hits = []
    for key in sorted(lines.keys()):
        line_words = sorted(lines[key], key=lambda item: item[7])
        parts = []
        spans = []
        pos = 0
        for w in line_words:
            txt = str(w[4])
            if not txt:
                continue
            if parts:
                parts.append(" ")
                pos += 1
            start = pos
            parts.append(txt)
            pos += len(txt)
            spans.append((start, pos, fitz.Rect(w[0], w[1], w[2], w[3]), txt))
        joined = "".join(parts)
        for m in pattern.finditer(joined):
            ms, me = m.span()
            if ms == me:
                continue
            matched_text = m.group(0)
            # First try exact search_for clipped to the line bbox for tight character bounds.
            line_box = fitz.Rect()
            for s0, s1, rect, _ in spans:
                if s1 > ms and s0 < me:
                    line_box |= rect
            if line_box.is_empty:
                continue
            exact = page.search_for(matched_text, clip=line_box + (-2, -2, 2, 2))
            if exact:
                for q in exact:
                    r = fitz.Rect(q)
                    if not r.is_empty:
                        hits.append((r, matched_text))
            else:
                hits.append((line_box, matched_text))
    return hits


def _sanitize_doc(doc):
    """Remove metadata, XMP, document JavaScript, and page thumbnails."""
    doc.set_metadata({})
    try:
        doc.del_xml_metadata()
    except Exception:
        pass
    cat = doc.pdf_catalog()
    if cat > 0:
        for key in ("Names/JavaScript", "JavaScript"):
            try:
                if doc.xref_get_key(cat, key)[0] != "null":
                    doc.xref_set_key(cat, key, "null")
            except Exception:
                pass
        kind, val = doc.xref_get_key(cat, "OpenAction")
        if kind in ("dict", "xref"):
            oa_text = doc.xref_object(int(val.split()[0])) if kind == "xref" else val
            if "/JavaScript" in oa_text or "/JS" in oa_text:
                doc.xref_set_key(cat, "OpenAction", "null")
    for page in doc:
        try:
            if doc.xref_get_key(page.xref, "Thumb")[0] != "null":
                doc.xref_set_key(page.xref, "Thumb", "null")
        except Exception:
            pass


def redact(args):
    """ISO 32000-2 §12.5.6.23 Permanent Redaction & Document Sanitization."""
    o = args.get("options") or {}
    op = o.get("operation", "apply")
    pw = o.get("password", "")
    queries = [str(q).strip() for q in (o.get("queries") or []) if str(q).strip()]
    presets = [str(p) for p in (o.get("presets") or []) if p in PII_PATTERNS]
    regex_str = str(o.get("regex") or "").strip()
    regions = o.get("regions") or []
    sanitize = bool(o.get("sanitize", False))
    case_sensitive = bool(o.get("caseSensitive", False))
    fill = _parse_hex_rgb(o.get("fillColor", "#000000"))
    overlay_text = str(o.get("overlayText") or "")[:40]
    text_color = (1.0, 1.0, 1.0) if sum(fill) < 1.5 else (0.0, 0.0, 0.0)

    if len(queries) > 100:
        raise ValueError("单次最多指定 100 个脱敏关键词")
    if len(regex_str) > 400:
        raise ValueError("正则表达式长度不能超过 400 字符")
    if len(regions) > 1000:
        raise ValueError("单次最多指定 1000 个脱敏区域")
    if not queries and not presets and not regex_str and not regions and not sanitize:
        raise ValueError("请指定至少一项脱敏关键词、正则、敏感信息预设、区域或清理元数据")

    compiled = []
    flags = 0 if case_sensitive else re.IGNORECASE
    for key in presets:
        compiled.append((key, re.compile(PII_PATTERNS[key])))
    if regex_str:
        try:
            compiled.append(("regex", re.compile(regex_str, flags)))
        except re.error as err:
            raise ValueError(f"正则表达式无效：{err}")

    with fitz.open(args["input"]) as doc:
        if doc.needs_pass and not doc.authenticate(pw):
            raise ValueError("需要正确的文档密码")
        total_pages = len(doc)
        pages = o.get("pages")
        if pages:
            if not isinstance(pages, list) or any(type(n) is not int or not 1 <= n <= total_pages for n in pages):
                raise ValueError("页码范围无效")
            target_pages = sorted(set(pages))
        else:
            target_pages = list(range(1, total_pages + 1))

        per_page_hits = {}
        samples = []
        total_hits = 0

        for n in target_pages:
            page = doc[n - 1]
            page_rects = []
            for q in queries:
                found = page.search_for(q)
                for r in found:
                    rect = fitz.Rect(r)
                    if not rect.is_empty:
                        page_rects.append((rect, q, "query"))
            for src_name, pat in compiled:
                for rect, matched in _find_regex_rects(page, pat):
                    page_rects.append((rect, matched, src_name))
            if page_rects:
                per_page_hits[n] = page_rects

        for reg in regions:
            if not isinstance(reg, dict):
                raise ValueError("脱敏区域格式无效")
            pnum = reg.get("page")
            rect_vals = reg.get("rect")
            if type(pnum) is not int or not 1 <= pnum <= total_pages or not isinstance(rect_vals, list) or len(rect_vals) != 4:
                raise ValueError("脱敏区域页码或矩形无效")
            rect = fitz.Rect([float(v) for v in rect_vals])
            if rect.is_empty or rect.is_infinite:
                raise ValueError("脱敏区域矩形不能为空")
            per_page_hits.setdefault(pnum, []).append((rect, "[区域]", "region"))

        for n in sorted(per_page_hits.keys()):
            for rect, matched, src in per_page_hits[n]:
                total_hits += 1
                if len(samples) < 200:
                    samples.append({
                        "page": n,
                        "text": matched[:80],
                        "source": src,
                        "rect": [round(rect.x0, 2), round(rect.y0, 2), round(rect.x1, 2), round(rect.y1, 2)],
                    })

        if op == "preview":
            return {
                "totalMatches": total_hits,
                "pagesAffected": len(per_page_hits),
                "samples": samples,
                "sanitize": sanitize,
            }

        if op != "apply":
            raise ValueError("未知脱敏操作")

        for n, items in per_page_hits.items():
            page = doc[n - 1]
            for rect, _, _ in items:
                page.add_redact_annot(
                    rect,
                    text=overlay_text,
                    fill=fill,
                    text_color=text_color,
                    fontsize=8,
                    cross_out=False,
                )
            page.apply_redactions(
                images=fitz.PDF_REDACT_IMAGE_PIXELS,
                graphics=fitz.PDF_REDACT_LINE_ART_REMOVE_IF_TOUCHED,
            )

        if sanitize:
            _sanitize_doc(doc)

        out_bytes = doc.tobytes(garbage=4, deflate=True, encryption=fitz.PDF_ENCRYPT_KEEP)
        if len(out_bytes) > MAX_OUTPUT_PDF_BYTES:
            raise ValueError("结果超过 160 MB")

        # Independent post-redaction verification on saved bytes.
        residual = 0
        with fitz.open(stream=out_bytes, filetype="pdf") as check:
            if check.needs_pass and pw:
                check.authenticate(pw)
            if len(check) != total_pages:
                raise ValueError("脱敏后页数校验失败")
            if queries and per_page_hits:
                for n in per_page_hits:
                    txt = check[n - 1].get_text()
                    hay = txt if case_sensitive else txt.lower()
                    for q in queries:
                        needle = q if case_sensitive else q.lower()
                        if needle in hay:
                            residual += 1

        return {
            "bytes": base64.b64encode(out_bytes).decode("ascii"),
            "extension": "pdf",
            "size": len(out_bytes),
            "pages": total_pages,
            "redactedCount": total_hits,
            "pagesAffected": len(per_page_hits),
            "sanitized": sanitize,
            "verified": residual == 0,
            "residualMatches": residual,
        }


def _scan_der_dn_strings(der_bytes):
    """Lightweight, bounded ASN.1 DER scanner to extract CN / O / OU / E from X.509 certs."""
    oids = {
        b"\x55\x04\x03": "CN",
        b"\x55\x04\x0a": "O",
        b"\x55\x04\x0b": "OU",
        b"\x2a\x86\x48\x86\xf7\x0d\x01\x09\x01": "E",
    }
    found = []
    data = bytes(der_bytes)
    n = len(data)
    i = 0
    while i + 5 < n and len(found) < 40:
        if data[i] == 0x06:
            olen = data[i + 1]
            if olen < 32 and i + 2 + olen + 2 < n:
                oid = data[i + 2 : i + 2 + olen]
                label = oids.get(oid)
                if label:
                    vpos = i + 2 + olen
                    vtag = data[vpos]
                    if vtag in (0x0C, 0x13, 0x16, 0x14, 0x1E):  # UTF8, Printable, IA5, T61, BMP
                        vlen = data[vpos + 1]
                        start = vpos + 2
                        if vlen & 0x80:
                            ll = vlen & 0x7F
                            if ll in (1, 2) and start + ll <= n:
                                vlen = int.from_bytes(data[start : start + ll], "big")
                                start += ll
                            else:
                                i += 1
                                continue
                        end = start + vlen
                        if 0 < vlen <= 256 and end <= n:
                            raw = data[start:end]
                            try:
                                text = raw.decode("utf-16-be" if vtag == 0x1E else "utf-8", errors="ignore").strip()
                            except Exception:
                                text = ""
                            if text and (label, text) not in found:
                                found.append((label, text))
                            i = end
                            continue
        i += 1
    return found


def signatures(args):
    """ISO 32000-2 §12.8 Digital Signatures & ByteRange inspector."""
    o = args.get("options") or {}
    pw = o.get("password", "")
    raw_file = Path(args["input"]).read_bytes()
    file_size = len(raw_file)
    found = []

    with pikepdf.open(io.BytesIO(raw_file), password=pw) as pdf:
        page_ids = {page.obj.objgen: i + 1 for i, page in enumerate(pdf.pages)}
        acro = pdf.Root.get("/AcroForm")
        fields = acro.get("/Fields") if isinstance(acro, pikepdf.Dictionary) else None
        seen = set()

        def walk(arr, parent_ft=None, parent_name="", depth=0):
            if depth > 32 or not isinstance(arr, pikepdf.Array):
                return
            for item in arr:
                if not isinstance(item, pikepdf.Dictionary):
                    continue
                if item.objgen != (0, 0):
                    if item.objgen in seen:
                        continue
                    seen.add(item.objgen)
                ft = str(item.get("/FT", parent_ft or ""))
                part = str(item.get("/T", "")) if "/T" in item else ""
                full_name = f"{parent_name}.{part}" if parent_name and part else (part or parent_name)
                if ft == "/Sig":
                    val = item.get("/V")
                    p_ref = item.get("/P")
                    page_num = page_ids.get(p_ref.objgen) if hasattr(p_ref, "objgen") else None
                    if not isinstance(val, pikepdf.Dictionary):
                        found.append({
                            "fieldName": full_name or f"Signature-{len(found) + 1}",
                            "page": page_num,
                            "signed": False,
                            "type": "UnsignedField",
                        })
                    else:
                        br_raw = val.get("/ByteRange")
                        br = None
                        br_valid = False
                        covers_whole = False
                        post_bytes = 0
                        if isinstance(br_raw, pikepdf.Array) and len(br_raw) == 4:
                            try:
                                b0, l0, b1, l1 = [int(x) for x in br_raw]
                                br = [b0, l0, b1, l1]
                                end0 = b0 + l0
                                end1 = b1 + l1
                                if b0 == 0 and l0 > 0 and end0 < b1 and l1 > 0 and end1 <= file_size:
                                    gap = raw_file[end0:b1].strip()
                                    br_valid = gap.startswith(b"<") and gap.endswith(b">")
                                    covers_whole = end1 == file_size
                                    post_bytes = max(0, file_size - end1)
                            except Exception:
                                br = None
                        cert_dn = []
                        contents = val.get("/Contents")
                        if contents is not None:
                            try:
                                cert_dn = _scan_der_dn_strings(bytes(contents))
                            except Exception:
                                cert_dn = []
                        cn_list = [v for k, v in cert_dn if k == "CN"]
                        org_list = [v for k, v in cert_dn if k == "O"]
                        found.append({
                            "fieldName": full_name or f"Signature-{len(found) + 1}",
                            "page": page_num,
                            "signed": True,
                            "type": str(val.get("/Type", "/Sig")).lstrip("/"),
                            "filter": str(val.get("/Filter", "")).lstrip("/"),
                            "subFilter": str(val.get("/SubFilter", "")).lstrip("/"),
                            "signer": str(val.get("/Name", "")) or (cn_list[0] if cn_list else ""),
                            "certificateCNs": cn_list[:4],
                            "certificateOrgs": org_list[:4],
                            "reason": str(val.get("/Reason", "")),
                            "location": str(val.get("/Location", "")),
                            "contactInfo": str(val.get("/ContactInfo", "")),
                            "signingTime": _parse_pdf_date(val.get("/M", "")),
                            "byteRange": br,
                            "byteRangeValid": br_valid,
                            "coversWholeFile": covers_whole,
                            "postSignedBytes": post_bytes,
                        })
                kids = item.get("/Kids")
                if isinstance(kids, pikepdf.Array):
                    walk(kids, ft, full_name, depth + 1)

        if fields is not None:
            walk(fields)

    return {
        "signatures": found,
        "total": len(found),
        "signedCount": sum(1 for s in found if s.get("signed")),
        "note": "验证了签名字典结构、证书主体与 ByteRange 文件覆盖范围；完整信任链与吊销状态验证需由受信任 CA 证书库完成。",
    }


def _csv_safe(value):
    s = str(value or "")
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


def annotations_report(args):
    """ISO 32000-2 §12.5 Annotations & Comments summary and Markdown/CSV export."""
    o = args.get("options") or {}
    op = o.get("operation", "inspect")
    pw = o.get("password", "")
    include_links = bool(o.get("includeLinks", False))
    include_widgets = bool(o.get("includeWidgets", False))
    items = []
    by_type = {}
    by_author = {}

    with fitz.open(args["input"]) as doc:
        if doc.needs_pass and not doc.authenticate(pw):
            raise ValueError("需要正确的文档密码")
        for p_idx, page in enumerate(doc):
            for annot in page.annots() or []:
                subtype = (annot.type[1] if annot.type else "") or ""
                if subtype == "Link" and not include_links:
                    continue
                if subtype == "Widget" and not include_widgets:
                    continue
                if subtype == "Popup":
                    continue
                info = annot.info or {}
                author = str(info.get("title") or "").strip()
                subject = str(info.get("subject") or "").strip()
                content = str(info.get("content") or "").strip()
                mod_date = _parse_pdf_date(info.get("modDate") or info.get("creationDate") or "")
                colors = annot.colors or {}
                color = _hex_color(colors.get("stroke") or colors.get("fill"))
                rect = annot.rect
                irt = ""
                state = ""
                try:
                    k, v = doc.xref_get_key(annot.xref, "IRT")
                    if k == "xref":
                        irt = v.split()[0]
                    k2, v2 = doc.xref_get_key(annot.xref, "State")
                    if k2 == "string":
                        state = v2
                except Exception:
                    pass
                entry = {
                    "id": str(annot.xref),
                    "page": p_idx + 1,
                    "subtype": subtype,
                    "author": author,
                    "subject": subject,
                    "contents": content[:4000],
                    "modDate": mod_date,
                    "color": color,
                    "rect": [round(rect.x0, 2), round(rect.y0, 2), round(rect.x1, 2), round(rect.y1, 2)],
                    "inReplyTo": irt,
                    "state": state,
                }
                items.append(entry)
                by_type[subtype] = by_type.get(subtype, 0) + 1
                if author:
                    by_author[author] = by_author.get(author, 0) + 1

    if op == "export":
        fmt = str(o.get("format", "md")).lower()
        if fmt == "csv":
            buf = io.StringIO()
            writer = csv.writer(buf)
            writer.writerow(["Page", "Type", "Author", "Subject", "State", "Modified", "Color", "Contents"])
            for it in items:
                writer.writerow([
                    it["page"],
                    _csv_safe(it["subtype"]),
                    _csv_safe(it["author"]),
                    _csv_safe(it["subject"]),
                    _csv_safe(it["state"]),
                    _csv_safe(it["modDate"]),
                    _csv_safe(it["color"]),
                    _csv_safe(it["contents"]),
                ])
            raw = ("\ufeff" + buf.getvalue()).encode("utf-8")
            return {
                "bytes": base64.b64encode(raw).decode("ascii"),
                "extension": "csv",
                "count": len(items),
                "size": len(raw),
            }
        lines = [f"# PDF 批注汇总（共 {len(items)} 条）", ""]
        if not items:
            lines.append("文档中没有批注。")
        current_page = None
        for it in items:
            if it["page"] != current_page:
                current_page = it["page"]
                lines.append(f"## 第 {current_page} 页")
                lines.append("")
            meta = [it["subtype"]]
            if it["author"]:
                meta.append(it["author"])
            if it["modDate"]:
                meta.append(it["modDate"])
            if it["state"]:
                meta.append(f"状态: {it['state']}")
            prefix = "  - ↳ " if it["inReplyTo"] else "- "
            body = it["contents"] or it["subject"] or "（无文字内容）"
            lines.append(f"{prefix}**{' · '.join(meta)}**：{body}")
        raw = ("\n".join(lines) + "\n").encode("utf-8")
        return {
            "bytes": base64.b64encode(raw).decode("ascii"),
            "extension": "md",
            "count": len(items),
            "size": len(raw),
        }

    return {
        "annotations": items[:2000],
        "total": len(items),
        "truncated": len(items) > 2000,
        "byType": by_type,
        "byAuthor": by_author,
    }


def flatten(args):
    """ISO 32000-2 §12.5 & §12.7 Bake/Flatten interactive forms & annotations."""
    o = args.get("options") or {}
    pw = o.get("password", "")
    bake_forms = bool(o.get("forms", True))
    bake_annots = bool(o.get("annotations", True))
    if not bake_forms and not bake_annots:
        raise ValueError("请至少选择拼合表单或批注之一")

    with fitz.open(args["input"]) as doc:
        if doc.needs_pass and not doc.authenticate(pw):
            raise ValueError("需要正确的文档密码")
        total_pages = len(doc)
        before_widgets = sum(len(list(p.widgets() or [])) for p in doc)
        before_annots = sum(
            1 for p in doc for a in (p.annots() or []) if (a.type[1] if a.type else "") not in ("Link", "Widget")
        )
        doc.bake(annots=bake_annots, widgets=bake_forms)
        after_widgets = sum(len(list(p.widgets() or [])) for p in doc)
        after_annots = sum(
            1 for p in doc for a in (p.annots() or []) if (a.type[1] if a.type else "") not in ("Link", "Widget")
        )
        out_bytes = doc.tobytes(garbage=3, deflate=True, encryption=fitz.PDF_ENCRYPT_KEEP)
        if len(out_bytes) > MAX_OUTPUT_PDF_BYTES:
            raise ValueError("结果超过 160 MB")
        with fitz.open(stream=out_bytes, filetype="pdf") as check:
            if check.needs_pass and pw:
                check.authenticate(pw)
            if len(check) != total_pages:
                raise ValueError("拼合后页数校验失败")
        return {
            "bytes": base64.b64encode(out_bytes).decode("ascii"),
            "extension": "pdf",
            "size": len(out_bytes),
            "pages": total_pages,
            "flattenedForms": max(0, before_widgets - after_widgets),
            "flattenedAnnotations": max(0, before_annots - after_annots),
        }


def document_health(input_path, password=""):
    """Enriched ISO 32000-2 summary for the Document Inspect panel."""
    summary = {
        "pdfVersion": "",
        "tagged": False,
        "pageLabelRanges": 0,
        "attachments": 0,
        "signatures": 0,
        "annotations": 0,
        "formFields": 0,
        "pageLayout": "",
        "pageMode": "",
        "direction": "L2R",
        "fontsTotal": 0,
        "fontsEmbedded": 0,
    }
    try:
        with pikepdf.open(input_path, password=password) as pdf:
            summary["pdfVersion"] = str(pdf.pdf_version)
            mi = pdf.Root.get("/MarkInfo")
            summary["tagged"] = bool(isinstance(mi, pikepdf.Dictionary) and mi.get("/Marked", False))
            summary["pageLabelRanges"] = len(_read_page_label_ranges(pdf))
            summary["attachments"] = len(_collect_attachments(pdf))
            summary["pageLayout"] = str(pdf.Root.get("/PageLayout", "")).lstrip("/")
            summary["pageMode"] = str(pdf.Root.get("/PageMode", "")).lstrip("/")
            vp = pdf.Root.get("/ViewerPreferences")
            if isinstance(vp, pikepdf.Dictionary) and "/Direction" in vp:
                summary["direction"] = str(vp["/Direction"]).lstrip("/")
            acro = pdf.Root.get("/AcroForm")
            if isinstance(acro, pikepdf.Dictionary):
                sig_count = 0
                seen = set()
                def count_sigs(arr, pft="", depth=0):
                    nonlocal sig_count
                    if depth > 24 or not isinstance(arr, pikepdf.Array):
                        return
                    for item in arr:
                        if not isinstance(item, pikepdf.Dictionary):
                            continue
                        if item.objgen != (0, 0):
                            if item.objgen in seen:
                                continue
                            seen.add(item.objgen)
                        ft = str(item.get("/FT", pft))
                        if ft == "/Sig" and isinstance(item.get("/V"), pikepdf.Dictionary):
                            sig_count += 1
                        if isinstance(item.get("/Kids"), pikepdf.Array):
                            count_sigs(item["/Kids"], ft, depth + 1)
                count_sigs(acro.get("/Fields"))
                summary["signatures"] = sig_count
    except Exception:
        pass
    try:
        with fitz.open(input_path) as doc:
            if doc.needs_pass and password:
                doc.authenticate(password)
            fonts = {}
            annots = 0
            widgets = 0
            # Cap font/annot scan on ultra-large docs to stay snappy (<150ms).
            scan_limit = min(len(doc), 500)
            for idx in range(scan_limit):
                page = doc[idx]
                for f in page.get_fonts(full=True):
                    xref = f[0]
                    if xref not in fonts:
                        # f[3] is font name; embedded subset/full fonts typically have a non-zero fontfile or '+' prefix.
                        name = str(f[3] or "")
                        embedded = ("+" in name) or bool(f[1] not in ("Type1", "TrueType") or doc.xref_get_key(xref, "FontDescriptor/FontFile")[0] != "null" or doc.xref_get_key(xref, "FontDescriptor/FontFile2")[0] != "null" or doc.xref_get_key(xref, "FontDescriptor/FontFile3")[0] != "null")
                        fonts[xref] = embedded
                for a in page.annots() or []:
                    st = a.type[1] if a.type else ""
                    if st not in ("Link", "Widget", "Popup"):
                        annots += 1
                widgets += len(list(page.widgets() or []))
            summary["fontsTotal"] = len(fonts)
            summary["fontsEmbedded"] = sum(1 for v in fonts.values() if v)
            summary["annotations"] = annots
            summary["formFields"] = widgets
    except Exception:
        pass
    return summary
