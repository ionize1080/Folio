"""Build clickable contents, text links and reordered copies from local outline targets."""
from collections import defaultdict, deque
import base64
import io
import math
import unicodedata

import fitz
import pikepdf as p

from bookmark_sources import MODES, page_numbers, collect, compact, _rect
from pdf_standards import _read_page_label_ranges, _preview_page_labels, _save_pikepdf
from pikepdf import Name as N, Dictionary as D, Array as A


def valid_destination(page, count, mode, args):
    return not (type(page) is not int or page<1 or page>count or not isinstance(mode,str) or mode not in MODES
                or not isinstance(args,list) or len(args)!=MODES[mode]
                or any(v is not None and (type(v) not in (float,int) or not math.isfinite(v)) for v in args)
                or mode=="FitR" and (None in args or args[0]>=args[2] or args[1]>=args[3])
                or mode=="XYZ" and (args[2] or 0)<0)


def _entries(opts, count):
    rows=opts.get("entries")
    if not isinstance(rows,list) or len(rows)>200000:
        raise ValueError("书签数量无效（最多 200,000 条）")
    for entry in rows:
        if not isinstance(entry,dict):
            raise ValueError("跳转目标无效")
        title=compact(entry.get("title"))
        if opts.get("operation")=="contents" and opts.get("compactSpaces") is False:
            title="".join(ch if ch.isprintable() else " " for ch in str(entry.get("title") or "")[:4096]).strip()
        if opts.get("operation")=="chapters":
            raw=entry.get("title","")
            if not isinstance(raw,str) or len(raw)>32768:
                raise ValueError("书签数据无效")
            title=" ".join("".join(ch for ch in raw if ch.isspace() or unicodedata.category(ch)!="Cc").split())
        depth=entry.get("level",1)
        fields=dict(title=title,level=depth if type(depth) is int and depth>0 else 1,
                    named=compact(entry.get("named")),color=entry.get("color") or "#192639",
                    bold=entry.get("bold") is True,italic=entry.get("italic") is True)
        if entry.get("headingOnly") is True and opts.get("operation")=="contents":
            if title:
                yield dict(fields,page=None)
            continue
        page=entry.get("page")
        mode=entry.get("mode")
        args=entry.get("args")
        if not valid_destination(page, count, mode, args):
            raise ValueError("跳转目标无效")
        if title:
            yield dict(fields,page=page,mode=mode,args=args)


def _labels(pdf, order, toc_prefix="TOC-", toc_style="D", toc_start=1):
    # Retain the existing label of every logical page, including unlabelled
    # cover sheets, discontinuous starts and a run split by new TOC pages.
    ranges=_read_page_label_ranges(pdf)
    lookup={}
    r=dict(style="D",prefix="",startPage=1,start=1)
    i=0
    for number in range(1,len(pdf.pages)+1):
        if i<len(ranges) and ranges[i]["startPage"]==number:
            r=ranges[i]
            i+=1
        lookup[number]=(r["style"],r["prefix"],r["start"]+number-r["startPage"])
    nums=A()
    previous=None
    toc_number=0
    for i,number in enumerate(order):
        if number is None:
            toc_number+=1
            style,prefix,seq=toc_style,toc_prefix,toc_start+toc_number-1
        else:
            style,prefix,seq=lookup[number]
        if not previous or previous[:2]!=(style,prefix) or (style and previous[2]+1!=seq):
            entry=D()
            if prefix or not style:
                entry.P=p.String(prefix)
            if style:
                entry.S=N("/"+style)
                if seq>1:
                    entry.St=seq
            nums.extend([i,entry])
        previous=(style,prefix,seq)
    pdf.Root.PageLabels=pdf.make_indirect(D(Nums=nums))


def _destination(pages, entry):
    return A([pages[entry["page"]-1],N("/"+entry["mode"]),*entry["args"]])


def _add_link(pdf,page,rect,dest,title,visible=False,*,action=None):
    if not isinstance(page.get("/Annots"),p.Array):
        page.Annots=A()
    link=D(Type=N.Annot,Subtype=N.Link,Rect=A(rect),Border=[0,0,0],H=N.I,
           Contents=p.String(title),P=page,F=4)
    if action is None:
        link.Dest=dest
    else:
        link.A=action
    if visible:
        link.BS=D(Type=N.Border,S=N.U,W=0.7)
        link.C=[0.1,0.34,0.7]
    page.Annots.append(pdf.make_indirect(link))


