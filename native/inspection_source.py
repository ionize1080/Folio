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


def paragraph_hints(original, page):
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
        if identity not in groups:groups[identity]=len(groups)
        result.append([mcid,groups[identity]])
    return result


def focused_page(original, number):
    """Materialize only this page while the caller owns the source document."""
    with pikepdf.Pdf.new() as selected:
        selected.add_pages_from(original, [number-1])
        # The structure tree controls whether foreign wrapper forms may be
        # expanded. Keep that decision identical without traversing its
        # back-references to every page just to inspect one page.
        if '/StructTreeRoot' in original.Root:
            selected.Root.StructTreeRoot = pikepdf.Dictionary(
                Type=pikepdf.Name.StructTreeRoot, K=pikepdf.Array())
            hints=paragraph_hints(original,original.pages[number-1])
            selected.pages[0].obj.FolioInspectionParagraphs=pikepdf.Array(hints)
        # Optional-content visibility and color intent can influence native
        # extraction. These catalog entries do not need the full page tree.
        for name in ('/OCProperties', '/OutputIntents', '/MarkInfo', '/Extensions'):
            if name in original.Root:
                value = original.Root[name]
                selected.Root[name] = selected.copy_foreign(original.make_indirect(value))
        buffer = io.BytesIO()
        selected.save(buffer)
    return reopen(buffer.getvalue(), [1])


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
