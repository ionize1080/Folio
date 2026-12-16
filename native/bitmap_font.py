"""Local outline recovery for single lines of unencoded Type 3 image masks.

An OCR string is only a proposal. The user reviews the source crop before a
font can be used in an edit. A missing or ambiguous cell keeps normal reflow.
"""
import hashlib
import io
import math
from statistics import median

MAX_GLYPHS = 140
MAX_AREA = 2_000_000


def _rectangles(mask):
    """Coalesce identical adjacent scan lines. Holes remain unpainted."""
    import numpy as np
    active = {}
    for y, row in enumerate(mask):
        changes = np.flatnonzero(np.diff(np.pad(row, (1, 1)))).tolist()
        spans = set(zip(changes[::2], changes[1::2]))
        for pair in list(active):
            if pair not in spans:
                yield pair[0], active.pop(pair), pair[1], y
        for pair in sorted(spans):
            active.setdefault(pair, y)
    for (left, right), start in active.items():
        yield left, start, right, len(mask)


def _outline(mask, factor, top):
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    pen = TTGlyphPen(None)
    for i, (x0, y0, x1, y1) in enumerate(_rectangles(mask)):
        if i >= 1500:
            raise ValueError("Complex mask")
        l, r = round(x0 * factor), round(x1 * factor)
        t, b = round((top - y0) * factor), round((top - y1) * factor)
        if r <= l or t <= b:
            continue
        pen.moveTo((l, t))
        pen.lineTo((r, t))
        pen.lineTo((r, b))
        pen.lineTo((l, b))
        pen.closePath()
    return pen.glyph()


def _publish(shapes, advances):
    from browser_fonts import BROWSER_READY_VERSION
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    from font_match import CACHE
    from font_cache import publish_font
    font = FontBuilder(1000, isTTF=True)
    empty = TTGlyphPen(None).glyph()
    glyphs = {".notdef":empty, "space":empty}
    metrics = {".notdef":(500,0), "space":(300,0)}
    cmap = {32:"space"}
    for ch in sorted(shapes):
        name = "uni%04X" % ord(ch)
        cmap[ord(ch)] = name
        glyphs[name] = shapes[ch]
        metrics[name] = (advances[ch],0)
    font.setupGlyphOrder(list(glyphs))
    font.setupCharacterMap(cmap)
    font.setupGlyf(glyphs)
    font.setupHorizontalMetrics(metrics)
    font.setupHorizontalHeader(ascent=920, descent=-180)
    font.setupOS2(sTypoAscender=920, sTypoDescender=-180, usWinAscent=1250, usWinDescent=500)
    # Distinct names keep separate scans from using another line's glyphs.
    digest = hashlib.sha256(font.font["glyf"].compile(font.font)).hexdigest()[:16]
    name = "FolioMask-" + digest
    font.setupNameTable({"familyName":name, "styleName":"Regular", "psName":name,
                         "fullName":name, "uniqueFontIdentifier":name})
    font.setupPost()
    font.setupMaxp()
    font.font.recalcTimestamp = False
    font.font["head"].created = font.font["head"].modified = 3800000000
    buf = io.BytesIO()
    font.save(buf)
    blob = buf.getvalue()
    key = hashlib.sha256(blob).hexdigest()[:32]
    publish_font(CACHE, key, blob, dict(name=name, coverage=sorted(cmap),
                 coverageVersion=3, browserReadyVersion=BROWSER_READY_VERSION))
    return key


