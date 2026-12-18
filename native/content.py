"""Preserve untouched content operators; isolate generated content in form XObjects."""
import io,hashlib,base64,time
from bisect import bisect_left, bisect_right
from pypdf import PdfReader, PdfWriter
from pypdf.generic import (ContentStream,DecodedStreamObject,NameObject,ArrayObject,
    FloatObject,NumberObject,DictionaryObject,ByteStringObject,TextStringObject,IndirectObject,StreamObject)

TEXT={b'Tj',b'TJ',b"'",b'"'}
PAINT={b'S',b's',b'f',b'F',b'f*',b'B',b'B*',b'b',b'b*'}
def raw_strings(v):
    if isinstance(v,TextStringObject): return ByteStringObject(v.original_bytes)
    if isinstance(v,ArrayObject): return ArrayObject([raw_strings(x) for x in v])
    return v

def _page_resources(page):
    res=page.get('/Resources')
    res=res.get_object() if hasattr(res,'get_object') else res
    return res if isinstance(res,dict) else {}

def visible_bounds(page):
    """PDF rectangles are opposite corners. Match PDFium's visible extent."""
    def edges(box):
        x,y,u,v=map(float,box)
        return min(x,u),min(y,v),max(x,u),max(y,v)
    l,b,r,t=edges(page.mediabox);x,y,u,v=edges(page.cropbox)
    crop=max(l,x),max(b,y),min(r,u),min(t,v)
    return crop if crop[0]<crop[2] and crop[1]<crop[3] else (l,b,r,t)

def visible_owned_groups(mapped, descriptions, crop):
    """Keep a partly cropped saved paragraph a single text selection.

    A source text show may extend across the CropBox. After saving its
    replacement as individual glyphs, hiding the off-page members from the
    flow model would leave stale text behind on the next edit. Require an
    exact, complete generated scope with some visible ink. Generic off-page
    objects, wholly hidden paragraphs and incomplete roles stay protected.
    """
    if not mapped or len(mapped)!=len(descriptions):return set()
    groups={}
    for entry,desc in zip(mapped,descriptions):
        scope=entry.get('flowScope')
        if scope is not None and scope['at']==desc.get('flowGroup'):
            groups.setdefault(scope['at'],[]).append((entry,desc))
    keep=set()
    left,bottom,right,top=crop
    for group,items in groups.items():
        first=items[0][0]
        text=first.get('flowText','')
        if not text or len(items)!=first['flowScope']['count']:continue
        if any(not d.get('flowEditable') or d.get('flowText')!=text or
               e.get('flowScope')!=first['flowScope'] for e,d in items):continue
        if not any(d.get('text','').strip() and
                   min(x1,right)>max(x0,left) and min(y1,top)>max(y0,bottom)
                   for _,d in items for x0,y0,x1,y1 in [d['bounds']]):continue
        logical=''.join(d.get('text','') for _,d in items)
        if logical.split() and ''.join(logical.split())==''.join(text.split()):
            keep.add(group)
    return keep

def map_objects(page):
    from clip_contract import clip_states,source_content
    stream=source_content(page.get('/Contents'),page.pdf)
    from form_scopes import is_scope
    unresolved=set()
    clipping=clip_states(stream.operations,unresolved)
    objects=[]; start=None; shown=[];path_started=False;marks=[];graphics={};graphics_stack=[]
    reviewed_parts=[]
    res=_page_resources(page)
    fonts=res.get('/XObject',{});fonts=fonts.get_object() if hasattr(fonts,'get_object') else fonts
    for i,(args,op) in enumerate(stream.operations):
        previous_count=len(objects)
        if op==b'q':graphics_stack.append(graphics.copy())
        elif op==b'Q':graphics=graphics_stack.pop() if graphics_stack else {}
        elif op==b'gs' and args:
            gs=res.get('/ExtGState',{});gs=gs.get_object() if hasattr(gs,'get_object') else gs
            state=gs.get(args[0],{});state=state.get_object() if hasattr(state,'get_object') else state
            graphics.update(state)
        if op in (b'BDC',b'BMC'):
            # Some TeX generators emit an extra name before /Span.
            # Readers still use the final dictionary and can return the
            # whole equation's ActualText as the text of its first glyph.
            # Never typeset that alternative as if it were one visible run.
            irregular=op==b'BDC' and len(args)!=2
            properties=args[-1] if op==b'BDC' and len(args)>1 else {}
            if isinstance(properties,NameObject):
                table=res.get('/Properties',{});table=table.get_object() if hasattr(table,'get_object') else table
                properties=table.get(properties,{})
            properties=properties.get_object() if hasattr(properties,'get_object') else properties
            value=properties.get('/ActualText') if isinstance(properties,dict) else None
            if isinstance(value,ByteStringObject):
                try:value=bytes(value).decode('utf-16')
                except UnicodeError:value=None
            flow_text=properties.get('/FolioText') if not irregular and isinstance(properties,dict) and args and args[0]=='/FolioParagraph' else None
            from text_semantics import soft_break_offsets
            flow_soft=soft_break_offsets(flow_text,properties.get('/FolioSoftBreaks')) if isinstance(properties,dict) else None
            marks.append({'flowText':flow_text,'flowSoftBreaks':flow_soft,'text':value,'mcid':properties.get('/MCID') if isinstance(properties,dict) else None,'owned':bool(args and args[0]=='/FolioOwnedContent'),'insideOwned':any(m.get('owned') for m in marks),'objects':[],'at':i})
            if flow_text is not None and '/FolioSeries' in properties:
                marks[-1]['series']=properties.get('/FolioSeries')
            if flow_text is not None and properties.get('/FolioDirection') in ('/R2L','/L2R'):
                marks[-1]['flowDirection']='rtl' if properties['/FolioDirection']=='/R2L' else 'ltr'
                from bidi_text import read_hint
                marks[-1]['flowFrame']=read_hint(properties)
                if marks[-1]['flowFrame'] and '/FolioSpacing' in properties:
                    from frame_transform import spacing_hint
                    marks[-1]['flowSpacing']=spacing_hint(properties['/FolioSpacing'],flow_text)
            if isinstance(properties,dict) and ('/ActualText' in properties or '/Alt' in properties or '/E' in properties):
                marks[-1]['keepAlternative']=irregular or not isinstance(value,str) or '/Alt' in properties or '/E' in properties
            if isinstance(properties,dict) and '/Lang' in properties:
                language=properties['/Lang']
                if isinstance(language,str):
                    marks[-1]['language']=language.casefold()
            if args and is_scope(args[0]): marks[-1]['form']=True
            if args and args[0]=='/OC' and len(args)==2 and isinstance(args[1],NameObject):
                marks[-1]['layer']=args[1]
        elif op==b'EMC' and marks:
            mark=marks.pop()
            if mark.get('keepAlternative'):
                for obj in mark['objects']:obj['keepAlternative']=True
            if mark.get('form'):
                for obj in mark['objects']:obj['formScope']=mark['at']
            if mark.get('layer'):
                # Inner scopes close first. Record their exact resource names,
                # including visibility membership dictionaries (OCMD).
                for obj in mark['objects']:
                    obj.setdefault('layers',[]).append((mark['layer'],mark['at'],i))
            if isinstance(mark.get('flowText'),str):
                if 'series' in mark:reviewed_parts.append((mark['series'],mark))
                from form_compat import balanced
                scope={'at':mark['at'],'end':i,'count':len(mark['objects']),'clips':clipping.get(mark['at'],())}
                reflowable=mark['insideOwned'] and balanced(stream.operations[mark['at']+1:i]) and clipping.get(i,())==scope['clips']
                for obj in mark['objects']:
                    obj.setdefault('flowGroup',mark['at']);obj.setdefault('flowText',mark['flowText'])
                    if mark.get('flowSoftBreaks') is not None:obj.setdefault('flowSoftBreaks',mark['flowSoftBreaks'])
                    if 'flowDirection' in mark:obj.setdefault('flowDirection',mark['flowDirection'])
                    if mark.get('flowFrame'):obj.setdefault('flowFrame',mark['flowFrame'])
                    if obj is mark['objects'][0] and mark.get('flowSpacing'):
                        obj.setdefault('flowSpacing',mark['flowSpacing'])
                    if reflowable:obj.setdefault('flowScope',scope)
            if mark['mcid'] is not None:
                tag={'at':mark['at'],'end':i,'count':len(mark['objects']),'mcid':int(mark['mcid'])}
                if 'language' in mark:tag['language']=mark['language']
                for obj in mark['objects']:obj.setdefault('structureScopes',[]).append(tag)
            if isinstance(mark['text'],str):
                for obj in mark['objects']:obj.setdefault('semanticScopes',[]).append({'at':mark['at'],'end':i,'count':len(mark['objects']),'text':mark['text']})
                if len(mark['objects'])==1:mark['objects'][0]['actualText']=mark['text']
        if op in (b'm',b'l',b'c',b'v',b'y',b're'):path_started=True
        if op==b'BT':start=i;shown=[]
        if op in TEXT:
            strings=args[0] if op==b'TJ' else [args[-1]]
            if any(isinstance(x,(str,bytes)) and len(x) for x in strings):
                complex_state=(str(graphics.get('/BM','/Normal')) not in ('/Normal','/Compatible') or str(graphics.get('/SMask','/None'))!='/None' or any(float(graphics.get(k,1))!=1 for k in ('/ca','/CA')) or any(k in graphics for k in ('/TR','/TR2','/HT')))
                objects.append({'type':'text','at':i,'begin':start,'end':None,'complexGraphics':complex_state});shown.append(objects[-1])
                for mark in marks:mark['objects'].append(objects[-1])
        elif op==b'ET':
            for o in shown:o['end']=i;o['single']=len(shown)==1
            start=None;shown=[]
        elif op in PAINT:
            # Empty paint operators create no PDFium object. Counting them
            # shifts every following index (common in SVG-generated PDFs).
            if path_started:objects.append({'type':'path','at':i})
            path_started=False
        elif op==b'n':path_started=False
        elif op==b'Do':
            ob=fonts.get(args[0]);ob=ob.get_object() if ob else {}
            objects.append({'type':'form' if ob.get('/Subtype')=='/Form' else 'image','at':i})
        elif op in (b'sh',b'INLINE IMAGE'):objects.append({'type':'shading' if op==b'sh' else 'image','at':i})
        if op not in TEXT and len(objects)>previous_count:
            for mark in marks:mark['objects'].extend(objects[previous_count:])
            for obj in objects[previous_count:]:
                obj['opacity']=float(graphics.get('/ca',1));obj['blendMode']=str(graphics.get('/BM','/Normal')).lstrip('/')
    for mark in marks:
        if 'keepAlternative' in mark:
            for obj in mark['objects']:obj['keepAlternative']=True
    if reviewed_parts:
        from outline_transcription import rejoin
        rejoin(reviewed_parts)
    for obj in objects:
        obj['clipBounds']=clipping.get(obj['at'],())
        if obj['at'] in unresolved:obj['invalidTransform']=True
    return stream,objects

