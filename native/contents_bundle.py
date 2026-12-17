"""Index explicitly selected PDFs without merging them or following any actions."""
import io
import re

import pikepdf as p
from pikepdf import Array as A, Dictionary as D, Name as N

from bookmark_output import _add_link, _entries, _labels, render_contents
from bookmark_sources import _resolve_destinations, _rgb, compact
from contents_layout import Contents, rgb
from pdf_standards import _preview_page_labels, _read_page_label_ranges, _save_pikepdf

MAX_ITEMS=200000


def outlines(pdf,budget):
    root=pdf.Root.get("/Outlines")
    todo=[(root.get("/First"),1)] if isinstance(root,p.Dictionary) else []
    seen=set()
    while todo:
        node,depth=todo.pop()
        if not isinstance(node,p.Dictionary):
            continue
        if node.is_indirect:
            if node.objgen in seen:
                continue
            seen.add(node.objgen)
        if not budget[0]:
            raise ValueError("书签数量无效（最多 200,000 条）")
        budget[0]-=1
        todo.extend(((node.get("/Next"),depth),(node.get("/First"),depth+1)))
        yield node,depth


def collect(pdf,file,index,opts,budget):
    n=len(pdf.pages)
    minimum,maximum=opts.get("minLevel",1),opts.get("depth",0)
    if (type(minimum) is not int or type(maximum) is not int or minimum<1
            or maximum and maximum<minimum):
        raise ValueError("起始层级不能大于结束层级")
    labels=None
    if opts.get("labelMode","logical") in ("logical","named") and "/PageLabels" in pdf.Root:
        labels=_preview_page_labels(_read_page_label_ranges(pdf),n,limit=n)
    resolve=None
    entries=[]
    skipped=0
    # The level of the optional file heading is independent of source filters.
    heading=opts.get("fileHeadings",True)
    retained=[]
    for node,level in outlines(pdf,budget):
        # Pop even when the current node will be omitted. Otherwise its
        # children can silently migrate under a previous sibling.
        while retained and retained[-1]>=level:
            retained.pop()
        if level<minimum or (maximum and level>maximum):
            continue
        title=node.get("/Title")
        if not isinstance(title,p.String) or not compact(title):
            skipped+=1
            continue
        action=node.get("/A")
        dest=node.get("/Dest")
        if isinstance(action,p.Dictionary):
            dest=action.get("/D") if action.get("/S")==N.GoTo else None
        if resolve is None:
            resolve=_resolve_destinations(pdf)
        local=resolve(dest)
        if not local and opts.get("invalid")!="heading":
            skipped+=1
            continue
        named=str(dest)[1:] if isinstance(dest,p.Name) else str(dest) if isinstance(dest,p.String) else ""
        flags=node.get("/F",0)
        if type(flags) is not int:
            flags=0
        retained.append(level)
        text=str(title)
        if bytes(title).startswith((b"\xfe\xff",b"\xef\xbb\xbf")):
            text=re.sub(r"\x1b[A-Za-z]{2}(?:[A-Za-z]{2})?\x1b","",text)
        entries.append(dict(title=text,level=len(retained)+int(bool(heading)),named=named,
                            color=_rgb(node),bold=bool(flags&2),italic=bool(flags&1),
                            **(local or {"headingOnly":True})))
    fallback=not any(row.get("page") for row in entries)
    if heading or fallback:
        if not heading:
            for row in entries:
                row["level"]+=1
        entries.insert(0,dict(title=compact(file["title"]) or file["file"],page=1,level=1,mode="Fit",
                              args=[],bold=True,color="#164F96"))
    result=list(_entries(dict(operation="contents",entries=entries,
                              compactSpaces=opts.get("compactSpaces")),n))
    for row in result:
        row["fileIndex"]=index
        if row["page"]:
            row["remoteLabel"]=labels[row["page"]-1] if labels else str(row["page"])
    return result,skipped,fallback


