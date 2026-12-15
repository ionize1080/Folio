"""Extract self-contained Type 3 artwork without guessing Unicode or font names."""
import io

import fitz
import pikepdf as p

VECTOR = frozenset("q Q cm m l re h c v y S s f F f* B B* b b* n W W* w J j M d i g G k K rg RG".split())


def _rects(mask):
    import numpy as np
    edges = np.flatnonzero(np.diff(np.pad(mask,((0,0),(1,1))),axis=1))
    last = {}
    for left,right in zip(edges[::2],edges[1::2]):
        y,x = divmod(int(left),mask.shape[1]+1)
        w = int(right-left)
        start,h = last.get((x,w), (y,0))
        if start+h != y:
            yield x,start,w,h
            start,h=y,0
        last[(x,w)]=(start,h+1)
    for (x,w),(y,h) in last.items():
        yield x,y,w,h


def _mask(instruction):
    """Decode only the original one-bit mask at its own pixel grid."""
    import numpy as np
    im = instruction.iimage
    w,h = im.size
    if (not im.image_mask or im.bits_per_component!=1 or not (1<=w<=2048 and 1<=h<=2048)
            or w*h>1_000_000 or any(str(v) not in {
                "/CCITTFaxDecode","/FlateDecode","/RunLengthDecode","/ASCII85Decode","/ASCIIHexDecode","/LZWDecode"
            } for v in im.filters)):
        return None
    data = p.unparse_content_stream([instruction])
    with fitz.open() as sample:
        page = sample.new_page(width=w,height=h)
        xref = sample.get_new_xref()
        sample.update_object(xref,"<<>>")
        sample.update_stream(xref,("q %d 0 0 %d 0 0 cm\n"%(w,h)).encode()+data+b"\nQ\n")
        page.set_contents(xref)
        pix = page.get_pixmap(colorspace=fitz.csGRAY,alpha=False,annots=False)
        if (pix.width,pix.height)!=(w,h):
            return None
        mask = np.frombuffer(pix.samples,dtype=np.uint8).reshape(h,w)<128
    buf = io.BytesIO()
    buf.write(("q %.10f 0 0 %.10f 0 1 cm\n"%(1/w,-1/h)).encode())
    for i,rect in enumerate(_rects(mask)):
        if i>=30000:
            return None
        buf.write(b"%d %d %d %d re\n"%rect)
    buf.write(b"f Q\n")
    return buf.getvalue()


class Type3:
    def __init__(self, font):
        self.font = font
        self.matrix = [float(v) for v in font.FontMatrix]
        self.names = {}
        self.cache = {}
        encoding = font.get("/Encoding")
        if isinstance(encoding,p.Dictionary):
            index = 0
            for part in encoding.get("/Differences",[]):
                if type(part) is int:
                    index = part
                elif isinstance(part,p.Name):
                    self.names[index] = str(part)
                    index += 1

    def get(self, cid):
        if cid not in self.cache:
            self.cache[cid] = self.read(cid)
        return self.cache[cid]

    def read(self,cid):
        name = self.names.get(cid)
        if not name or len(self.matrix)!=6:
            return None
        procs = self.font.get("/CharProcs")
        proc = procs.get(name) if isinstance(procs,p.Dictionary) else None
        if not isinstance(proc,p.Stream):
            return None
        values = list(p.parse_content_stream(proc))
        if not values or str(values[0].operator) not in ("d0","d1"):
            return None
        pieces=[]
        depth=0
        for instruction in values[1:]:
            op = str(instruction.operator)
            if op=="INLINE IMAGE":
                mask = _mask(instruction)
                if mask is None:
                    return None
                pieces.append(mask)
                continue
            if op not in VECTOR:
                return None
            depth += int(op=="q") - int(op=="Q")
            if depth<0:
                return None
            pieces.append(p.unparse_content_stream([instruction]))
        if depth:
            return None
        return b"\n".join(pieces)