def decoded_texts(page,stream,*,codes=None,encoding_reader=None):
    if encoding_reader is None:
        from pypdf._cmap import get_encoding as encoding_reader
    fonts=_page_resources(page).get('/Font',{});fonts=fonts.get_object() if hasattr(fonts,'get_object') else fonts
    cache={};decoded={};font=None;stack=[];shared={}
    explicit=False
    for at,(args,op) in enumerate(stream.operations):
        if op==b'q':stack.append((font,explicit))
        elif op==b'Q':font,explicit=stack.pop() if stack else (None,False)
        elif op==b'Tf':font=args[0];explicit=True
        elif op==b'gs':explicit=False
        elif op in TEXT:
            if font not in cache:
                source=fonts[font].get_object()
                mapping=source.get('/ToUnicode')
                encoding=source.get('/Encoding')
                if (source.get('/Subtype')=='/Type0' and encoding in ('/Identity-H','/Identity-V')
                        and isinstance(mapping,IndirectObject)):
                    key=(mapping.idnum,mapping.generation,encoding)
                    if key not in shared:shared[key]=encoding_reader(source)
                    cache[font]=shared[key]
                else:
                    cache[font]=encoding_reader(source)
            encoding,cmap=cache[font];out=[]
            values=args[0] if op==b'TJ' else [args[-1]]
            collect=codes is not None and explicit
            if collect:encoded=bytearray()
            for v in values:
                if not isinstance(v,(str,bytes)):continue
                raw=v.original_bytes if isinstance(v,TextStringObject) else bytes(v)
                if collect:encoded.extend(raw)
                text=raw.decode(encoding,errors='strict') if isinstance(encoding,str) else ''.join(encoding[c] for c in raw)
                out.append(''.join(cmap.get(c,c) for c in text))
            decoded[at]=''.join(out)
            if collect and 0<len(encoded)<=1024:codes[at]=(font,bytes(encoded))
    return decoded

def omitted_microtext(entry, description, decoded):
    """Recognise a sub-point glyph suppressed by PDFium's text extractor.

    Only a one-show scope with matching encoded text, ActualText and paragraph
    data qualifies. No text or glyph coordinates are inferred from a neighbour.
    """
    if description.get('text') or entry.get('flowGroup') is None:
        return False
    actual=entry.get('actualText')
    if (not isinstance(actual,str) or len(actual)!=1 or actual.isspace() or
            decoded!=actual or actual not in entry.get('flowText','') or
            any(scope['count']!=1 for scope in entry.get('semanticScopes',()))):
        return False
    box=description.get('bounds') or []
    if len(box)!=4 or not (0 < max(box[2]-box[0],box[3]-box[1]) < .5):
        return False
    return True

def omitted_owned_glyph(entry, description, decoded):
    """PDFium also suppresses duplicate ink and discretionary hyphens.

    Require a balanced generated Form, a single visible show, the same
    character in the saved paragraph, and an independent decoded value.
    Preserve the raw signature used to revalidate this exact source object.
    """
    if description.get('text') or description.get('renderMode') not in (0,2):
        return False
    scope=entry.get('flowScope')
    actual=entry.get('actualText')
    marks=entry.get('semanticScopes',())
    box=description.get('bounds',())
    if (not scope or scope['at']!=entry.get('flowGroup') or len(marks)!=1 or marks[0]['count']!=1
            or not scope['at']<marks[0]['at']<entry['at']<marks[0]['end']<scope['end']
            or not isinstance(actual,str) or actual not in entry.get('flowText','') or len(box)!=4):
        return False
    # A generated blank may carry a legacy C1 code, either the original
    # missing standard-font slot or an NBSP with its source code suffix.
    # Require one actual space show, zero ink and exact paragraph ownership.
    if decoded in (' ','\xa0'):
        return bool(len(actual) in (1,2) and 0x80<=ord(actual[-1])<=0x9f
                    and actual[:-1] in ('','\xa0') and box[0]==box[2] and box[1]==box[3])
    if len(actual)!=1 or actual.isspace() or not (box[2]>box[0] and box[3]>box[1]):
        return False
    # Legacy Type1C fonts sometimes map visible ink to a C0 code. An
    # empty fallback glyph is not evidence of that source character.
    if 0<ord(actual)<32:
        return decoded==actual and box[2]-box[0]>.1 and box[3]-box[1]>.1
    # A discretionary hyphen can be an explicitly painted line-end hyphen.
    return ((actual.isprintable() or actual=='\xad')
            and (decoded==actual or (actual=='-' and decoded=='\xad')))

def saved_ligature(page,entry,decoded,codes):
    # A generated Identity-H subset can already expand the ligature in
    # ToUnicode. Keep shared origins only for a single nonzero CID, never
    # for two independently painted letters under one ActualText span.
    from ligatures import LIGATURES
    if (not codes or entry.get("flowGroup") is None or decoded not in LIGATURES
            or decoded!=entry.get("actualText") or not entry.get("semanticScopes")
            or any(s["count"]!=1 for s in entry["semanticScopes"])):
        return False
    font,raw=codes.get(entry.get("at"),(None,b""))
    if len(raw)!=2 or raw==b"\x00\x00":
        return False
    fonts=_page_resources(page).get("/Font",{})
    if hasattr(fonts,"get_object"):
        fonts=fonts.get_object()
    face=fonts[font].get_object()
    return face.get("/Subtype")=="/Type0" and face.get("/Encoding")=="/Identity-H"


def actual_ligature(entry,description,decoded):
    # A PDF producer may explicitly spell a single fi glyph as two letters
    # in ActualText. Retain the shared origin only when the independent
    # character map identifies this exact presentation ligature.
    from ligatures import LIGATURES
    actual=entry.get('actualText')
    return bool(actual in LIGATURES and decoded==LIGATURES[actual]
                and description.get('text')==actual
                and all(s['count']==1 for s in entry.get('semanticScopes',())))

