"""Preserve text scalars when several Unicode characters share one font glyph.

ActualText is the PDF semantic replacement for marked content. It leaves the
original outline and metrics intact, unlike guessing a cmap inverse by GID.
"""
from collections import OrderedDict


def mark_text(page,text):
    refs=page.get_contents()
    if not refs:return
    doc=page.parent;ref=refs[-1];raw=doc.xref_stream(ref)
    actual=('FEFF'+text.encode('utf-16-be').hex().upper()).encode('ascii')
    doc.update_stream(ref,b'/Span << /ActualText <'+actual+b'> >> BDC\n'+raw+b'\nEMC\n')

# An intermediate CJK fragment often has tens of thousands of mappings.
# A font name or an xref alone never identifies a CMap across documents.
# Keep only decoded values for the last two generated identity maps, with
# no document, text-show or font stream references.
_identity_maps = OrderedDict()


def _generated_encoding(font):
    from pypdf._cmap import get_encoding
    if (font.get('/Subtype')!='/Type0' or font.get('/Encoding')!='/Identity-H'
            or '/ToUnicode' not in font or not hasattr(font['/ToUnicode'],'get_data')):
        return get_encoding(font)
    data=font['/ToUnicode'].get_data()
    if not 4096 <= len(data) <= 128*1024:
        return get_encoding(font)
    if data in _identity_maps:
        _identity_maps.move_to_end(data)
        return _identity_maps[data]
    result=get_encoding(font)
    if len(result[1])<=65537:
        _identity_maps[data]=result
        if len(_identity_maps)>2:_identity_maps.popitem(last=False)
    return result


def mark_shows(blob,text,logical=None):
    """Give each generated show its own semantics, so reopening remains editable.

    The source and decoded non-whitespace scalars must match exactly. Keep the
    generated show's own whitespace: an old source newline may now lie inside
    one newly wrapped line, and placing that newline in ActualText makes some
    readers repeat the replacement text. FolioParagraph stores source breaks.
    Only shows with an actual scalar correction need a semantic replacement.
    """
    import io
    from pypdf import PdfReader,PdfWriter
    from pypdf.generic import ContentStream,NameObject,DictionaryObject,TextStringObject
    from content import decoded_texts,raw_strings,TEXT
    # Read the text shows before deciding whether anything needs to change.
    # Cloning a page also copies every indirect width array and font stream.
    # That cost is sizeable for multi-font paragraphs and unnecessary for an
    # already exact mapping.
    reader=PdfReader(io.BytesIO(blob));page=reader.pages[0]
    stream=ContentStream(page.get('/Contents'),reader);decoded=decoded_texts(page,stream,encoding_reader=_generated_encoding)
    # MuPDF Story may encode a visible ASCII hyphen as U+00AD. Restore the
    # submitted scalar through ActualText, without changing its painted glyph.
    # Unicode canonical equivalents (for example U+037E and ASCII ';')
    # sometimes share a glyph and invert to the other scalar in ToUnicode.
    # Compare canonically, then emit the user's exact scalar in ActualText.
    import unicodedata
    canonical=lambda c:'-' if c=='\u00ad' else unicodedata.normalize('NFC', c)
    compact=lambda s:''.join(canonical(c) for c in s if not c.isspace())
    if compact(''.join(decoded.values()))!=compact(text):
        # Shaped ligatures already have the repaired ToUnicode map. Do not
        # invent per-show ownership when the scalar alignment is ambiguous.
        return blob if logical is None else None
    cursor=0;actual={};sequences={}
    for at,value in decoded.items():
        replacement=[]
        for ch in value:
            if ch.isspace():
                replacement.append(ch)
                continue
            while cursor<len(text) and text[cursor].isspace():cursor+=1
            if cursor>=len(text) or canonical(text[cursor])!=canonical(ch):
                return blob if logical is None else None
            replacement.append(text[cursor] if logical is None else logical[cursor])
            cursor+=1
        corrected=''.join(replacement)
        if corrected!=value or (logical is not None and at and stream.operations[at-1][1]==b'BDC'):
            actual[at]=corrected
            if logical is not None and corrected!=value:
                sequences[at]=replacement
    if not actual:return blob
    writer=PdfWriter();page=writer.add_page(page)
    stream=ContentStream(page.get('/Contents'),writer)
    # A generated anchored fragment can already have a one-show ActualText.
    # Update that record in place rather than nesting semantic replacements.
    if logical is not None:
        for at in list(actual):
            if at<1 or at+1>=len(stream.operations):continue
            operands,op=stream.operations[at-1]
            if (op==b'BDC' and stream.operations[at+1][1]==b'EMC' and
                    len(operands)==2 and isinstance(operands[1],dict) and '/ActualText' in operands[1]):
                operands[1][NameObject('/ActualText')]=TextStringObject(actual.pop(at))
                sequences.pop(at,None)
    operations=[]
    font=None;stack=[];cmaps={}
    for at,(args,op) in enumerate(stream.operations):
        if sequences:
            if op==b'q':stack.append(font)
            elif op==b'Q':font=stack.pop() if stack else None
            elif op==b'Tf':font=args[0]
            if at in sequences:
                from source_clusters import project_show
                from pypdf._cmap import get_encoding
                if font not in cmaps:
                    cmaps[font]=get_encoding(page['/Resources']['/Font'][font])
                result=project_show(op,args,cmaps[font],decoded[at],sequences[at])
                if result is None:return None
                operations.extend(result)
                continue
        if actual.get(at):operations.append(([NameObject('/Span'),DictionaryObject({NameObject('/ActualText'):TextStringObject(actual[at])})],b'BDC'))
        operations.append(([raw_strings(v) for v in args] if op in TEXT else args,op))
        if actual.get(at):operations.append(([],b'EMC'))
    stream.operations=operations;page[NameObject('/Contents')]=writer._add_object(stream)
    out=io.BytesIO();writer.write(out);return out.getvalue()

