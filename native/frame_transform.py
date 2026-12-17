"""PDF text-frame transforms. Layout/IME geometry remains in composition space.

Only the newly generated one-page fragment receives an outer graphics-state
matrix. It still contains the original text shows, font resources and structure.
The source page and other page objects are never transformed with it.
"""
import base64
import math

MODES = ("horizontal-tb", "vertical-rl", "vertical-lr")


def spacing_hint(values,text):
    """A bounded, numeric run list. Never carry previous strings or font IDs."""
    if (not isinstance(values,(list,tuple)) or not 7<=len(values)<=775
            or (len(values)-7)%3 or not isinstance(text,str) or len(text)>4096):
        return None
    if not all(isinstance(v,(int,float)) and not isinstance(v,bool)
               and -28800<=v<=28800 and math.isfinite(v) for v in values):
        return None
    n=sum(1+(ord(ch)>0xffff) for ch in text)
    version,length,slot,width,size,scale,face=values[:7]
    if (version!=1 or length!=n or not 0<=slot<n or not 0<width<=14400
            or not 0<size<=1296.001 or not 0<scale<=10000
            or not -1<=face<n or face==slot):
        return None
    offsets=values[7::3]
    if any(not 0<=v<n or i and v<=offsets[i-1] for i,v in enumerate(offsets)):
        return None
    if any(int(v)!=v for v in [slot,face,*offsets]):
        return None
    if n!=len(text):
        starts=set()
        i=0
        for ch in text:
            starts.add(i)
            i+=1+(ord(ch)>0xffff)
        if slot not in starts or face!=-1 and face not in starts or any(v not in starts for v in offsets):
            return None
    return [int(v) if v==int(v) else float(v) for v in values]


def valid_wrap(value):
    return (isinstance(value, (list, tuple)) and len(value) == 2 and
            type(value[0]) is int and 1 <= value[0] <= 200000 and
            type(value[1]) in (int, float) and 0 < value[1] <= 14400)


def valid(values):
    if not isinstance(values, (list, tuple)) or len(values) != 6:
        return False
    if not all(type(v) in (float, int) and math.isfinite(v) for v in values):
        return False
    sx, sy, angle, skew, rotation, mode = values
    return (.01 <= sx <= 64 and .01 <= sy <= 64 and abs(angle) <= 180 and
            abs(skew) <= 70 and 0 <= rotation < 360 and mode in (0, 1, 2))


def parameters(model):
    t = model.get("frameTransform")
    if t is None:
        t = {"scaleX": 1, "scaleY": 1, "angle": 0, "skew": 0}
    mode = model.get("writingMode") or MODES[0]
    if not isinstance(t, dict) or mode not in MODES:
        raise ValueError("排版参数超出有效范围")
    values = [t.get("scaleX"), t.get("scaleY"), t.get("angle"), t.get("skew", 0),
              model.get("rotation", 0), MODES.index(mode)]
    if not valid(values):
        raise ValueError("排版参数超出有效范围")
    return values


def matrix(model):
    sx, sy, angle, skew, _, _ = parameters(model)
    f = model["frame"]
    width, height = f["width"], f["height"]
    if not (0.99999 <= sx * width <= 14400.00001 and
            0.99999 <= sy * height <= 14400.00001):
        raise ValueError("排版参数超出有效范围")
    # Adobe user space increases upwards. The editor measures from the top.
    x = f["x"] + width * .5
    y = model["pageHeight"] - (f["y"] + height * .5)
    co, si = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    k = math.tan(math.radians(skew))
    a, b, c, d = co * sx, -si * sx, (si - co * k) * sy, (co + si * k) * sy
    return a, b, c, d, x - a * x - c * y, y - b * x - d * y


def apply_fragment(result, model):
    import fitz
    if not result.get("fragment"):
        return result
    values = matrix(model)
    prefix = "q\n" + " ".join(f"{v:.11f}".rstrip("0").rstrip(".") for v in values) + " cm\n"
    data = base64.b64decode(result["fragment"], validate=True)
    with fitz.open(stream=data, filetype="pdf") as doc:
        if len(doc) != 1:
            raise ValueError("排版片段须为单页")
        page = doc[0]
        stream = prefix.encode("ascii") + page.read_contents() + b"\nQ\n"
        ref = doc.get_new_xref()
        doc.update_object(ref, "<<>>")
        doc.update_stream(ref, stream, compress=False)
        page.set_contents(ref)
        fragment = doc.tobytes(garbage=1, deflate=True)
    return {**result, "fragment": base64.b64encode(fragment).decode("ascii")}


def read_parameters(obj):
    from pypdf.generic import ArrayObject, FloatObject, NumberObject
    if not isinstance(obj, ArrayObject) or len(obj) != 6:
        return None
    if not all(isinstance(v, (FloatObject, NumberObject)) for v in obj):
        return None
    try:
        values = [float(v) for v in obj]
    except (ValueError, OverflowError):
        return None
    if not valid(values):
        return None
    sx, sy, angle, skew, rotation, mode = values
    return {"scaleX": sx, "scaleY": sy, "angle": angle, "skew": skew,
            "rotation": rotation, "writingMode": MODES[int(mode)]}
