"""Bidirectional typesetting for new contents pages only.

Keep the text operations in logical order. ICU supplies the visual order of
runs, including numbers. Use MuPDF Story's own shaping engine to position
joined letters and accents in an RTL run, without inserting extra PDF pages.
"""
import html
import re
import unicodedata
from functools import lru_cache

import fitz
from bidi_text import SCRIPT, runs

# Contextual forms and dependent vowels must be positioned as a unit.
INDIC=re.compile(r"[\u0900-\u0dff\u0e00-\u0fff\u1000-\u109f\u1780-\u17ff]")
COMPLEX=re.compile(SCRIPT.pattern+"|"+INDIC.pattern)
PRESENTATION=re.compile(r"[\ufb50-\ufdff\ufe70-\ufefc]")
CSS="""@font-face {font-family:idx;src:url(text.ttf)}
body,div{font-family:idx;font-size:20pt;margin:0;padding:0;white-space:pre}"""


def clusters(points,segment):
    """Keep pre-base vowels attached when readers reconstruct words.

    A reordered cluster gets its own ActualText. Applying that property to
    the entire word duplicates the unaffected suffix in some PDF readers.
    """
    if points[0][4] or "".join(p[5] for p in points)!=segment:
        yield points,segment,False
        return
    start=base=peak=0
    visual=sorted(range(len(points)),key=lambda j:points[j][2])
    for i,j in enumerate(visual):
        peak=max(peak,j)
        if peak!=i:
            continue
        if base<i:
            if base>start:
                yield points[start:base],"",False
            label="".join(p[5] for p in points[base:i+1])
            yield [points[k] for k in visual[base:i+1]],label,True
            start=i+1
        base=i+1
    if len(points)>start:
        yield points[start:],"",False


def extra_face(faces,ch):
    # Ask the same bundled fonts used by MuPDF to display the source PDF.
    # Accept a face only if this particular scalar is writable with that GID.
    m=fitz.mupdf
    gid,native=m.fz_encode_character_with_fallback(faces["fallback"].this,ord(ch),0,0)
    if not gid and ch in "\u0964\u0965":
        # The danda signs are shared Indic punctuation (Common script).
        # A generic script lookup can return a Latin face without the sign.
        key=("script","Noto Serif Devanagari Regular")
        if key not in faces:
            faces[key]=fitz.Font(script=fitz.UCDN_SCRIPT_DEVANAGARI)
        face=faces[key]
        return face if face.has_glyph(ord(ch)) else None
    if not gid:
        return None
    key=("script",native.fz_font_name())
    if key not in faces:
        face=fitz.Font()
        face.this=native
        faces[key]=face
    face=faces[key]
    if face.is_writable and face.has_glyph(ord(ch))==gid:
        return face
    return None


# Some outline producers use ETX and EOT around individual words. Font
# fallback can paint these C0 controls as unrelated visible characters.
# Strip them only in typeset copies. Preserve bidi marks and join controls.
NONPRINTING = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")


def logical(text):
    return PRESENTATION.sub(lambda m:unicodedata.normalize("NFKC",m[0]),NONPRINTING.sub("",text))


def right_first(text):
    if not SCRIPT.search(text):
        return False
    for c in text:
        kind=unicodedata.bidirectional(c)
        if kind in ("L","R","AL"):
            return kind!="L"
    return False


def readable_map(data):
    """Extract contextual forms and lam-alef as normal letters in this index."""
    from generated_cmaps import _GENERATED_ENTRY
    def replace(match):
        first=int(match[2],16)
        last=int(match[3],16) if match[3] else first
        start=int(match[4],16)
        if start>0xfefc or start+last-first<0xfb50:
            return match[0]
        def target(cp):
            return b"<"+logical(chr(cp)).encode("utf-16-be").hex().encode()+b">"
        if not match[3]:
            return match[1]+target(start)
        values=b" ".join(target(start+i) for i in range(last-first+1))
        return match[1]+b"["+values+b"]"
    return _GENERATED_ENTRY.sub(replace,data)


def extend_map(data,values):
    # Unencoded alternates (e.g., the contextual pre-base vowel in किताब)
    # can be missing from the inverse cmap of the font. Supply only unused
    # codes whose inferred logical cluster is unique across the document.
    from generated_cmaps import _GENERATED_ENTRY
    from shaped_cmaps import _bfchar
    missing={gid:s for gid,s in values.items() if gid>0 and s}
    for match in _GENERATED_ENTRY.finditer(data):
        a=int(match[2],16)
        b=int(match[3],16) if match[3] else a
        for gid in range(a,b+1):
            missing.pop(gid,None)
    if missing and data.count(b"endcmap")==1:
        data=data.replace(b"endcmap",_bfchar(missing)+b"endcmap")
    return data