def _prepend_outline(pdf, title, page):
    root=pdf.Root.get("/Outlines")
    if not isinstance(root,p.Dictionary):
        root=pdf.make_indirect(D(Type=N.Outlines))
        pdf.Root.Outlines=root
    elif not root.is_indirect:
        root=pdf.make_indirect(root)
        pdf.Root.Outlines=root
    new=pdf.make_indirect(D(Title=p.String(title),Parent=root,Dest=[page,N.Fit],F=2))
    first=root.get("/First")
    if isinstance(first,p.Dictionary):
        first.Prev=new
        new.Next=first
    else:
        root.Last=new
    root.First=new
    count=root.get("/Count",0)
    root.Count=max(0,count if type(count) is int else 0)+1
    return new


def render_contents(layout,plan,items,opts,removed=0):
    from contents_bidi import finish_maps
    count=len(plan[0])
    which=opts.get("previewPage",1)
    which=max(1,min(which if type(which) is int else 1,count))
    summary=dict(count=count,replaced=removed,items=items,untargeted=layout.untargeted,
                 shortened=layout.short_labels,width=layout.width,height=layout.height)
    links=[]
    with fitz.open() as result:
        if opts.get("preview",False):
            page,_=layout.paint(result,plan,which-1)
            z=min(2,1760/max(layout.width,layout.height))
            png=page.get_pixmap(matrix=fitz.Matrix(z,z),alpha=False).tobytes("png")
            return dict(preview=base64.b64encode(png).decode(),page=which,
                        missing=len(layout.missing),**summary),None,None
        for i in range(count):
            _,targets=layout.paint(result,plan,i)
            links.append(targets)
        finish_maps(result,layout.bidi)
        result.subset_fonts()
        data=result.tobytes(deflate=True,garbage=4)
    return dict(missing=len(layout.missing),**summary),links,data

def print_bookmark_list(options):
    """Render a standalone, searchable list. No source PDF or action is read."""
    from contents_layout import Contents, PAPER
    opts = options if isinstance(options, dict) else {}
    rows = opts.get("entries")
    if not isinstance(rows, list) or not 0 < len(rows) <= 200000:
        raise ValueError("书签数量无效（最多 200,000 条）")
    entries = []
    for item in rows:
        if (not isinstance(item, dict) or type(item.get("level")) is not int
                or not 1 <= item["level"] <= 200000 or not isinstance(item.get("title"), str)
                or len(item["title"]) > 32768 or not isinstance(item.get("label", ""), str)):
            raise ValueError("书签数据无效")
        label = compact(item.get("label"))
        title = " ".join(item["title"].replace("\x00","").split())
        if title:
            entries.append(dict(level=item["level"], title=title, page=1 if label else None,
                                remoteLabel=label, color=item.get("color","#263449"),
                                bold=item.get("bold") is True, italic=item.get("italic") is True))
    if not entries:
        raise ValueError("没有符合条件的书签")
    paper = opts.get("paper","a4")
    if paper not in PAPER:
        raise ValueError("目录纸张类型无效")
    settings = dict(paper=paper, title=compact(opts.get("title")) or "Bookmarks",
                    size=opts.get("size",11), useBookmarkStyles=opts.get("style") is True,
                    footer=True, indent=15, leading=1.38, itemGap=3, leaderStyle="dots")
    layout = Contents(settings, None)
    plan = layout.plan(entries, None)
    summary, _, data = render_contents(layout, plan, len(entries), settings)
    if len(data) > 160 * 1024**2:
        raise ValueError("所选书签过多，请分批保存。")
    return {**summary, "bytes":base64.b64encode(data).decode("ascii")}


