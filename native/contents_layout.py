"""Lay out an interactive table of contents in PDF points before drawing it."""
import re
import unicodedata
from pathlib import Path

import fitz

from bookmark_sources import compact
from contents_bidi import COMPLEX, Directional, clusters, extra_face, logical, right_first

MM = 72 / 25.4
PAPER = {"a3": (297*MM,420*MM), "a4": (210*MM,297*MM), "a5": (148*MM,210*MM),
         "letter": (612,792), "legal": (612,1008), "b5": (176*MM,250*MM)}
BUILTINS = {
    "sans": ("helv","hebo","heit","hebi"),
    "serif": ("tiro","tibo","tiit","tibi"),
    "mono": ("cour","cobo","coit","cobi"),
}
FONTS = Path(__file__).parent/"fonts"
ACCENT = "#194B99"
MUTED = "#46586E"
BODY = "#192639"


def number(opts,key,default,lo,hi):
    v=opts.get(key,default)
    if type(v) not in (int,float) or not lo <= v <= hi:
        raise ValueError("目录尺寸或间距超出范围")
    return v


def rgb(color):
    if not isinstance(color,str) or not re.fullmatch(r"#[0-9a-fA-F]{6}",color):
        raise ValueError("目录颜色无效")
    return tuple(int(color[i:i+2],16)/255 for i in (1,3,5))


def paper_size(opts,first):
    key=opts.get("paper","a4")
    if key=="source":
        # The visible size includes /Rotate and /UserUnit. Keep a non-zero
        # crop origin out of the new page's local coordinate system.
        media=list(map(float,first.mediabox))
        crop=list(map(float,first.cropbox))
        unit=float(first.obj.get("/UserUnit",1))
        width=(min(crop[2],media[2])-max(crop[0],media[0]))*unit
        height=(min(crop[3],media[3])-max(crop[1],media[1]))*unit
        if int(first.obj.get("/Rotate",0))%180==90:
            width,height=height,width
    elif key=="custom":
        width=number(opts,"width",0,72,14400)
        height=number(opts,"height",0,72,14400)
    elif isinstance(key,str) and key in PAPER:
        width,height=PAPER[key]
    else:
        raise ValueError("目录纸张类型无效")
    if not (72<=width<=14400 and 72<=height<=14400):
        raise ValueError("原页面尺寸不适合目录，请选择其他纸张")
    orientation=opts.get("orientation","auto")
    if orientation not in ("auto","portrait","landscape"):
        raise ValueError("目录纸张方向无效")
    if orientation!="auto" and (width>height)!=(orientation=="landscape"):
        width,height=height,width
    return width,height


