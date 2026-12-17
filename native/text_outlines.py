"""Outline PDF text in place, preserving page objects and non-text paint order.

A private, text-only page uses MuPDF's own font/CMap and text positioning
machinery. Unique RGB values associate the resulting glyphs with the original
show operators. The colours never enter the output. Actual output consists of
ordinary PDF paths at those operators, under their original graphics state.
"""
import base64
import io
import math
from collections import Counter
from dataclasses import dataclass, field

import fitz
import pikepdf as p
from pikepdf import Dictionary as D, Name as N

from bookmark_sources import page_numbers
from pdf_standards import _save_pikepdf
from type3_paths import Type3

m = fitz.mupdf
SHOW = {"Tj", "TJ", "'", '"'}
STATE = {"Tf", "Tc", "Ts", "Tz", "Tw", "TL"}
POSITION = {"Td", "TD", "Tm", "T*"}
TEXT = STATE | POSITION | SHOW | {"BT", "ET", "Tr"}
PAINT = (b"f", b"S", b"B", b"n")
MAX_PATH_BYTES = 64 * 1024 * 1024


def decimal(v):
    if not math.isfinite(v) or abs(v) > 100_000_000:
        raise ValueError("字形坐标超出范围")
    return ("%.5f" % v).rstrip("0").rstrip(".")


def rgb(index):
    return ("%.7f %.7f %.7f rg" % tuple(((index >> shift) & 255) / 255 for shift in (16,8,0))).encode()


class Curves(m.FzPathWalker2):
    """The callback receives this walker's native pointer as its user data."""
    def __init__(self):
        super().__init__()
        self.use_virtual_moveto()
        self.use_virtual_lineto()
        self.use_virtual_curveto()
        self.use_virtual_closepath()
        self.data = []
        self.visible = False

    def moveto(self, ctx, x, y):
        self.data.append(decimal(x)+" "+decimal(y)+" m")

    def lineto(self, ctx, x, y):
        self.visible = True
        self.data.append(decimal(x)+" "+decimal(y)+" l")

    def curveto(self, ctx, *points):
        self.visible = True
        self.data.append(" ".join(map(decimal,points))+" c")

    def closepath(self, ctx):
        self.data.append("h")


@dataclass
class Run:
    mode: int
    font: str
    nonempty: bool
    painted: bool = False
    skipped: bool = False
    glyphs: int = 0
    paths: list = field(default_factory=list)
    type3: object = None
    codes: bytes = b""
    captured: int = 0


class Glyphs(m.FzDevice2):
    def __init__(self, runs):
        super().__init__()
        self.use_virtual_fill_text()
        self.use_virtual_ignore_text()
        self.runs = runs
        self.cursor = 0
        self.error = None
        self.size = 0
        self.walker = Curves()

    def type3_item(self, run, trm, item):
        if (not run.type3 or run.captured>=len(run.codes)
                or item.gid!=run.codes[run.captured]):
            run.skipped = True
            return
        run.captured += 1
        run.painted = True
        if run.mode==3:
            return
        art = run.type3.get(item.gid)
        if art is None or run.mode!=0:
            run.skipped = True
        elif art:
            start = " ".join(map(decimal,(trm.a,trm.b,trm.c,trm.d,item.x,item.y)))
            matrix = " ".join(map(decimal,run.type3.matrix))
            segment = ("q "+start+" cm "+matrix+" cm\n").encode()+art+b"\nQ\n"
            self.size += len(segment)
            if self.size > MAX_PATH_BYTES:
                raise ValueError("单页字形过多，请缩小范围")
            run.paths.append(segment)
            run.glyphs += 1

    def ignore_text(self, ctx, text, ctm):
        # MuPDF can execute non-cacheable Type 3 programs directly and
        # report only their original glyph positions on the text device.
        if self.error:
            return
        try:
            s = text.head
            while s:
                span = m.FzTextSpan(s)
                for i in range(s.len):
                    item = span.items(i)
                    if item.gid<0:
                        continue
                    while self.cursor<len(self.runs):
                        r = self.runs[self.cursor]
                        if r.type3 and r.captured<len(r.codes):
                            break
                        self.cursor += 1
                    if self.cursor==len(self.runs):
                        raise ValueError("无法定位文字绘制指令")
                    self.type3_item(r,s.trm,item)
                s = s.next
        except Exception as exc:
            self.error = exc

    def fill_text(self, ctx, text, ctm, cs, color, alpha, params):
        # Do not raise through a native device callback.
        if self.error:
            return
        try:
            if not cs or not color or m.ll_fz_colorspace_n(cs) != 3:
                raise ValueError("无法定位文字绘制指令")
            index = sum(round(m.floats_getitem(color,j)*255) << (16-8*j) for j in range(3))
            run = self.runs[index-1] if 0 < index <= len(self.runs) else None
            if run is None:
                raise ValueError("无法定位文字绘制指令")
            self.cursor = index-1
            run.painted = True
            s = text.head
            while s:
                span = m.FzTextSpan(s)
                font = span.font()
                if font.fz_font_t3_procs() and not run.type3:
                    run.skipped = True
                    return
                trm = m.FzMatrix(s.trm)
                for i in range(s.len):
                    item = span.items(i)
                    # MuPDF adds gid=-1 for extra Unicode mappings of ligatures.
                    if item.gid < 0:
                        continue
                    if run.type3:
                        self.type3_item(run,trm,item)
                        continue
                    if run.mode==3:
                        continue
                    trm.e, trm.f = item.x, item.y
                    path = m.fz_outline_glyph(font,item.gid,trm)
                    if not path.m_internal:
                        if item.ucs not in (9,10,13,32,160,12288):
                            run.skipped = True
                        continue
                    w = self.walker
                    w.data.clear()
                    w.visible = False
                    m.fz_walk_path(path,w,w.m_internal)
                    if w.visible:
                        segment = ("\n".join(w.data)+"\n").encode("ascii")
                        self.size += len(segment)
                        if self.size > MAX_PATH_BYTES:
                            raise ValueError("单页字形过多，请缩小范围")
                        run.paths.append(segment)
                        run.glyphs += 1
                s = s.next
        except Exception as exc:
            self.error = exc