def contents(pdf,entries,opts,password,output=None):
    from contents_layout import Contents
    from contents_refresh import locate, check_shrink, insert_pages, stamp, refresh_outline
    previous=locate(pdf,opts["updateGroup"]) if "updateGroup" in opts else None
    removed=previous["count"] if previous else 0
    start=previous["start"] if previous else opts.get("insertAt",1)
    if previous:
        entries=[row for row in entries if not row["page"] or not start<=row["page"]<start+removed]
    if not entries:
        raise ValueError("当前范围没有可用的本地跳转书签")
    n=len(pdf.pages)
    if not n or type(start) is not int or not 1<=start<=n+1:
        raise ValueError("目录插入页码超出范围")
    layout=Contents(opts,pdf.pages[removed if start==1 else 0])
    if layout.label_mode in ("logical","named"):
        labels=_preview_page_labels(_read_page_label_ranges(pdf),n,limit=n)
    else:
        labels=list(map(str,range(1,n+1)))
    plan=layout.plan(entries,labels)
    if layout.label_mode=="physical":
        # The inserted page count affects digit widths. Resolve it before
        # drawing, with a fixed point check at each pagination boundary.
        for _ in range(8):
            size=len(plan[0])
            labels=[str(i if i<start else i+size-removed) for i in range(1,n+1)]
            plan=layout.plan(entries,labels)
            if size==len(plan[0]):
                break
        else:
            raise ValueError("无法稳定计算目录页码，请改用逻辑页码")
    count=len(plan[0])
    check_shrink(pdf,previous,count)
    summary,links,data=render_contents(layout,plan,len(entries),opts,removed)
    if data is None:
        return summary
    existing=[pg.obj for pg in pdf.pages]
    if (layout.label_mode in ("logical","named") or "/PageLabels" in pdf.Root
            or any(k in opts for k in ("labelPrefix","numberStyle","numberStart"))):
        _labels(pdf,[*range(1,start),*([None]*count),*range(start+removed,n+1)],
                layout.prefix,layout.number_style,layout.start)
    with p.open(io.BytesIO(data)) as extra:
        # Import pages together to preserve sharing of the subset fonts.
        insert_pages(pdf,extra,start,removed)
    for i,targets in enumerate(links):
        page=pdf.pages[start+i-1].obj
        for rect,row in targets:
            _add_link(pdf,page,rect,_destination(existing,row),row["title"])
    group=stamp(pdf,start,count,layout.title,previous["id"] if previous else None)
    if opts.get("includeBookmark",True) and not refresh_outline(pdf,previous,layout.title):
        mark=_prepend_outline(pdf,layout.title,pdf.pages[start-1].obj)
        mark.FolioTOC=p.String(group)
    return _save_pikepdf(pdf,password=password,output=output,min_version="1.6",**summary)


def _normalize(ch, strict):
    value=unicodedata.normalize("NFKC",ch)
    return value if strict else value.casefold()


class Titles:
    """Single text scan per line, independent of the number of bookmark titles."""
    def __init__(self,entries,strict):
        self.strict=strict
        self.edges=[{}]
        self.suffix=[0]
        self.terminal={}
        self.outputs={}
        self.ambiguous=set()
        for row in entries:
            title="".join(_normalize(c,strict) for c in row["title"] if not c.isspace())
            if not title:
                continue
            node=0
            for c in title:
                if c not in self.edges[node]:
                    self.edges[node][c]=len(self.edges)
                    self.edges.append({})
                    self.suffix.append(0)
                node=self.edges[node][c]
            if node in self.terminal:
                first=self.terminal[node][1]
                if any(first[k]!=row[k] for k in ("page","mode","args")):
                    self.ambiguous.add(node)
            else:
                self.terminal[node]=(len(title),row)
        queue=deque(self.edges[0].values())
        while queue:
            index=queue.popleft()
            for ch,child in self.edges[index].items():
                back=self.suffix[index]
                while back and ch not in self.edges[back]:
                    back=self.suffix[back]
                s=self.suffix[child]=self.edges[back].get(ch,0)
                self.outputs[child]=s if s in self.terminal else self.outputs.get(s,0)
                queue.append(child)

    def matches(self,line,whole):
        raw=[ch for span in line["spans"] for ch in span["chars"]]
        symbols=[]
        owners=[]
        for i,part in enumerate(raw):
            for char in _normalize(part["c"],self.strict):
                if not char.isspace():
                    symbols.append(char)
                    owners.append(i)
        def word(i):
            return 0<=i<len(raw) and raw[i]["c"].isascii() and raw[i]["c"].isalnum()
        state=0
        hits={}
        for i,char in enumerate(symbols):
            while state and char not in self.edges[state]:
                state=self.suffix[state]
            state=self.edges[state].get(char,0)
            node=state
            while node:
                if node in self.terminal and node not in self.ambiguous:
                    length,row=self.terminal[node]
                    first=owners[i+1-length]
                    last=owners[i]
                    if whole:
                        ok=length==len(symbols)
                    else:
                        ok=not (word(first-1) and word(first) or word(last) and word(last+1))
                    if ok and (first not in hits or last>hits[first][0]):
                        hits[first]=(last,row)
                node=self.outputs.get(node,0)
        used=-1
        for start,(end,row) in sorted(hits.items()):
            if start<=used:
                continue
            used=end
            rect=fitz.Rect(raw[start]["bbox"])
            for j in range(start+1,end+1):
                rect|=fitz.Rect(raw[j]["bbox"])
            if not rect.is_empty:
                yield row,rect