def restore_line(page, evidence, boxes):
    """Read only the bounded source crop. No caller-supplied font or image data."""
    import numpy as np
    # A single physical line can be detected as separate blocks. Document
    # reading order can put a short numeric prefix last, so match the left
    # edges of the glyphs and OCR blocks in the same coordinate system.
    text = "".join(b["text"] for b in sorted(evidence, key=lambda block:
                   min((pt[0] for pt in block.get("quad", ())), default=0)))
    chars = "".join(text.split())
    if (not isinstance(boxes,list) or not 2 <= len(boxes) <= MAX_GLYPHS or
            len(chars)!=len(boxes) or not chars.isprintable() or page.get_rotation()%360):
        return None
    width,height = page.get_size()
    for box in boxes:
        if (not isinstance(box,list) or len(box)!=4 or
                not all(type(v) in (int,float) and math.isfinite(v) for v in box)):
            return None
        x,y,w,h = box
        if not (0<=x<x+w<=width+.01 and 0<=y<y+h<=height+.01 and .1<w<=100 and .1<h<=100):
            return None
    if any(a[0]+a[2] > b[0]+.4 for a,b in zip(boxes,boxes[1:])):
        return None
    size = median(b[3] for b in boxes)
    l,t = min(b[0] for b in boxes),min(b[1] for b in boxes)
    r,b = max(v[0]+v[2] for v in boxes),max(v[1]+v[3] for v in boxes)
    if not (2<=size<=80 and b-t<=2*size):
        return None
    # 1-bit masks often use a 0.1 pt pixel. Sample at that grid on book pages.
    z = min(10, max(2, round(120/size)))
    if (r-l+2)*(b-t+2)*z*z > MAX_AREA or max(width,height)*z > 65000:
        return None
    left,top = max(0,math.floor(l*z)-1),max(0,math.floor(t*z)-1)
    right,bottom = math.ceil(r*z)+1,math.ceil(b*z)+1
    crop = (left/z, max(0,math.ceil(height*z)-bottom)/z,
            max(0,math.ceil(width*z)-right)/z, top/z)
    bitmap = page.render(scale=z,crop=crop,grayscale=True)
    try:
        raster = np.asarray(bitmap.to_pil()).copy()
    finally:
        bitmap.close()
    if raster.ndim!=2 or raster.size>MAX_AREA or np.mean(raster)<130:
        return None
    source = []
    for ch,(x,y,w,h) in zip(chars,boxes):
        x0,y0 = max(0,round(x*z)-left),max(0,round(y*z)-top)
        x1,y1 = round((x+w)*z)-left,round((y+h)*z)-top
        image = raster[y0:y1,x0:x1]<146
        ys,xs = np.nonzero(image)
        if not len(xs) or (len(xs)>.94*image.size and min(w,h)>.3*size):
            return None
        u,v = int(xs.min()),int(ys.min())
        local = image[v:ys.max()+1,u:xs.max()+1]
        source.append(((left+x0+u)/z,(top+y0+v)/z,local))
    base = median(y+img.shape[0]/z for x,y,img in source)
    # Estimate an em from capitals, figures and ideographs. The mask itself
    # retains its measured size. This also sizes newly typed fallback glyphs.
    ems = [img.shape[0]/z/(.735 if ch.isascii() else .89)
           for ch,(_,_,img) in zip(chars,source)
           if ch.isdigit() or ch.isupper() or '\u3400' <= ch <= '\u9fff']
    size = round(max(2,median(ems) if ems else median(img.shape[0]/z for x,y,img in source)*1.12),3)
    variants = {}
    contours = 0
    slots = []
    for ch,(x,y,mask) in zip(chars,source):
        h,w = mask.shape
        choices = variants.setdefault(ch, [])
        # Repeated OCR characters need not have the same printed shape.
        # In particular a full-width and a Latin parenthesis can both have
        # been recognised as ')'. Keep separate outlines in bounded subsets.
        ident = (mask.shape,mask.tobytes())
        index = next((i for i,item in enumerate(choices) if item[0]==ident),None)
        if index is None and len(choices)<3:
            delta = base-y
            if abs(delta)>2*size or max(h,w)>2.5*size*z:
                return None
            glyph = _outline(mask,1000/(size*z),delta*z)
            contours += glyph.numberOfContours
            if not glyph.numberOfContours or contours>50000:
                return None
            index = len(choices)
            choices.append((ident,glyph,max(1,round(w*1000/(z*size))+35),delta))
        if index is None:
            index = min(range(len(choices)), key=lambda i:sum(
                abs(a-b) for a,b in zip(choices[i][0][0],mask.shape)))
        slots.append(dict(x=x,y=y,w=w/z,h=h/z,originX=x,baseline=y+choices[index][3],
                          text=ch,variant=index))
    keys = []
    for i in range(max(map(len,variants.values()))):
        items = {ch:choices[i if i<len(choices) else 0] for ch,choices in variants.items()}
        keys.append(_publish({ch:v[1] for ch,v in items.items()},
                             {ch:v[2] for ch,v in items.items()}))
    for slot in slots:
        slot['fontKey'] = keys[slot.pop('variant')]
    return dict(fontKey=keys[0],size=size,baseline=base,glyphs=slots)