_LIGATURE_TEXT=str.maketrans(dict(zip('ﬀﬁﬂﬃﬄﬅﬆ',('ff','fi','fl','ffi','ffl','st','st'))))
_MIRRORED_PUNCTUATION=str.maketrans('()[]{}<>«»‹›“”‘’',')(][}{><»«›‹”“’‘')

def restore_ltr_run(entry,description,decoded):
    """Verify a left-to-right text show in a right-to-left document.

    PDFium may reorder Latin words or mirror parentheses according to the
    catalog direction. Only accept a single horizontal baseline where the
    glyph positions independently reproduce every decoded character. Keep
    the original PDFium signature for conflict detection.
    """
    if not decoded or not isinstance(decoded,str) or entry.get('actualText') not in (None,decoded):
        return
    text=description.get('text') or ''
    glyphs=description.get('glyphs')
    if not glyphs or not text or decoded==text:
        return
    import unicodedata
    if any(unicodedata.bidirectional(c) in ('R','AL','AN','RLE','RLO','RLI','LRI','FSI','PDI','PDF')
           for c in decoded):
        return
    m=description.get('matrix')
    if not m or m[0]<=0 or abs(m[1])>.001 or abs(m[2])>.001:
        return
    base=glyphs[0]['baseline']
    if any(abs(g['baseline']-base)>.1 for g in glyphs):
        return
    expected=decoded.translate(_LIGATURE_TEXT)
    if not expected.strip(' ') or text==expected:
        return
    # An in-place correction marks one complete TJ with the exact logical
    # text. PDFium reports the same origin for every character of ActualText.
    # The source encoding, paragraph and replacement must all agree, and the
    # extraction must account for every character. Never use the synthetic
    # distribution of boxes as the next edit's original anchors.
    scopes=entry.get('semanticScopes',())
    if (decoded==entry.get('actualText')==entry.get('flowText') and len(scopes)==1
            and scopes[0].get('count')==1 and scopes[0].get('at')==entry.get('flowGroup')
            and entry.get('flowGroup') is not None and len(glyphs)>1
            and all(abs(g['originX']-glyphs[0]['originX'])<.001 for g in glyphs)
            and sorted(text.strip(' '))==sorted(expected.strip(' '))):
        description['text']=decoded
        description.pop('glyphs',None)
        return
    ordered=sorted(glyphs,key=lambda g:g['originX'])
    if len(ordered)>len(expected):
        first=0
        while first<len(ordered)-len(expected) and ordered[first]['text']==' ':
            first+=1
        ordered=ordered[first:]
        while len(ordered)>len(expected) and ordered[-1]['text']==' ':
            ordered.pop()
    if len(ordered)!=len(expected):
        return
    for g,ch in zip(ordered,expected):
        if g['text']!=ch and g['text']!=ch.translate(_MIRRORED_PUNCTUATION):
            return
    description['text']=expected
    description['glyphs']=[{**g,'text':ch} for g,ch in zip(ordered,expected)]

def discretionary_end(entry,description,source):
    """Verify a PDFium line-end marker against the original decoded scalar.

    Some runs contain presentation ligatures before a painted soft hyphen.
    PDFium expands those into separate characters and offsets. Compare those
    specific expansions without normalizing unrelated text or changing offsets.
    """
    if not isinstance(source,str) or not source.endswith('\xad'):
        return False
    text=description.get('text') or ''
    glyphs=description.get('glyphs')
    if (not text.endswith('-') or not glyphs or glyphs[-1]['text']!='-' or
            entry.get('actualText') not in (None,source)):
        return False
    return text[:-1]==source[:-1] or text[:-1]==source[:-1].translate(_LIGATURE_TEXT)

def align_text_objects(page,stream,mapped,descriptions,decoded=None):
    """Recover text ownership only when non-path order AND decoded text agree.
    PDFium may coalesce path paints. Those paths remain read-only; no guessed
    operator is ever deleted to make object counts agree.
    """
    import unicodedata
    left=[m for m in mapped if m['type']!='path']
    right=[d for d in descriptions if d['type']!='path']
    if len(left)!=len(right) or any(a['type']!=b['type'] for a,b in zip(left,right)):
        raise ValueError('页面对象与内容流无法可靠对应，仍可新增文字')
    if decoded is None:decoded=decoded_texts(page,stream)
    # PDFium synthesizes spaces from TJ offsets and reverses RTL extraction.
    # Only space-equivalent strings receive writable ownership. Unsupported
    # encodings/RTL objects keep their original stream and remain read-only.
    compact=lambda text: ''.join(c for c in text if c not in ' \r\n')
    verified=[]
    for a,b in zip(left,right):
        if a['type']!='text':
            verified.append({**a,'unmapped':True})
            continue
        visible=compact(b.get('text') or '')
        source=compact(decoded.get(a['at'],''))
        ok=((bool(visible) and source==visible) or omitted_microtext(a,b,decoded.get(a['at']))
            or omitted_owned_glyph(a,b,decoded.get(a['at'])) or actual_ligature(a,b,decoded.get(a['at'])))
        if not ok and len(visible)==1 and a.get('flowGroup') is not None:
            # A subset may use one glyph for a hyphen and a soft hyphen,
            # or for canonically equivalent punctuation. Only accept the
            # alias when the single-show ActualText, saved paragraph and
            # PDFium independently identify this visible character.
            ok=(a.get('actualText')==visible and visible in a.get('flowText','')
                and all(s['count']==1 for s in a.get('semanticScopes',()))
                and ((source=='\xad' and visible=='-') or
                     unicodedata.normalize('NFC',source)==unicodedata.normalize('NFC',visible)))
        verified.append(a if ok else {**a,'unmapped':True})
    if not any(not a.get('unmapped') for a in verified):raise ValueError('无法验证文字与内容流的对应关系')
    remaining=iter(verified)
    return [{'type':d['type'],'at':None,'unmapped':True} if d['type']=='path' else next(remaining) for d in descriptions]