class Contents:
    def __init__(self,opts,first):
        self.opts=opts
        self.width,self.height=paper_size(opts,first)
        self.size=number(opts,"size",11,6,48)
        self.title=compact(opts.get("title"))[:160] or "Contents"
        self.faces={}
        self.bidi=None
        self.metrics={}
        self.missing=set()
        self.styles=opts.get("styles") or {}
        if not isinstance(self.styles,dict):
            raise ValueError("目录文字样式无效")
        self.resolved={}
        self.left=number(opts,"marginLeft",48,0,14400)
        self.top=number(opts,"marginTop",41,0,14400)
        self.right=self.width-number(opts,"marginRight",48,0,14400)
        self.bottom=self.height-number(opts,"marginBottom",34,0,14400)
        self.leading=number(opts,"leading",1.48,1.1,3)
        self.indent=number(opts,"indent",16,0,144)
        self.gap=number(opts,"itemGap",4,0,72)
        self.leaders=opts.get("leaderStyle","dots" if opts.get("leaders",True) else "none")
        if self.leaders not in ("dots","dashes","line","none"):
            raise ValueError("目录引导线样式无效")
        self.footer=opts.get("footer",True)
        self.repeat=opts.get("repeatTitle",True)
        self.title_align=opts.get("titleAlign","left")
        self.label_mode=opts.get("labelMode","logical" if opts.get("logical",True) else "physical")
        if self.label_mode not in ("logical","original","physical","named","none"):
            raise ValueError("目录页码类型无效")
        self.prefix=compact(opts.get("labelPrefix","TOC-"))[:48]
        self.number_style=opts.get("numberStyle","D")
        self.start=opts.get("numberStart",1)
        if (self.number_style not in ("D","r","R","a","A") or type(self.start) is not int
                or not 1<=self.start<=99999):
            raise ValueError("目录页码设置无效")
        self.short_labels=0
        self.untargeted=0
        if self.right-self.left<48 or self.bottom-self.top<54:
            raise ValueError("页边距过大，请减小边距或增大纸张")

    def style(self,part):
        if part not in self.resolved:
            main=part=="level1"
            title=part=="title"
            raw=self.styles.get(part,{})
            if not isinstance(raw,dict):
                raise ValueError("目录文字样式无效")
            size=number(raw,"size",24 if title else self.size+int(main),6,96)
            color=rgb(raw.get("color",ACCENT if title or main else MUTED if part=="numbers" else BODY))
            font=raw.get("font","noto")
            if not isinstance(font,str) or (font not in (*BUILTINS,"noto") and
                    not re.fullmatch(r"system:[0-9a-f]{32}",font)):
                raise ValueError("目录字体无效")
            self.resolved[part]=(size,(font,bool(raw.get("bold")),bool(raw.get("italic")),color))
        return self.resolved[part]

    def face(self,key):
        if key in self.faces:
            return self.faces[key]
        if key.startswith("system:"):
            from system_fonts import select_font
            from font_match import load_font
            selected=select_font(key[7:])
            local=load_font(selected["fontKey"])
            if not local:
                raise ValueError("目录字体不可用，请重新选择")
            face=fitz.Font(fontfile=str(local["path"]))
        elif key in ("noto","fallback"):
            face=fitz.Font(fontfile=str(FONTS/("NotoSansSC.ttf" if key=="noto" else "DejaVuSans.ttf")))
        else:
            face=fitz.Font(fontname=key)
        self.faces[key]=face
        return face

    def metric(self,ch,style):
        name,bold,italic,_=style
        family=BUILTINS[name][int(bold)+2*int(italic)] if name in BUILTINS else name
        key=(family,ch)
        if key not in self.metrics:
            for font_key in dict.fromkeys([family,"noto","fallback"]):
                face=self.face(font_key)
                if face.has_glyph(ord(ch)):
                    break
            else:
                face=extra_face(self.faces,ch)
                if face is None:
                    self.missing.add(ch)
                    face=self.face("noto")
            self.metrics[key]=(face,face.text_length(ch,fontsize=1))
        return self.metrics[key]

    def width_of(self,text,size,style):
        if COMPLEX.search(text):
            if self.bidi is None:
                self.bidi=Directional(self)
            return self.bidi.line(text,style)[0]*size
        return sum(self.metric(c,style)[1] for c in text)*size

    def wrap(self,text,width,size,style):
        text=logical(text)
        for line in self._wrap(text,width,size,style):
            # Joined forms use different advances from isolated letters.
            while COMPLEX.search(line) and self.width_of(line,size,style)>width+.001:
                n=len(line)-1
                while n>0 and (unicodedata.combining(line[n]) or self.width_of(line[:n],size,style)>width+.001):
                    n-=1
                if n<1:
                    raise ValueError("目录列太窄，请减小缩进、字号或页边距")
                yield line[:n].rstrip()
                line=line[n:].lstrip()
            if line:
                yield line

    def _wrap(self,text,width,size,style):
        current=""
        length=0
        for ch in text:
            advance=self.metric(ch,style)[1]*size
            if advance>width+.001:
                raise ValueError("目录列太窄，请减小缩进、字号或页边距")
            if (current and length+advance>width and not unicodedata.category(ch).startswith("M")
                    and unicodedata.combining(current[-1])!=9 and ch not in "\u200c\u200d"
                    and current[-1] not in "\u200c\u200d"):
                at=current.rfind(" ")
                if at>0 and at>len(current)*.55 and ch!=" ":
                    yield current[:at].rstrip()
                    current=current[at+1:]
                    length=self.width_of(current,size,style)
                    if current and length+advance>width:
                        yield current.rstrip()
                        current=""
                        length=0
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
        self.short_labels=0
        self.untargeted=0
        pages=[[]]
        span=self.right-self.left
        heading,head=self.style("title")
        if "title" not in self.styles:
            heading=max(14,min(heading,heading*span/max(1,self.width_of(logical(self.title),heading,head))))
        title_lines=list(self.wrap(self.title,span,heading,head))
        top=self.top+len(title_lines)*heading*1.3+26
        bottom=self.bottom-(22 if self.footer else 0)
        if bottom-top<self.size*1.5:
            raise ValueError("目录标题或页边距占用过多空间，请调整排版")
        y=top
        minimum=min(e["level"] for e in entries)
        label_size,numbers=self.style("numbers")
        for pos,row in enumerate(entries):
            level=row["level"]-minimum
            size,style=self.style("level"+str(row["level"]))
            if self.opts.get("useBookmarkStyles"):
                style=(style[0],row.get("bold",False),row.get("italic",False),rgb(row.get("color",BODY)))
            page=row["page"]
            if not page:
                self.untargeted+=1
            label="" if not page or self.label_mode=="none" else (
                row["remoteLabel"] if labels is None else labels[page-1])
            if self.label_mode=="named" and page:
                label=row.get("named") or label
            label=logical(label)
            label_width=self.width_of(label,label_size,numbers)
            if label and label_width>span*.42:
                label=str(page)
                label_width=self.width_of(label,label_size,numbers)
                self.short_labels+=1
            right=self.right-label_width
            pad=max(12,size) if label else 0
            # Keep deep outlines usable even on smaller paper.
            width=right-self.left-pad
            left=self.left+min(level*self.indent,max(0,width-max(size*6,span*.28)))
            lines=list(self.wrap(row["title"],right-left-pad,size,style))
            tallest=max(size,label_size if label else 0)
            step=max(size*self.leading,tallest*1.25)
            gap=self.gap*(1.6 if not level else 1)
            height=step*len(lines)
            if pos+1<len(entries) and entries[pos+1]["level"]>row["level"]:
                # Keep a heading with at least the first line of its child.
                child,_=self.style("level"+str(entries[pos+1]["level"]))
                extra=gap+max(child*self.leading,max(child,label_size)*1.25)
                if height+extra<=bottom-(top if self.repeat else self.top):
                    height+=extra
            if y+height>bottom and pages[-1]:
                pages.append([])
                y=top if self.repeat else self.top
            for i,line in enumerate(lines):
                if y+step>bottom:
                    if pages[-1]:
                        pages.append([])
                        y=top if self.repeat else self.top
                    if y+step>bottom:
                        raise ValueError("目录文字无法放入纸张，请减小字号或页边距")
                last=i==len(lines)-1
                pages[-1].append((row,left,y+tallest,line,size,style,label if last else "",right))
                y+=step
            y+=gap
        return pages,heading,title_lines

    def paint(self,doc,plan,index,*,sheet=False):
        pages,heading,title_lines=plan
        page=doc.new_page(width=self.width,height=self.height)

        def emit(writer,font,y,style):
            bold=style[1] and not font.flags.get("bold")
            italic=style[2] and not font.flags.get("italic")
            morph=None if not italic else (fitz.Point(0,y),fitz.Matrix(1,0,.19,1,0,0))
            writer.write_text(page,color=style[3],render_mode=2 if bold else 0,morph=morph)

        def put(x,y,text,size,style,plain=False):
            if not plain and COMPLEX.search(text):
                if self.bidi is None:
                    self.bidi=Directional(self)
                for offset,segment,face,points in self.bidi.line(text,style)[1]:
                    origin=x+offset*size
                    if points:
                        for group,word,reordered in clusters(points,segment):
                            emit(self.bidi.writer(page,origin,y,size,face,group),face,y,style)
                            # Parentheses may be mirrored in RTL but also
                            # used unmirrored elsewhere in the same font.
                            if reordered or any(unicodedata.mirrored(c) for c in word):
                                ref=page.get_contents()[-1]
                                label=word.encode("utf-16-be").hex().encode("ascii")
                                doc.update_stream(ref,b"/Span <</ActualText <FEFF"+label+b">>> BDC\n"+
                                                  doc.xref_stream(ref)+b"\nEMC")
                    else:
                        put(origin,y,segment,size,style,True)
                return
            start=0
            while start<len(text):
                font=self.metric(text[start],style)[0]
                end=start+1
                while end<len(text) and self.metric(text[end],style)[0] is font:
                    end+=1
                segment=text[start:end]
                # Emit consecutive font runs in reading order. Grouping by
                # color would extract the headings and numbers before the text.
                writer=fitz.TextWriter(page.rect)
                writer.append((x,y),segment,font=font,fontsize=size)
                emit(writer,font,y,style)
                x+=sum(self.metric(c,style)[1] for c in segment)*size
                start=end

        _,head=self.style("title")
        label_size,numbers=self.style("numbers")
        y=self.top
        if not sheet and (not index or self.repeat):
            for line in title_lines:
                y+=heading*1.3
                free=max(0,self.right-self.left-self.width_of(line,heading,head))
                factor={"left":0,"center":.5,"right":1}.get(self.title_align,0)
                put(self.left+free*factor,y,line,heading,head)
            page.draw_line((self.left,y+11),(self.right,y+11),width=1,color=head[3])
        links=[]
        for row,left,baseline,line,size,style,label,right in pages[index]:
            rtl=not sheet and right_first(row["title"])
            length=self.width_of(line,size,style)
            origin=self.right-(left-self.left)-length if rtl else left
            put(origin,baseline,line,size,style)
            if label:
                put(self.left if rtl else right,baseline,label,label_size,numbers)
                start,end=((self.left+self.right-right+5,origin-6) if rtl else
                           (origin+length+6,right-5))
                if start<end-3 and self.leaders!="none":
                    dash={"dots":"[1 2.2] 0","dashes":"[4 3] 0","line":None}[self.leaders]
                    page.draw_line((start,baseline-1),(end,baseline-1),width=.65,dashes=dash,color=(.52,.60,.7))
            if row["page"]:
                h=max(size,label_size if label else 0)
                x1,x2=(self.left,self.right-(left-self.left)) if rtl else (left,right if sheet else self.right)
                rect=[max(0,x1-2),max(0,self.height-baseline-h*.25),
                      min(self.width,x2+2),min(self.height,self.height-baseline+h)]
                links.append((rect,row))
        if self.footer:
            page.draw_line((self.left,self.bottom-17),(self.right,self.bottom-17),width=.5,color=(.8,.84,.89))
            footer=f"{index+1} / {len(pages)}"
            put(self.right-self.width_of(footer,9,numbers),self.bottom-3,footer,9,numbers)
        # Compress small consecutive text and line streams on the new pages.
        page.clean_contents(sanitize=False)
        return page,links