def actions(pdf,files,entries,new_window):
    specs=[]
    for file in files:
        # ISO 32000-2 7.11.2–3. Both file names use slash-separated relative
        # paths. Do not include a source path, platform key or embedded file.
        name=file["file"]
        specs.append(pdf.make_indirect(D(Type=N.Filespec,F=p.String(name),
                    UF=p.String(b"\xfe\xff"+name.encode("utf-16-be")))))
    for row in entries:
        if not row["page"]:
            continue
        # Remote explicit destinations begin with a zero-based integer, never
        # an indirect reference into the new index (12.6.4.3).
        dest=A([row["page"]-1,N("/"+row["mode"]),*row["args"]])
        action=D(S=N.GoToR,F=specs[row["fileIndex"]],D=dest)
        if new_window:
            action.NewWindow=True
        row["action"]=pdf.make_indirect(action)


def add_outline(pdf,entries):
    root=pdf.make_indirect(D(Type=N.Outlines))
    pdf.Root.Outlines=root
    pdf.Root.PageMode=N.UseOutlines
    # Keep the path to the last node. When filters skip a level, attach
    # the next entry to the nearest remaining ancestor in its own file.
    stack=[(0,root,-1)]
    previous=-1
    for index,row in enumerate(entries):
        while len(stack)>1 and (previous!=row["fileIndex"] or stack[-1][0]>=row["level"]):
            _,closed,start=stack.pop()
            if index-start>1:
                closed.Count=index-start-1
        parent=stack[-1][1]
        previous=row["fileIndex"]
        mark=pdf.make_indirect(D(Title=p.String(row["title"]),Parent=parent,
                                 C=A(rgb(row["color"])),F=int(row["italic"])+2*int(row["bold"])))
        if row["page"]:
            mark.A=row["action"]
        last=parent.get("/Last")
        if last is None:
            parent.First=mark
        else:
            mark.Prev=last
            last.Next=mark
        parent.Last=mark
        stack.append((row["level"],mark,index))
    for _,node,start in stack:
        if len(entries)-start>1:
            node.Count=len(entries)-start-1


def process(args):
    opts=args["options"]
    files=args["files"]
    if not isinstance(files,list) or not 1<=len(files)<=100:
        raise ValueError("请选择 1 至 100 份 PDF")
    entries=[]
    budget=[MAX_ITEMS]
    layout=None
    skipped=fallback=0
    counts=[]
    for index,file in enumerate(files):
        try:
            with p.open(file["path"]) as source:
                if not len(source.pages):
                    raise ValueError("PDF 没有页面")
                if not layout:
                    layout=Contents(opts,source.pages[0])
                part,omitted,first_only=collect(source,file,index,opts,budget)
        except p.PasswordError:
            raise ValueError("第 {0} 份 PDF 需要密码，请先解密后再添加".format(index+1)) from None
        except (p.PdfError,OSError):
            raise ValueError("无法读取第 {0} 份 PDF，请检查文件".format(index+1)) from None
        entries.extend(part)
        counts.append(dict(items=len(part),skipped=omitted,firstOnly=first_only))
        skipped+=omitted
        fallback+=int(first_only)
    summary,links,data=render_contents(layout,layout.plan(entries,None),len(entries),opts)
    summary.update(files=counts,skipped=skipped,firstOnly=fallback)
    if data is None:
        return summary
    with p.open(io.BytesIO(data)) as pdf:
        pdf.docinfo.Title=p.String(layout.title)
        _labels(pdf,[None]*len(pdf.pages),layout.prefix,layout.number_style,layout.start)
        actions(pdf,files,entries,opts.get("newWindow",False))
        for page,targets in zip(pdf.pages,links):
            for rect,row in targets:
                _add_link(pdf,page.obj,rect,None,row["title"],action=row["action"])
        if opts.get("includeBookmark",True):
            add_outline(pdf,entries)
        return _save_pikepdf(pdf,min_version="1.7",output=args.get("output"),**summary)