def trace(pdf, fonts, program, runs):
    if not runs:
        return
    buf = io.BytesIO()
    with p.Pdf.new() as scratch:
        page = scratch.add_blank_page(page_size=(612,792))
        page.Resources = D(Font=scratch.copy_foreign(pdf.make_indirect(D(fonts))))
        page.Contents = scratch.make_stream(b"\n".join(program))
        scratch.save(buf)
    with fitz.open(stream=buf.getvalue(),filetype="pdf") as doc:
        device = Glyphs(runs)
        try:
            page = doc[0]
            m.fz_run_page_contents(page.this,device,m.FzMatrix(),m.FzCookie())
        finally:
            m.fz_close_device(device)
        if device.error:
            raise device.error
    for run in runs:
        run.skipped |= not run.painted and run.nonempty
        run.skipped |= bool(run.type3 and run.captured!=len(run.codes))


def shown(args):
    if not args:
        return False
    last = args[-1]
    if isinstance(last,p.Array):
        return any(isinstance(part,p.String) and len(bytes(part)) for part in last)
    return isinstance(last,p.String) and bool(bytes(last))


def font_label(font, key):
    if not isinstance(font,p.Dictionary):
        return str(key)
    label = str(font.get("/BaseFont",font.get("/Name",key))).lstrip("/")
    return label.split("+",1)[-1] if len(label)>7 and label[6]=="+" else label


def emit(op):
    return p.unparse_content_stream([op])


