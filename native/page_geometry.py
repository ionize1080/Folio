"""Visible page geometry and isolated vector overlays in default PDF user space."""

def edges(box):
    """An ISO 32000-2 section 7.9.5 rectangle may start at any corner."""
    x,y,u,v=map(float,box)
    return min(x,u),min(y,v),max(x,u),max(y,v)


def visible_bounds(page):
    """Use the CropBox clipped to the MediaBox, as in the editor."""
    l,b,r,t=edges(page.mediabox);x,y,u,v=edges(page.cropbox)
    crop=max(l,x),max(b,y),min(r,u),min(t,v)
    return crop if crop[0]<crop[2] and crop[1]<crop[3] else (l,b,r,t)


def unrotate(page):
    """Map displayed points into an unrotated MuPDF page, including UserUnit."""
    import fitz
    w, h = page.rect.width, page.rect.height
    return fitz.Matrix(*{0:(1,0,0,1,0,0), 90:(0,-1,1,0,0,w),
                         180:(-1,0,0,-1,w,h), 270:(0,1,-1,0,h,0)}[page.rotation % 360])


def display_to_pdf(page):
    """Preserve the CropBox origin that transformation_matrix drops on rotated pages."""
    if not page.rotation:
        return ~page.transformation_matrix
    angle, matrix = page.rotation, unrotate(page)
    try:
        page.set_rotation(0)
        return matrix * ~page.transformation_matrix
    finally:
        page.set_rotation(angle)


def geometry(page, minimum=36, maximum=14400):
    """Map the upright visible rectangle in points back to default user space."""
    x, y, r, t = visible_bounds(page)
    unit = float(page.obj.get("/UserUnit", 1))
    angle = int(page.obj.get("/Rotate", 0)) % 360
    if not 0 < unit <= 75000 or angle % 90:
        return None
    width, height = (r-x)*unit, (t-y)*unit
    if angle % 180:
        width, height = height, width
    if not (minimum <= width <= maximum and minimum <= height <= maximum):
        return None
    u = 1/unit
    matrix = {0:(u, 0, 0, u, x, y), 90:(0, u, -u, 0, r, y),
              180:(-u, 0, 0, -u, r, t), 270:(0, -u, u, 0, x, t)}[angle]
    return width, height, matrix


def place_sheet(pdf, target, sheet, matrix, properties, *, behind=False, key="/FolioTitle"):
    # Build a Form XObject in the destination's own resource dictionary.
    # Other pages may share both /Resources and the /XObject subdictionary.
    import pikepdf as p
    from pikepdf import Dictionary as D
    resources = D(target.resources)
    old = resources.get("/XObject")
    items = D(old) if isinstance(old, D) else D()
    name, i = key, 0
    while name in items:
        i += 1
        name = key + str(i)
    items[name] = pdf.copy_foreign(sheet.as_form_xobject())
    resources.XObject = items
    target.obj.Resources = resources
    coords = " ".join(f"{v:.12f}".rstrip("0").rstrip(".") or "0" for v in matrix)
    mark = (b"q\n/Artifact << " + properties + b" >> BDC\n" +
            f"{coords} cm\n{name} Do\nEMC\nQ\n".encode("ascii"))
    # A direct, private array prevents adding a mark to every page sharing
    # an indirect /Contents array. Preserve all original streams and resources.
    contents = target.obj.get("/Contents")
    body = list(contents) if isinstance(contents, p.Array) else [contents] if isinstance(contents,p.Stream) else []
    if behind:
        target.obj.Contents = p.Array([pdf.make_stream(mark), *body])
    else:
        target.obj.Contents = p.Array([pdf.make_stream(b"q\n"), *body, pdf.make_stream(b"\nQ\n"+mark)])
