"""Inspect page and form resources without rendering or decoding their streams."""
import re

import pikepdf as p

A, D, Stream = p.Array, p.Dictionary, p.Stream
_ERRORS = (AttributeError, TypeError, ValueError, IndexError, KeyError, OverflowError, RuntimeError, p.PdfError)
_FONT_FILES = ("/FontFile", "/FontFile2", "/FontFile3")


def _name(value):
    if not isinstance(value, p.Name):
        return ""
    try:
        return str(value).removeprefix("/")[:256]
    except UnicodeDecodeError:
        # Legacy producers sometimes store a local code page in /BaseFont,
        # independent of the text encoding used by Tj. Display only.
        raw = bytes(value).removeprefix(b"/")[:1024]
        candidates = []
        for encoding in ("gb18030", "big5", "cp932"):
            try:
                decoded = raw.decode(encoding)
            except UnicodeError:
                continue
            if any(0xE000 <= ord(c) <= 0xF8FF or ord(c) < 32 for c in decoded):
                continue
            candidates.append(decoded)
            if any(s in decoded for s in ("宋", "黑", "体", "體", "楷", "ゴシック", "明朝")):
                return decoded[:256]
        return (candidates[0] if candidates else raw.decode("ascii", "backslashreplace"))[:256]


def _key(value, where):
    # Direct dictionaries have no object number. Do not combine every direct
    # font in the document under the synthetic object number zero.
    return value.objgen if value.objgen != (0, 0) else where


def _program(font, subtype):
    # ISO 32000-2, 9.6.4, 9.7.4, 9.8 and 9.9. A subset prefix is not
    # evidence of an embedded font. Do not decode untrusted font binaries.
    if subtype == "Type3":
        chars = font.get("/CharProcs")
        if isinstance(chars, D) and len(chars) and all(isinstance(v, Stream) for _, v in chars.items()):
            return "type3", "CharProcs"
        return "invalid", "CharProcs"
    descriptor = font.get("/FontDescriptor")
    if descriptor is None:
        return "missing", ""
    if not isinstance(descriptor, D):
        return "invalid", ""
    keys = [k for k in _FONT_FILES if k in descriptor]
    if not keys:
        return "missing", ""
    if len(keys) != 1:
        return "invalid", ""
    stream = descriptor.get(keys[0])
    if not isinstance(stream, Stream) or not isinstance(stream.get("/Length"), int) or stream.Length <= 0:
        return "invalid", ""
    return "program", _name(stream.get("/Subtype")) or keys[0][1:]


def _entry(font, resource):
    subtype = _name(font.get("/Subtype"))
    name = _name(font.get("/BaseFont")) or _name(font.get("/Name"))
    face = font
    if subtype == "Type0":
        descendants = font.get("/DescendantFonts")
        face = descendants[0] if isinstance(descendants, A) and len(descendants) == 1 else None
    if isinstance(face, D):
        name = name or _name(face.get("/BaseFont"))
        descriptor = face.get("/FontDescriptor")
        if not name and isinstance(descriptor, D):
            name = _name(descriptor.get("/FontName"))
        status, program = _program(face, subtype)
    else:
        status, program = "invalid", ""
    descendant = _name(face.get("/Subtype")) if isinstance(face, D) and subtype == "Type0" else ""
    encoding = font.get("/Encoding")
    encoding_name = _name(encoding)
    if isinstance(encoding, D):
        encoding_name = _name(encoding.get("/BaseEncoding")) + (" + Differences" if "/Differences" in encoding else "")
    elif isinstance(encoding, Stream):
        encoding_name = _name(encoding.get("/CMapName")) or "CMap"
    unicode_map = font.get("/ToUnicode")
    ref = font.objgen
    return dict(name=name or resource, resource=resource, subtype=subtype, descendant=descendant,
                ref="%d %d R" % ref if ref != (0, 0) else "",
                status=status, program=program, encoding=encoding_name.strip(" +"),
                subsetTag=bool(re.match(r"^[A-Z]{6}\+", name)),
                toUnicode=isinstance(unicode_map, Stream) and bool(unicode_map.get("/Length", 0)),
                pageCount=0, firstPage=0, ranges=[])


