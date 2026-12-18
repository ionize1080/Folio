"""Chapter covers and running titles. Only write to the requested PDF copy."""
from collections import Counter, defaultdict
from datetime import datetime, timezone
import base64
import io
import math

import fitz
import pikepdf as p
from pikepdf import Name as N, Dictionary as D

from bookmark_output import _add_link, _destination, _labels
from contents_bidi import finish_maps
from contents_layout import Contents, number, rgb
from pdf_standards import _save_pikepdf


def geometry(page):
    """Map the upright visible rectangle in points back to default user space."""
    media = list(map(float, page.mediabox))
    crop = list(map(float, page.cropbox))
    x, y = max(media[0], crop[0]), max(media[1], crop[1])
    r, t = min(media[2], crop[2]), min(media[3], crop[3])
    unit = float(page.obj.get("/UserUnit", 1))
    angle = int(page.obj.get("/Rotate", 0)) % 360
    if not 0 < unit <= 75000 or angle % 90:
        return None
    width, height = (r-x)*unit, (t-y)*unit
    if angle % 180:
        width, height = height, width
    if not (36 <= width <= 14400 and 36 <= height <= 14400):
        return None
    u = 1/unit
    matrix = {0:(u, 0, 0, u, x, y), 90:(0, u, -u, 0, r, y),
              180:(-u, 0, 0, -u, r, t), 270:(0, -u, u, 0, x, t)}[angle]
    return width, height, matrix


def _existing(page, kind, target):
    try:
        info = page.obj.PieceInfo.FolioChapters.Private
        if info.Version != 1:
            return False
        if kind == N.Cover:
            return info.Kind == kind and info.Target.objgen == target.objgen
        return info.get(str(kind)) is True
    except (AttributeError, TypeError, ValueError, KeyError, p.PdfError):
        return False


def _stamp(page, kind, target=None):
    # Use separate page piece data. Never replace an existing TOC entry or
    # mutate the same indirect dictionary shared by other pages.
    old = page.obj.get("/PieceInfo")
    info = D(old) if isinstance(old, D) else D()
    date = p.String(datetime.now(timezone.utc).strftime("D:%Y%m%d%H%M%SZ"))
    marker = D(Kind=kind, Version=1)
    if target is not None:
        marker.Target = target
    else:
        for key in (N.Header,N.Footer):
            if key == kind or _existing(page,key,None):
                marker[str(key)] = True
    info.FolioChapters = D(LastModified=date, Private=marker)
    page.obj.PieceInfo = info
    page.obj.LastModified = date


class ChapterLayout(Contents):
    def __init__(self, opts):
        self.position = opts.get("position", "cover")
        self.align = opts.get("align", "center")
        if self.position not in ("cover", "top", "bottom") or self.align not in ("left", "center", "right"):
            raise ValueError("标题位置无效")
        self.cover = self.position == "cover"
        self.base = number(opts, "size", 28 if self.cover else 10, 6, 96)
        self.margin = number(opts, "margin", 42 if self.cover else 18, 0, 720)
        self.rule = opts.get("rule", self.cover) is True
        self.preserve = opts.get("style") is True
        style = dict(font=opts.get("font", "noto"), size=self.base,
                     color=opts.get("color", "#193956"), bold=opts.get("bold") is True,
                     italic=opts.get("italic") is True)
        super().__init__(dict(footer=False, styles={"title":style}), None)
        self.primary = self.style("title")[1]

    def arrange(self, geometry, rows):
        width, height, matrix = geometry
        edge = min(self.margin, min(width,height)*.16) if self.cover else self.margin
        available = width - 2*edge
        limit = height - 2*edge
        if not self.cover:
            limit = min(limit, height*.28)
        if available < 8 or limit < 8:
            return []
        factor = {"left":0, "center":.5, "right":1}[self.align]
        # Retain a readable minimum on full-size covers. A continuation
        # links to the original body page, never to the next cover sheet.
        minimum = min(self.base, max(6, min(14, int(min(width,height)/20)))) if self.cover else 6
        size = self.base
        while True:
            space = size*.56 if self.rule else 0
            height_limit = limit-space
            paginate = self.cover and size <= minimum
            runs = self._place(rows,size,height_limit,available,edge,factor,paginate)
            if runs:
                break
            if size <= minimum:
                return []
            size = max(minimum, math.floor(size*9)/10)
        plans = []
        for lines,y,items in runs:
            top = ((height-y-space)/2 if self.cover else
                   edge if self.position == "top" else height-edge-y)
            positions = [(row,x,b+top,line,s,style,label,right)
                         for row,x,b,line,s,style,label,right in lines]
            rule = None
            if self.rule:
                length = min(available, size*2.2) if self.cover else available
                a = edge+(available-length)*factor
                b = top-space*.72 if self.position == "bottom" else top+y+space*.72
                rule = ((a,b), (a+length,b))
            plans.append(dict(width=width, height=height, matrix=matrix, size=size,
                              lines=positions, rule=rule, items=items, margin=edge))
        return plans

    def _place(self, rows, size, limit, available, edge, factor, paginate):
        lines, sheets, y, items = [], [], 0, 0
        step = size*1.52
        if step > limit:
            return None
        for row in rows:
            style = self.primary
            if self.preserve:
                style = style[0], row["bold"], row["italic"], rgb(row["color"])
            pad = size*(.24 if style[2] else .05)
            if available-2*pad < size:
                return None
            gap = size*(.48 if self.cover else .1) if lines else 0
            wrapped = list(self.wrap(row["title"], available-2*pad, size, style))
            if y+gap+step*len(wrapped) > limit:
                if not paginate:
                    return None
                if lines:
                    sheets.append((lines,y,items))
                    lines, y, items, gap = [], 0, 0, 0
            y += gap
            items += 1
            for line in wrapped:
                length = self.width_of(line,size,style)
                if length > available-2*pad+.01:
                    return None
                if y+step > limit+.001:
                    sheets.append((lines,y,items))
                    lines, y, items = [], 0, 0
                x = edge+pad+(available-2*pad-length)*factor
                lines.append((row,x,y+size*1.13,line,size,style,"",x+length))
                y += step
        if lines:
            sheets.append((lines,y,items))
        return sheets

    def draw(self, doc, plan):
        self.width = self.right = plan["width"]
        self.height = self.bottom = plan["height"]
        self.left = self.top = 0
        page, links = self.paint(doc, ([plan["lines"]],0,[]), 0, sheet=True)
        if plan["rule"]:
            page.draw_line(*plan["rule"], color=self.primary[3], width=1.6 if self.cover else .6)
        return page, links