class Converter:
    def __init__(self, pdf, opts):
        self.pdf = pdf
        self.filter = opts.get("font") or ""
        self.forms = opts.get("forms",True)
        self.counts = Counter()
        self.fonts = Counter()
        self.done = {}
        self.active = set()
        self.size = 0

    def stream(self, source, resources, inherited=None):
        if not isinstance(resources,p.Dictionary):
            resources = D()
        original = list(p.parse_content_stream(source))
        fonts = resources.get("/Font",D())
        gstates = resources.get("/ExtGState",D())
        xobjects = resources.get("/XObject",D())
        symbols = D()
        current = {"Tr":0,"Tf":None}
        probe = []
        if inherited:
            current.update(inherited)
            for key in ("Tc","Tw","Ts","Tz","TL"):
                if key in current:
                    probe.append(current[key])
            if current["Tf"]:
                f,label,size = current["Tf"]
                if f is not None:
                    symbols["/Inherited"] = f
                    probe.append(("/Inherited "+size+" Tf").encode())
        groups = []
        block = None
        runs = []
        stack = []
        forms = {}
        uses = {}
        calls = {}
        keep = False
        by_instruction = {}
        programs = {}
        for i,instruction in enumerate(original):
            op = str(instruction.operator)
            args = instruction.operands
            if op == "q":
                stack.append(current.copy())
                probe.append(b"q")
            elif op == "Q":
                if not stack:
                    raise ValueError("页面图形状态不平衡")
                current = stack.pop()
                probe.append(b"Q")
            elif op == "BT":
                if block is not None:
                    raise ValueError("文本对象嵌套无效")
                block = {"start":i,"runs":{},"skip":False}
                probe.append(b"BT")
            elif op == "ET":
                if block is None:
                    raise ValueError("文本对象边界无效")
                block["end"] = i
                groups.append(block)
                block = None
                probe.append(b"ET")
            elif op == "Tr":
                if not args or not isinstance(args[0],int) or not 0<=args[0]<=7:
                    raise ValueError("文字渲染模式无效")
                current["Tr"] = int(args[0])
            elif op in ("Tf","gs"):
                if op=="gs":
                    gs = gstates.get(str(args[0])) if args else None
                    spec = gs.get("/Font") if isinstance(gs,p.Dictionary) else None
                    if not isinstance(spec,p.Array) or len(spec)!=2:
                        continue
                    font,size = spec
                else:
                    if len(args)!=2:
                        raise ValueError("文字字体参数无效")
                    font,size = fonts.get(str(args[0])),args[1]
                label = font_label(font,args[0])
                size = decimal(float(size))
                current["Tf"] = (font,label,size)
                if isinstance(font,p.Dictionary):
                    key = "/F"+str(len(symbols))
                    symbols[key] = font
                    probe.append((key+" "+size+" Tf").encode())
            elif op in STATE or op in POSITION:
                value = emit(instruction)
                probe.append(value)
                if op in STATE:
                    current[op] = value
                elif op=="TD":
                    current["TL"] = (decimal(-float(args[1]))+" TL").encode()
            elif op in SHOW:
                if not block:
                    raise ValueError("文本指令缺少文本对象")
                if op=='"':
                    current["Tw"] = (decimal(float(args[0]))+" Tw").encode()
                    current["Tc"] = (decimal(float(args[1]))+" Tc").encode()
                font,label,_ = current["Tf"] or (None,"","")
                mode = current["Tr"]
                if not isinstance(font,p.Dictionary) or (self.filter and label!=self.filter):
                    block["skip"] = True
                    if shown(args):
                        reason = "invisible" if mode==3 else "filtered" if self.filter and label!=self.filter else "unsupported"
                        self.counts[reason] += 1
                    if op=='"':
                        probe.extend([current["Tw"],current["Tc"]])
                    continue
                run = Run(mode,label,shown(args))
                if mode==3:
                    self.counts["invisible"] += int(run.nonempty)
                    block["preserveThrough"] = i
                if font.get("/Subtype")==N.Type3:
                    key = id(font)
                    if key not in programs:
                        programs[key] = Type3(font)
                    run.type3 = programs[key]
                    raw = args[-1] if isinstance(args[-1],p.Array) else [args[-1]]
                    run.codes = b"".join(bytes(s) for s in raw if isinstance(s,p.String))
                block["runs"][i] = run
                runs.append(run)
                if len(runs)>300000:
                    raise ValueError("单页字形过多，请缩小范围")
                probe.extend([rgb(len(runs)),emit(instruction)])
            elif op=="Do" and args:
                key = str(args[0])
                obj = xobjects.get(key)
                if not isinstance(obj,p.Stream) or obj.get("/Subtype")!=N.Form:
                    continue
                if not self.forms or "/StructParents" in obj or "/StructParent" in obj:
                    self.counts["skippedForms"] += 1
                    keep = True
                    continue
                state = tuple((k,((v[0].objgen if v[0] is not None and v[0].is_indirect else id(v[0])),v[1:])
                               if k=="Tf" and v else v) for k,v in sorted(current.items()))
                signature = (obj.objgen, state, id(resources) if "/Resources" not in obj else None)
                if obj.objgen in self.active or len(self.active)>=24:
                    raise ValueError("嵌套表单过深或循环引用")
                if signature not in self.done:
                    self.active.add(obj.objgen)
                    try:
                        nested = self.stream(obj,obj.get("/Resources",resources),current)
                    finally:
                        self.active.remove(obj.objgen)
                    self.done[signature] = self.form(obj,nested) if nested else None
                new = self.done[signature]
                uses.setdefault(key,[]).append((i,new))
                if new is None:
                    keep |= "/Resources" not in obj
            elif block and op in ("cm","BI","INLINE IMAGE","m","l","re","W","W*"):
                block["skip"] = True
        if block is not None:
            raise ValueError("文本对象边界无效")
        # A Form can inherit a different font, rise or character spacing at
        # each invocation. Preserve all unaffected invocations and give each
        # distinct converted program a page-local resource name.
        suffix = 0
        for key, invocations in uses.items():
            variants = set(new.objgen if new is not None else None for _,new in invocations)
            if len(variants)==1:
                if invocations[0][1] is not None:
                    forms[key] = invocations[0][1]
                continue
            resolved = {}
            for number,new in invocations:
                if new is None:
                    continue
                if new.objgen not in resolved:
                    while True:
                        suffix += 1
                        name = "/FolioCurves"+str(suffix)
                        if name not in xobjects:
                            break
                    forms[name] = new
                    resolved[new.objgen] = name
                calls[number] = (resolved[new.objgen]+" Do").encode()
        trace(self.pdf,symbols,probe,runs)
        for block in groups:
            items = block["runs"]
            through = block.get("preserveThrough",-1)
            if through!=-1:
                keep = True
                self.counts["unsupported"] += sum(int(r.nonempty and r.mode!=3) for k,r in items.items() if k<=through)
                items = {k:r for k,r in items.items() if k>through}
            if block["skip"] or any(run.skipped for run in items.values()):
                keep = True
                self.counts["unsupported"] += sum(int(r.nonempty) for r in items.values())
            else:
                by_instruction.update(items)
        if not by_instruction and not forms:
            return None
        output = []
        pending = []
        clipping = []
        def flush():
            if pending:
                output.append(p.unparse_content_stream(pending))
                pending.clear()
        for i,instruction in enumerate(original):
            op = str(instruction.operator)
            if i in calls:
                flush()
                output.append(calls[i])
            elif i in by_instruction:
                run = by_instruction[i]
                flush()
                if keep:
                    if op=='"':
                        w,c=instruction.operands[:2]
                        output.append((decimal(float(w))+" Tw "+decimal(float(c))+" Tc").encode())
                    output.append(b"ET")
                if run.mode>=4:
                    clipping.extend(run.paths or [b"0 0 m 0 0 l"])
                if run.mode%4!=3 and run.paths:
                    output.extend(run.paths)
                    if not run.type3:
                        output.append(PAINT[run.mode%4])
                self.fonts[run.font] += run.glyphs
                self.counts["glyphs"] += run.glyphs
                self.counts["shows"] += int(run.nonempty)
                if keep:
                    output.append(b"BT")
            elif op=="ET" and clipping:
                if keep:
                    pending.append(instruction)
                flush()
                output.extend(clipping)
                output.append(b"W n")
                clipping.clear()
            elif keep or op not in TEXT:
                pending.append(instruction)
        flush()
        data = b"\n".join(output)
        self.size += len(data)
        if self.size>MAX_PATH_BYTES:
            raise ValueError("单页字形过多，请缩小范围")
        result = D(resources)
        if forms:
            children = D(xobjects)
            for name,child in forms.items():
                children[name] = child
            result.XObject = children
        if not keep and "/Font" in result:
            del result["/Font"]
        return data, result

    def form(self,original,changed):
        data,resources = changed
        result = self.pdf.make_stream(data)
        for key,value in original.items():
            if key not in ("/Length","/Filter","/DecodeParms","/Resources","/DL"):
                result[key] = value
        result.Resources = resources
        self.counts["forms"] += 1
        return result

    def convert(self,page):
        result = self.stream(page,page.get("/Resources",D()))
        if result and self.counts["glyphs"]:
            data,resources = result
            page.obj.Contents = self.pdf.make_stream(data)
            page.obj.Resources = resources
        return dict(self.counts, fonts=dict(self.fonts))



