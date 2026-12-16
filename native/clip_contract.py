"""Track effective stream clips even when PDFium drops an original no-op clip.

A clip that contains the original glyphs can still truncate replacement ink.
Rectangles are certified; curves/compound paths retain an unknown marker.
"""

import math
import re

# PDFium bounds and generated font bearings differ by a few hundredths of a
# point. Use one sub-pixel tolerance for save validation and editable reopen.
CLIP_TOLERANCE = 0.05

_identity=(1,0,0,1,0,0)
_exponent=re.compile(rb'([+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+))([eE][+-]?[0-9]+)\Z')
_suffix=re.compile(rb'[eE][+-]?[0-9]+\Z')
_maybe_exponent=re.compile(rb'[Ee][+-]?[0-9]')


def source_content(source,reader):
    """Keep malformed scientific notation intact when editing unrelated runs.

    ISO 32000-2 7.3.3 does not allow exponents. pypdf splits one such token
    into an operand and an operator, inserting whitespace on save. Use qpdf's
    tokenizer to prove they were touching, excluding text and inline images.
    Do not turn an ambiguous matrix into a different visible transform.
    """
    from pypdf.generic import ContentStream
    stream=ContentStream(source,reader)
    raw=stream.get_data()
    if not _maybe_exponent.search(raw):return stream
    operations=stream.operations
    positions=[i for i,(args,op) in enumerate(operations)
               if op[:1] in (b'E',b'e') and _suffix.fullmatch(op)]
    if not positions:return stream
    import pikepdf
    tokens=[]
    class Numbers(pikepdf.TokenFilter):
        def handle_token(self,t):
            if t.type_==pikepdf.TokenType.word:
                match=_exponent.fullmatch(t.raw_value)
                if match or _suffix.fullmatch(t.raw_value):tokens.append(match)
            return t
    with pikepdf.Pdf.new() as check:
        page=check.add_blank_page()
        page.Contents=check.make_stream(raw)
        page.get_filtered_contents(Numbers())
    if len(tokens)!=len(positions):
        raise NotImplementedError('无法核对异常数值的原始内容')
    for i,match in zip(positions,tokens):
        if not match:continue
        args,op=operations[i]
        if (op!=match[2] or not args or not isinstance(args[-1],(int,float))
                or float(args[-1])!=float(match[1])):
            raise NotImplementedError('无法核对异常数值的原始内容')
        operations[i]=(args[:-1],match[0])
    return stream


def concatenate(matrix,args):
    """An unknown CTM stays unknown until a matching graphics-state restore."""
    if matrix is None or len(args)!=6:return None
    try:
        a,b,c,d,e,f=map(float,args);A,B,C,D,E,F=matrix
        value=(A*a+C*b,B*a+D*b,A*c+C*d,B*c+D*d,A*e+C*f+E,B*e+D*f+F)
        return value if all(map(math.isfinite,value)) else None
    except (ValueError,TypeError,OverflowError):
        return None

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
def _rect_clip(points):
    """An inscribed rectangle for precision noise after a CTM and its inverse."""
    if len(points)!=4:return None
    xs = sorted(x for x, _ in points)
    ys = sorted(y for _, y in points)
    if not all(map(math.isfinite, xs + ys)):
        return None
    if xs[1] >= xs[2] or ys[1] >= ys[2]:
        return None
    corners = [(x <= xs[1], y <= ys[1]) for x, y in points]
    if len(set(corners)) != 4 or any(
        a[0] != b[0] and a[1] != b[1] for a,b in zip(corners,corners[1:]+corners[:1])
    ):
        return None  # Reject repeated corners and crossing diagonals.
    # Inverse matrices in content streams are decimal rounded. A residual
    # rotation of a few billionths of a radian must not turn a saved Form's
    # own BBox into a complex clip. Never expand the original clipping path.
    for axis in (xs, ys):
        tolerance = min(.001, (axis[3] - axis[0]) * 1e-7)
        if max(axis[1] - axis[0], axis[3] - axis[2]) > tolerance:
            return None
    return xs[1], ys[1], xs[2], ys[2]


def clip_states(operations,unresolved=None):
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
        elif op==b'Tr':
            try:render_mode=int(args[0])
            except (ValueError,TypeError,IndexError,OverflowError):render_mode=7
        elif op==b'BT':text_clip=False
        elif op in (b'Tj',b'TJ',b"'",b'"') and 4<=render_mode<=7:text_clip=True
        elif op==b'ET' and text_clip:
            clips=clips+(None,);text_clip=False
        elif op==b'cm':matrix=concatenate(matrix,args)
        elif op==b're':
            try:
                x,y,w,h=map(float,args)
                path.append([point(x,y),point(x+w,y),point(x+w,y+h),point(x,y+h)] if matrix else None)
            except (ValueError,TypeError,OverflowError):
                path.append(None)
        elif op in (b'm',b'l',b'c',b'v',b'y',b'h'):path.append(None)
        elif op in (b'W',b'W*'):pending=True
        if op in (b'n',b'S',b's',b'f',b'F',b'f*',b'B',b'B*',b'b',b'b*'):
            if pending:
                rect=None
                if len(path)==1 and path[0]:
                    rect=_rect_clip(path[0])
                clips=clips+(rect,)
            pending=False;path=[]
        if matrix is None:
            if unresolved is not None:unresolved.add(i)
            result[i]=clips+(None,)
        else:result[i]=clips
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
    bounds=patch_bounds(page,stream,count,{at:patch},{index})
    if bounds is None:return False
    validate_ink([bounds[index]],clips)
    return True


def patch_bounds(page, stream, count, patches, indices):
    """Measure a set of width-preserving shows on one unclipped page.

    No clipping operation is removed from the document being written. If
    object order is ambiguous the caller can retry individual candidates.
    """
    import io
    import pypdfium2 as pdfium
    from pypdf import PdfWriter
    from pypdf.generic import ContentStream, NameObject
    writer=PdfWriter();candidate=writer.add_page(page)
    content=ContentStream(None,writer);operations=[]
    for i,(args,op) in enumerate(stream.operations):
        if op in (b'W',b'W*'):continue
        if i in patches:operations.extend(patches[i])
        else:operations.append((args,op))
    content.operations=operations
    candidate[NameObject('/Contents')]=writer._add_object(content)
    output=io.BytesIO();writer.write(output)
    with pdfium.PdfDocument(output.getvalue()) as document:
        rendered=document[0]
        try:
            objects=list(rendered.get_objects(max_depth=1))
            if len(objects)!=count or any(objects[i].type!=1 for i in indices):return None
            return {i:objects[i].get_bounds() for i in indices}
        finally:rendered.close()