class FontInventory:
    def __init__(self):
        self.entries = {}
        self.visited = set()
        self.left = 4_000_000
        self.partial = False

    def record(self, font, where, resource, page):
        if not isinstance(font, D):
            self.partial = True
            return
        identity = _key(font, where)
        entry = self.entries.get(identity)
        if entry is None:
            if len(self.entries) >= 100_000:
                self.partial = True
                self.left = 0
                return
            entry = self.entries[identity] = _entry(font, resource)
        if not page or entry.get("lastPage") == page:
            return
        entry["pageCount"] += 1
        entry["firstPage"] = entry["firstPage"] or page
        entry["lastPage"] = page
        ranges = entry["ranges"]
        if ranges and ranges[-1][1] + 1 == page:
            ranges[-1][1] = page
        elif len(ranges) < 64:
            ranges.append([page, page])
        else:
            entry["moreRanges"] = True

    def scan(self, page, resources, owner):
        # An executable action is never followed. The graph may contain shared
        # XObjects, tiling patterns, soft masks or recursive Type 3 resources.
        pending = [(resources, owner)]
        while pending:
            if self.left <= 0:
                self.partial = True
                return
            res, key = pending.pop()
            if res is None:
                continue
            if isinstance(res, Stream) and "/Resources" in res:
                # Some producers point /Resources at the form itself.
                # Inspect its dictionary once and keep the warning.
                self.partial = True
                identity = (res.objgen, "wrapped")
                if identity not in self.visited:
                    self.visited.add(identity)
                    self.left -= 1
                    pending.append((res.Resources, (res.objgen, "resources")))
                continue
            if not isinstance(res, D):
                self.partial = True
                continue
            identity = _key(res, key)
            if identity in self.visited:
                continue
            self.visited.add(identity)
            self.left -= 1
            for category in ("/Font", "/XObject", "/Pattern", "/ExtGState"):
                group = res.get(category)
                if group is None:
                    continue
                if not isinstance(group, D):
                    self.partial = True
                    continue
                scope = _key(group, (identity, category))
                for name, obj in group.items():
                    if self.left <= 0:
                        self.partial = True
                        return
                    self.left -= 1
                    try:
                        if category == "/Font":
                            self.record(obj, (scope, name), name[:256], page)
                            if not isinstance(obj, D) or _name(obj.get("/Subtype")) != "Type3":
                                continue
                        elif category == "/ExtGState":
                            if not isinstance(obj, D):
                                continue
                            font = obj.get("/Font")
                            if isinstance(font, A) and len(font):
                                self.record(font[0], (_key(obj, (scope, name)), "font"), name[:256], page)
                            mask = obj.get("/SMask")
                            obj = mask.get("/G") if isinstance(mask, D) else None
                        if isinstance(obj, (D, Stream)) and "/Resources" in obj:
                            pending.append((obj.Resources, (_key(obj, (scope, name)), "resources")))
                    except _ERRORS:
                        self.partial = True

    def appearances(self, page, ap):
        if not isinstance(ap, D):
            return
        for key in ("/N", "/R", "/D"):
            value = ap.get(key)
            streams = value.values() if isinstance(value, D) else [value]
            for stream in streams:
                if isinstance(stream, Stream):
                    self.scan(page, stream.get("/Resources"), (stream.objgen, "resources"))

    def summary(self):
        entries = list(self.entries.values())
        entries.sort(key=lambda f: (f["status"] not in ("missing", "invalid"), f["name"].casefold(), f["firstPage"]))
        # The desktop bridge has a bounded JSON channel. Budget by the
        # actual size of field values rather than truncating ordinary reports.
        import json
        budget = 24 * 1024 * 1024
        shown = len(entries)
        if shown > 4000:
            for pos, entry in enumerate(entries):
                budget -= len(json.dumps(entry)) + 2
                if budget < 0:
                    shown = pos
                    break
        return dict(fontsTotal=len(entries),
                    fontsEmbedded=sum(e["status"] in ("program", "type3") for e in entries),
                    fontsType3=sum(e["status"] == "type3" for e in entries),
                    fontsInvalid=sum(e["status"] == "invalid" for e in entries),
                    fontsWithMap=sum(e["toUnicode"] for e in entries),
                    fonts=entries[:shown], moreFonts=len(entries)-shown,
                    fontsPartial=self.partial)


def _fields(acro):
    # Count terminal fields once, even with widgets on multiple pages.
    fields = acro.get("/Fields")
    pending = [(f, "") for f in fields] if isinstance(fields, A) else []
    seen = set()
    signed = total = 0
    while pending:
        item, inherited = pending.pop()
        if not isinstance(item, D):
            continue
        if item.objgen != (0, 0):
            if item.objgen in seen:
                continue
            seen.add(item.objgen)
        kind = _name(item.get("/FT")) or inherited
        children = item.get("/Kids")
        subfields = [c for c in children if isinstance(c, D) and
                     (_name(c.get("/Subtype")) != "Widget" or "/T" in c or "/FT" in c)] if isinstance(children, A) else []
        if subfields:
            pending.extend((c, kind) for c in subfields)
        elif kind:
            total += 1
            if kind == "Sig" and isinstance(item.get("/V"), D):
                signed += 1
    return total, signed


def inventory(pdf):
    fonts = FontInventory()
    annots = widgets = fields = signatures = scanned = 0
    partial = False
    for number, page in enumerate(pdf.pages, 1):
        fonts.visited.clear()
        try:
            fonts.scan(number, page.obj.get("/Resources"), (page.objgen, "resources"))
            comments = page.obj.get("/Annots")
            if isinstance(comments, A):
                for item in comments:
                    if item is None:
                        continue
                    if not isinstance(item, D):
                        partial = True
                        continue
                    kind = _name(item.get("/Subtype"))
                    if kind == "Widget":
                        widgets += 1
                    elif kind and kind not in ("Link", "Popup"):
                        annots += 1
                    fonts.appearances(number, item.get("/AP"))
            scanned += 1
        except _ERRORS:
            partial = True
    acro = pdf.Root.get("/AcroForm")
    if isinstance(acro, D):
        try:
            fields, signatures = _fields(acro)
            fonts.visited.clear()
            fonts.scan(0, acro.get("/DR"), ("form", "resources"))
        except _ERRORS:
            partial = True
    return dict(annotations=annots, widgets=widgets, formFields=fields, signatures=signatures,
                inspectedPages=scanned, inspectionPartial=partial, **fonts.summary())
