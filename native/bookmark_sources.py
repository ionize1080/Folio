"""Bookmark sources, in unrotated PDF user space. Never follow an external link."""
import math

import fitz
import pikepdf as p

from pdf_standards import _walk_name_tree

MODES = {"XYZ": 3, "Fit": 0, "FitH": 1, "FitV": 1, "FitR": 4, "FitB": 0, "FitBH": 1, "FitBV": 1}


def compact(value):
    return " ".join(str(value or "").replace("\x00", "").split()).strip()[:4096]


def page_numbers(opts, count):
    pages = opts.get("pages")
    if pages is None:
        return list(range(1, count+1))
    if not isinstance(pages, list) or any(type(i) is not int or i < 1 or i > count for i in pages):
        raise ValueError("页码超出范围")
    return sorted(set(pages))


def _rect(values):
    try:
        if not isinstance(values, p.Array) or len(values) != 4:
            return None
        box = fitz.Rect(*[float(v) for v in values]).normalize()
        return box if not box.is_empty and not box.is_infinite and all(map(math.isfinite, box)) else None
    except (TypeError, ValueError, OverflowError):
        return None


def _selection(annot, rect, matrix):
    quads = annot.get("/QuadPoints")
    regions = []
    if isinstance(quads,p.Array) and len(quads)%8 == 0:
        for pos in range(0,len(quads),8):
            try:
                xy = [float(quads[pos+j]) for j in range(8)]
                xs,ys=xy[::2],xy[1::2]
                block = fitz.Rect(min(xs),min(ys),max(xs),max(ys)) & rect
                if not block.is_empty:
                    regions.append(block * matrix)
            except (ValueError,TypeError,OverflowError):
                continue
    return regions or [rect * matrix]


def _selected_text(lines, regions):
    # A highlight can start or end halfway through a word. Keep the real
    # character order even for multiple quads on the same line.
    parts=[]
    for line in lines:
        rect = fitz.Rect(line["bbox"])
        areas = [r for r in regions if r.intersects(rect)]
        if not areas:
            continue
        text=[]
        for span in line["spans"]:
            for char in span["chars"]:
                x0,y0,x1,y1=char["bbox"]
                mid=fitz.Point((x0+x1)/2,(y0+y1)/2)
                if any(mid in area for area in areas):
                    text.append(char["c"])
        if text:
            parts.append("".join(text))
    return compact(" ".join(parts))


def view_args(obj, mode):
    try:
        values=[None if v is None else float(v) for v in list(obj)[2:2+MODES[mode]]]
        if any(v is not None and not math.isfinite(v) for v in values):
            return
        values.extend([None]*(MODES[mode]-len(values)))
        if mode=="FitR" and (None in values or values[2]<=values[0] or values[3]<=values[1]):
            return
        if mode=="XYZ" and (values[2] or 0)<0:
            return
        return values
    except (TypeError,ValueError,OverflowError):
        return


def _resolve_destinations(pdf, catalog=None):
    page_ids={page.objgen:i for i,page in enumerate(pdf.pages,1)}
    legacy=pdf.Root.get("/Dests")
    legacy={str(k)[1:]:v for k,v in legacy.items()} if isinstance(legacy,p.Dictionary) else {}
    names=pdf.Root.get("/Names")
    pairs=[]
    if isinstance(names,p.Dictionary):
        _walk_name_tree(names.get("/Dests"),pairs,set(),byte_keys=True)
    modern=dict(pairs)

    def target(obj):
        seen=set()
        while True:
            if isinstance(obj,p.Dictionary):
                obj=obj.get("/D")
            if not isinstance(obj,(p.String,p.Name)):
                break
            named=isinstance(obj,p.Name)
            name=str(obj)[1:] if named else bytes(obj)
            if name in seen:
                return
            seen.add(name)
            obj=(legacy if named else modern).get(name)
        if not isinstance(obj,p.Array) or len(obj)<2:
            return
        number=page_ids.get(getattr(obj[0],"objgen",None))
        mode=str(obj[1]).lstrip("/")
        if not number or mode not in MODES:
            return
        values=view_args(obj,mode)
        if values is not None:
            return {"kind":"dest","page":number,"mode":mode,"args":values}
    if catalog is not None and len(legacy)+len(pairs) <= 100000:
        # Keep conflicting names visible to resolveXMLNames. A /Dests
        # dictionary name can be different from the same name tree string.
        total = 0
        for group in (legacy.items(), pairs):
            for key, value in group:
                if len(key) > 4096:
                    continue
                name = str(p.String(key)) if isinstance(key,bytes) else key
                total += len(name)
                if total > 4194304:
                    catalog.clear()
                    return target
                catalog.append({"name":name, **(target(value) or {})})
    return target


def _rgb(annot):
    raw=annot.get("/C")
    if not isinstance(raw,p.Array) or len(raw) not in (1,3,4):
        return ""
    try:
        rgb=[max(0,min(1,float(v))) for v in raw]
    except (TypeError,ValueError,OverflowError):
        return ""
    if len(rgb)==1:
        rgb*=3
    if len(rgb)==4:
        rgb=[1-min(1,x+rgb[3]) for x in rgb[:3]]
    return "#" + "".join(f"{round(255*c):02x}" for c in rgb)


