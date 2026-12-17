"""Recognize, verify and regenerate Folio contents pages in a new copy.

Use a page piece dictionary (ISO 32000-2 §14.5). Matching text or a
bookmark title alone never authorizes removal of a page.
"""
from datetime import datetime, timezone
from hashlib import sha256
from uuid import uuid4
import re

import pikepdf as p
from pikepdf import Dictionary as D, Name as N

CHANGED="旧目录含有其他内容或批注，请保留原目录并另插新目录"
REFERENCED="待移除的目录页仍被引用，请保留原目录或调整排版"


def _tag(obj):
    try:
        tag=obj.PieceInfo.Folio.Private
        if (tag.Kind==N.BookmarkContents and tag.Version==1 and
                re.fullmatch(r"[a-f0-9]{32}",str(tag.ID))):
            return tag
    except (AttributeError,KeyError,TypeError,ValueError,p.PdfError):
        pass
    return None


def inventory(pdf):
    groups=[]
    for number,page in enumerate(pdf.pages,1):
        tag=_tag(page.obj)
        if tag is None or tag.get("/Index")!=1:
            continue
        count=tag.get("/Count")
        if type(count) is int and 1<=count<=len(pdf.pages):
            groups.append(dict(id=str(tag.ID),start=number,count=count,
                               title=str(tag.get("/Title",""))[:160]))
    return groups


def _digest(obj,cache,depth=0):
    # The checksum survives object renumbering. Only descend into generated
    # page resources, never a link's destination page or the whole page tree.
    if depth>32:
        raise ValueError(CHANGED)
    indirect=getattr(obj,"is_indirect",False)
    if indirect and obj.objgen in cache:
        return cache[obj.objgen]
    if indirect:
        if len(cache)>200000:
            raise ValueError(CHANGED)
        cache[obj.objgen]=b"cycle"
    h=sha256()
    if isinstance(obj,(p.Dictionary,p.Stream,dict)):
        h.update(b"D")
        for k in sorted(obj.keys()):
            if isinstance(obj,p.Stream) and k=="/Length":
                continue
            h.update(k.encode("utf-8"))
            h.update(_digest(obj[k],cache,depth+1))
        if isinstance(obj,p.Stream):
            if int(obj.get("/Length",0))>64*1024**2:
                raise ValueError(CHANGED)
            h.update(obj.read_raw_bytes())
    elif isinstance(obj,(p.Array,list)):
        h.update(b"A")
        for child in obj:
            h.update(_digest(child,cache,depth+1))
    elif isinstance(obj,p.String):
        h.update(b"S"+str(obj).encode("utf-8"))
    elif isinstance(obj,p.Name):
        h.update(b"N"+str(obj).encode("utf-8"))
    elif obj is None or type(obj) is bool:
        h.update(str(obj).encode())
    else:
        h.update(("%.6f"%float(obj)).encode())
    result=h.digest()
    if indirect:
        cache[obj.objgen]=result
    return result


def fingerprint(page,cache):
    allowed={"/Type","/Parent","/MediaBox","/CropBox","/Rotate","/Contents","/Resources",
             "/Annots","/PieceInfo","/LastModified"}
    if set(page.keys())-allowed or int(page.get("/Rotate",0))%360:
        raise ValueError(CHANGED)
    layout=[page.MediaBox,page.get("/CropBox",page.MediaBox),page.Contents,page.Resources]
    for link in page.get("/Annots",[]):
        if (link.get("/Subtype")!=N.Link or "/A" in link or not isinstance(link.get("/Dest"),p.Array)
                or not len(link.Dest) or link.get("/P") is None or link.P.objgen!=page.objgen):
            raise ValueError(CHANGED)
        # Destination pages can move as the document is edited. The text,
        # appearance, position and zoom of each generated link are protected.
        fields={k:link[k] for k in link.keys() if k not in ("/P","/Dest")}
        fields["/Dest"]=list(link.Dest)[1:]
        layout.append(fields)
    return _digest(layout,cache).hex()


