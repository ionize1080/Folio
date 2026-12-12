"""Bounded page copies shared by successive preview requests in one worker."""
import base64, hashlib, io
from pathlib import Path
from collections import OrderedDict
import pikepdf
from form_compat import reopen
_cache=OrderedDict()

def preview_source(args):
    """Keep a tagged document intact until replacements validate its owners."""
    from inspection_source import focused_page
    number = args.get('page', 1)
    if isinstance(number, bool) or not isinstance(number, int) or number < 1:
        raise ValueError('页码无效')
    path = Path(args['input']) if 'input' in args else None
    digest = args.get('inspectionSourceHash') if path else hashlib.sha256(args['bytes'].encode()).hexdigest()
    key = (digest, number) if digest else None
    if key in _cache:
        _cache.move_to_end(key)
        return _cache[key]
    raw = None if path else base64.b64decode(args['bytes'])
    with pikepdf.open(path or io.BytesIO(raw)) as original:
        if number > len(original.pages):
            raise ValueError('页码无效')
        tagged = '/StructTreeRoot' in original.Root or '/StructParents' in original.pages[number-1].obj
        if not tagged:
            data = focused_page(original, number)
    if tagged:
        # Source structure ownership must be checked against the complete book.
        data = reopen(path.read_bytes() if path else raw, [number])
    cached = (data, number if tagged else 1, tagged)
    if key and len(data) <= 32*1024**2:
        _cache[key]=cached
        while len(_cache)>2 or sum(len(v[0]) for v in _cache.values())>32*1024**2:_cache.popitem(last=False)
    return cached

def paragraph_preview_writer(reader, number, edits):
    """Clone one display page and retain the original for structure validation."""
    from pypdf import PdfWriter
    from pypdf.errors import PdfReadError
    from pypdf.generic import NameObject
    from pdf_writer import preserve_source_numbers
    if reader.is_encrypted or not edits or any(e.get('type') != 'flow' or e.get('page') != number for e in edits):
        return None, None
    # Forms, permissions, optional content, output intents and unknown catalog
    # features keep the established full-document path.
    ordinary_catalog = {'/Type', '/Pages', '/StructTreeRoot', '/MarkInfo', '/Lang',
                        '/Metadata', '/Version', '/ViewerPreferences', '/PageLayout',
                        '/PageMode', '/Outlines', '/Names', '/Dests', '/PageLabels'}
    source = reader.pages[number-1]
    if set(reader.root_object) - ordinary_catalog or source.get('/Annots'):
        return None, None
    parent = source.get('/StructParents')
    if parent is not None and not isinstance(parent, int):
        return None, None
    try:
        writer = PdfWriter()
        writer.pdf_header = reader.pdf_header
        selected = writer.add_page(source)
        if parent is not None:
            selected[NameObject('/StructParents')] = parent
        if '/Version' in reader.root_object:
            writer.root_object[NameObject('/Version')] = reader.root_object['/Version'].clone(writer)
        return preserve_source_numbers(writer), source
    except (PdfReadError, RecursionError, ValueError, KeyError, IndexError, TypeError):
        return None, None

def render_page(data,number):
    """Extract the display-only page after full-document validation is done."""
    buf=io.BytesIO()
    with pikepdf.open(io.BytesIO(data)) as original, pikepdf.Pdf.new() as selected:
        selected.add_pages_from(original,[number-1]);selected.save(buf)
    return buf.getvalue()

def selected_page(args):
    data,number,tagged=preview_source(args)
    return render_page(data,number) if tagged else data

def compact_preview(data):
    buf=io.BytesIO()
    with pikepdf.open(io.BytesIO(base64.b64decode(data))) as pdf:
        pdf.remove_unreferenced_resources();pdf.save(buf)
    return base64.b64encode(buf.getvalue()).decode()
