"""Build clickable contents, text links and reordered copies from local outline targets."""
from collections import defaultdict, deque
import base64
import io
import math
from pathlib import Path
import unicodedata

import fitz
import pikepdf as p

from bookmark_sources import MODES, page_numbers, collect, compact, _rect
from pdf_standards import _read_page_label_ranges, _preview_page_labels, _save_pikepdf
from pikepdf import Name as N, Dictionary as D, Array as A


def _entries(opts, count):
    rows=opts.get("entries")
    if not isinstance(rows,list) or len(rows)>200000:
        raise ValueError("书签数量无效（最多 200,000 条）")
    for entry in rows:
        if not isinstance(entry,dict):
            raise ValueError("跳转目标无效")
        page=entry.get("page")
        mode=entry.get("mode")
        args=entry.get("args")
        if (type(page) is not int or page<1 or page>count or mode not in MODES
                or not isinstance(args,list) or len(args)!=MODES[mode]
                or any(v is not None and (type(v) not in (float,int) or not math.isfinite(v)) for v in args)
                or mode=="FitR" and (None in args or args[0]>=args[2] or args[1]>=args[3])
                or mode=="XYZ" and (args[2] or 0)<0):
            raise ValueError("跳转目标无效")
        title=compact(entry.get("title"))
        if title:
            depth=entry.get("level",1)
            yield dict(title=title,page=page,mode=mode,args=args,level=depth if type(depth) is int and depth>0 else 1)


def _labels(pdf, order, toc_prefix="TOC-"):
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
            style,prefix,seq="D",toc_prefix,toc_number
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


def _add_link(pdf,page,rect,dest,title,visible=False):
    if not isinstance(page.get("/Annots"),p.Array):
        page.Annots=A()
    link=D(Type=N.Annot,Subtype=N.Link,Rect=A(rect),Dest=dest,Border=[0,0,0],H=N.I,
           Contents=p.String(title),P=page,F=4)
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
    root.Count=max(0,int(root.get("/Count",0)))+1


class Contents:
    """Measure text with the exact font that is painted. Rows wrap before the page label."""
    def __init__(self,opts):
        self.opts=opts
        self.width,self.height=(612,792) if opts.get("paper")=="letter" else (595,842)
        self.size=max(9,min(int(opts.get("size",11)),18))
        self.title=compact(opts.get("title"))[:160] or "Contents"
        self.base=fitz.Font(fontfile=str(Path(__file__).parent/"fonts"/"NotoSansSC.ttf"))
        self.alt=fitz.Font(fontfile=str(Path(__file__).parent/"fonts"/"DejaVuSans.ttf"))
        self.cache={}
        self.missing=set()
        self.left=48
        self.right=self.width-48
        self.bottom=self.height-54

    def metric(self,ch):
        if ch not in self.cache:
            font=self.base
            if not font.has_glyph(ord(ch)):
                if self.alt.has_glyph(ord(ch)):
                    font=self.alt
                else:
                    self.missing.add(ch)
            self.cache[ch]=(font,font.text_length(ch,fontsize=1))
        return self.cache[ch]

    def width_of(self,text,size):
        return sum(self.metric(c)[1] for c in text)*size

    def wrap(self,text,width,size):
        current=""
        length=0
        for ch in text:
            advance=self.metric(ch)[1]*size
            if current and length+advance>width and not unicodedata.combining(ch):
                at=current.rfind(" ")
                if at>0 and at>len(current)*.6 and ch!=" ":
                    yield current[:at]
                    current=current[at+1:]
                    length=self.width_of(current,size)
                else:
                    yield current.rstrip()
                    current=""
                    length=0
            if current or ch!=" ":
                current+=ch
                length+=advance
        if current:
            yield current

    def plan(self,entries,labels):
        pages=[[]]
        heading_size=max(14,min(25,25*(self.right-self.left)/max(1,self.width_of(self.title,25))))
        title_lines=list(self.wrap(self.title,self.right-self.left,heading_size))
        top=41+len(title_lines)*heading_size*1.3+37
        if top>self.height*.45:
            raise ValueError("目录标题过长，请缩短标题")
        y=top
        minimum=min(e["level"] for e in entries)
        for row in entries:
            indent=min(9,row["level"]-minimum)
            left=self.left+16*indent
            size=self.size+(1 if not indent else 0)
            label=labels[row["page"]-1]
            if self.width_of(label,self.size)>150:
                label=str(row["page"])
            right=self.right-self.width_of(label,self.size)
            lines=list(self.wrap(row["title"],right-left-24,size))
            step=size*1.48
            gap=8 if not indent else 4
            if y+step*len(lines)+gap>self.bottom and pages[-1]:
                pages.append([])
                y=top
            for i,line in enumerate(lines):
                if y+step>self.bottom:
                    pages.append([])
                    y=top
                last=i==len(lines)-1
                pages[-1].append((row,left,y,line,size,indent,label if last else "",right))
                y+=step
            y+=gap
        return pages,heading_size,title_lines

    def put(self,writer,x,y,text,size):
        start=0
        while start<len(text):
            font=self.metric(text[start])[0]
            end=start+1
            while end<len(text) and self.metric(text[end])[0] is font:
                end+=1
            segment=text[start:end]
            writer.append((x,y),segment,font=font,fontsize=size)
            x+=self.width_of(segment,size)
            start=end

    def paint(self,doc,plan,index):
        pages,heading_size,title_lines=plan
        page=doc.new_page(width=self.width,height=self.height)
        header,body,numbers=[fitz.TextWriter(page.rect) for _ in range(3)]
        accent=(.10,.29,.60)
        muted=(.27,.34,.43)
        y=41
        for line in title_lines:
            y+=heading_size*1.3
            self.put(header,self.left,y,line,heading_size)
        page.draw_line((self.left,y+12),(self.right,y+12),width=1.1,color=accent)
        links=[]
        for row,left,baseline,line,size,indent,label,right in pages[index]:
            self.put(body if indent else header,left,baseline,line,size)
            if label:
                self.put(numbers,right,baseline,label,self.size)
                start=left+self.width_of(line,size)+7
                if start<right-9 and self.opts.get("leaders",True):
                    page.draw_line((start,baseline-1),(right-6,baseline-1),width=.7,dashes="[1 2] 0",color=(.52,.60,.7))
            links.append(([left-2,self.height-baseline-size*.35,self.right+2,self.height-baseline+size],row))
        page.draw_line((self.left,self.height-43),(self.right,self.height-43),width=.5,color=(.8,.84,.89))
        footer=f"{index+1} / {len(pages)}"
        self.put(numbers,self.right-self.width_of(footer,9),self.height-27,footer,9)
        for writer,color in [(header,accent),(body,(.10,.15,.22)),(numbers,muted)]:
            if writer.last_point is not None:
                writer.write_text(page,color=color)
        return page,links


