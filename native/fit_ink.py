"""Fit the actual rendered ink of a layout fragment inside an inherited rectangle.

Only the fragment moves. The caller submits the result to the same full source,
clipping, structure and layering checks as any normal paragraph edit.
"""
import base64
import io
import math
from pathlib import Path

import pikepdf as p
import pypdfium2 as pdfium


def ink(raw):
    with pdfium.PdfDocument(raw) as doc:
        if len(doc)!=1:
            raise ValueError("排版片段须为单页")
        pg = doc[0]
        try:
            boxes = [v for o in pg.get_objects(max_depth=1) if (v:=o.get_bounds())[2]>v[0] and v[3]>v[1]]
            if not boxes:
                return None
            return [fn(b[k] for b in boxes) for k,fn in enumerate((min,min,max,max))]
        finally:
            pg.close()


def valid(box):
    return (isinstance(box,(list,tuple)) and len(box)==4
            and all(type(v) in (float,int) and math.isfinite(v) for v in box)
            and box[2]>box[0] and box[3]>box[1])


def placement(box,clip):
    if not valid(box) or not valid(clip):
        return None
    left,bottom,right,top = clip
    x0,y0,x1,y1 = box
    if x0>=left and y0>=bottom and x1<=right and y1<=top:
        return None
    # Leave a small reserve for decimal matrix quantization. Never stretch.
    pad = min(0.015,(right-left)/80,(top-bottom)/80)
    scale = min(1.0,(right-left-2*pad)/(x1-x0),(top-bottom-2*pad)/(y1-y0))
    if scale<=0 or not math.isfinite(scale):
        return None
    x = max(left+pad,min(x0,right-pad-(x1-x0)*scale))
    # Keep the original baseline band centred vertically if shrinkage is needed.
    y = max(bottom+pad,min(y0+(y1-y0)*(1-scale)/2,top-pad-(y1-y0)*scale))
    return scale,x-scale*x0,y-scale*y0


def fit(raw,clip):
    bounds = ink(raw)
    proposal = placement(bounds,clip)
    if not proposal:
        return {"fitted":False}
    scale,dx,dy = [float("%.10f"%v) for v in proposal]
    if scale<=0:
        return {"fitted":False}
    with p.open(io.BytesIO(raw)) as pdf:
        pg = pdf.pages[0]
        if pg.get("/Rotate",0) or pg.get("/UserUnit",1)!=1:
            return {"fitted":False}
        pg.contents_add(("q %.10f 0 0 %.10f %.10f %.10f cm\n"%(scale,scale,dx,dy)).encode(),prepend=True)
        pg.contents_add(b"\nQ\n",prepend=False)
        out = io.BytesIO()
        pdf.save(out)
    result = out.getvalue()
    final = ink(result)
    if (not valid(final) or any(final[k]<clip[k]-.01 or final[k+2]>clip[k+2]+.01 for k in (0,1))
            or any(abs(final[k]-(bounds[k]*scale+(dx if k%2==0 else dy)))>.08 for k in range(4))):
        return {"fitted":False}
    shift = max(abs(u-v) for u,v in zip(bounds,final))
    return {"fitted":True,"fragment":base64.b64encode(result).decode("ascii"),
            "scale":scale,"dx":dx,"dy":dy,"maximumShift":round(shift,4)}


def process(args):
    clip = args.get("clip")
    if not valid(clip):
        raise ValueError("裁剪区域无效")
    path = Path(args["input"])
    if path.stat().st_size>32*1024*1024:
        raise ValueError("排版片段过大")
    return fit(path.read_bytes(),clip)
