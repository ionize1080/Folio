"""Reachable PDF 2.0 associated file arrays (§14.13). No embedded payloads are opened here."""
import unicodedata
from pathlib import Path

import pikepdf as p


def archive_part(pdf):
    if "/Metadata" not in pdf.Root:
        return ""
    try:
        meta = pdf.open_metadata(set_pikepdf_as_editor=False)
        return str(meta.get("pdfaid:part","")).strip()
    except (ValueError, TypeError, RuntimeError, p.PdfError):
        return ""


def comparison_name(value):
    return unicodedata.normalize('NFC', value).casefold()


def distinct_name(name, used):
    """Allocate a usable name even if earlier files already used numbered suffixes."""
    stem, suffix = Path(name).stem, Path(name).suffix
    candidate = name
    index = 2
    while comparison_name(candidate) in used:
        candidate = f"{stem} ({index}){suffix}"
        index += 1
    used.add(comparison_name(candidate))
    return candidate


def _walk(roots, key):
    """Walk a DPart or structure tree without following parent links."""
    seen = set()
    stack = [roots]
    while stack:
        obj = stack.pop()
        if not isinstance(obj, (p.Dictionary, p.Array)):
            continue
        if obj.objgen != (0, 0):
            if obj.objgen in seen:
                continue
            seen.add(obj.objgen)
        if isinstance(obj,p.Array):
            stack.extend(reversed(list(obj)))
            continue
        yield obj
        if key in obj:
            stack.append(obj[key])


def arrays(pdf):
    """Yield source, stable path, page, parent, key and its live file-spec array."""
    def own(source, path, page, parent):
        af = parent.get("/AF")
        if isinstance(af, p.Array):
            yield source, path, page, parent, "/AF", af

    # A shared resource dictionary is one reference site. Avoid a page-count
    # multiple of the cost of following every nested form and image.
    seen = set()

    def resources(root, page, prefix):
        pending = [(root, prefix)]
        while pending:
            dictionary, path = pending.pop()
            yield from visit(dictionary, page, path, pending)

    def visit(dictionary, page, path, pending):
        if not isinstance(dictionary, p.Dictionary):
            return
        if dictionary.objgen != (0,0):
            if dictionary.objgen in seen:
                return
            seen.add(dictionary.objgen)
        props = dictionary.get("/Properties")
        if isinstance(props, p.Dictionary):
            for key in sorted(props.keys()):
                value = props.get(key)
                if isinstance(value,p.Array):
                    yield "content", path+key, page, props, key, value
        xobjects = dictionary.get("/XObject")
        if not isinstance(xobjects,p.Dictionary):
            return
        for key in sorted(xobjects.keys()):
            stream = xobjects.get(key)
            if not isinstance(stream,p.Stream) or stream.objgen in seen:
                continue
            seen.add(stream.objgen)
            yield from own("xobject",path+key,page,stream)
            if "/Resources" in stream:
                pending.append((stream.get("/Resources"), path+key))

    yield from own("af","af",None,pdf.Root)
    for i, page in enumerate(pdf.pages,1):
        path = f"p{i}"
        yield from own("page",path,i,page.obj)
        annots = page.get("/Annots")
        if isinstance(annots,p.Array):
            for a, annot in enumerate(annots,1):
                if isinstance(annot,p.Dictionary):
                    yield from own("annotation-af",f"{path}-a{a}",i,annot)
        # pikepdf handles inherited page resources during page-tree access.
        yield from resources(page.get("/Resources"),i,path)
    structure = pdf.Root.get("/StructTreeRoot")
    if isinstance(structure,p.Dictionary):
        for index, obj in enumerate(_walk(structure.get("/K"),"/K"),1):
            if "/AF" in obj:
                yield from own("structure",f"element-{index}",None,obj)
    parts = pdf.Root.get("/DPartRoot")
    if isinstance(parts,p.Dictionary):
        for index, obj in enumerate(_walk(parts.get("/DPartRootNode"),"/DParts"),1):
            yield from own("dpart",f"part-{index}",None,obj)


def unlink(links):
    # A specification may be present twice. Remove in descending slot order.
    # Preserve empty named property arrays referenced from live BDC operators.
    for parent, key, array, index, objgen in reversed(links):
        if index >= len(array):
            continue
        current = array[index]
        if not isinstance(current,p.Dictionary) or current.objgen != objgen:
            continue
        del array[index]
        if key == "/AF" and not len(array) and key in parent:
            del parent[key]