def contents(pdf,entries,opts,password):
    if not entries:
        raise ValueError("当前范围没有可用的本地跳转书签")
    layout=Contents(opts)
    n=len(pdf.pages)
    start=opts.get("insertAt",1)
    if type(start) is not int or not 1<=start<=n+1:
        raise ValueError("目录插入页码超出范围")
    labels=_preview_page_labels(_read_page_label_ranges(pdf),n,limit=n)
    plan=layout.plan(entries,labels)
    if not opts.get("logical",True):
        # Physical body numbers include the newly inserted pages. Resolve
        # digit-width changes before painting the leaders.
        for _ in range(8):
            size=len(plan[0])
            labels=[str(i if i<start else i+size) for i in range(1,n+1)]
            plan=layout.plan(entries,labels)
            if size==len(plan[0]):
                break
        else:
            raise ValueError("无法稳定计算目录页码，请改用逻辑页码")
    count=len(plan[0])
    preview=opts.get("preview",False)
    which=max(1,min(int(opts.get("previewPage",1)),count))
    links=[]
    with fitz.open() as result:
        if preview:
            page,_=layout.paint(result,plan,which-1)
            png=page.get_pixmap(matrix=fitz.Matrix(1.4,1.4),alpha=False).tobytes("png")
            return dict(preview=base64.b64encode(png).decode(),count=count,page=which,
                        items=len(entries),missing=len(layout.missing))
        for i in range(count):
            _,targets=layout.paint(result,plan,i)
            links.append(targets)
        result.subset_fonts()
        data=result.tobytes(deflate=True,garbage=4)
    existing=[pg.obj for pg in pdf.pages]
    if opts.get("logical",True) or "/PageLabels" in pdf.Root:
        _labels(pdf,[*range(1,start),*([None]*count),*range(start,n+1)],compact(opts.get("labelPrefix")) or "TOC-")
    with p.open(io.BytesIO(data)) as extra:
        # Import pages together to preserve sharing of the subset fonts.
        for i,pg in enumerate(extra.pages):
            pdf.pages.insert(start+i-1,pg)
    for i,targets in enumerate(links):
        page=pdf.pages[start+i-1].obj
        for rect,row in targets:
            _add_link(pdf,page,rect,_destination(existing,row),row["title"])
    if opts.get("includeBookmark",True):
        _prepend_outline(pdf,layout.title,pdf.pages[start-1].obj)
    return _save_pikepdf(pdf,password=password,items=len(entries),count=count,missing=len(layout.missing))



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


def link_titles(pdf,doc,entries,opts,password):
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
    return _save_pikepdf(pdf,password=password,**stats)


def reorder(pdf,order,password):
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
    result=_save_pikepdf(pdf,password=password,count=n)
    with p.open(io.BytesIO(base64.b64decode(result["bytes"])),password=password) as check:
        if len(check.pages)!=n:
            raise ValueError("页数校验失败")
    return result


def process(args):
    opts=args.get("options") or {}
    password=opts.get("password","")
    operation=opts.get("operation")
    with p.open(args["input"],password=password) as pdf:
        if operation in ("collect","links"):
            with fitz.open(args["input"]) as doc:
                if doc.needs_pass and not doc.authenticate(password):
                    raise ValueError("PDF 密码错误")
                if operation=="collect":
                    return collect(pdf,doc,opts)
                return link_titles(pdf,doc,list(_entries(opts,len(pdf.pages))),opts,password)
        if operation=="contents":
            return contents(pdf,list(_entries(opts,len(pdf.pages))),opts,password)
        if operation=="reorder":
            return reorder(pdf,opts.get("order"),password)
    raise ValueError("未知书签操作")