def expand_preview(page):
    """Expose overflow for mapping/preview, then callers restore the PDF page.

    Preserve the top-left coordinate system while extending the bottom/right.
    The exported page stays its original size; the UI keeps an explicit warning.
    """
    import fitz,math
    left=top=0
    right,bottom=page.rect.width,page.rect.height
    for span in page.get_texttrace():
        box=span['bbox']
        if all(math.isfinite(v) for v in box):
            left=min(left,box[0]-2);top=min(top,box[1]-2)
            right=max(right,box[2]+2);bottom=max(bottom,box[3]+2)
    left=max(-14400,left);top=max(-14400,top)
    width=min(28800,right-left);height=min(28800,bottom-top)
    original=fitz.Rect(page.mediabox)
    page.set_mediabox(fitz.Rect(left,original.y1-top-height,left+width,original.y1-top))
    return original,{'x':left,'y':top,'width':width,'height':height}


def soft_break_offsets(text,values):
    """Read bounded UTF-16 newline offsets; invalid foreign metadata is ignored."""
    if not isinstance(text,str) or len(text)>100000 or not isinstance(values,(list,tuple)) or len(values)>len(text):return None
    positions=set();offset=0
    for ch in text:
        cp=ord(ch)
        if 0xd800<=cp<=0xdfff:return None
        if ch=='\n':positions.add(offset)
        offset+=2 if cp>0xffff else 1
    if any(isinstance(n,bool) or not isinstance(n,int) or n not in positions for n in values):return None
    return sorted(set(int(n)for n in values))


def paragraph_operations(operations,text,soft_breaks=None,actual_text=False,direction=None,hint=None):
    from pypdf.generic import NameObject,DictionaryObject,TextStringObject,ArrayObject,NumberObject
    properties=DictionaryObject({NameObject('/FolioText'):TextStringObject(text)})
    if direction in ('rtl','ltr'):
        properties[NameObject('/FolioDirection')]=NameObject('/R2L' if direction=='rtl' else '/L2R')
        if hint:
            from pypdf.generic import FloatObject
            values,align=hint[:2]
            if values and align in ('left','right','center','justify'):
                properties[NameObject('/FolioFrame')]=ArrayObject([FloatObject(v) for v in values])
                properties[NameObject('/FolioAlign')]=NameObject('/'+align)
                if len(hint)>2:
                    properties[NameObject('/FolioTransform')]=ArrayObject([FloatObject(v) for v in hint[2]])
                if len(hint)>3 and hint[3]:
                    offset,advance=hint[3]
                    properties[NameObject('/FolioWrap')]=ArrayObject([NumberObject(offset),FloatObject(advance)])
                if len(hint)>4 and hint[4]:
                    properties[NameObject('/FolioSpacing')]=ArrayObject([FloatObject(v) for v in hint[4]])
    if soft_breaks is not None:
        validated=soft_break_offsets(text,soft_breaks)
        if validated is None:raise ValueError('软换行位置无效')
        properties[NameObject('/FolioSoftBreaks')]=ArrayObject([NumberObject(n)for n in validated])
    if actual_text:properties[NameObject('/ActualText')]=TextStringObject(text)
    return [([NameObject('/FolioParagraph'),properties],b'BDC')]+operations+[([],b'EMC')]


def mark_paragraph(blob,text,soft_breaks=None,direction=None,hint=None):
    """Wrap a freshly generated paragraph without reserializing its text shows."""
    import fitz
    from pypdf.generic import ContentStream
    marker=ContentStream(None,None)
    marker.operations=paragraph_operations([],text,soft_breaks,direction=direction,hint=hint)[:1]
    prefix=marker.get_data()
    with fitz.open(stream=blob,filetype='pdf') as doc:
        page=doc[0]
        content=page.read_contents()
        ref=doc.get_new_xref()
        doc.update_object(ref,'<<>>')
        doc.update_stream(ref,prefix+b'\n'+content+b'\nEMC\n',compress=False)
        page.set_contents(ref)
        return doc.tobytes(garbage=1)