def _place_on_clear_margin(page, plan, top):
    """Look for a nearby blank strip using rendered ink, including scanned pages."""
    import numpy as np
    w, h = plan["width"], plan["height"]
    size = plan["size"]
    lines = plan["lines"]
    x0 = min(line[1] for line in lines)-size*.23
    x1 = max(line[-1] for line in lines)+size*.23
    y0 = lines[0][2]-size*1.13
    y1 = lines[-1][2]+size*.38
    if plan["rule"]:
        (left, y), (right, _) = plan["rule"]
        x0, x1 = min(x0,left), max(x1,right)
        y0, y1 = min(y0,y-1), max(y1,y+1)
    # Search up to 36 pt on either side of the requested baseline. Bound the
    # raster, even on large drawings, and keep clear of the opposite margin.
    scale = min(1.5, 1920/w, 1920/h)
    room = max(0,min(36, h*.25 - (y1-y0)))
    clip = fitz.Rect(max(0,x0-2),max(0,y0-room-3),min(w,x1+2),min(h,y1+room+3))
    pix = page.get_pixmap(matrix=fitz.Matrix(scale,scale), clip=clip, colorspace=fitz.csGRAY, alpha=False)
    if not pix.width or not pix.height:
        return False
    pixels = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height,pix.width)
    # A white or uniformly tinted margin is acceptable, including scan noise.
    # Distinct foreground marks, rules and photo edges count as occupied.
    low, high = pixels.min(axis=1), pixels.max(axis=1)
    ink = np.cumsum(np.r_[0,(high-low)>48])
    distance = min(36,int(room))
    offsets = [0]
    for n in range(1,distance+1):
        offsets.extend((-n,n) if top else (n,-n))
    for offset in offsets:
        if y0+offset < (2 if offset else -.001) or y1+offset > h-(2 if offset else -.001):
            continue
        a = max(0,math.floor((y0+offset-3)*scale) - pix.y)
        b = min(pix.height,math.ceil((y1+offset+3)*scale) - pix.y)
        if a>=b or ink[b] != ink[a] or int(high[a:b].max())-int(low[a:b].min())>48:
            continue
        if offset:
            plan["lines"] = [(r,x,b+offset,*t) for r,x,b,*t in lines]
            if plan["rule"]:
                plan["rule"] = tuple((x,y+offset) for x,y in plan["rule"])
            plan["moved"] = offset
        return True
    return False


def _overlay(pdf, target, sheet, plan, kind):
    # Build a Form XObject in the destination's own resource dictionary.
    # Other pages may share both /Resources and the /XObject subdictionary.
    resources = D(target.resources)
    old = resources.get("/XObject")
    items = D(old) if isinstance(old, D) else D()
    name, i = "/FolioTitle", 0
    while name in items:
        i += 1
        name = "/FolioTitle" + str(i)
    items[name] = pdf.copy_foreign(sheet.as_form_xobject())
    resources.XObject = items
    target.obj.Resources = resources
    matrix = " ".join(f"{v:.12f}".rstrip("0").rstrip(".") or "0" for v in plan["matrix"])
    end = (f"\nQ\nq\n/Artifact <</Type /Pagination /Subtype {kind}>> BDC\n"
           f"{matrix} cm\n{name} Do\nEMC\nQ\n").encode("ascii")
    # Private array even when several pages share the original stream array.
    contents = target.obj.get("/Contents")
    body = list(contents) if isinstance(contents, p.Array) else [contents] if isinstance(contents,p.Stream) else []
    target.obj.Contents = p.Array([pdf.make_stream(b"q\n"), *body, pdf.make_stream(end)])
    _stamp(target, kind)


