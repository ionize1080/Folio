"""Ruled table geometry; merged cells keep their original rectangle and borders."""

def _table_paths(page):
    """Retain the path bounds and all primitives used as potential cell edges.

    The ruled and segmented line detectors only read points of straight
    segments, rectangles and quads. A plot can have millions of Bézier
    control points. Keep these as raw tuples, including the original first
    and last command so a closed curve never gains an artificial edge.
    """
    import fitz
    paths=page.get_cdrawings()
    for path in paths:
        path['rect']=fitz.Rect(path['rect'])
        for name in ('closePath','color','fill','width','dashes'):
            path.setdefault(name,None)
        items=path['items']
        for i,item in enumerate(items):
            if item[0]=='l':
                items[i]=('l',fitz.Point(item[1]),fitz.Point(item[2]))
            elif item[0]=='re':
                items[i]=('re',fitz.Rect(item[1]).normalize(),item[2])
            elif item[0]=='qu':
                items[i]=('qu',fitz.Quad(item[1]))
    return paths


def _text_boxes(page):
    """Index a table detector's own TextPage for repeated rectangle queries.

    The bundled binding recomputes every character's adjusted quadrilateral
    for every disconnected ruled area. Use the identical adjusted bounds and
    strict intersection rule. Preserve the detector's line and character order.
    """
    import fitz
    fallback=page.get_textbox
    current=None
    index=None

    def measure(tp):
        lines=[]
        count=0
        for block in tp.this:
            if block.m_internal.type!=fitz.mupdf.FZ_STEXT_BLOCK_TEXT:continue
            for line in block:
                glyphs=[]
                for ch in line:
                    count+=1
                    if count>100000:return None
                    box=fitz.JM_char_bbox(line,ch)
                    glyphs.append((box.x0,box.y0,box.x1,box.y1,fitz.make_escape(ch.m_internal.c)))
                if glyphs:
                    lines.append((min(g[0] for g in glyphs),min(g[1] for g in glyphs),
                                  max(g[2] for g in glyphs),max(g[3] for g in glyphs),glyphs))
        return lines

    def query(rect,textpage=None):
        nonlocal index,current
        if textpage is None or getattr(textpage,'parent',None)!=page:
            return fallback(rect,textpage=textpage)
        if textpage is not current:
            current=textpage
            try:index=measure(textpage)
            except (AttributeError,TypeError,ValueError,RuntimeError):index=None
        if index is None:return fallback(rect,textpage=textpage)
        area=fitz.JM_rect_from_py(rect)
        x,y,r,b=area.x0,area.y0,area.x1,area.y1
        lines=[]
        for left,top,right,bottom,glyphs in index:
            if left>=r or top>=b or right<=x or bottom<=y:continue
            hit=[s for x0,y0,x1,y1,s in glyphs if x0<r and y0<b and x1>x and y1>y]
            if hit:lines.append(''.join(hit))
        return fitz.PyUnicode_DecodeRawUnicodeEscape('\n'.join(lines))
    return query


def _ruled_tables(page,drawings):
    # Only this temporary page gets the cache, never a global method or
    # another open document. Fewer paths rarely need a second rectangle.
    if len(drawings)<6:
        return page.find_tables(strategy='lines_strict',paths=drawings)
    page.get_textbox=_text_boxes(page)
    try:
        return page.find_tables(strategy='lines_strict',paths=drawings)
    finally:
        del page.get_textbox


def inspect_tables(data, number):
    import fitz
    from inspection_source import layout_page
    with fitz.open(stream=data,filetype='pdf') as doc:
        page=layout_page(doc,number);result=[]
        drawings=_table_paths(page)
        # Office exporters paint separate background rectangles behind each
        # wrapped text line and each cell's padding. Treating those fills as
        # rules splits one cell into tiny empty cells and isolates continuation
        # lines. Strict mode keeps strokes and thin filled rules while ignoring
        # broad fill-only rectangles as evidence of cell boundaries.
        if not drawings:
            return result
        fills=[d for d in drawings if d.get('fill')]
        fills.sort(key=lambda d:d['rect'].get_area())
        # Table cells have positive area. Compare their numeric edges once
        # per pair, retaining the smallest enclosing background and paint
        # order for equal areas. Rect.contains constructs a Rect on each call.
        fills=[(*d['rect'],d['fill']) for d in fills]
        # Malformed path data can make MuPDF return None (pdf.js #19634).
        # This optional detector must not prevent independent text editing.
        detected=_ruled_tables(page,drawings)
        for i,t in enumerate(detected.tables if detected is not None else ()):
            # At least a two-dimensional grid; prose aligned in columns is not a table.
            if t.row_count<2 or t.col_count<2:continue
            # Border style is a table property. A per-cell scan used to repeat
            # the same rectangle intersection for every cell of a dense grid.
            bbox=fitz.Rect(t.bbox)
            borders=[d for d in drawings if d.get('color') and bbox.intersects(d['rect']+(-.5,-.5,.5,.5))]
            border=borders[0] if borders else {}
            cells=[];seen=set()
            for row,r in enumerate(t.rows):
                for col,box in enumerate(r.cells):
                    if box is None or tuple(box) in seen:continue
                    seen.add(tuple(box))
                    left,top,right,bottom=box
                    fill=next((color for x0,y0,x1,y1,color in fills
                               if x0<=left and y0<=top and x1>=right and y1>=bottom),None)
                    cells.append({'id':f't{i}-r{row}-c{col}','row':row,'column':col,'bounds':list(box),'fill':list(fill) if fill else None,'stroke':list(border.get('color') or (0,0,0)),'borderWidth':border.get('width',.5)})
            styles={(tuple(round(v,4) for v in d['color']),round(d.get('width',.5),3),d.get('dashes','[] 0')) for d in borders}
            result.append({'structureSupported':len(styles)<=1 and all(d.get('dashes','[] 0') in ('[] 0','[] 0.0') for d in borders),'id':f't{i}','bounds':list(t.bbox),'rows':t.row_count,'columns':t.col_count,'cells':cells})
        from sparse_tables import candidates
        result.extend(candidates(page,drawings,result))
        return result
