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
        data = reopen(path.read_bytes() if path else raw, [number],edit_view=True)
    cached = (data, number if tagged else 1, tagged)
    if key and len(data) <= 32*1024**2:
        _cache[key]=cached
        while len(_cache)>2 or sum(len(v[0]) for v in _cache.values())>32*1024**2:_cache.popitem(last=False)
    return cached

def paragraph_preview_writer(reader, number, edits):
    """Clone one display page and retain the original for structure validation."""
    from pypdf import PdfWriter
    from pypdf.errors import PdfReadError
    from pypdf.generic import ArrayObject, DictionaryObject, NameObject
    from pdf_writer import preserve_source_numbers
    if reader.is_encrypted or not edits or any(e.get('type') != 'flow' or e.get('page') != number for e in edits):
        return None, None
    # Forms, permissions, optional content, output intents and unknown catalog
    # features keep the full-document path. Open actions are never invoked by
    # an in-place paragraph preview and must not pull the entire page tree in.
    ordinary_catalog = {'/Type', '/Pages', '/StructTreeRoot', '/MarkInfo', '/Lang',
                        '/Metadata', '/Version', '/ViewerPreferences', '/PageLayout',
                        '/PageMode', '/Outlines', '/Names', '/Dests', '/PageLabels', '/OpenAction'}
    source = reader.pages[number-1]
    if set(reader.root_object) - ordinary_catalog:
        return None, None
    parent = source.get('/StructParents')
    if parent is not None and not isinstance(parent, int):
        return None, None
    try:
        writer = PdfWriter()
        writer.pdf_header = reader.pdf_header
        # Copy the visual properties of ordinary links, not destinations
        # pointing back to thousands of other pages. This writer is for one
        # display page only. The immutable reader still owns the actual tags,
        # actions and links used by the full save.
        links = ArrayObject()
        if '/Annots' in source:
            annots=source['/Annots']
            if not isinstance(annots,ArrayObject):return None,None
            for ref in annots:
                a=ref.get_object()
                if (not isinstance(a,DictionaryObject) or a.get('/Subtype')!='/Link'
                        or '/OC' in a or '/Rect' not in a or not isinstance(a['/Rect'],ArrayObject)
                        or len(a['/Rect'])!=4):
                    return None,None
                props=DictionaryObject({k:v for k,v in a.items() if k in (
                    '/Type','/Subtype','/Rect','/Border','/BS','/C','/CA','/ca',
                    '/F','/H','/AP','/AS','/BM','/QuadPoints','/Contents')})
                links.append(writer._add_object(props.clone(writer)))
        if links:
            from copy import copy
            display=copy(source)
            display.pop('/Annots',None)
        else:display=source
        selected = writer.add_page(display,excluded_keys=('/Annots',))
        # add_page can leave PageObject.pdf unset. Width-corrected glyphs
        # need a writer for their own page-local font resources.
        selected.pdf = writer
        if links:selected[NameObject('/Annots')]=links
        if parent is not None:
            selected[NameObject('/StructParents')] = parent
        if '/Version' in reader.root_object:
            writer.root_object[NameObject('/Version')] = reader.root_object['/Version'].clone(writer)
        prefs = reader.root_object.get('/ViewerPreferences')
        if prefs is not None:
            prefs = prefs.get_object()
            direction = prefs.get('/Direction') if isinstance(prefs, DictionaryObject) else None
            if isinstance(direction, NameObject) and direction in ('/R2L', '/L2R'):
                writer.root_object[NameObject('/ViewerPreferences')] = DictionaryObject({
                    NameObject('/Direction'): NameObject(direction)})
        return preserve_source_numbers(writer), source
    except (PdfReadError, RecursionError, ValueError, KeyError, IndexError, TypeError):
        return None, None

def render_page(data,number):
    """Extract the display-only page after full-document validation is done."""
    from inspection_source import copy_display_settings
    buf=io.BytesIO()
    with pikepdf.open(io.BytesIO(data)) as original, pikepdf.Pdf.new() as selected:
        selected.add_pages_from(original,[number-1])
        copy_display_settings(original, selected)
        selected.save(buf)
    return buf.getvalue()

def selected_page(args):
    data,number,tagged=preview_source(args)
    return render_page(data,number) if tagged else data

def compact_preview(data):
    buf=io.BytesIO()
    with pikepdf.open(io.BytesIO(base64.b64decode(data))) as pdf:
        pdf.remove_unreferenced_resources();pdf.save(buf)
    return base64.b64encode(buf.getvalue()).decode()
