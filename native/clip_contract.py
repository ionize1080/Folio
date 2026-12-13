"""Track effective stream clips even when PDFium drops an original no-op clip.

A clip that contains the original glyphs can still truncate replacement ink.
Rectangles are certified; curves/compound paths retain an unknown marker.
"""

# PDFium bounds and generated font bearings differ by a few hundredths of a
# point. Use one sub-pixel tolerance for save validation and editable reopen.
CLIP_TOLERANCE = 0.05

def inherited_ink_clips(clips, boxes):
    """Retain a source glyph's small side bearing across an inherited clip.

    Chromium clips at the CSS line box, not at the glyph outline. Italic and
    serif overhangs are already clipped in the original. Certify at most one
    point of *observed* overhang; never expand the actual PDF clipping path.
    """
    result=[]
    for clip in clips:
        if clip is None:
            result.append(None);continue
        edge=list(clip)
        for box in boxes:
            if box[2]<=clip[0] or box[0]>=clip[2] or box[3]<=clip[1] or box[1]>=clip[3]:continue
            for i in (0,1):
                if 0<clip[i]-box[i]<=1:edge[i]=min(edge[i],box[i])
            for i in (2,3):
                if 0<box[i]-clip[i]<=1:edge[i]=max(edge[i],box[i])
        result.append(tuple(edge))
    return result
def clip_states(operations):
    matrix=(1,0,0,1,0,0);clips=();stack=[];path=[];pending=False;result={}
    render_mode=0;text_clip=False
    def point(x,y):
        a,b,c,d,e,f=matrix
        return (a*float(x)+c*float(y)+e,b*float(x)+d*float(y)+f)
    for i,(args,op) in enumerate(operations):
        if op==b'q':stack.append((matrix,clips,render_mode))
        elif op==b'Q':matrix,clips,render_mode=stack.pop() if stack else ((1,0,0,1,0,0),(),0)
        # ISO 32000-1 9.3.6. Glyph outlines accumulate until ET. Tr is
        # graphics state, so a new BT does not restore the default mode.
        elif op==b'Tr' and args:render_mode=int(args[0])
        elif op==b'BT':text_clip=False
        elif op in (b'Tj',b'TJ',b"'",b'"') and 4<=render_mode<=7:text_clip=True
        elif op==b'ET' and text_clip:
            clips=clips+(None,);text_clip=False
        elif op==b'cm':
            a,b,c,d,e,f=map(float,args);A,B,C,D,E,F=matrix
            matrix=(A*a+C*b,B*a+D*b,A*c+C*d,B*c+D*d,A*e+C*f+E,B*e+D*f+F)
        elif op==b're':
            x,y,w,h=map(float,args);path.append([point(x,y),point(x+w,y),point(x+w,y+h),point(x,y+h)])
        elif op in (b'm',b'l',b'c',b'v',b'y',b'h'):path.append(None)
        elif op in (b'W',b'W*'):pending=True
        if op in (b'n',b'S',b's',b'f',b'F',b'f*',b'B',b'B*',b'b',b'b*'):
            if pending:
                rect=None
                if len(path)==1 and path[0]:
                    pts=path[0];xs=sorted(set(x for x,y in pts));ys=sorted(set(y for x,y in pts))
                    if len(xs)==2 and len(ys)==2:rect=(xs[0],ys[0],xs[1],ys[1])
                clips=clips+(rect,)
            pending=False;path=[]
        result[i]=clips
    return result


def validate_ink(boxes, clips):
    if not clips:return
    if any(clip is None for clip in clips) or any(
        box[0]<clip[0]-CLIP_TOLERANCE or box[1]<clip[1]-CLIP_TOLERANCE or box[2]>clip[2]+CLIP_TOLERANCE or box[3]>clip[3]+CLIP_TOLERANCE
        for box in boxes for clip in clips):
        raise ValueError('新文字超出原 PDF 裁剪边界，请缩小文字或调整位置；草稿已保留')

def validate_fragment(blob, clips):
    if not clips:return
    import pypdfium2 as pdfium
    with pdfium.PdfDocument(blob) as doc:
        page=doc[0]
        try:validate_ink([o.get_bounds() for o in page.get_objects(max_depth=1)],clips)
        finally:page.close()


def validate_patch(page, stream, index, count, at, patch, clips):
    """Measure original-font replacement ink before the inherited clip is applied.

    Keep the original font/codes when possible. A verified object-order match is
    required; otherwise the caller uses its normal validated fragment path.
    """
    if not clips:return True
    import io
    import pypdfium2 as pdfium
    from pypdf import PdfWriter
    from pypdf.generic import ContentStream, NameObject
    writer=PdfWriter();candidate=writer.add_page(page)
    content=ContentStream(None,writer);operations=[]
    for i,(args,op) in enumerate(stream.operations):
        if op in (b'W',b'W*'):continue
        operations.extend(patch if i==at else [(args,op)])
    content.operations=operations
    candidate[NameObject('/Contents')]=writer._add_object(content)
    output=io.BytesIO();writer.write(output)
    with pdfium.PdfDocument(output.getvalue()) as document:
        rendered=document[0]
        try:
            objects=list(rendered.get_objects(max_depth=1))
            if len(objects)!=count or objects[index].type!=1:return False
            validate_ink([objects[index].get_bounds()],clips)
        finally:rendered.close()
    return True
