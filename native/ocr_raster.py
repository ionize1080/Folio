"""Bounded OCR rasters. Use the bundled alternate renderer for JPEG 2000.

Some legal PDF colour spaces and irregular JPX component combinations can
terminate a PDFium worker during rendering, before Python can report an error.
Inspect image filters without decoding any image. Preserve the PDFium page as
the authority for device-to-PDF coordinates, including rotation and cropping.
"""
import base64
import io
import math
import tempfile
from pathlib import Path

MAX_PIXELS = 40_000_000
MAX_EDGE = 16384
MAX_FALLBACK_FILE = 24 * 1024**2


def resolution(page, dpi):
    w, h = page.get_size()
    if not (0 < w < math.inf and 0 < h < math.inf):
        raise ValueError('OCR 页面尺寸无效')
    scale = min(dpi/72, MAX_EDGE/max(w, h), math.sqrt(MAX_PIXELS/(w*h)))
    if not math.isfinite(scale) or scale <= 0 or min(w, h)*scale < 1:
        raise ValueError('OCR 页面过窄，无法生成可靠的识别图像')
    return scale


def uses_jpx(page):
    import pypdfium2.raw as raw
    return any('JPXDecode' in obj.get_filters()
               for obj in page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE]))


def paragraph_bitmap(page, scale, selection, proof_slots=None, proof_line=None):
    """Render text in a verified selection without painting nearby labels.

    Inspection can expand a Form while OCR works with the original page.
    Fall back to the full crop whenever the two object lists disagree.
    Only temporarily hide active text without a clipping effect. Restore
    the complete state even when rendering raises on a malformed page.
    """
    import ctypes as c
    import pypdfium2.raw as raw

    def render():
        return page.render(scale=scale), 0

    if not isinstance(selection, dict) or not hasattr(raw, 'FPDFPageObj_SetIsActive'):
        return render()
    count = raw.FPDFPage_CountObjects(page)
    if count != selection.get('count'):
        return render()
    left, bottom, _, _ = page.get_bbox()
    offset = (left, bottom, left, bottom)
    seen, targets = set(), []
    proof = (proof_slots is not None and selection.get('proofSlots') is True
             and isinstance(selection.get('selected'), list) and 1 <= len(selection['selected']) <= 8)
    length = selection.get('proofLine')
    line = (proof_line is not None and type(length) is int and 2 <= length <= 128
            and isinstance(selection.get('selected'), list) and 1 <= len(selection['selected']) <= length)
    for group in ('selected', 'exclude'):
        entries = selection.get(group)
        if (proof or line) and group == 'exclude' and entries == []:
            continue
        if not isinstance(entries, list) or not 0 < len(entries) <= 4096:
            return render()
        for entry in entries:
            if not isinstance(entry, list) or len(entry) != 5:
                return render()
            i = entry[0]
            if type(i) is not int or not 0 <= i < count or i in seen:
                return render()
            seen.add(i)
            obj = raw.FPDFPage_GetObject(page, i)
            if not obj or raw.FPDFPageObj_GetType(obj) != raw.FPDF_PAGEOBJ_TEXT:
                return render()
            active = c.c_int()
            box = [c.c_float() for _ in offset]
            if (raw.FPDFTextObj_GetTextRenderMode(obj) not in (0, 1, 2)
                    or not raw.FPDFPageObj_GetIsActive(obj, c.byref(active)) or not active.value
                    or not raw.FPDFPageObj_GetBounds(obj, *map(c.byref, box))):
                return render()
            if not all(type(v) in (int, float) and abs(v + d - a.value) <= .01
                       for v, d, a in zip(entry[1:], offset, box)):
                return render()
            if group == 'exclude':
                targets.append(obj)
    hidden = []
    try:
        for obj in targets:
            if not raw.FPDFPageObj_SetIsActive(obj, False):
                break
            hidden.append(obj)
        else:
            bitmap = page.render(scale=scale)
            if proof:
                proof_slots.extend([l+left, b+bottom, r+left, t+bottom]
                                   for _, l, b, r, t in selection['selected'])
            if line:
                # Use the same PDFium object boxes already checked above.
                # Do not take a second, arbitrary crop from the caller.
                _, x, y, r, t = zip(*selection['selected'])
                proof_line.extend([length, min(x)+left, min(y)+bottom, max(r)+left, max(t)+bottom])
            return bitmap, len(hidden)
    finally:
        for obj in hidden:
            raw.FPDFPageObj_SetIsActive(obj, True)
    return render()


def fallback_request(page, args, scale):
    """Export only the affected display page for the isolated PDF.js renderer."""
    import pikepdf
    source = args.get('input') or io.BytesIO(base64.b64decode(args['bytes'], validate=True))
    buf = io.BytesIO()
    with pikepdf.open(source) as doc, pikepdf.Pdf.new() as target:
        target.add_pages_from(doc, [args['page']-1])
        if '/OCProperties' in doc.Root:
            target.Root.OCProperties = target.copy_foreign(doc.make_indirect(doc.Root.OCProperties))
        target.save(buf)
    if buf.tell() > MAX_FALLBACK_FILE:
        raise ValueError('单页图像数据过大，无法使用备用识别方式')
    w, h = page.get_size()
    return {'pdf':base64.b64encode(buf.getvalue()).decode('ascii'),
            'width':max(1,round(w*scale)), 'height':max(1,round(h*scale))}


def verified_bitmap(page, scale, encoded):
    from PIL import Image
    if not isinstance(encoded, str) or len(encoded)>64*1024**2:
        raise ValueError('备用识别图像无效')
    w, h = page.get_size()
    with Image.open(io.BytesIO(base64.b64decode(encoded, validate=True)), formats=('PNG',)) as raster:
        if raster.size != (max(1,round(w*scale)), max(1,round(h*scale))):
            raise ValueError('备用渲染器返回的页面尺寸不一致')
        return raster.convert('RGB')


def jpx_image(page, args, scale):
    from PIL import Image
    from conversion_engines import engine, run
    w, h = page.get_size()
    width, height = max(1, round(w*scale)), max(1, round(h*scale))
    with tempfile.TemporaryDirectory(prefix='folio-ocr-jpx-') as tmp:
        source = args.get('input')
        if source is None:
            source = Path(tmp)/'input.pdf'
            source.write_bytes(base64.b64decode(args['bytes'], validate=True))
        number = args['page']
        # Resolve the input path outside the command line option grammar. A
        # fixed output name avoids Ghostscript's percent substitutions in paths.
        log = run([engine('gs'), '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=png16m',
                   '-dUseCropBox', '-dAutoRotatePages=/None', '-dShowAnnots=false',
                   '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4',
                   '-dFIXEDMEDIA', '-dPDFFitPage', f'-g{width}x{height}', f'-r{scale*72:.6f}',
                   f'-dFirstPage={number}', f'-dLastPage={number}', '-sOutputFile=page.png',
                   '-f', Path(source).resolve()], timeout=90, cwd=tmp)
        with Image.open(Path(tmp)/'page.png') as raster:
            if raster.size != (width, height):
                raise ValueError('备用渲染器返回的页面尺寸不一致')
            return raster.convert('RGB'), b'recoverable image error' in log.lower()
