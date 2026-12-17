"""Conservative same-length corrections using an existing font resource.

No new glyph outline, font program, CMap or text matrix is created. A local
font resource may carry corrected logical widths. Unsupported cases use the
normal fragment path. TJ compensation preserves the advance of every slot.
"""
from pypdf.generic import ArrayObject, ByteStringObject, FloatObject, TextStringObject, DictionaryObject, NameObject, NumberObject
from text_advance import font_metrics

def _code_maps(font):
    step,widths,default=font_metrics(font)
    if font.get('/ToUnicode'):
        try:from pypdf._cmap import _parse_to_unicode as parse_unicode
        except ImportError:from pypdf._cmap import parse_to_unicode as parse_unicode
        cmap,_=parse_unicode(font)
        mapping={ord(k):v for k,v in cmap.items() if isinstance(k,str) and len(k)==1 and isinstance(v,str) and len(v)==1}
    elif step==1 and str(font.get('/Encoding','/StandardEncoding')) in ('/StandardEncoding','/WinAnsiEncoding'):
        mapping={c:chr(c) for c in range(32,127)}
    else:return None
    reverse={}
    for code,char in mapping.items():reverse.setdefault(char,[]).append(code)
    return step,widths,default,mapping,reverse


def _owned_show(stream, mapped, old):
    """Only our complete single-show wrapper may be exchanged with a patch."""
    scopes=mapped.get('semanticScopes',())
    at=mapped['at']
    if (at<1 or at+1>=len(stream.operations) or len(scopes)!=1 or
            scopes[0]!={'at':at-1,'end':at+1,'count':1,'text':old} or
            mapped.get('flowGroup')!=at-1 or mapped.get('flowText')!=old or
            mapped.get('actualText')!=old or stream.operations[at+1][1]!=b'EMC'):
        return False
    args,op=stream.operations[at-1]
    return (op==b'BDC' and len(args)==2 and args[0]=='/FolioParagraph'
            and isinstance(args[1],dict) and
            set(args[1])=={'/FolioText','/FolioSoftBreaks','/ActualText'})


def _painted_text(encoded, old, new):
    """Map collapsed, unchanged ASCII spaces back onto the encoded slots.

    PDFium may expose several adjacent space codes as one character. Keep
    every physical space and TJ offset, while retaining the logical text for
    copy and the next edit. Any other discrepancy needs a fresh layout.
    """
    if encoded==old:return new
    if (len(encoded)<=len(old) or '  ' in old or
            any((x==' ')!=(y==' ') for x,y in zip(old,new))):
        return None
    result=[]
    i=0
    for c in encoded:
        if c==' ' and i and old[i-1]==' ':
            result.append(c)
        elif i<len(old) and c==old[i]:
            result.append(new[i])
            i+=1
        else:
            return None
    return ''.join(result) if i==len(old) else None


def _unadjusted_widths(page, stream, at, font):
    """Recognise the font restored immediately after an aliased single show.

    A previous narrower correction may give a code a wider logical width
    throughout this invocation. It still paints the original glyph. Compare
    the actual face, encoding and font program before using its base widths.
    """
    if at<2 or at+2>=len(stream.operations):return None
    before,op=stream.operations[at-2]
    after,restore=stream.operations[at+2]
    if (op!=b'Tf' or restore!=b'Tf' or not str(before[0]).startswith('/FolioPatch')
            or before[1]!=after[1]):return None
    base=page['/Resources']['/Font'][after[0]].get_object()
    def face(d):
        return {k:v for k,v in d.items() if k not in ('/FirstChar','/LastChar','/Widths')}
    if face(base)!=face(font):return None
    return font_metrics(base)[1]