def render(pdf, page):
    # Render page content without annotation appearances and without importing
    # references to unrelated pages. Keep the original default layer state.
    obj = page.obj
    props = D(Type=N.Page)
    for key in ("/MediaBox","/CropBox","/Rotate","/UserUnit","/Resources","/Contents","/Group"):
        if key in obj:
            props[key] = obj[key]
    buf = io.BytesIO()
    with p.Pdf.new() as sample:
        sample.pages.append(p.Page(pdf.make_indirect(props)))
        if "/OCProperties" in pdf.Root:
            sample.Root.OCProperties = sample.copy_foreign(pdf.make_indirect(D(pdf.Root.OCProperties)))
        sample.save(buf)
    with fitz.open(stream=buf.getvalue(),filetype="pdf") as view:
        pg = view[0]
        for image in pg.get_images(full=True):
            if "JPX" in str(image[8]) or image[2]*image[3]>100_000_000:
                raise ValueError("该页图像无法安全预览，已保留原页")
        # A filter array or an inline image may not appear in get_images().
        if b"JPXDecode" in pg.read_contents():
            raise ValueError("该页图像无法安全预览，已保留原页")
        largest = max(pg.rect.width,pg.rect.height)
        if not math.isfinite(largest) or largest<1 or largest>1000000:
            raise ValueError("页面尺寸无效")
        zoom = min(3.0,1900/largest)
        return pg.get_pixmap(matrix=fitz.Matrix(zoom,zoom),alpha=False,annots=False)


