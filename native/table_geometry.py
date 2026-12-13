"""Ruled table geometry; merged cells keep their original rectangle and borders."""
def inspect_tables(data, number):
    import fitz
    with fitz.open(stream=data,filetype='pdf') as doc:
        page=doc[number-1];page.set_rotation(0);result=[]
        drawings=page.get_drawings()
        # Office exporters paint separate background rectangles behind each
        # wrapped text line and each cell's padding. Treating those fills as
        # rules splits one cell into tiny empty cells and isolates continuation
        # lines. Strict mode keeps strokes and thin filled rules while ignoring
        # broad fill-only rectangles as evidence of cell boundaries.
        if not drawings:
            return result
        fills=[d for d in drawings if d.get('fill')]
        fills.sort(key=lambda d:d['rect'].get_area())
        for i,t in enumerate(page.find_tables(strategy='lines_strict',paths=drawings).tables):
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
                    rect=fitz.Rect(box)
                    fill=next((d['fill'] for d in fills if d['rect'].contains(rect)),None)
                    cells.append({'id':f't{i}-r{row}-c{col}','row':row,'column':col,'bounds':list(box),'fill':list(fill) if fill else None,'stroke':list(border.get('color') or (0,0,0)),'borderWidth':border.get('width',.5)})
            styles={(tuple(round(v,4) for v in d['color']),round(d.get('width',.5),3),d.get('dashes','[] 0')) for d in borders}
            result.append({'structureSupported':len(styles)<=1 and all(d.get('dashes','[] 0') in ('[] 0','[] 0.0') for d in borders),'id':f't{i}','bounds':list(t.bbox),'rows':t.row_count,'columns':t.col_count,'cells':cells})
        from sparse_tables import candidates
        result.extend(candidates(page,drawings,result))
        return result