def check_editable(page,descriptions,parsed=None,*,artwork_only=False,page_cache=None):
    try:
        stream,mapped=parsed if parsed is not None else map_objects(page)
        doc=getattr(page,'pdf',None) or getattr(getattr(page,'indirect_reference',None),'pdf',None)
        prefs=getattr(doc,'root_object',{}).get('/ViewerPreferences')
        if hasattr(prefs,'get_object'):prefs=prefs.get_object()
        rtl=isinstance(prefs,dict) and prefs.get('/Direction')=='/R2L'
        from bidi_text import SCRIPT, restore_run, verified_mark, attach_marks
        from text_advance import advances
        aligned=len(mapped)==len(descriptions) and all(a['type']==b['type'] for a,b in zip(mapped,descriptions))
        if not artwork_only:
            safe=advances(page,stream)
            if page_cache is not None:page_cache['advances']=safe
        codes = None
        if not artwork_only or not aligned:
            try:
                missing_tagged = aligned and not artwork_only and any(
                    a.get('structureScopes') and a['type']=='text' and not b.get('text')
                    for a,b in zip(mapped,descriptions))
                replacements = aligned and not artwork_only and any(
                    '\ufffd' in (o.get('text') or '') for o in descriptions)
                from ligatures import LIGATURES
                shaped = not artwork_only and any(
                    a.get('flowGroup') is not None and isinstance(a.get('actualText'),str)
                    and a['actualText'] in LIGATURES for a in mapped)
                codes = {} if missing_tagged or replacements or shaped else None
                decoded=decoded_texts(page,stream,codes=codes)
                if page_cache is not None:page_cache['decoded']=decoded
            except Exception:decoded={}
            if decoded and codes:
                if replacements:
                    from cid_text_evidence import recover
                    recover(page,mapped,descriptions,decoded,codes)
                if missing_tagged:
                    from structure_scope import recover_repeated_runs
                    recover_repeated_runs(mapped, descriptions, decoded, codes)
        if not aligned:
            mapped=align_text_objects(page,stream,mapped,descriptions,decoded)
        verified_marks = set()
        for position,(a,b) in enumerate(zip(mapped,descriptions)):
            if artwork_only and a['type']=='text':
                b['flowEditable']=b['editable']=False
                continue
            if a.get('keepAlternative'):
                b.update(editable=False,flowEditable=False,styleEditable=False,
                         reason='替代文字与可见字形不一致，保留原语义')
                continue
            if a['type']!='text' and a.get('semanticScopes'):
                b['editable']=False;b['flowEditable']=False;b['reason']='此图形对象属于替代文字语义范围，保留原对象';continue
            if a.get('unmapped'):
                b['editable']=False;b['flowEditable']=False;b['reason']='此对象无法验证内容流对应关系，保留原对象；已验证的文字可独立编辑';continue
            if a.get('invalidTransform'):
                b.update(editable=False,flowEditable=False,styleEditable=False,
                         reason='此对象的页面变换参数不完整，已保留原对象。其他区域仍可编辑。')
                continue
            # A mapped image Do can be removed or replaced independently even
            # inside a rotated clipping path. The surrounding clip is untouched.
            if a['type']=='image' and stream.operations[a['at']][1] in (b'Do',b'INLINE IMAGE'):
                b['editable']=True;b.pop('reason',None)
                b['opacity']=a.get('opacity',1);b['blendMode']=a.get('blendMode','Normal')
            b['clipBounds']=a.get('clipBounds',())
            if 'formScope' in a or 'layers' in a:
                b['formScope']=str((a.get('formScope'),tuple(k for k,_,_ in a.get('layers',()))))
            b['flowEditable']=bool((b['editable'] or b.get('simpleText')) and a['type']=='text' and None not in b['clipBounds'])
            if a['type']=='text':
                if b.get('renderMode') in (4,5,6,7):
                    b['editable']=False;b['flowEditable']=False;b['reason']='文字轮廓用于裁剪后续内容，保留原字形';continue
                if a.get('complexGraphics'):
                    b['editable']=False;b['flowEditable']=False;b['reason']='此文字含透明度、混合或传递函数，保留原绘制状态';continue
                source_text=decoded.get(a['at'])
                if rtl:
                    restore_ltr_run(a,b,source_text)
                if isinstance(source_text,str) and (SCRIPT.search(source_text) or a.get('flowDirection')=='rtl'):
                    restore_run(a,b,source_text)
                if omitted_microtext(a,b,source_text):
                    b['text']=source_text
                    b.pop('glyphs',None)
                elif omitted_owned_glyph(a,b,source_text):
                    b['text']=a['actualText']
                    b.pop('glyphs',None)
                # A painted discretionary hyphen can look like a regular dash
                # to PDFium. Only restore U+00AD when the decoded PDF run
                # agrees exactly everywhere else. Keep the raw save signature.
                if (a.get('actualText') == '\xad' and source_text == '-'
                        and 'flowGroup' in a and '\xad' in a.get('flowText','')
                        and b.get('text') == '-' and len(b.get('glyphs',[])) == 1
                        and b['glyphs'][0]['text'] == '-'):
                    b['text']=b['glyphs'][0]['text']='\xad'
                if discretionary_end(a,b,source_text):
                    b['text']=b['text'][:-1]+'\xad'
                    b['glyphs'][-1]['text']='\xad'
                # PDFium's object extraction can attach a generated separator
                # between distant calls to the preceding object. It has no
                # source glyph and can make exact layout mapping fail.
                if isinstance(source_text,str) and b.get('text','').rstrip(' ')==source_text.rstrip(' '):
                    b['text']=source_text
                if any(scope['count'] != 1 for scope in a.get('semanticScopes',[])):
                    b['editable']=False;b['flowEditable']=False;b['reason']='多个文字对象共用替代文字语义，需整体语义编辑；保留原对象';continue
                # PDFium can invent a trailing space after a narrow glyph kept
                # in a wider original slot. A one-character ActualText scope
                # proves the intended text without changing raw signatures.
                actual=a.get('actualText')
                # PDFium flattens ActualText newlines to spaces. Whitespace
                # shape does not change ownership when all scalars agree.
                semantic_text=lambda value:''.join(value.split())
                if isinstance(actual,str) and SCRIPT.search(actual) and semantic_text(b.get('text',''))!=semantic_text(actual):
                    if verified_mark(b,actual,source_text):
                        verified_marks.add(position)
                if actual is not None and semantic_text(b.get('text',''))!=semantic_text(actual):
                    b['editable']=False;b['flowEditable']=False;b['reason']='替代文字与可见字形不一致，保留原语义';continue
                if actual is not None and semantic_text(b.get('text',''))==semantic_text(actual):
                    b['text']=actual
                    # PDFium distributes ActualText boxes but can report one
                    # shared origin for every scalar. These are semantic boxes,
                    # not the original glyph anchors; use normal layout instead.
                    glyphs=b.get('glyphs',[])
                    if (len(actual)>1 and not actual_ligature(a,b,source_text)
                            and not saved_ligature(page,a,source_text,codes)
                            and any(abs(g['originX']-c['originX'])<.001 and abs(g['baseline']-c['baseline'])<.001
                                    and abs(g['x']-c['x'])>.01 for g,c in zip(glyphs,glyphs[1:]))):
                        b.pop('glyphs',None)
                    # Paragraph extraction omits zero-ink whitespace objects.
                    # Carry their explicit characters on the preceding painted
                    # object, even when the source space shared the next origin.
                    if not actual.isspace():
                        for next_position in range(position+1,len(mapped)):
                            value=mapped[next_position].get('actualText')
                            if not isinstance(value,str) or not value.isspace():break
                            b['text']+=value
                    b['textSpacingExplicit']=True
                if 'flowGroup' in a:
                    b.update(flowGroup=a['flowGroup'],flowText=a['flowText'])
                    if 'flowSoftBreaks' in a:b['flowSoftBreaks']=a['flowSoftBreaks']
                    if 'flowDirection' in a:b['flowDirection']=a['flowDirection']
                    if 'flowFrame' in a:b['flowFrame']=a['flowFrame']
                    if 'flowSpacing' in a:b['flowSpacing']=a['flowSpacing']
                b['textGroup']=a.get('begin')
                b['independentFlow']=bool(a.get('single') or safe.get(a['at']) is not None)
                b['flowEditable']=b['flowEditable'] and b['independentFlow']
            b['styleEditable']=bool(a['type']=='text' and b['editable'] and a.get('at') is not None)
            if a['type']=='text' and not (a.get('single') and a.get('end') is not None):
                b['editable']=False;b['reason']='此文字与其他片段共用文字组，暂不能安全单独替换；可新增文本框'
        from structure_scope import annotate_paragraphs
        annotate_paragraphs(page,mapped,descriptions)
        if not artwork_only:
            attach_marks(descriptions, mapped=mapped, decoded_runs=decoded, verified=verified_marks)
        return mapped
    except Exception as e:
        for b in descriptions:
            b['editable']=False;b['flowEditable']=False;b['reason']=str(e)
        return None

def clear_actual_text(page,stream,mapped):
    # Detach named/shared property dictionaries before changing this invocation.
    for scope in mapped.get('semanticScopes',[]):
        if scope['count'] != 1:raise ValueError('不能局部删除共用替代文字语义')
        at=scope['at'];args,op=stream.operations[at];props=args[1]
        if isinstance(props,NameObject):props=page['/Resources']['/Properties'][props].get_object()
        props=DictionaryObject(dict(props));props.pop('/ActualText',None)
        stream.operations[at]=([args[0],props],op)


def stream_identity(stream):
    # Only deduplicate leaf streams with scalar dictionaries. Child references,
    # resources, Decode parameters and complex dictionaries need graph identity.
    values={}
    for key,value in stream.items():
        if key in ('/Length','/Filter','/DecodeParms'):continue
        if isinstance(value,IndirectObject) or isinstance(value,(dict,list,tuple)):return None
        if not isinstance(value,(str,bytes,int,float,bool)):return None
        values[str(key)]=(type(value).__name__,repr(value))
    import json
    return hashlib.sha256(json.dumps(values,sort_keys=True).encode()+b'\0'+stream.get_data()).hexdigest()

def _intersects(a,b):
    return (min(a[2],b[2])>max(a[0],b[0])+.1 and
            min(a[3],b[3])>max(a[1],b[1])+.1)

def _width_identity(widths):
    """Hash exact numeric leaf arrays only. Never alias a source reference."""
    if not isinstance(widths,ArrayObject):
        return None
    def scalar(value):
        if type(value) is NumberObject:return int(value)
        if type(value) is FloatObject:return float(value)
        raise TypeError
    try:
        data=[[scalar(v) for v in item] if isinstance(item,ArrayObject) else scalar(item)
              for item in widths]
    except TypeError:
        return None
    return hashlib.sha256(repr(data).encode('ascii')).digest()