def _preview(source, sheet, plan, kind):
    # Render the same overlay and rotation used in the final PDF, including
    # source annotations. No preview data is written back to the source.
    if kind == N.Cover:
        data = sheet
    else:
        with p.Pdf.new() as copy, p.open(io.BytesIO(sheet)) as extra:
            copy.pages.append(source)
            _overlay(copy, copy.pages[0], extra.pages[0], plan, kind)
            buffer = io.BytesIO()
            copy.save(buffer)
            data = buffer.getvalue()
    with fitz.open(stream=data, filetype="pdf") as doc:
        scale = min(2, 1760/max(plan["width"], plan["height"]))
        pix = doc[0].get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
        return base64.b64encode(pix.tobytes("png")).decode("ascii")


def chapters(pdf, entries, opts, password="", output=None, source=None):
    from bookmark_binding import _possible_signature
    layout = ChapterLayout(opts)
    kind = {"cover":N.Cover, "top":N.Header, "bottom":N.Footer}[layout.position]
    prefix = opts.get("labelPrefix","Cover-")
    if not isinstance(prefix, str) or len(prefix)>48:
        raise ValueError("目录页码设置无效")
    groups = defaultdict(list)
    for row in entries:
        groups[row["page"]].append(row)
    pages = list(pdf.pages)
    existing = [page.obj for page in pages]
    plans, skipped, present = [], [], []
    for number in sorted(groups):
        target = pages[number-1]
        check = number-2 if layout.cover else number-1
        if (opts.get("skipExisting",True) and check >= 0 and
                _existing(pages[check],kind,target.obj)):
            present.append(number)
            continue
        geometry_info = geometry(target)
        plan = layout.arrange(geometry_info, groups[number]) if geometry_info else None
        if plan:
            plans.extend(dict(part, page=number) for part in plan)
        else:
            skipped.append(number)
    occupied, moved = [], 0
    if plans and not layout.cover and opts.get("avoid") is True:
        with fitz.open(source) as doc:
            if doc.needs_pass and not doc.authenticate(password):
                raise ValueError("PDF 密码错误")
            safe = []
            for plan in plans:
                if _place_on_clear_margin(doc[plan["page"]-1],plan,kind==N.Header):
                    safe.append(plan)
                    moved += int("moved" in plan)
                else:
                    occupied.append(plan["page"])
            plans = safe
    result = dict(continuations=len(plans)-len({q["page"] for q in plans}),
                  moved=moved, occupied=len(occupied), occupiedPages=occupied[:24],
                  items=sum(q["items"] for q in plans), count=len(plans),
                  smaller=sum(q["size"] < layout.base for q in plans),
                  narrower=sum(q["margin"] < layout.margin for q in plans),
                  existing=len(present), skipped=len(skipped), invalidPages=skipped[:24],
                  missing=len(layout.missing))
    preview = opts.get("preview") is True
    if not plans:
        if preview:
            return result
        raise ValueError("当前范围没有可写入的结果")
    which = opts.get("previewPage",1)
    which = max(1, min(which if type(which) is int else 1, len(plans)))
    selected = plans[which-1]
    with fitz.open() as generated:
        links = []
        for plan in [selected] if preview else plans:
            _, targets = layout.draw(generated, plan)
            if layout.cover:
                links.append(targets)
        finish_maps(generated,layout.bidi)
        if not preview:
            generated.subset_fonts()
        data = generated.tobytes(garbage=3,deflate=True)
    if preview:
        png = _preview(pages[selected["page"]-1],data,selected,kind)
        return dict(result, page=which, target=selected["page"], usedSize=selected["size"],
                    width=selected["width"], height=selected["height"],
                    preview=png, signed=_possible_signature(pdf))
    with p.open(io.BytesIO(data)) as extra:
        if layout.cover:
            at = Counter(plan["page"] for plan in plans)
            order = []
            for n in range(1,len(pages)+1):
                if n in at:
                    order.extend([None]*at[n])
                order.append(n)
            _labels(pdf,order,prefix)
            for i,plan in enumerate(plans):
                index = plan["page"]-1+i
                pdf.pages.insert(index,extra.pages[i])
                sheet = pdf.pages[index]
                _stamp(sheet,kind,existing[plan["page"]-1])
                for rect, row in links[i]:
                    _add_link(pdf,sheet.obj,rect,_destination(existing,row),row["title"])
        else:
            for i,plan in enumerate(plans):
                _overlay(pdf,pages[plan["page"]-1],extra.pages[i],plan,kind)
    return _save_pikepdf(pdf,password=password,output=output,min_version="1.6" if layout.cover else "1.7",
                         keep_streams=True,**result)
