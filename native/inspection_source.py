"""A bounded single-page source for read-only native object inspection.

Writing still reopens the complete document. Page contents and resources retain
their operator order, so the signatures and indices inspected here are checked
again against that complete source before any edit is applied.
"""
import hashlib
import io
from collections import OrderedDict
from pathlib import Path

import pikepdf
from form_compat import reopen

_cache = OrderedDict()
MAX_BYTES = 64*1024**2


def layout_page(document, number):
    """Return raw, unrotated PDF coordinates on a disposable MuPDF document.

    PDFium inspection and the writer use default user space. MuPDF applies
    /UserUnit to text, vectors and pixmaps. Normalize before loading the page
    so line thresholds, cell borders and detected regions use the same units.
    Never call this on a document that will be saved.
    """
    xref = document.page_xref(number - 1)
    if document.xref_get_key(xref, 'UserUnit')[0] != 'null':
        document.xref_set_key(xref, 'UserUnit', '1')
    page = document[number - 1]
    page.set_rotation(0)
    return page


def share_widths(page):
    """Older generated forms can each carry the same long /W array.

    Resolve only the local Forms in this temporary page. Compare qpdf's
    complete serialized arrays, including any remaining indirect references
    in the same document. Do not infer equality from the font name.
    """
    widths={}
    xs=page.obj.get('/Resources',{}).get('/XObject',{})
    for form in xs.values():
        if not isinstance(form,pikepdf.Stream) or form.get('/FolioLayerVersion')!=2:
            continue
        fonts=form.get('/Resources',{}).get('/Font',{})
        if not isinstance(fonts,pikepdf.Dictionary):
            continue
        for font in fonts.values():
            if not isinstance(font,pikepdf.Dictionary) or font.get('/Subtype')!='/Type0':
                continue
            kids=font.get('/DescendantFonts')
            if not isinstance(kids,pikepdf.Array) or len(kids)!=1 or not isinstance(kids[0],pikepdf.Dictionary):
                continue
            cid=kids[0]
            w=cid.get('/W')
            if not isinstance(w,pikepdf.Array) or not w.is_indirect:
                continue
            key=w.unparse(True)
            if key in widths:
                cid.W=widths[key]
            elif len(widths)<256:
                widths[key]=w


def paragraph_hints(original, page, direct=None):
    """Copy only MCID -> P/heading evidence, never the page-tree backrefs."""
    tree=original.Root.get('/StructTreeRoot',{})
    if not isinstance(tree,(dict,pikepdf.Dictionary)):return []
    key=page.obj.get('/StructParents')
    if key is None:return []
    def lookup(node,depth=0):
        if depth>32 or not isinstance(node,(dict,pikepdf.Dictionary)):return None
        nums=node.get('/Nums',[])
        for i in range(0,len(nums)-1,2):
            if nums[i]==key:return nums[i+1]
        for child in node.get('/Kids',[]):
            limits=child.get('/Limits')
            if limits and not limits[0]<=key<=limits[1]:continue
            found=lookup(child,depth+1)
            if found is not None:return found
    parents=lookup(tree.get('/ParentTree',{}))
    if not isinstance(parents,(list,pikepdf.Array)):return []
    from structure_scope import block_owner, protected_owner
    groups={};result=[]
    role_map=tree.get('/RoleMap', {})
    for mcid,element in enumerate(parents):
        if protected_owner(element,role_map,pikepdf.Dictionary):
            result.append([mcid,-1]);continue
        owner=block_owner(element,role_map,pikepdf.Dictionary)
        if owner is None or owner.objgen==(0,0):continue
        identity=owner.objgen
        if direct is not None and element.objgen==identity:
            direct.append(mcid)
        if identity not in groups:groups[identity]=len(groups)
        result.append([mcid,groups[identity]])
    return result


def copy_reading_direction(original, selected):
    """Keep the PDFium text-object order identical in single-page copies.

    ISO 32000-2 12.2 permits an R2L reading direction. PDFium uses it even
    when extracting Latin runs and separating adjacent numbers. Copy only
    this name, never print settings or unrelated references to other pages.
    """
    prefs = original.Root.get('/ViewerPreferences')
    if isinstance(prefs, pikepdf.Dictionary):
        direction = prefs.get('/Direction')
        if isinstance(direction, pikepdf.Name) and str(direction) in ('/L2R', '/R2L'):
            selected.Root.ViewerPreferences = pikepdf.Dictionary(Direction=pikepdf.Name(str(direction)))


def copy_display_settings(original, selected):
    """Share the source visibility, colour intent and reading direction.

    The same foreign-object map must copy the page and its layer configuration
    so that the OCGs referenced from Forms still match the catalog.
    """
    copy_reading_direction(original, selected)
    for name in ('/OCProperties', '/OutputIntents', '/Extensions'):
        if name in original.Root:
            selected.Root[name] = selected.copy_foreign(original.make_indirect(original.Root[name]))


def focused_page(original, number):
    """Materialize only this page while the caller owns the source document."""
    with pikepdf.Pdf.new() as selected:
        selected.add_pages_from(original, [number-1])
        copy_display_settings(original, selected)
        try:
            share_widths(selected.pages[0])
        except (AttributeError,ValueError,TypeError,pikepdf.PdfError):
            pass  # Malformed optional resources follow the normal parser.
        # The structure tree controls whether foreign wrapper forms may be
        # expanded. Keep that decision identical without traversing its
        # back-references to every page just to inspect one page.
        if '/StructTreeRoot' in original.Root:
            selected.Root.StructTreeRoot = pikepdf.Dictionary(
                Type=pikepdf.Name.StructTreeRoot, K=pikepdf.Array())
            direct=[]
            hints=paragraph_hints(original,original.pages[number-1],direct)
            selected.pages[0].obj.FolioInspectionParagraphs=pikepdf.Array(hints)
            if direct:selected.pages[0].obj.FolioInspectionDirect=pikepdf.Array(direct)
        if '/MarkInfo' in original.Root:
            selected.Root.MarkInfo = selected.copy_foreign(original.make_indirect(original.Root.MarkInfo))
        buffer = io.BytesIO()
        selected.save(buffer)
    return reopen(buffer.getvalue(), [1],edit_view=True,private_page=True)


def inspection_source(source, number, source_hash=None):
    if isinstance(number, bool) or not isinstance(number, int) or number < 1:
        raise ValueError('页码无效')
    # Registered PDFs are immutable. A one-off path, even one with the same size
    # and timestamp, is not evidence of identity and must be opened afresh.
    is_file = isinstance(source, Path)
    digest = source_hash if is_file else hashlib.sha256(source).hexdigest()
    key = (digest, number) if digest else None
    if key in _cache:
        _cache.move_to_end(key)
        return _cache[key], 1
    with pikepdf.open(source if is_file else io.BytesIO(source)) as original:
        if number > len(original.pages):
            raise ValueError('页码无效')
        result = focused_page(original, number)
    if key and len(result) <= MAX_BYTES:
        _cache[key] = result
        while len(_cache) > 4 or sum(map(len, _cache.values())) > MAX_BYTES:
            _cache.popitem(last=False)
    return result, 1