def crossed_paints(mapped,desc,indices,deleted,position,cache):
    """Only original ink moving across a paint can reverse its stacking.

    A new overlap from typing is shown in the editor, where it can be
    adjusted. Do not treat it as a loss of the source stacking order.
    In particular, splitting a shared BT before the selected line leaves
    all subsequent shows in their original order relative to the edit.
    """
    if 'paints' not in cache:
        order=sorted((m['at'],i) for i,m in enumerate(mapped) if m.get('at') is not None)
        cache['paints']=([at for at,_ in order],order)
    offsets,order=cache['paints']
    selected=[(mapped[i]['at'],desc[i]['bounds']) for i in indices]
    low=min(position,min(a for a,_ in selected))
    high=max(position,max(a for a,_ in selected))
    for at,j in order[bisect_left(offsets,low):bisect_right(offsets,high)]:
        if j in indices or j in deleted:continue
        other=desc[j].get('bounds')
        if other and any((old_at<at<=position or position<at<old_at)
                         and _intersects(old,other) for old_at,old in selected):
            yield other

def matrix_at(stream,position,cache):
    # All replacements refer to the immutable source operations. q, Q and cm
    # alone change the CTM. Keep only its transition points for dense pages.
    if 'ctm' not in cache:
        from clip_contract import concatenate
        ctm=(1,0,0,1,0,0);stack=[];at=[-1];values=[ctm]
        for i,(ar,op) in enumerate(stream.operations):
            if op==b'q':
                stack.append(ctm)
                continue
            if op==b'Q':ctm=stack.pop() if stack else (1,0,0,1,0,0)
            elif op==b'cm':ctm=concatenate(ctm,ar)
            else:continue
            at.append(i);values.append(ctm)
        cache['ctm']=at,values
    at,values=cache['ctm']
    current=values[bisect_right(at,position)-1]
    if current is None:raise ValueError('此对象的页面变换参数不完整，已保留原对象。其他区域仍可编辑。')
    return current

def _inverse_at(stream,position,cache):
    a,b,c,d,e,f=matrix_at(stream,position,cache);det=a*d-b*c
    if abs(det)<1e-12:raise ValueError('页面变换不可逆')
    return [d/det,-b/det,-c/det,a/det,(c*f-d*e)/det,(b*e-a*f)/det]

def _opaque_stream(refs):
    # ISO 32000-2 7.4. A reader can stop at an unknown content filter instead
    # of skipping it. Place independent additions before that stream; do not
    # feed opaque data through the content parser or drop the original bytes.
    ordinary={'/ASCIIHexDecode','/ASCII85Decode','/LZWDecode','/FlateDecode',
              '/RunLengthDecode','/CCITTFaxDecode','/JBIG2Decode','/DCTDecode',
              '/JPXDecode','/Crypt','/AHx','/A85','/LZW','/Fl','/RL','/CCF','/DCT'}
    for ref in refs:
        stream=ref.get_object()
        if not isinstance(stream,StreamObject):continue
        filters=stream.get('/Filter')
        if filters is None:continue
        filters=filters.get_object()
        if any(str(f.get_object()) not in ordinary for f in (filters if isinstance(filters,ArrayObject) else [filters])):
            return True
    return False


def _ocr_slot(page, owned):
    """Recognize a standalone Folio paint trailer without parsing source ink.

    On repeated OCR the paint can stay in place. Swapping the page-local
    Form preserves the source streams, their exact coordinates and colors,
    and avoids adding a new graphics-state wrapper for every correction.
    """
    import re
    if len(owned)!=1:return
    name=next(iter(owned))
    if not re.fullmatch(r'/FolioEdit[0-9]+',str(name)):return
    contents=page.get('/Contents')
    contents=contents.get_object() if hasattr(contents,'get_object') else contents
    if not isinstance(contents,ArrayObject):return
    # Only inspect wrappers created by compose(), never scan image bytes or
    # treat a Do inside a literal string as a Form invocation.
    target=str(name).encode('ascii')
    for ref in reversed(contents):
        stream=ref.get_object()
        if not isinstance(stream,StreamObject) or stream.get('/Filter'):
            continue
        data=stream.get_data()
        if not data or len(data)>65536 or not re.fullmatch(rb'(?:Q\n)?(?:q\n/FolioEdit[0-9]+ Do\nQ\n)+',data):continue
        if data.count(b'\n'+target+b' Do\n')==1:return name