def collect(pdf, doc, opts):
    kind=opts["source"]
    pages=page_numbers(opts,len(pdf.pages))
    if kind not in {"highlights","comments","links","text"}:
        raise ValueError("未知书签来源")
    if kind=="text":
        return _terms(pdf,doc,pages,opts)
    results=[]
    skipped=0
    link_kind=opts.get("linkKind","local")
    outside=0
    resolve=_resolve_destinations(pdf) if kind=="links" and link_kind in ("local","all") else None
    if kind=="links":
        from bookmark_actions import link_target
    for number in pages:
        annots=pdf.pages[number-1].get("/Annots")
        if not isinstance(annots,p.Array):
            continue
        page=doc[number-1]
        page.set_rotation(0)
        matrix=page.transformation_matrix
        lines=None
        rows=[]
        for a in annots:
            if not isinstance(a,p.Dictionary):
                continue
            subtype=str(a.get("/Subtype","")).lstrip("/")
            if kind=="links":
                if subtype!="Link":
                    continue
                action=a.get("/A")
                dest=a.get("/Dest")
                subtype_key=action.get("/S") if isinstance(action,p.Dictionary) else None
                if link_kind!="all" and not (
                        (link_kind=="local" and (dest is not None or subtype_key==p.Name.GoTo)) or
                        (link_kind=="web" and subtype_key==p.Name.URI) or
                        (link_kind=="remote" and subtype_key==p.Name.GoToR)):
                    outside+=1
                    continue
            if kind=="highlights" and subtype not in {"Highlight","Underline","Squiggly","StrikeOut"}:
                continue
            if kind=="comments" and subtype in {"Link","Popup","Widget","Screen","Movie","RichMedia","Sound","3D"}:
                continue
            if not opts.get("replies") and "/IRT" in a:
                continue
            if (type(a.get("/F")) is int and a.F & 35) or (rect:=_rect(a.get("/Rect"))) is None:
                skipped+=1
                continue
            target={"kind":"dest","page":number,"mode":"XYZ","args":[rect.x0,rect.y1+6,None]}
            if kind=="links":
                target=None
                if isinstance(action,p.Dictionary) and dest is None and "/Next" not in action:
                    if action.get("/S")==p.Name.GoTo and resolve:
                        target=resolve(action.get("/D"))
                    elif link_kind!="local":
                        target=link_target(pdf,action,opts.get("repairWeb",False))
                elif action is None and resolve:
                    target=resolve(dest)
                if not target:
                    skipped+=1
                    continue
            if kind=="highlights" and opts.get("markup","Highlight") not in ("all",subtype):
                continue
            contents=compact(a.get("/Contents"))
            color=_rgb(a)
            if opts.get("color") and color.lower()!=str(opts["color"]).lower():
                continue
            title=contents
            if kind!="comments" or not title:
                if lines is None:
                    lines=[line for block in page.get_text("rawdict",flags=0)["blocks"] for line in block.get("lines",())]
                selected=_selected_text(lines,_selection(a,rect,matrix))
                if selected:
                    title=selected
            if not title and target.get("external"):
                title=target.get("uri") or target["remote"]["file"]
            if not title:
                skipped+=1
                continue
            author=compact(a.get("/T"))
            row=dict(page=number,author=author,color=color,subtype=subtype,title=title,target=target)
            rows.append((-rect.y1,rect.x0,row))
        results.extend(row for y,x,row in sorted(rows,key=lambda v:(v[0],v[1])))
        if len(results)>200000:
            raise ValueError("书签数量无效（最多 200,000 条）")
    return {"items":results,"skipped":skipped,**({"outside":outside} if kind=="links" else {})}


def _terms(pdf,doc,pages,opts):
    terms=opts.get("terms")
    if not isinstance(terms,list) or not 1<=len(terms)<=500:
        raise ValueError("请输入 1 至 500 个检索词")
    unique=list(dict.fromkeys(compact(term) for term in terms if compact(term)))
    if not unique:
        raise ValueError("请输入 1 至 500 个检索词")
    hits=set()
    items=[]
    for n in pages:
        page=doc[n-1]
        page.set_rotation(0)
        matrix=~page.transformation_matrix
        tp=page.get_textpage(flags=fitz.TEXT_DEHYPHENATE | fitz.TEXT_PRESERVE_WHITESPACE)
        matches=[]
        for term in unique:
            if not opts.get("every") and term in hits:
                continue
            rects=page.search_for(term,textpage=tp)
            if not rects:
                continue
            hits.add(term)
            rect=rects[0]*matrix
            target={"kind":"dest","page":n,"mode":"XYZ","args":[rect.x0,rect.y1+8,None]}
            matches.append((rects[0].y0,rects[0].x0,dict(page=n,title=term,target=target)))
        items.extend(row for y,x,row in sorted(matches,key=lambda v:(v[0],v[1])))
        if len(items)>200000:
            raise ValueError("书签数量无效（最多 200,000 条）")
        if not opts.get("every") and len(hits)==len(unique):
            break
    return {"items":items,"skipped":len(unique)-len(hits)}