def correction(page, stream, mapped, description, flow, cache=None):
    try:
        model=flow.get('model') or {}; original=model.get('originalLayout') or {}
        if model.get('fittedInk') or model.get('frameTransform') or model.get('editedFrame'):return None
        old=original.get('text'); new=model.get('text')
        if not old or not new or old==new or len(old)!=len(new): return None
        from bidi_text import SCRIPT
        if model.get('direction')=='rtl' or SCRIPT.search(old) or SCRIPT.search(new):return None
        owned=bool(mapped.get('semanticScopes'))
        if owned and not _owned_show(stream,mapped,old):return None
        if old!=description.get('text') or len(flow.get('sources',[]))!=1:return None
        if model.get('layoutMode')=='reflow' or model.get('frames') or model.get('cell') or model.get('columns',1)!=1:return None
        if any(model.get(k)!=v for k,v in original.get('settings',{}).items()):return None
        if any(abs(model['frame'][k]-original['frame'][k])>.01 for k in ('x','y','width','height')):return None
        glyphs=original.get('glyphs',[])
        if len(glyphs)!=len(old) or any(g.get('synthetic') or g['text']!=c for g,c in zip(glyphs,old)):return None
        if len({round(g['baseline'],2) for g in glyphs})!=1:return None
        if any(ord(c)<32 or ord(c)>0xffff for c in new):return None
        # A native patch reuses every font and advance from the original show.
        # A selection can override those properties without changing the base
        # paragraph settings. In that case keep the rendered fragment instead.
        source=glyphs[0]['style']
        # ToUnicode and Widths can describe the complete alphabet even when
        # a subset contains only one outline (common in math superscripts).
        # Only reuse newly introduced codes that the embedded font can paint.
        # Otherwise retain the validated fragment with its fallback glyphs.
        introduced=set(new).difference(old)
        if introduced and source.get('fontResolution') in ('embedded','unresolved'):
            from font_match import load_font
            embedded=load_font(source.get('fontKey'))
            if not embedded or any(ord(c) not in embedded['coverage'] for c in introduced):
                return None
        for r in model.get('runs') or [model]:
            if any(r.get(k,model.get(k))!=source.get(k) for k in ('fontKey','size','color')):return None
            if any(bool(r.get(k,model.get(k)))!=bool(source.get(k)) for k in ('bold','italic','syntheticBold','syntheticItalic')):return None
            if any(r.get(k,model.get(k,default))!=source.get(k,default)
                   for k,default in (('charSpacing',0),('wordSpacing',0),('horizontalScale',100))):return None
            if any(r.get(k,model.get(k)) not in (None,source.get('fontKey')) for k in ('latinFontKey','cjkFontKey')):return None
        state={'font':None,'size':0,'word':0};stack=[]
        at=mapped['at']
        for args,op in stream.operations[:at+1]:
            if op==b'q':stack.append(state.copy())
            elif op==b'Q':state=stack.pop() if stack else state
            elif op==b'Tf':state.update(font=args[0],size=float(args[1]))
            elif op==b'Tw':state['word']=float(args[0])
            elif op==b'"':state['word']=float(args[0])
        font=page['/Resources']['/Font'][state['font']].get_object()
        # Type3 widths are in FontMatrix space, unlike ordinary 1000-unit
        # fonts. Their vector-restoration path handles edits without changing
        # the native width dictionary to an incompatible unit system.
        if font.get('/Subtype')=='/Type3':return None
        # This cache lives only for this page and writer invocation. The
        # original dictionary stays unmodified even when we alias widths.
        if cache is None:cache={}
        key=id(font)
        if key not in cache:cache[key]=_code_maps(font)
        if cache[key] is None:return None
        step,widths,default,mapping,reverse=cache[key]
        if any(len(reverse.get(c,[]))!=1 for c in new):return None
        args,op=stream.operations[at];values=args[0] if op==b'TJ' else [args[-1]]
        original_codes=[]
        for value in values:
            if isinstance(value,(str,bytes)):
                raw=value.original_bytes if isinstance(value,TextStringObject) else bytes(value)
                if len(raw)%step:return None
                original_codes.extend(int.from_bytes(raw[j:j+step],'big') for j in range(0,len(raw),step))
        encoded=''.join(mapping.get(c,'\ufffd') for c in original_codes)
        painted=_painted_text(encoded,old,new)
        if painted is None:return None
        adjusted={}
        base_widths=_unadjusted_widths(page,stream,at,font) if owned and step==1 else None
        for before,char in zip(original_codes,painted):
            after=reverse[char][0];wa=widths.get(after,default);wb=widths.get(before,default)
            if wa is None or wb is None:return None
            # Compare painted widths, but compensate using the actual resource
            # metrics below so all pre-existing TJ displacements stay intact.
            if base_widths and before in base_widths and after in base_widths:
                if base_widths[after]>base_widths[before]+.01:return None
            elif wa>wb+.01:return None
            if after!=before and wb>wa+.01:adjusted[after]=max(adjusted.get(after,wa),wb)
        result=[];cursor=0
        for value in values:
            if not isinstance(value,(str,bytes)):result.append(value);continue
            raw=value.original_bytes if isinstance(value,TextStringObject) else bytes(value)
            # Keep adjacent codes together until the cursor actually needs
            # compensation. Preserve the original TJ numbers and boundaries.
            pending=bytearray()
            for j in range(0,len(raw),step):
                before=int.from_bytes(raw[j:j+step],'big');after=reverse[painted[cursor]][0]
                wa=adjusted.get(after,widths.get(after,default));wb=widths.get(before,default)
                delta=wa-wb
                if step==1:
                    if abs(state['size'])<1e-9:return None
                    delta+=((after==32)-(before==32))*state['word']*1000/state['size']
                pending.extend(after.to_bytes(step,'big'))
                if abs(delta)>1e-9:
                    result.append(ByteStringObject(bytes(pending)))
                    pending.clear()
                    result.append(FloatObject(delta))
                cursor+=1
            if pending:result.append(ByteStringObject(bytes(pending)))
        prefix=[]
        if op==b'"':prefix=[([args[0]],b'Tw'),([args[1]],b'Tc')]
        if op in (b"'",b'"'):prefix.append(([],b'T*'))
        suffix=[]
        if adjusted:
            # Readers may infer spaces even inside ActualText when a narrow
            # replacement leaves a positive TJ gap. Give this invocation its
            # own logical widths. Compensating all other uses of those codes
            # above keeps every painted glyph and following text cursor fixed.
            local=DictionaryObject(dict(font));metrics={**widths,**adjusted}
            if step==1:
                local[NameObject('/FirstChar')]=NumberObject(0);local[NameObject('/LastChar')]=NumberObject(255)
                local[NameObject('/Widths')]=ArrayObject([FloatObject(metrics.get(c,default or 0)) for c in range(256)])
            else:
                cid=DictionaryObject(dict(font['/DescendantFonts'][0].get_object()));values=[]
                for code,width in sorted(metrics.items()):values.extend([NumberObject(code),ArrayObject([FloatObject(width)])])
                cid[NameObject('/W')]=ArrayObject(values)
                local[NameObject('/DescendantFonts')]=ArrayObject([page.pdf._add_object(cid)])
            resources=DictionaryObject(dict(page['/Resources']));table=DictionaryObject(dict(resources['/Font'].get_object()))
            number=1
            while NameObject('/FolioPatch%d'%number) in table:number+=1
            alias=NameObject('/FolioPatch%d'%number);table[alias]=page.pdf._add_object(local)
            resources[NameObject('/Font')]=table;page[NameObject('/Resources')]=resources
            prefix.append(([alias,FloatObject(state['size'])],b'Tf'))
            suffix.append(([state['font'],FloatObject(state['size'])],b'Tf'))
        # This is one complete show on one physical line, so exact ActualText
        # cannot reintroduce obsolete logical newlines into a physical show.
        from text_semantics import paragraph_operations
        return prefix+paragraph_operations([([ArrayObject(result)],b'TJ')],new,model.get('softBreaks',[]),actual_text=True)+suffix
    except (ValueError,KeyError,TypeError,IndexError,AttributeError,OverflowError):
        return None