def compose(data,edits,blocks,inspect,fragment,progress=None,*,preview=False,tagged_preview_page=None,targeted=False,column_ids=None,patch_streams=None):
    from pdf_writer import clone_document
    reader=PdfReader(io.BytesIO(data))
    writer, source_page = None, None
    update_page=None
    if targeted and not preview and tagged_preview_page is None:
        from targeted_save import candidate
        update_page=candidate(reader,edits)
    selected=tagged_preview_page or update_page
    if selected is not None:
        from preview_page import paragraph_preview_writer
        writer, source_page = paragraph_preview_writer(reader, selected, edits)
    if writer is None:
        writer = clone_document(reader)
    bypage={};stream_cache={};width_cache={}
    for e in edits:bypage.setdefault(e['page'],{'edits':[],'blocks':[]})['edits'].append(e)
    # blocks can be an iterator read from a JSON-lines file. At most one page's result is held per fragment.
    ocr_fonts=None
    def import_content(blob):
        from generated_cmaps import repair
        blob=repair(blob)
        source=PdfReader(io.BytesIO(blob));p=source.pages[0]
        # Reuse identical font/CMap streams without retaining one complete source reader per page.
        visited=set()
        def intern(value, *, width_array=False):
            if isinstance(value,IndirectObject):
                if value.idnum in visited:return
                visited.add(value.idnum);obj=value.get_object()
                if width_array and (key:=_width_identity(obj)) is not None:
                    if key in width_cache:
                        writer._id_translated.setdefault(id(source),{'PreventGC':source})[value.idnum]=width_cache[key]
                    else:
                        width_cache[key]=value.clone(writer).idnum
                    return
                if isinstance(obj,StreamObject):
                    digest=stream_identity(obj)
                    if digest is not None and digest in stream_cache:
                        writer._id_translated.setdefault(id(source),{'PreventGC':source})[value.idnum]=stream_cache[digest]
                    elif digest is not None:stream_cache[digest]=value.clone(writer).idnum
                    return
                value=obj
            if isinstance(value,DictionaryObject):
                cid=value.get('/Subtype') in ('/CIDFontType0','/CIDFontType2')
                for key,v in value.items():intern(v,width_array=cid and key=='/W')
            elif isinstance(value,(ArrayObject,list)):
                for v in value:intern(v)
        intern(p['/Resources'])
        resources_clone=p['/Resources'].clone(writer)
        writer._id_translated.pop(id(source),None)
        return p.get_contents().get_data(),resources_clone,float(p.mediabox.top)

    def form(page,blob,align_top=False,ocr_layer=False,slot=None):
        nonlocal ocr_fonts
        if ocr_layer:
            from ocr_text import SearchableText
            if ocr_fonts is None:ocr_fonts=SearchableText(writer)
            content,resources_clone=ocr_fonts.page(blob)
        else:
            content,resources_clone,source_top=import_content(blob)
        # A Form inherits the caller's text state, even across ET/BT. Our
        # layout already contains all spacing, rise and scale in page space.
        # Establish the same initial values as on the standalone preview page
        # inside the Form, leaving the caller's subsequent text untouched.
        reset=b'BT 0 Tc 0 Tw 100 Tz 0 TL 0 Tr 0 Ts ET\n' if align_top else b''
        x=DecodedStreamObject();x.set_data(reset+content)
        if ocr_layer:x=x.flate_encode()
        x.update({NameObject('/Type'):NameObject('/XObject'),NameObject('/Subtype'):NameObject('/Form'),
          NameObject('/BBox'):ArrayObject([FloatObject(x) for x in page.mediabox]),
          NameObject('/Resources'):resources_clone})
        if align_top:
            # Preserve intentional outside-page text in the form; the page itself remains the visible crop.
            x[NameObject('/BBox')]=ArrayObject([FloatObject(v) for v in [-14400,-14400,28800,28800]])
            left,_,_,top=visible_bounds(page)
            x[NameObject('/Matrix')]=ArrayObject([FloatObject(v) for v in [1,0,0,1,left,top-source_top]])
        x[NameObject("/FolioLayerVersion")]=NumberObject(2)
        x[NameObject("/FolioLayerKind")]=NameObject("/OCR" if ocr_layer else "/Content")
        if ocr_layer:x[NameObject("/FolioOCRVersion")]=NumberObject(1)
        ref=writer._add_object(x)
        # Scanners sometimes omit even an empty resource dictionary on blank
        # pages. Materialize it locally without changing inherited resources.
        current=page.get('/Resources')
        current=current.get_object() if hasattr(current,'get_object') else current
        resources=DictionaryObject(dict(current or {}));page[NameObject('/Resources')]=resources
        old=resources.get('/XObject',{});old=old.get_object() if hasattr(old,'get_object') else old
        xs=DictionaryObject(dict(old));resources[NameObject('/XObject')]=xs
        if slot is not None:
            xs[slot]=ref
            return []
        j=1
        while NameObject(f'/FolioEdit{j}') in xs:j+=1
        name=NameObject(f'/FolioEdit{j}');xs[name]=ref
        return [([],b'q'),([name],b'Do'),([],b'Q')]
    def process(number,bs):
        page_number = 1 if source_page is not None else number
        if (not isinstance(number, int) or not 1 <= page_number <= len(writer.pages) or
                (source_page is not None and number != selected)):
            raise ValueError('页码无效')
        page = writer.pages[page_number-1]
        # The full original page supplies structure ownership and semantic resources.
        # This writer's single display page contains only the editable painting graph.
        semantic_page = source_page if source_page is not None else page
        es=bypage.pop(number,{'edits':[]})['edits']
        if not es and not bs:return
        width,height=abs(float(page.mediabox.width)),abs(float(page.mediabox.height))
        crop_left,crop_bottom,crop_right,crop_top=visible_bounds(page)
        flows=sorted([e for e in es if e.get('type')=='flow' and not e.get('delete')],key=lambda e:float((e.get('model') or {}).get('layerOrder',0)))
        replace=[e for e in es if e.get('index') is not None]
        deleted_indices={e['index'] for e in replace if e.get('delete')}
        appended=[e for e in es if e.get('index') is None and not e.get('delete') and e.get('type') not in ('flow','vector-graphic','inserted-image','studio-graphic')]
        flow_indices=set(); flow_blobs=[]; original_patches={}; inline_flows={}; relocated_marks=set()
        tag_boundaries={}
        parsed=None;description=None;page_cache={}
        def source_stream():
            nonlocal parsed
            if parsed is None:parsed=map_objects(page)
            return parsed
        def source_description():
            nonlocal description
            if description is None:
                des=inspect(number);description=(des,check_editable(semantic_page,des,source_stream(),page_cache=page_cache))
            return description
        if flows:
            # A new text box paints a separate Form. It has no original glyphs,
            # MCIDs or ruby anchors to remap. Mixed batches still validate every
            # source, and table growth and object edits request their own map.
            desc,mapped=source_description() if any(f.get('sources') for f in flows) else ([],[])
            fonts_checked=False
            candidates={};reserved=set();font_maps={};clipped=set();columns={}
            for flow in flows:
                sources=flow.get('sources',[]);indices={e.get('index') for e in sources}
                if len(indices)!=len(sources) or indices & reserved:raise ValueError('文本流包含重复原对象')
                reserved.update(indices)
                if any(e.get('index') in indices for e in replace):raise ValueError('文本流与已有对象修改重叠，请先撤销重叠修改')
                for source in sources:
                    idx=source.get('index')
                    if mapped is None or not isinstance(idx,int) or not 0<=idx<len(desc):raise ValueError('段落对象映射不可靠')
                    d=desc[idx];m=mapped[idx]
                    if any(d[k] not in indices for k in ('rtlBase','rtlMark') if k in d):
                        raise ValueError('请同时选择字母及其附加符号，草稿已保留')
                    if d.get('tagEditProtection'):raise ValueError(d['tagEditProtection'])
                    if not d.get('flowEditable') or d['signature']!=source.get('signature'):raise ValueError('段落包含不可安全替换或已变化的对象')
                if len({desc[i].get('formScope') for i in indices})>1:
                    raise ValueError('所选文字分属不同的复合对象，请分段编辑')
                from ruby_anchors import validate as validate_ruby
                # Hiding the old paragraph is a display-only editor operation.
                # This trusted flag is never read from the public edit payload.
                if not (preview and (flow.get('model') or {}).get('text')==''):
                    replace.extend(validate_ruby(page,desc,indices,flow,page_cache=page_cache,edits=es))
                if (sources and (flow.get('model') or {}).get('verticalSource')
                        and not flow['model'].get('frameTransform')):
                    from vertical_text import patch_column
                    order=sorted(indices)
                    changes=patch_column(page,source_stream()[0],[mapped[i] for i in order],
                                         [desc[i] for i in order],flow['model'])
                    if changes:
                        columns[id(flow)]=changes
                        continue
                if len(sources)==1:
                    from original_patch import correction
                    original_stream,_=source_stream()
                    idx=sources[0]['index']
                    patch=correction(page,original_stream,mapped[idx],desc[idx],flow,font_maps)
                    if patch is not None:
                        candidates[idx]=patch
                        if desc[idx].get('clipBounds'):clipped.add(idx)
            # All original-font corrections preserve the advance of every
            # slot. Validate their final combined ink, including all inherited
            # clip rectangles, before replacing any original text operation.
            bounds=None
            if len(clipped)>1:
                from clip_contract import patch_bounds
                by_show={mapped[i]['at']:patch for i,patch in candidates.items()}
                if len(by_show)==len(candidates):
                    bounds=patch_bounds(page,original_stream,len(desc),by_show,clipped)
            for flow in flows:
                sources=flow.get('sources',[]);indices={e['index'] for e in sources}
                if id(flow) in columns:
                    original_patches.update(columns[id(flow)])
                    if column_ids is not None and isinstance(flow.get('id'),str):
                        column_ids.add(flow['id'])
                    flow_indices.update(indices)
                    continue
                idx=sources[0]['index'] if len(sources)==1 else None
                patch=candidates.get(idx)
                if idx in clipped:
                    from clip_contract import validate_patch,validate_ink
                    from clip_contract import inherited_ink_clips
                    clips=inherited_ink_clips(desc[idx]['clipBounds'],[desc[idx]['bounds']])
                    try:
                        if bounds is not None:validate_ink([bounds[idx]],clips)
                        elif not validate_patch(page,original_stream,idx,len(desc),mapped[idx]['at'],patch,clips):patch=None
                    except ValueError as error:
                        if '裁剪边界' not in str(error) or not flow.get('fragment'):raise
                        # A wider source-font slot can clip even when the
                        # already laid out fragment fits. Try its measured ink.
                        patch=None
                if patch is not None:
                    entry=mapped[idx]
                    original_patches[entry['at']]=patch
                    # correction() only accepts a semantic scope if it is a
                    # verified single Folio show bracketed by BDC and EMC.
                    # Its replacement supplies one fresh logical-text wrapper.
                    for scope in entry.get('semanticScopes',()):
                        original_patches[scope['at']]=[]
                        original_patches[scope['end']]=[]
                    flow_indices.update(indices)
                    continue
                model=flow.get('model') or {}
                if model.get('text') and sources and not fonts_checked:
                    from font_match import inspect_fonts
                    inspect_fonts(data,number,desc,mapped,source_stream()[0],source_page=reader.pages[number-1]);fonts_checked=True
                if model.get('text') and any(desc[source['index']].get('fontResolution')=='metric-substitute' for source in sources):
                    styles=model.get('runs') or [model]
                    if any(style.get('fontResolution',model.get('fontResolution'))=='metric-substitute' for style in styles):
                        raise ValueError('原字体未嵌入，本次修改需要重绘；请在字体栏明确选择并确认替代字体后再应用。草稿已保留')
                if sources and model.get('reviewedShapes') and model.get('text'):
                    from outline_transcription import patch as transcribe
                    changes=transcribe(writer,page,source_stream()[0],mapped,desc,flow,page_cache)
                    if changes:
                        original_patches.update(changes)
                        flow_indices.update(indices)
                        continue
                for source in sources:replace.append({**source,'delete':True,'_flowDelete':True})
                flow_indices.update(indices)
                if (flow.get('model') or {}).get('text') == '':continue
                blob=base64.b64decode(flow.get('fragment',''),validate=True)
                if len(blob)>32*1024*1024:raise ValueError('排版片段过大')
                layout=PdfReader(io.BytesIO(blob))
                if len(layout.pages)!=1:raise ValueError('排版片段须为单页')
                lp=layout.pages[0]
                if abs(float(lp.mediabox.width)-(crop_right-crop_left))>2.5 or abs(float(lp.mediabox.height)-(crop_top-crop_bottom))>2.5:raise ValueError('排版页面尺寸与原件不一致')
                from text_semantics import mark_paragraph
                from bidi_text import SCRIPT, frame_hint
                logical=model.get('text','')
                direction=model.get('direction')
                bidi=direction=='rtl' or SCRIPT.search(logical)
                placed=bool(model.get('frameTransform') or model.get('editedFrame'))
                hint=None
                if bidi or placed:
                    hint=(frame_hint(blob,model),model.get('align'))
                    if placed:
                        from frame_transform import parameters, valid_wrap, spacing_hint
                        fast=model.get('fastLayout') or {}
                        wrap=fast.get('wrap') if isinstance(fast,dict) and fast.get('text')==logical else None
                        hint+= (parameters(model),wrap if valid_wrap(wrap) else None)
                        if isinstance(fast,dict) and fast.get('text')==logical:
                            hint+=(spacing_hint(fast.get('spacing'),logical),)
                blob=mark_paragraph(blob,logical,model.get('softBreaks',[]),
                                    (direction or 'ltr') if bidi or placed else None,hint)
                structured=[scope for source in sources for scope in mapped[source['index']].get('structureScopes',[])]
                in_container=bool(sources) and 'formScope' in desc[sources[0]['index']]
                preserve_site=in_container or (bool(sources) and not (flow.get('model') or {}).get('behindPage') and (flow.get('model') or {}).get('layerOrder') is None)
                relocated_scope=None
                structured_position=None
                split_site=None
                if structured:
                    from structure_scope import validate_scopes
                    original_stream,raw_objects=source_stream()
                    scopes,scope=validate_scopes(semantic_page,original_stream,raw_objects,mapped,sources,model,desc,page_cache=page_cache)
                    ends=[mapped[source['index']].get('end') for source in sources]
                    if any(end is None for end in ends):raise ValueError('标签文字范围不完整')
                    if scope.get('lineSite'):
                        boundaries, split_site = scope['lineSite']
                        tag_boundaries.update(boundaries)
                        structured_position = split_site[0]
                    elif 'inPlaceSite' in scope:
                        structured_position=scope['inPlaceSite']
                    elif len(scopes)>1:
                        # All selected runs are complete and consecutive inside
                        # the same P/heading. Keep their tag-tree identities:
                        # relocate its paragraph-owned MCID around the replacement, and
                        # leave the other now-empty scopes and ParentTree intact.
                        structured_position=max(scopes[-1]['end'],*ends)
                        relocated_scope=original_stream.operations[scope['at']]
                        relocated_marks.update((scope['at'],scope['end']))
                    elif any(not scope['at']<end<scope['end'] for end in ends):
                        # Entire MCID is selected, but its wrappers sit inside
                        # BT. Move that single complete marked-content scope to
                        # the replacement call after ET; page ownership/MCID and
                        # ParentTree stay unchanged and no Form nests a BT.
                        original_stream,_=source_stream()
                        relocated_scope=original_stream.operations[scope['at']]
                        relocated_marks.update((scope['at'],scope['end']))
                if structured or preserve_site:
                    ends=[mapped[source['index']].get('end') for source in sources]
                    if any(end is None for end in ends):raise ValueError('原文绘制范围不完整，草稿已保留')
                    position=max(ends);original_stream,_=source_stream()
                    if structured_position is not None:position=structured_position
                    # Story's own rectangular layout clip belongs to the old
                    # paragraph frame. Once the entire verified generated
                    # paragraph is replaced, place the new Form after its
                    # balanced graphics scope. Retain every inherited source
                    # clip at that boundary, including external Form BBoxes.
                    owned_scopes=[mapped[source['index']].get('flowScope') for source in sources]
                    owned_scope=owned_scopes[0] if owned_scopes else None
                    if owned_scope is None or owned_scope['count']!=len(sources) or any(s!=owned_scope for s in owned_scopes):owned_scope=None
                    if owned_scope and not structured:position=owned_scope['end']
                    else:owned_scope=None
                    if not structured and not owned_scope:
                        from text_advance import shared_line_site
                        split_site=shared_line_site(original_stream,[mapped[s['index']] for s in sources],page_cache)
                        if split_site:position=split_site[0]
                    clips=owned_scope['clips'] if owned_scope else [clip for source in sources for clip in desc[source['index']].get('clipBounds',[])]
                    crossed=list(crossed_paints(mapped,desc,indices,deleted_indices,position,page_cache))
                    if crossed and not (structured or owned_scope or split_site):
                        # TeX may keep sub/superscripts and the entire body in
                        # one BT. Prefer the source line if it crosses no ink.
                        # A genuinely interleaved overlap still needs review.
                        from text_advance import earlier_paint_site
                        first_site=earlier_paint_site(original_stream,[mapped[i] for i in indices],page_cache)
                        if first_site and not any(crossed_paints(
                                mapped,desc,indices,deleted_indices,first_site[0],page_cache)):
                            split_site=first_site
                            position=split_site[0]
                            crossed=[]
                    if clips or crossed:
                        # Use PDFium ink, not a padded layout frame. Only
                        # measure a second time if the result affects a decision.
                        import pypdfium2 as pdfium
                        with pdfium.PdfDocument(blob) as fragment_doc:
                            fragment_page=fragment_doc[0]
                            try:
                                ink_boxes=[[crop_left+x0,crop_bottom+y0,crop_left+x1,crop_bottom+y1]
                                    for obj in fragment_page.get_objects(max_depth=1)
                                    for x0,y0,x1,y1 in [obj.get_bounds()] if x1>x0 and y1>y0]
                            finally:fragment_page.close()
                        from clip_contract import validate_ink,inherited_ink_clips
                        validate_ink(ink_boxes,inherited_ink_clips(clips,[desc[i]['bounds'] for i in indices]))
                        if (model.get('acceptPaintOrder') is not True and
                                any(_intersects(box,other) for other in crossed for box in ink_boxes)):
                            raise ValueError('原文与其他绘制对象交错重叠，请确认图层顺序，草稿已保留')
                    inv=_inverse_at(original_stream,position,page_cache)
                    calls=[([],b'q'),([FloatObject(v) for v in inv],b'cm')]+form(page,blob,True)+[([],b'Q')]
                    if split_site:
                        _, replay, form_state = split_site
                        # calls starts with q and ends with Q. Apply the old
                        # Form state inside that save, then restore the line.
                        if form_state:calls[1:1]=[([],b'BT')]+form_state+[([],b'ET')]
                        calls=[([],b'ET')]+calls+[([],b'BT')]+replay
                    if relocated_scope:calls=[relocated_scope]+calls+[([],b'EMC')]
                    if sources:
                        for layer,start,end in mapped[sources[-1]['index']].get('layers',()):
                            if not start<=position<end:
                                calls=[([NameObject('/OC'),layer],b'BDC')]+calls+[([],b'EMC')]
                    inline_flows.setdefault(position,[]).extend(calls)
                else:flow_blobs.append((blob,True,bool((flow.get('model') or {}).get('behindPage')),False))
        from table_resize import changes,transform
        growths=changes(es)
        if growths and not replace:
            desc,mapped=source_description()
            if mapped is None:raise ValueError('此表格的内容映射暂不支持自动行高')
            stream,_=source_stream();wraps=transform(stream,mapped,desc,height,growths) or ({},{})
            ops=[]
            for i,(args,op) in enumerate(stream.operations):ops.extend(wraps[0].get(i,[]));ops.append((args,op));ops.extend(wraps[1].get(i,[]))
            stream.operations=ops;page[NameObject('/Contents')]=writer._add_object(stream)
        if replace:
            desc,mapped=source_description()
            if mapped is None:raise ValueError(desc[0]['reason'] if desc else '内容流不支持安全编辑')
            stream,_=source_stream();omit=set(relocated_marks);after=dict(inline_flows);used=set()
            table_before,table_after=transform(stream,mapped,desc,height,growths) or ({},{})
            from text_advance import advances
            safe=page_cache.get('advances')
            if safe is None:safe=advances(page,stream)
            style_before={};style_after={}
            replacements={**original_patches, **tag_boundaries}
            omit.update(tag_boundaries)
            omit.update(original_patches)
            for e in replace:
                idx=e['index']
                if idx in used or not isinstance(idx,int) or not 0<=idx<len(desc):raise ValueError('对象编号无效或重复')
                used.add(idx);d=desc[idx];m=mapped[idx]
                if d['signature']!=e.get('signature'):raise ValueError('对象已变化，请重新选择')
                if not d['editable'] and not ('objectStyle' in e and d.get('styleEditable')) and not (e.get('_flowDelete') and idx in flow_indices and d.get('flowEditable')):raise ValueError(d.get('reason','此对象不能安全修改'))
                if e.get('type')=='studio-graphic' and not e.get('delete'):
                    from creative_graphics import replace_operations
                    after[m['at']]=replace_operations(writer,page,e,stream,m['at'])
                    if m['type']=='image':omit.add(m['at'])
                    elif m['type']=='path':stream.operations[m['at']]=([],b'n')
                    else:raise ValueError('Studio replacement expects an image or path')
                    continue
                if m['type']=='image':
                    if e.get('delete'):omit.add(m['at']);continue
                    if stream.operations[m['at']][1]==b'INLINE IMAGE' and not e.get('imageData'):
                        from image_adjustments import read_image
                        picture=read_image(page,stream.operations[m['at']]);buf=io.BytesIO();picture.save(buf,format='PNG')
                        e={**e,'imageData':base64.b64encode(buf.getvalue()).decode(),'imageFit':'stretch'}
                    ctm=list(matrix_at(stream,m['at'],page_cache))
                    from image_edit import operations as image_operations
                    after[m['at']]=image_operations(writer,page,stream.operations[m['at']],e.get('matrix',d['matrix']),ctm,e.get('crop'),e.get('imageData'),e.get('imageFit','contain'),e.get('adjustments'),e.get('_previewImage'),e.get('_previewLimit'),e.get('perspective'),e.get('opacity',d.get('opacity',1)),e.get('blendMode',d.get('blendMode','Normal')),context=(stream.operations,m['at']))
                    omit.add(m['at']);continue
                if m['type']=='text' and 'objectStyle' in e and not e.get('delete'):
                    from object_style import wrappers
                    style_before[m['at']],style_after[m['at']]=wrappers(stream,m['at'],d,e)
                    continue
                if m['type']=='text':
                    clear_actual_text(page,stream,m)
                    omit.add(m['at']);position=m['end']
                    # Keep advances and quote side effects, without retaining the source strings.
                    if safe.get(m['at']) is not None:replacements[m['at']]=safe[m['at']]
                    elif not m.get('single'):raise ValueError('此文字不能安全独立替换')
                else:position=m['at'];stream.operations[position]=([],b'n')
                if not e.get('delete'):
                    # Undo the active outer transform before placing native-coordinate content.
                    # The fragment matrix already uses native page coordinates.
                    inv=_inverse_at(stream,position,page_cache)
                    patch={**d,**e,'index':None}
                    blob=fragment(width,height,[patch])
                    if m['type']=='text':
                        from clip_contract import validate_fragment
                        validate_fragment(blob,d.get('clipBounds',()))
                    calls=form(page,blob)
                    after.setdefault(position,[]).extend([([],b'q'),([FloatObject(v) for v in inv],b'cm')]+calls+[([],b'Q')])
            operations=[]
            for i,(args,op) in enumerate(stream.operations):
                operations.extend(table_before.get(i,[]))
                operations.extend(style_before.get(i,[]))
                if i not in omit:operations.append(([raw_strings(v) for v in args] if op in TEXT else args,op))
                operations.extend(replacements.get(i,[]))
                operations.extend(style_after.get(i,[]))
                operations.extend(after.get(i,[]))
                operations.extend(table_after.get(i,[]))
            stream.operations=operations;page[NameObject('/Contents')]=writer._add_object(stream)
        if original_patches and not replace:
            stream,_=map_objects(page);operations=[]
            for i,(args,op) in enumerate(stream.operations):
                if i in original_patches:operations.extend(original_patches[i])
                else:operations.append(([raw_strings(v) for v in args] if op in TEXT else args,op))
            stream.operations=operations;page[NameObject('/Contents')]=writer._add_object(stream)
            # Only the fully validated in-place text correction can be
            # replayed without a resource import. A new font alias requires
            # Tf and is deliberately left to the normal document writer.
            if (patch_streams is not None and preview and not bs and not flow_blobs
                    and len(flows)==len(edits)==1 and not columns
                    and all(op in (b'BDC',b'TJ',b'EMC',b'Tw',b'Tc',b'T*')
                            for patch in original_patches.values() for _,op in patch)):
                patch_streams.append(stream.get_data())
        if bs:
            # Replace only our own identified layer. Unknown third-party hidden
            # text and original vector content remain untouched.
            resources=page.get('/Resources',{})
            resources=resources.get_object() if hasattr(resources,'get_object') else resources
            xs=resources.get('/XObject',{});xs=xs.get_object() if hasattr(xs,'get_object') else xs
            owned={name for name,ref in xs.items() if ref.get_object().get('/FolioOCRVersion')==1}
            slot=_ocr_slot(page,owned)
            if slot is not None:
                form(page,bs,ocr_layer=True,slot=slot)
                bs=[]
            elif owned:
                from clip_contract import source_content
                stream=source_content(page.get('/Contents'),writer)
                stream.operations=[(a,o) for a,o in stream.operations if not(o==b'Do' and a and a[0] in owned)]
                page[NameObject('/Contents')]=writer._add_object(stream)
                resources=DictionaryObject(dict(resources));xs=DictionaryObject(dict(xs));resources[NameObject('/XObject')]=xs;page[NameObject('/Resources')]=resources
                for name in owned:del xs[name]
        if appended or bs or flow_blobs:
            blobs=([(fragment(width,height,appended),False,False,False)] if appended else [])+([(bs,False,False,True)] if bs else [])+flow_blobs
            # Enclose original content so its leftover text/graphics state cannot leak into additions.
            before=ContentStream(None,writer);before.operations=[]
            end=ContentStream(None,writer);end.operations=[([],b'Q')]
            for blob,align_top,behind,is_ocr in blobs:
                if behind:before.operations+=form(page,blob,align_top,is_ocr)
                else:end.operations+=form(page,blob,align_top,is_ocr)
            oldref=page.raw_get('/Contents') if '/Contents' in page else None
            old=oldref.get_object() if oldref is not None else None
            refs=list(old) if isinstance(old,ArrayObject) else ([oldref] if oldref is not None else [])
            if _opaque_stream(refs):
                before.operations+=end.operations[1:]
                page[NameObject('/Contents')]=ArrayObject([writer._add_object(before),*refs])
            else:
                before.operations.append(([],b'q'))
                page[NameObject('/Contents')]=ArrayObject([writer._add_object(before),*refs,writer._add_object(end)])
        images=[e for e in es if e.get('type')=='inserted-image' and not e.get('delete')]
        if images:
            from image_edit import operations as image_operations
            start=ContentStream(None,writer);start.operations=[([],b'q')]
            end=ContentStream(None,writer);end.operations=[([],b'Q')]
            for e in images:
                end.operations.extend(image_operations(writer,page,([],b'n'),e['matrix'],[1,0,0,1,0,0],e.get('crop'),e['imageData'],e.get('imageFit','contain'),e.get('adjustments'),perspective=e.get('perspective'),opacity=e.get('opacity',1),blend_mode=e.get('blendMode','Normal')))
            old=page.raw_get('/Contents') if '/Contents' in page else None
            refs=list(old.get_object()) if old and isinstance(old.get_object(),ArrayObject) else ([old] if old else [])
            page[NameObject('/Contents')]=ArrayObject([writer._add_object(start),*refs,writer._add_object(end)])
        vectors=[e for e in es if e.get('type')=='vector-graphic']
        if vectors:
            from vector_graphics import place
            place(writer,page,vectors)
        studio=[e for e in es if e.get('type')=='studio-graphic' and e.get('index') is None]
        if studio:
            from creative_graphics import place as place_studio
            place_studio(writer,page,studio)
        from form_scopes import restore
        restore(page)
        if progress:progress(number)
    current=None;group=[]
    for b in blocks:
        p=b['page']
        if current is not None and p!=current:process(current,group);group=[]
        current=p;group.append({**b,'page':1})
    if current is not None:process(current,group)
    for number in sorted(list(bypage)):process(number,[])
    if ocr_fonts is not None:ocr_fonts.finish()
    from pdf_features import ensure_version
    ensure_version(writer)
    from pdf_writer import remove_orphans
    remove_orphans(writer)
    output=io.BytesIO();writer.write(output)
    if update_page is not None and source_page is not None:
        from targeted_save import join
        combined=join(data,output.getvalue(),source_page,update_page,len(reader.pages))
        if combined is not None:return combined
        return compose(data,edits,[],inspect,fragment,progress)
    if tagged_preview_page is not None:
        from preview_page import render_page
        return render_page(output.getvalue(), 1 if source_page is not None else tagged_preview_page)
    return output.getvalue()