def stamp(pdf,start,count,title,group=None):
    group=group or uuid4().hex
    date=p.String(datetime.now(timezone.utc).strftime("D:%Y%m%d%H%M%SZ"))
    cache={}
    for offset in range(count):
        page=pdf.pages[start-1+offset].obj
        marker=D(Kind=N.BookmarkContents,Version=1,ID=p.String(group),Index=offset+1,
                 Count=count,Title=p.String(title),Digest=p.String(fingerprint(page,cache)))
        page.LastModified=date
        page.PieceInfo=D(Folio=D(LastModified=date,Private=marker))
    return group


def locate(pdf,key):
    groups=inventory(pdf)
    matches=[g for g in groups if key=="auto" or g["id"]==key]
    if not matches:
        raise ValueError("未找到可更新的 Folio 目录，请选择其他插入位置")
    if len(matches)!=1:
        raise ValueError("文档内有多份目录，请指定要更新的目录")
    chosen=matches[0]
    start=chosen["start"]-1
    count=chosen["count"]
    if start+count>len(pdf.pages) or count==len(pdf.pages):
        raise ValueError(CHANGED)
    cache={}
    try:
        for i in range(count):
            page=pdf.pages[start+i].obj
            tag=_tag(page)
            if (tag is None or str(tag.ID)!=chosen["id"] or tag.Index!=i+1 or tag.Count!=count or
                    set(page.PieceInfo.keys())!={"/Folio"} or str(tag.Digest)!=fingerprint(page,cache)):
                raise ValueError(CHANGED)
    except (AttributeError,KeyError,TypeError,ValueError,OverflowError,p.PdfError) as exc:
        raise ValueError(CHANGED) from exc
    return chosen


def check_shrink(pdf,old,count):
    if not old or old["count"]<=count:
        return
    # Keep references to all surviving pages valid. For surplus pages, only
    # the page tree and the old links' /P pointers are allowed to refer back.
    begin=old["start"]-1
    removed={pdf.pages[i].obj.objgen for i in range(begin+count,begin+old["count"])}
    own_links={a.objgen for j in range(begin+count,begin+old["count"])
               for a in pdf.pages[j].obj.get("/Annots",[]) if a.is_indirect}
    def scan(obj,depth=0):
        if depth>64:
            raise ValueError(REFERENCED)
        if depth and getattr(obj,"is_indirect",False):
            if obj.objgen in removed:
                raise ValueError(REFERENCED)
            return
        if isinstance(obj,p.Array):
            for child in obj:
                scan(child,depth+1)
        elif isinstance(obj,(p.Stream,p.Dictionary)):
            tree=obj.get("/Type")==N.Pages
            for k,v in obj.items():
                if (k=="/Kids" and tree) or (k=="/P" and obj.objgen in own_links):
                    continue
                scan(v,depth+1)
    for obj in pdf.objects:
        scan(obj)


def insert_pages(pdf,extra,start,previous):
    # Replace page contents in place so existing destinations, name trees
    # and internal cross-references retain their original page identities.
    count=len(extra.pages)
    for i in range(previous-1,count-1,-1):
        del pdf.pages[start-1+i]
    for i,pg in enumerate(extra.pages):
        index=start-1+i
        if i<previous:
            pdf.pages.append(pg)
            pdf.pages[index].emplace(pdf.pages[-1])
            del pdf.pages[-1]
        else:
            pdf.pages.insert(index,pg)


def refresh_outline(pdf,old,title):
    if not old:
        return False
    page=pdf.pages[old["start"]-1].obj
    root=pdf.Root.get("/Outlines")
    current=root.get("/First") if isinstance(root,p.Dictionary) else None
    seen=set()
    while isinstance(current,p.Dictionary) and current.is_indirect and current.objgen not in seen:
        seen.add(current.objgen)
        dest=current.get("/Dest")
        action=current.get("/A")
        if isinstance(action,p.Dictionary) and action.get("/S")==N.GoTo:
            dest=action.get("/D")
        if (isinstance(dest,p.Array) and len(dest) and getattr(dest[0],"objgen",None)==page.objgen
                and (str(current.get("/FolioTOC",""))==old["id"] or str(current.get("/Title",""))==old["title"])):
            if str(current.get("/Title",""))==old["title"]:
                current.Title=p.String(title)
            return True
        current=current.get("/Next")
    return False