def compare(before, after):
    import numpy as np
    if (before.width,before.height,before.n)!=(after.width,after.height,after.n):
        raise ValueError("页面尺寸校验失败")
    a = np.frombuffer(before.samples_mv,dtype=np.uint8)
    b = np.frombuffer(after.samples_mv,dtype=np.uint8)
    signed = (a.astype(np.int16)-b).reshape((before.height,before.width,before.n))
    delta = np.abs(signed)
    error = float(delta.mean())
    # Font hinting changes edge pixels. Compare ink coverage as well as raw
    # pixels, so a blanked small glyph or a changed clip isn't masked by margins.
    ink_a = int(np.sum(255-a))
    ink_b = int(np.sum(255-b))
    coverage = abs(ink_b-ink_a)/max(ink_a,ink_b,255)
    ratio = float(np.count_nonzero(delta>80))/max(1,delta.size)
    # Six-pixel tiles average out small shifts of hinted edges. Check each
    # tile separately as well, including partial tiles along the crop edges.
    sums = np.add.reduceat(signed,np.arange(0,before.width,6),axis=1,dtype=np.int16)
    sums = np.add.reduceat(sums,np.arange(0,before.height,6),axis=0,dtype=np.int16)
    local = np.abs(sums) / 36
    local_error = float(local.mean())
    peak = float(local.max())
    return dict(mae=round(error,4),changed=round(100*ratio,4),inkChange=round(100*coverage,4),
                tileMean=round(local_error,4),tileMax=round(peak,4),
                verified=bool(error<=10 and ratio<=0.05 and coverage<=0.12 and local_error<=2.7 and peak<=75))


def image(pixmap):
    return base64.b64encode(pixmap.tobytes("png")).decode("ascii")


def process(args):
    opts = args.get("options") or {}
    password = opts.get("password","")
    preview = bool(opts.get("preview"))
    with p.open(args["input"],password=password) as pdf:
        numbers = page_numbers(opts,len(pdf.pages))
        if not numbers:
            raise ValueError("请选择至少一页")
        if preview:
            selected = opts.get("previewPage",numbers[0])
            if type(selected) is not int or selected not in numbers:
                raise ValueError("页码超出范围")
            numbers = [selected]
        report = []
        totals = Counter()
        fonts = Counter()
        images = {}
        for number in numbers:
            page = pdf.pages[number-1]
            prev = {key:page.get(key) for key in ("/Contents","/Resources")}
            row = {"page":number,"glyphs":0,"verified":False}
            try:
                stats = Converter(pdf,opts).convert(page)
                fonts_used = stats.pop("fonts")
                row.update(stats)
                # Both samples are constructed from the same PDF and page
                # object. Revert only content and resources if checking fails.
                current = {key:page.get(key) for key in prev}
                if preview or row["glyphs"]:
                    after = render(pdf,page)
                    for key,value in prev.items():
                        if value is not None:
                            page.obj[key] = value
                        elif key in page.obj:
                            del page.obj[key]
                    before = render(pdf,page) if row["glyphs"] else after
                    row.update(compare(before,after))
                    if preview:
                        images = dict(before=image(before),after=image(after))
                    del before,after
                    if not row["verified"]:
                        raise ValueError("转曲前后差异较大，已保留原页")
                    for key,value in current.items():
                        if value is not None:
                            page.obj[key] = value
                if row["glyphs"]:
                    totals["converted"] += 1
                    fonts.update(fonts_used)
            except (ValueError, RuntimeError, KeyError, TypeError, IndexError, OverflowError, AttributeError, p.PdfError) as exc:
                for key,value in prev.items():
                    if value is not None:
                        page.obj[key] = value
                    elif key in page.obj:
                        del page.obj[key]
                row.update(error=str(exc)[:230],glyphs=0,verified=False)
                totals["errors"] += 1
            for k in ("glyphs","forms","shows","unsupported","filtered","invisible","skippedForms"):
                totals[k] += row.get(k,0)
            report.append(row)
        info = dict(summary=dict(totals),report=report,fonts=dict(fonts.most_common(128)),
                    tagged="/StructTreeRoot" in pdf.Root, **images)
        if preview or not totals["converted"]:
            return info
        return _save_pikepdf(pdf,password=password,output=args.get("output"),**info)