def link_titles(pdf,doc,entries,opts,password,output=None):
    titles=Titles(entries,opts.get("case",False))
    pages=[pg.obj for pg in pdf.pages]
    count=skipped=0
    examples=[]
    for n in page_numbers(opts,len(pages)):
        obj=pages[n-1]
        page=doc[n-1]
        page.set_rotation(0)
        matrix=~page.transformation_matrix
        existing=obj.get("/Annots")
        if existing is not None and not isinstance(existing,p.Array):
            raise ValueError("页面批注数组不完整，已保留原文档")
        boxes=[r for a in existing or [] if isinstance(a,p.Dictionary)
               and str(a.get("/Subtype")) in ("/Link","/Widget") and (r:=_rect(a.get("/Rect"))) is not None]
        occupied=defaultdict(list)
        def cells(rect):
            # A typical PDF line spans one or two buckets. Cap huge coordinates
            # to avoid unbounded work for an invalid annotation rectangle.
            return range(max(-4096,int(rect.y0//32)),min(4096,int(rect.y1//32))+1)
        for box in boxes:
            for ix in cells(box):
                occupied[ix].append(box)
        for block in page.get_text("rawdict",flags=0)["blocks"]:
            for line in block.get("lines",()):
                for row,rect in titles.matches(line,opts.get("whole",True)):
                    if n==row["page"] and not opts.get("self"):
                        skipped+=1
                        continue
                    box=rect*matrix
                    if any(box.intersects(old) for ix in cells(box) for old in occupied[ix]):
                        skipped+=1
                        continue
                    for ix in cells(box):
                        occupied[ix].append(box)
                    if len(examples)<120:
                        examples.append({"page":n,"title":row["title"],"destination":row["page"]})
                    if not opts.get("preview"):
                        _add_link(pdf,obj,list(box),_destination(pages,row),row["title"],opts.get("underline"))
                    count+=1
                    if count>200000:
                        raise ValueError("链接过多，请缩小页码范围")
    stats=dict(count=count,items=examples,skipped=skipped,ambiguous=len(titles.ambiguous))
    if opts.get("preview") or count==0:
        return stats
    return _save_pikepdf(pdf,password=password,output=output,**stats)


def reorder(pdf,order,password,output=None):
    # Preserve references instead of importing copies. Old links, comments,
    # destination arrays, form field widgets and tagged /Pg entries use them.
    n=len(pdf.pages)
    if (not isinstance(order,list) or len(order)!=n or any(type(x) is not int for x in order)
            or set(order)!=set(range(1,n+1))):
        raise ValueError("排序必须包含全部页面且不能重复")
    objects=[page.obj for page in pdf.pages]
    if len({obj.objgen for obj in objects})!=n:
        raise ValueError("存在重复的页面引用，无法安全重排")
    if "/PageLabels" in pdf.Root:
        _labels(pdf,order)
    # pikepdf materializes inheritable resources, boxes and rotation on open.
    kids=[objects[i-1] for i in order]
    root=pdf.Root.Pages
    for node in kids:
        node.Parent=root
    root.Kids=A(kids)
    root.Count=n
    from bookmark_binding import _possible_signature
    signed = _possible_signature(pdf)
    return _save_pikepdf(pdf,password=password,output=output,count=n,signed=signed,keep_streams=True)


def process(args):
    opts=args.get("options") or {}
    password=opts.get("password","")
    operation=opts.get("operation")
    output=args.get("output")
    # Desktop outputs use a private, immutable source lease. Avoid a Python
    # file callback for every random read on large object tables.
    access=p.AccessMode.mmap if output else p.AccessMode.default
    with p.open(args["input"],password=password,access_mode=access) as pdf:
        if operation in ("collect","links"):
            with fitz.open(args["input"]) as doc:
                if doc.needs_pass and not doc.authenticate(password):
                    raise ValueError("PDF 密码错误")
                if operation=="collect":
                    return collect(pdf,doc,opts)
                return link_titles(pdf,doc,list(_entries(opts,len(pdf.pages))),opts,password,output)
        if operation=="web-links":
            from bookmark_actions import convert_files
            return convert_files(pdf,opts,password,output)
        if operation=="chapters":
            from bookmark_chapters import chapters
            return chapters(pdf,list(_entries(opts,len(pdf.pages))),opts,password,output,args["input"])
        if operation=="contents-list":
            from contents_refresh import inventory
            return dict(groups=inventory(pdf))
        if operation=="contents":
            return contents(pdf,list(_entries(opts,len(pdf.pages))),opts,password,output)
        if operation in ("page-inventory","subset"):
            from bookmark_pages import survey, subset
            if operation=="page-inventory":
                return survey(pdf)
            return subset(pdf,opts.get("order"),password,output)
        if operation=="reorder":
            return reorder(pdf,opts.get("order"),password,output)
    raise ValueError("未知书签操作")