def finish_maps(doc,bidi):
    """Repair only new font resources, before importing the pages."""
    from generated_cmaps import repair_map
    seen=set()
    for page in doc:
        for font in page.get_fonts():
            kind,value=doc.xref_get_key(font[0],"ToUnicode")
            if kind!="xref" or value in seen:
                continue
            seen.add(value)
            ref=int(value.split()[0])
            raw=doc.xref_stream(ref)
            data=raw
            if bidi:
                if font[3] in bidi.clusters and font[5]=="Identity-H":
                    data=extend_map(data,bidi.clusters[font[3]])
                data=readable_map(data)
            data=repair_map(data)
            if raw!=data:
                doc.update_stream(ref,data)


class Directional:
    def __init__(self,layout):
        self.layout=layout
        self.archives={}
        self.clusters={}
        # A local cache bounds the cost of measuring successive preview lines
        # without retaining the user's document across jobs.
        self.line=lru_cache(maxsize=256)(self._line)

    def _shape(self,segment,face,rtl):
        if face not in self.archives:
            archive=fitz.Archive()
            archive.add(face.buffer,"text.ttf")
            self.archives[face]=archive
        direction="rtl" if rtl else "ltr"
        story=fitz.Story(html=f'<div dir="{direction}">'+html.escape(segment)+'</div>',
                         user_css=CSS,archive=self.archives[face])
        width=100+len(segment)*64
        more,_=story.place(fitz.Rect(0,0,width,100))
        trace=[]
        dev=fitz.JM_new_texttrace_device(trace)
        m=fitz.mupdf
        try:
            m.fz_draw_story(story.this,dev,m.FzMatrix(1,0,0,1,0,0))
        finally:
            dev.fz_close_device()
        chars=[item for span in trace for item in span["chars"]]
        # Never address a font with glyph ids obtained from a different face.
        if (more or not chars or any(span["font"]!=face.name for span in trace)
                or any(gid>=face.glyph_count for _,gid,*_ in chars)):
            return None
        groups=[]
        if all(0<=c<=0x10ffff for c,*_ in chars) and "".join(chr(c) for c,*_ in chars)==segment:
            for cp,gid,*_ in chars:
                if gid>=0:
                    groups.append([gid,chr(cp)])
                elif groups:
                    groups[-1][1]+=chr(cp)
            table=self.clusters.setdefault(face.name,{})
            for gid,text in groups:
                if table.setdefault(gid,text)!=text:
                    table[gid]=None
        visible=[(cp,gid,x,y) for cp,gid,(x,y),_ in chars if gid>=0]
        if not visible:
            return None
        origin=min(x for _,_,x,_ in visible) if rtl else 0
        end=width if rtl else max(x+20*m.fz_advance_glyph(face.this,gid,0) for _,gid,x,_ in visible)
        # Story's default first baseline at 20 pt is 18 pt from the top.
        # Preserve relative offsets, including marks placed above the base.
        points=[(cp,gid,(x-origin)/20,(y-18)/20,rtl,groups[j][1] if groups else "")
                for j,(cp,gid,x,y) in enumerate(visible)]
        return (end-origin)/20,points

    def _line(self,text,style):
        parts=[]
        for start,end,level,order in runs(text):
            segment=text[start:end]
            if level%2:
                first=next((c for c in segment if SCRIPT.match(c)),segment[0])
                candidates=[self.layout.metric(first,style)[0],self.layout.face("fallback")]
                face=next((f for f in candidates if all(f.has_glyph(ord(c)) or c in "\u200c\u200d"
                                                        for c in segment)),None)
                if face:
                    shaped=self._shape(segment,face,True)
                    if shaped:
                        length,points=shaped
                        parts.append(((order,0),length,segment,face,points))
                        continue
                segment=segment[::-1]
            pos=0
            while pos<len(segment):
                face=self.layout.metric(segment[pos],style)[0]
                shape=bool(INDIC.match(segment[pos]))
                stop=pos+1
                while stop<len(segment):
                    c=segment[stop]
                    if shape and c in "\u200c\u200d":
                        stop+=1
                        continue
                    if bool(INDIC.match(c))!=shape or shape and self.layout.metric(c,style)[0] is not face:
                        break
                    stop+=1
                word=segment[pos:stop]
                shaped=self._shape(word,face,False) if shape else None
                if shaped:
                    length,points=shaped
                    parts.append(((order,pos),length,word,face,points))
                else:
                    length=sum(self.layout.metric(c,style)[1] for c in word)
                    parts.append(((order,pos),length,word,None,None))
                pos=stop
        advance=0
        offsets={}
        for order,length,*_ in sorted(parts):
            offsets[order]=advance
            advance+=length
        return advance,[(offsets[order],seg,font,points) for order,_,seg,font,points in parts]

    @staticmethod
    def writer(page,x,y,size,face,points):
        m=fitz.mupdf
        w=fitz.TextWriter(page.rect)
        for cp,gid,u,v,rtl,_ in points:
            matrix=m.fz_make_matrix(size,0,0,size,x+u*size,page.rect.height-y-v*size)
            m.fz_show_glyph(w.this,face.this,matrix,gid,cp,0,int(rtl),0,0)
        return w
