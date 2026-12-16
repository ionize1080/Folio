"""Conservative copy recovery when a broken stream prevents a normal open."""
import hashlib
import io
import math
from pathlib import Path
import re

import pikepdf as p
from qpdf_tools import _check_repair_source, _known_filters, _recovery_inventory


def _inventory(data):
    """Verify accessible objects, text, geometry and ink in two independent readers."""
    import fitz
    import pypdfium2 as pdfium
    from ocr_raster import uses_jpx
    with pdfium.PdfDocument(data) as doc, fitz.open(stream=data, filetype='pdf') as mu:
        if len(doc) != len(mu) or mu.needs_pass:
            return None
        inventory = _recovery_inventory(doc)
        ink = hashlib.sha256()
        for i in range(len(doc)):
            page = doc[i]
            try:
                width, height = page.get_size()
                if not all(math.isfinite(v) and v > 0 for v in (width, height)):
                    return None
                scale = min(1.5, 1440 / max(width, height))
                # The main viewer and OCR pipeline use an alternate renderer
                # for JPEG 2000. Keep PDFium's object/text inventory without
                # asking it to rasterize unsupported component combinations.
                if not uses_jpx(page):
                    bitmap = page.render(scale=scale)
                    try:
                        ink.update(bytes(bitmap.buffer))
                    finally:
                        bitmap.close()
            finally:
                page.close()
            pg = mu[i]
            scale = min(1.5, 1440 / max(pg.rect.width, pg.rect.height, 1))
            pix = pg.get_pixmap(matrix=fitz.Matrix(scale, scale))
            ink.update(pix.samples)
            ink.update(pg.get_text().encode('utf-8', 'surrogatepass'))
        return inventory, ink.digest()


def _object_streams(doc):
    broken = set()
    for obj in doc.objects:
        if isinstance(obj, p.Stream) and not _known_filters(obj):
            if obj.get('/Type') != '/ObjStm':
                return None
            broken.add(obj.objgen)
    if not broken:
        return None
    # A reader can recover visible pages without resolving every compressed
    # object. Do not guess the encoding or fabricate missing outline entries.
    _check_repair_source(doc, False, review_streams=broken)
    out = io.BytesIO()
    doc.save(out, fix_metadata_version=False, stream_decode_level=p.StreamDecodeLevel.none,
             object_stream_mode=p.ObjectStreamMode.disable)
    with p.open(out, attempt_recovery=False) as check:
        _check_repair_source(check, False)
        if check.get_warnings() or check.check_pdf_syntax():
            return None
    return out.getvalue()


# Only a two-key stream dictionary, one missing '>' and a single, unambiguous
# endstream/endobj boundary. Keep every xref offset and every payload byte.
_HEADER = re.compile(rb'(\d+)\s+(\d+)\s+obj\s*<<\s*/Length\s+(\d+)\s*/Filter\s*'
                     rb'/[A-Za-z0-9_.-]+(\s>)\s*stream\r?\n')


def _opaque_page(data, doc):
    _check_repair_source(doc, False)
    warnings = doc.get_warnings()
    refs = {tuple(map(int, m.groups())) for message in warnings
            if (m := re.search(r'\(object (\d+) (\d+), offset \d+\): unexpected >', message))}
    if len(refs) != 1:
        return None
    ref = refs.pop()
    table = doc.get_xref_table()
    entry = table.get(ref)
    if not entry or entry.type != 1:
        return None
    start = entry.offset
    head = _HEADER.match(data, start)
    if not head or tuple(map(int, head.group(1, 2))) != ref:
        return None
    end = min((v.offset for v in table.values() if v.type == 1 and v.offset > start), default=len(data))
    # Do not reinterpret a delimiter inside an image, string or other stream.
    if data.count(b'endstream', head.end(), end) != 1:
        return None
    marker = re.compile(rb'\r?\nendstream\s+endobj\s*').search(data, head.end(), end)
    if not marker or not (marker.end() == end or data.startswith(b'xref', marker.end())):
        return None
    raw = data[head.end():marker.start()]
    size = str(len(raw)).encode()
    if not raw or len(size) > len(head[3]):
        return None
    fixed = bytearray(data)
    fixed[head.start(3):head.end(3)] = size.rjust(len(head[3]))
    fixed[head.start(4):head.end(4)] = b'>>'
    with p.open(io.BytesIO(fixed), attempt_recovery=False) as check:
        _check_repair_source(check, False, review_streams=(ref,))
        stream = check.get_object(*ref)
        if not isinstance(stream, p.Stream) or _known_filters(stream) or stream.read_raw_bytes() != raw:
            return None
        if not any(getattr(page.obj.get('/Contents'), 'objgen', None) == ref for page in check.pages):
            return None
        if check.get_warnings():
            return None
    return bytes(fixed)


def recover_review(args, info):
    """Only offered after the user chooses a separate recovered document."""
    src = Path(args['input'])
    if info['signed'] or info['encrypted'] or not 0 < info['pages'] <= 2000 or src.stat().st_size > 64 * 1024**2:
        return False
    data = src.read_bytes()
    names = re.sub(rb'#([0-9A-Fa-f]{2})', lambda m: bytes([int(m[1], 16)]), data) if b'#' in data else data
    if re.search(rb'/(?:Encrypt|ByteRange|Perms|DocTimeStamp|Sig)\b', names):
        return False
    with p.open(io.BytesIO(data)) as doc:
        candidate = _object_streams(doc)
        kind = 'objects'
        if candidate is None:
            candidate = _opaque_page(data, doc)
            kind = 'content'
    if candidate is None:
        return False
    before = _inventory(data)
    if not before or before != _inventory(candidate) or len(before[0][-1]) != info['pages']:
        return False
    Path(args['output']).write_bytes(candidate)
    info.update(verified=True, repaired=True, reviewKind=kind)
    return True
