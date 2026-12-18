"""Capture PDFium character origins; preserve horizontal glyphs on local edits."""
import ctypes as C

# Chinese closing punctuation must travel with its preceding character when a
# local edit creates a new wrap; opening punctuation travels with the following
# character. Keep the original line origins rather than shifting the paragraph.
_NO_LINE_START=set('，。、；：？！）》」』】〕〉〗〙〛’”﹐﹑﹒﹔﹕﹖﹗）］｝')
_NO_LINE_END=set('（《「『【〔〈〖〘〚‘“［｛')

def soft_word_gap(before,after):
    """Word separators lost to physical PDF line breaks, including after punctuation."""
    def word(c):
        return bool(c) and (c.isascii() and c.isalnum() or
                            '\u00c0'<=c<='\u024f' and c.isalpha())
    return bool(before and after and
                (word(before) or before in '.,:;!?)]}”’»…') and
                (word(after) or after in '([{“‘«'))

def normalize_hyphens(r,page,tp,objects):
    """Restore PDFium's proved line-end hyphen marker, keeping raw signatures.

    FPDFTextObj_GetText can expose U+0002 for a painted hyphen at a wrap. Use
    FPDFText_IsHyphen as evidence; arbitrary control characters stay protected.
    Preview/apply must use the same interpretation as the editor's glyph scan.
    """
    candidates={C.cast(r.FPDFPage_GetObject(page,o['index']),C.c_void_p).value:o
                for o in objects if o['type']=='text' and '\x02' in o.get('text','')}
    if not candidates:return
    counts={}
    for i in range(r.FPDFText_CountChars(tp)):
        if r.FPDFText_GetUnicode(tp,i)!=2 or r.FPDFText_IsHyphen(tp,i)!=1:continue
        ptr=C.cast(r.FPDFText_GetTextObject(tp,i),C.c_void_p).value
        if ptr in candidates:counts[ptr]=counts.get(ptr,0)+1
    for ptr,count in counts.items():
        o=candidates[ptr]
        if o['text'].count('\x02')==count:o['text']=o['text'].replace('\x02','-')

def inspect(r,page,tp,objects,height):
    normalize_hyphens(r,page,tp,objects)
    byptr={C.cast(r.FPDFPage_GetObject(page,o['index']),C.c_void_p).value:o for o in objects if o['type']=='text'}
    pending=None
    for i in range(r.FPDFText_CountChars(tp)):
        obj=r.FPDFText_GetTextObject(tp,i)
        o=byptr.get(C.cast(obj,C.c_void_p).value) if obj else None
        if o is None:continue
        cp=r.FPDFText_GetUnicode(tp,i)
        if not cp or cp>0x10ffff:continue
        hyphen = cp == 2 and r.FPDFText_IsHyphen(tp,i) == 1
        if hyphen:cp=45
        x,y=C.c_double(),C.c_double();bounds=[C.c_double() for _ in range(4)]
        if not r.FPDFText_GetCharOrigin(tp,i,C.byref(x),C.byref(y)):continue
        if not r.FPDFText_GetCharBox(tp,i,*map(C.byref,bounds)):continue
        l,rr,b,t=[v.value for v in bounds]
        # PDFium can return two UTF-16 code units for one supplementary
        # character. Keep one scalar, origin and ink box for the editor.
        # Never join across object boundaries or emit a lone surrogate.
        if 0xdc00<=cp<=0xdfff and pending and pending[0]==i-1 and pending[1] is o:
            _,_,high,g=pending
            g['text']=chr(0x10000+((high-0xd800)<<10)+cp-0xdc00)
            right=max(g['x']+g['w'],rr);bottom=max(g['y']+g['h'],height-b)
            g['x']=min(g['x'],l);g['y']=min(g['y'],height-t)
            g['w']=right-g['x'];g['h']=bottom-g['y']
            pending=None
            continue
        text='\ufffd' if 0xd800<=cp<=0xdfff else chr(cp)
        glyph={'text':text,'originX':x.value,'baseline':height-y.value,'x':l,'y':height-t,'w':max(0,rr-l),'h':max(0,t-b)}
        if cp==32 and rr==l and t==b and r.FPDFText_IsGenerated(tp,i)==1:
            glyph['generatedSpace']=True
        o.setdefault('glyphs',[]).append(glyph)
        pending=(i,o,cp,glyph) if 0xd800<=cp<=0xdbff else None

def restore_owned_origins(r, page, objects, height):
    """Read real anchors hidden by a previously saved paragraph's ActualText.

    Called only on the disposable inspection page, after recording raw object
    signatures and closing its first text page. The source bytes and the
    logical text used by save validation never change.
    """
    remove = getattr(r, 'FPDFPageObjMark_RemoveParam', None)
    if remove is None:
        return
    retry = []
    for obj in objects:
        gs = obj.get('glyphs')
        if not gs or len(gs) < 2 or not any(
                abs(a['originX']-b['originX']) < .001 and abs(a['baseline']-b['baseline']) < .001
                and abs(a['x']-b['x']) > .01 for a,b in zip(gs,gs[1:])):
            continue
        text = ''.join(g['text'] for g in gs)
        # A distant neighbour can add an unpainted trailing separator to
        # GetText. Both marked parameters must still equal the glyphs exactly.
        if (len(text) > 32768 or not text.strip() or
                text.rstrip(' ') != obj.get('text', '').rstrip(' ')):
            continue
        item = r.FPDFPage_GetObject(page, obj['index'])
        expected = (text + '\0').encode('utf-16-le')
        name = 'FolioParagraph\0'.encode('utf-16-le')
        buf = (C.c_ushort * (max(len(name),len(expected)) // 2))()
        length = C.c_ulong()
        owned=False
        for i in range(r.FPDFPageObj_CountMarks(item)):
            mark = r.FPDFPageObj_GetMark(item, i)
            if not mark or not r.FPDFPageObjMark_GetName(mark, buf, len(name), C.byref(length)):
                continue
            title=C.string_at(buf,min(len(name),length.value))
            if title==name:
                owned=True
                keys=(b'FolioText',b'ActualText')
            elif owned and text=='--' and title=='Span\0'.encode('utf-16-le'):
                # The writer keeps a pair of hyphens in one TJ, with its
                # own ActualText inside the paragraph. Recover each pen
                # only if the independent second decode also reads "--".
                keys=(b'ActualText',)
            else:
                continue
            def exact(key):
                if (r.FPDFPageObjMark_GetParamStringValue(mark,key,buf,len(expected),C.byref(length))
                        and length.value == len(expected) and C.string_at(buf,len(expected)) == expected):
                    return True
                # The string accessor can widen a literal UTF-16BE byte
                # sequence after a Form is flattened, exposing NULs between
                # ASCII letters. Require the entire BOM-prefixed PDF string
                # before accepting it, never strip NULs from arbitrary text.
                read=getattr(r,'FPDFPageObjMark_GetParamBlobValue',None)
                if not read:
                    return False
                raw=(C.c_ubyte*len(expected))()
                return (read(mark,key,raw,len(expected),C.byref(length))
                        and length.value==len(expected)
                        and bytes(raw)==b'\xfe\xff'+text.encode('utf-16-be'))
            if not all(exact(key) for key in keys):
                continue
            if remove(item,mark,b'ActualText'):
                retry.append(dict(index=obj['index'],type='text',text=text))
            break
    if not retry:
        return
    tp = page.get_textpage()
    try:
        inspect(r,page,tp,retry,height)
    finally:
        tp.close()
    for candidate in retry:
        glyphs = candidate.get('glyphs', ())
        if ''.join(g['text'] for g in glyphs) == candidate['text']:
            objects[candidate['index']]['glyphs'] = glyphs


def _edit_mapping(old, text):
    """Map unchanged Unicode scalars and return the affected source interval.

    Match the editor's prefix/suffix policy first. A whole-paragraph longest
    match can bind a run of equal digits to the wrong physical line. It can
    also take quadratic time even when just one digit changed.
    """
    start = 0
    old_end, end = len(old), len(text)
    while start < min(old_end, end) and old[start] == text[start]:
        start += 1
    while old_end > start and end > start and old[old_end-1] == text[end-1]:
        old_end -= 1
        end -= 1
    if len(old) == len(text):
        # Equal-length corrections own their slots, even if letters repeat
        # across differently formatted spans.
        mapping = [i if a == b else None for i, (a, b) in enumerate(zip(old, text))]
    else:
        mapping = list(range(start)) + [None] * (end - start) + list(range(old_end, len(old)))
        if old_end > start and end > start:
            # Multiple edits may leave islands of unchanged text. Search
            # only inside the changed span, preserving both outer anchors.
            from difflib import SequenceMatcher
            matcher = SequenceMatcher(None, old[start:old_end], text[start:end],
                                      autojunk=(old_end-start)*(end-start) > 1_000_000)
            for a, b, count in matcher.get_matching_blocks():
                mapping[start+b:start+b+count] = range(start+a, start+a+count)
    return mapping, start, old_end


def _flat_offsets(value):
    """Maps between UTF-16 code units before/after removing newline separators."""
    forward, reverse = [0], []
    for ch in value:
        if ch == '\n':
            forward.append(len(reverse))
            continue
        for _ in range(2 if ord(ch) > 0xffff else 1):
            reverse.append(len(forward) - 1)
            forward.append(len(reverse))
    return forward, reverse


def _fit_expanded_spaces(tokens, begin, end, width):
    """Reuse only measured extra justification space on an edited line.

    Imported justified text often encodes a wider word gap in the original
    TJ advances. A small correction can consume this space without touching
    other lines. Keep nominal space widths and all glyph advances intact.
    """
    if end-begin<5 or not tokens[end-1]['text'].strip():
        return
    needed=sum(tokens[i]['advance'] for i in range(begin,end-1))+tokens[end-1]['width']-width
    if needed<=.01:
        return
    gaps=[]
    for i in range(begin,end-1):
        t=tokens[i]
        if t['text'] not in (' ', '\xa0'):
            continue
        if (i==begin or t['synthetic'] or t['old'] is None or t['width']<=0
                or not tokens[i-1]['text'].strip() or not tokens[i+1]['text'].strip()
                or t['advance']>t['size']*.8 or t['advance']<=t['width']):
            return
        gaps.append(t)
    if len(gaps)<3 or max(t['advance'] for t in gaps)-min(t['advance'] for t in gaps)>.25:
        return
    adjustment=needed/len(gaps)
    if all(t['advance']-t['width']>=adjustment for t in gaps):
        for t in gaps:
            t['advance']-=adjustment


def _render_lines(m):
    original = m['originalLayout']
    gs, old, text = original['glyphs'], original['text'], m['text']
    old_map, _ = _flat_offsets(old)
    new_map, new_full = _flat_offsets(text)
    # Restored drafts and callers that replace the whole string may still
    # carry the previous UTF-16 style ranges. They cannot index this line
    # projection. Use normal paragraph layout for the current text.
    if (any(not 0<=r['start']<=r['end']<len(new_map) for r in m.get('runs',[])) or
            any(not 0<=g['start']<=g['end']<len(old_map) for g in gs)):
        return None
    newlines = [i for i in range(len(new_map)-1) if new_map[i] == new_map[i+1]]
    if 'softBreaks' in original:
        breaks = {i for i in range(len(old_map)-1) if old_map[i] == old_map[i+1]}
        soft_source = breaks == set(original['softBreaks'])
    else:
        # Older drafts did not store a copy of the original hard/soft breaks.
        soft_source = bool(newlines) and old.count('\n') == len(newlines)
    soft = (soft_source and set(newlines) == set(m.get('softBreaks', []))
            and not any(soft_word_gap(text[i-1],text[i+1]) for i,c in enumerate(text)
                        if c=='\n' and 0<i<len(text)-1))
    baselines = []
    if not soft:
        # A widened frame can join words on either side of an English soft
        # wrap. Story supplies the separator and remeasures the joined line.
        # Flattening it here would lose the space or keep a stale line break.
        if soft_source and newlines and (set(newlines)!=set(m.get('softBreaks',[]))
                or m['frame']['width']>original['frame']['width']+.01):
            return None
        # Typed paragraphs and English word separators cannot be rewrapped
        # as one continuous string. Preserve each existing line independently.
        rows, original_rows = text.split('\n'), old.split('\n')
        if len(rows) != len(original_rows) or len(gs) != len(old):
            return None
        cursor = 0
        for row, source in zip(rows,original_rows):
            line = gs[cursor:cursor+len(source)]
            cursor += len(source)+1
            if len(source) == len(row):
                baselines.extend(g['baseline'] for g in line)
            else:
                # A local insertion/deletion can stay on its source line.
                # Never flatten a word boundary or empty paragraph to fit.
                if not source or not row or any(abs(g['baseline']-line[0]['baseline'])>.01 for g in line):
                    return None
                baselines.extend([line[0]['baseline']]*len(row))

    # Copy only records whose offsets change. The style dictionaries and
    # potentially large source metadata are immutable during layout.
    glyphs = [{**g, 'start':old_map[g['start']], 'end':old_map[g['end']]}
              for g in gs if g['text'] != '\n']
    runs = [{**r, 'start':new_map[r['start']], 'end':new_map[r['end']]}
            for r in m.get('runs', []) if new_map[r['end']] > new_map[r['start']]]
    clean = {**m, 'text':text.replace('\n',''), 'runs':runs, 'softBreaks':[],
             'originalLayout':{**original, 'text':old.replace('\n',''), 'glyphs':glyphs, 'softBreaks':[]}}
    result = render(clean)
    if not result:
        return None
    visible = result['glyphs']
    if not soft and (len(visible) != len(baselines) or any(
        abs(g['baseline'] - target) > .01 for g,target in zip(visible, baselines)
    )):
        return None
    for records in (visible, result.get('fallbackDetails', [])):
        for g in records:
            length = g['end'] - g['start']
            g['start'] = new_full[g['start']]
            g['end'] = g['start'] + length
    if soft:
        # Walk once, including consecutive breaks. Re-scanning the entire
        # glyph list from both ends for each break is quadratic on long pages.
        cursor = 0
        separators = []
        for pos in newlines:
            while cursor < len(visible) and visible[cursor]['end'] <= pos:
                cursor += 1
            anchor = visible[cursor-1] if cursor else visible[0]
            x = anchor['x'] + (anchor['w'] if cursor else 0)
            separators.append({**anchor, 'x':x, 'originX':x, 'w':0, 'start':pos, 'end':pos+1})
    else:
        separators = [{**g, 'w':0, 'start':pos, 'end':pos+1}
                      for pos,g in zip(newlines,(g for g in gs if g['text']=='\n'))]
    visible.extend(separators)
    visible.sort(key=lambda g:g['start'])
    return result


def render(m):
    """Conservative incremental layout. Unsupported shaping returns to Story.
    Equal-width corrections keep all anchors. Other edits reflow only affected
    original lines, extending the affected range until it fits or using Story.
    """
    import base64, re, unicodedata, fitz
    from font_match import load_font
    from font_similarity import fallback
    original=m.get('originalLayout')
    if not original or m.get('layoutMode')=='reflow' or m.get('frames') or m.get('columns',1)!=1:return None
    fields=('size','align','lineHeight','charSpacing','wordSpacing','bold','italic','firstIndent','paragraphBefore','paragraphGap')
    if any(m.get(k)!=original.get('settings',{}).get(k) for k in fields):return None
    if any(abs(m['frame'][k]-original['frame'][k])>.01 for k in ('x','y')) or m['frame']['width']<original['frame']['width']-.01:return None
    text=m['text'];old=original['text'];gs=original['glyphs']
    if '\n' in text or '\n' in old:
        return _render_lines(m)
    if not text or not gs or any(c in text for c in '\r\t'):return None
    if any(unicodedata.combining(c) or unicodedata.bidirectional(c) in ('R','AL','AN') or 0x900<=ord(c)<=0x109f for c in text):return None
    if len(gs)!=len(old) or any(g['text']!=c for g,c in zip(gs,old)):return None
    # New style runs must equal the inherited source style to retain positions.
    offsets=[];offset=0
    for ch in text:offsets.append(offset);offset+=2 if ord(ch)>0xffff else 1
    offsets.append(offset)
    fonts={};source_fonts={};widths={};details=[];tokens=[]
    def measure(path, char, size):
        if path not in fonts:fonts[path]=fitz.Font(fontfile=path)
        metric=(path,char,size)
        if metric not in widths:widths[metric]=fonts[path].text_length(char,fontsize=size)
        return widths[metric]
    mapping,change_start,change_end=_edit_mapping(old,text)
    # A subset can contain only the ligature outline, without standalone f/i.
    # Resolve unchanged source clusters before per-character fallback.
    from ligatures import LIGATURES, cluster, split_suffix, variation_selector
    initials={s[0] for s in LIGATURES}
    # PDFium exposes ligatures as several logical letters at one coordinate.
    # Replacing just one of those letters cannot reuse the shared origin.
    if len(text)==len(old) and old!=text:
        for i in range(max(0,change_start-1), min(change_end,len(gs)-1)):
            if old[i] not in initials or old[i:i+2] not in LIGATURES:continue
            if (old[i:i+2]!=text[i:i+2] and abs(gs[i]['originX']-gs[i+1]['originX'])<.001
                    and abs(gs[i]['baseline']-gs[i+1]['baseline'])<.001):return None
    ligature_members=set()
    suffixes=set()
    inherited=None
    for i,old_index in enumerate(mapping):
        if old_index is None or text[i] not in initials:continue
        if inherited is None:inherited=[{**g,**g['style']} for g in gs]
        key=gs[old_index]['style'].get('fontKey')
        if key not in source_fonts:source_fonts[key]=load_font(key)
        font=source_fonts[key]
        if not font:continue
        _,_,count=cluster(inherited,old_index,font['coverage'])
        if count>1 and i+count<=len(mapping) and all(mapping[i+j]==old_index+j for j in range(count)):
            ligature_members.update(range(i,i+count))
    runs=sorted(m.get('runs',[]),key=lambda r:r['start']);run_index=0
    tracking={}
    inherited_spacing=True
    for i,ch in enumerate(text):
        while run_index<len(runs) and runs[run_index]['end']<=offsets[i]:run_index+=1
        run=runs[run_index] if run_index<len(runs) and runs[run_index]['start']<=offsets[i]<runs[run_index]['end'] else m
        old_index=mapping[i]
        source=gs[old_index] if old_index is not None else gs[min(i,len(gs)-1)]
        # Geometric word gaps have anchors but no source style run. The
        # paragraph's dominant font may be another face/size; inherit the
        # adjacent glyph style instead of needlessly abandoning local layout.
        if source.get('synthetic') and ch.isspace() and run is m:
            run={**m,**source['style']}
        script='latinFontKey' if ord(ch)<0x300 else 'cjkFontKey'
        key=run.get(script,m.get(script)) or run.get('fontKey') or m.get('fontKey')
        if key!=source['style'].get('fontKey'):return None
        if run.get('horizontalScale',m.get('horizontalScale',100))!=source['style'].get('horizontalScale',100):return None
        if key not in source_fonts:source_fonts[key]=load_font(key)
        font=source_fonts[key]
        if not font:return None
        if any(run.get(k,m.get(k))!=source['style'].get(k) for k in ('fontKey','size')):return None
        color=run.get('color',m.get('color'))
        if color!=source['style']['color'] and (i in ligature_members or not re.fullmatch('#[0-9a-fA-F]{6}',color)):return None
        if any(bool(run.get(k,m.get(k)))!=bool(source['style'].get(k)) for k in ('bold','italic')):return None
        if source['style'].get('syntheticBold') or source['style'].get('syntheticItalic'):return None
        actual=font
        if variation_selector(ch):
            # An unchanged selector follows the same physical source glyph,
            # even if neighbouring text moved. Never paint it as a second
            # glyph or assume it applies to a replacement character.
            if (not i or old_index is None or old_index<1 or mapping[i-1]!=old_index-1
                    or tokens[-1]['fontKey']!=key or tokens[-1]['color']!=color):
                return None
            if inherited is None:inherited=[{**g,**g['style']} for g in gs]
            if cluster(inherited,old_index-1,font['coverage'])[1]!=text[i-1:i+1]:
                return None
            suffixes.add(i)
        if (0x80<=ord(ch)<=0x9f and i not in ligature_members and i>0
                and not tokens[-1]['synthetic'] and tokens[-1]['fontKey']==key
                and tokens[-1]['color']==color):
            if inherited is None:inherited=[{**g,**g['style']} for g in gs]
            if split_suffix(inherited,mapping,i,font['coverage'],text):
                suffixes.add(i)
        physical=ch
        if (0x80<=ord(ch)<=0x9f and i not in suffixes and i not in ligature_members
                and old_index is not None and old_index+1<len(gs)
                and source['style'].get('fontResolution')=='standard'
                and not source.get('synthetic') and ord(ch) not in font['coverage']
                and 32 in font['coverage']):
            # A missing code of a nonembedded standard face can occupy a
            # blank slot. PDFium reports a .001 em minimum height there.
            # Verify the em fraction, actual width and next origin separately.
            size=source['style']['size']
            blank=measure(font['path'],' ',size)*source['style'].get('horizontalScale',100)/100
            following=gs[old_index+1]
            if (blank>0 and 0<source.get('h',0)<=size*.0015
                    and abs(source['w']-blank)<.002
                    and abs(following['baseline']-source['baseline'])<.002
                    and abs(following['originX']-source['originX']-blank)<.002):
                physical=' '
        if (ord(physical) not in font['coverage'] and i not in suffixes
                and not (i in ligature_members and key==source['style'].get('fontKey'))):
            if ord(ch)<32 or 127<=ord(ch)<=159:
                return None
            actual=fallback(key,ch)
            if not actual:return None
            details.append({'start':offsets[i],'end':offsets[i+1],'text':ch,'original':font['name'],'actual':actual['name'],'match':actual['match'],'confidence':actual['confidence']})
        path=actual['path']
        size=source['style']['size'];scale=source['style'].get('horizontalScale',100)/100
        width=0 if i in suffixes else measure(path,physical,size)*scale
        reference_width=(measure(font['path'],old[i],size)*scale
                         if len(text)==len(old) and old[i]!=ch else width)
        spacing=source['style'].get('charSpacing',0)
        word=source['style'].get('wordSpacing',0) if ch==' ' else 0
        requested=run.get('charSpacing',m.get('charSpacing',0))
        requested_word=run.get('wordSpacing',m.get('wordSpacing',0)) if ch==' ' else 0
        if ch in (' ', '\xa0') and run.get('wordSpacing',m.get('wordSpacing',0))!=source['style'].get('wordSpacing',0):
            inherited_spacing=False
        if spacing!=requested or word!=requested_word:
            # A selected range can override tracking without touching the
            # paragraph settings. Preserve the PDF's own kerning and add only
            # the requested difference to its measured advances.
            from story import number
            number(requested,min(-5,-size),30)
            number(requested_word,min(-5,-size),50)
            if width>0 and width+requested+requested_word<-.01:
                raise ValueError('负字距超过当前字符宽度，请减小字距压缩；草稿已保留')
            if i in ligature_members:return None
            tracking[i]=requested+requested_word-spacing-word
        advance=width+spacing+word
        if old_index is not None and old_index+1<len(gs) and abs(gs[old_index+1]['baseline']-source['baseline'])<.5:
            original_advance=gs[old_index+1]['originX']-source['originX']
            if original_advance>=0:advance=original_advance
        if i in suffixes and i>=2 and mapping[i-1] is None and mapping[i-2]==old_index-1:
            # A source ligature and its trailing code share a single origin.
            # Move the cluster advance before the insertion, so a repeated
            # letter starts after the ligature rather than painting on it.
            if advance<=0:return None
            tokens[i-2]['advance']+=advance
            advance=0
        tokens.append({'text':ch,'physical':physical,'path':path,'size':size,'scale':scale,'color':color,'coverage':actual['coverage'],'advance':advance,'width':width,'referenceWidth':reference_width,'fontKey':key,'fallbackFont':path!=font['path'],'old':old_index,'synthetic':bool(source.get('synthetic') and old_index is not None),'start':offsets[i],'end':offsets[i+1]})
    boundaries=set();previous=None
    for i,g in enumerate(gs):
        if not g['text'].strip():continue
        if previous and abs(previous['baseline']-g['baseline'])<.5 and g['originX']-(previous['x']+previous['w'])>max(12,g['style']['size']*1.5):boundaries.add(i)
        previous=g
    lines=[]
    for i,g in enumerate(gs):
        if not lines or i in boundaries or abs(g['baseline']-gs[lines[-1][-1]]['baseline'])>.5:lines.append([])
        lines[-1].append(i)
    placement={};mode='原始字位'
    # With equal character counts keep anchors when replacements fit their slots.
    exact=len(tokens)==len(gs)
    # Retain the tracking of a proportional source letter across saves. The
    # physical gap can differ from its nominal advance because of kerning.
    if (exact and m.get('editedFrame') and not tracking and not boundaries
            and not m.get('cell') and m.get('align')=='left' and change_end==change_start+1
            and change_end<len(gs)):
        i=change_start
        g,t,nxt=gs[i],tokens[i],gs[i+1]
        shift=t['width']-t['referenceWidth']
        if (shift<-.25 and g['text'].isalpha() and t['text'].isalpha()
                and not g.get('synthetic') and not t.get('fallbackFont')
                and not g['style'].get('charSpacing') and abs(nxt['baseline']-g['baseline'])<.05
                and abs(nxt['originX']-g['originX']-t['referenceWidth'])<=.08*t['size']):
            tracking[i]=shift
    if exact:
        for i,t in enumerate(tokens):
            g=gs[i];nextg=gs[i+1] if i+1<len(gs) and abs(gs[i+1]['baseline']-g['baseline'])<.5 else None
            # The frame may be the tight ink box. The original terminal glyph's
            # advance can extend past its ink; equal-width corrections still fit.
            slot=nextg['originX']-g['originX'] if nextg else max(m['frame']['x']+m['frame']['width']-g['originX'],t['referenceWidth'])
            # A tight slot can be smaller than the original glyph advance
            # (negative tracking). An equal-width replacement still fits that
            # existing geometry, including after save when per-glyph matrices
            # encode the tracking and Tc itself has returned to zero.
            if t['text']!=g['text'] and t['width']>max(slot,t['referenceWidth'])+.25:exact=False;break
        if exact:
            placement={i:(g['originX'],g['baseline']) for i,g in enumerate(gs)}
    if tracking:
        if not exact:return None
        for line in lines:
            shift=0
            for i in line:
                x,y=placement[i]
                if shift:
                    placement[i]=(x+shift,y)
                    mode='局部行重排'
                delta=tracking.get(i,0)
                if delta and i<line[-1] and gs[i+1]['originX']-x+delta<-.01:
                    raise ValueError('负字距超过当前字符宽度，请减小字距压缩；草稿已保留')
                shift+=delta
            next_index=line[-1]+1
            if next_index in boundaries and any(
                placement[i][0]>gs[i]['originX'] and placement[i][0]+tokens[i]['width']>gs[next_index]['originX']-.3*m['size']
                for i in line if tokens[i]['text'].strip()
            ):
                raise ValueError('原文含固定列间距；本次修改无法保留各列位置，请缩短修改或明确选择段落重排')
    if not exact:
        first=next((j for j,l in enumerate(lines) if l[-1]>=change_start),len(lines)-1)
        last=next((j for j,l in enumerate(lines) if l[-1]>=max(change_start,change_end-1)),len(lines)-1)
        # Deleting the first characters of a physical line can expose closing
        # punctuation without creating a new wrap inside that line. Include the
        # preceding line so the punctuation can keep its preceding character.
        while first>0 and lines[first][0]<len(text) and text[lines[first][0]] in _NO_LINE_START:
            if lines[first][0] in boundaries:raise ValueError('原文含固定列间距；本次修改无法保留各列位置，请缩短修改或明确选择段落重排')
            first-=1
        delta=len(text)-len(old);begin=lines[first][0];fit=False
        if first==last and not boundaries and inherited_spacing and not tracking:
            _fit_expanded_spaces(tokens,begin,lines[last][-1]+1+delta,
                                 m['frame']['x']+m['frame']['width']-gs[begin]['originX'])
        # Keep untouched suffix lines verbatim if the changed line can absorb the edit.
        while last<len(lines):
            end=lines[last][-1]+1+delta;cursor=begin;trial={}
            for li in range(first,last+1):
                x=gs[lines[li][0]]['originX'];base=gs[lines[li][0]]['baseline'];right=m['frame']['x']+m['frame']['width']
                line_begin=cursor
                next_index=lines[li][-1]+1
                if next_index in boundaries:right=gs[next_index]['originX']-m['size']*.3
                while cursor<end:
                    t=tokens[cursor]
                    if x+t['width']>right+.25:break
                    # Do not split ASCII words across lines; use Story if needed.
                    if cursor>begin and cursor+1<end and text[cursor].isascii() and text[cursor].isalnum() and text[cursor+1].isascii() and text[cursor+1].isalnum() and x+t['advance']+tokens[cursor+1]['width']>right+.25:return None
                    trial[cursor]=(x,base);x+=t['advance'];cursor+=1
                if cursor<end:
                    # Back up to a legal break instead of leaving a comma or
                    # closing bracket at the start of the following line.
                    while cursor>line_begin and (text[cursor] in _NO_LINE_START or text[cursor-1] in _NO_LINE_END):
                        cursor-=1;trial.pop(cursor,None)
                    if cursor==line_begin:
                        if boundaries:raise ValueError('原文含固定列间距；本次修改无法保留各列位置，请缩短修改或明确选择段落重排')
                        return None
            if cursor==end:
                placement.update(trial);fit=True;break
            if lines[last][-1]+1 in boundaries:break
            last+=1
        if not fit:
            if boundaries:raise ValueError('原文含固定列间距；本次修改无法保留各列位置，请缩短修改或明确选择段落重排')
            return None
        for i in range(begin):placement[i]=(gs[i]['originX'],gs[i]['baseline'])
        for i in range(end,len(tokens)):
            g=gs[i-delta];placement[i]=(g['originX'],g['baseline'])
        mode='局部行重排'
    doc=fitz.open();page=doc.new_page(width=m['pageWidth'],height=m['pageHeight']);mapped=[]
    from glyph_writer import GlyphWriter
    writer=GlyphWriter(page)
    painted=0
    estimated=set()
    for i,t in enumerate(tokens):
        t['originX'],t['baseline']=placement[i]
    source_ink={(g['text'],g['style'].get('fontKey'),g['style'].get('size'),g['style'].get('horizontalScale',100)):g for g in gs}
    for i,t in enumerate(tokens):
        x,y=placement[i]
        color=tuple(int(t['color'][j:j+2],16)/255 for j in (1,3,5))
        # Source gaps represented as logical spaces must be emitted explicitly.
        # They paint no ink, but otherwise ActualText on adjacent letters can
        # suppress the reader's geometric word separator on reopening.
        if (not t['synthetic'] or t['text'].isspace()) and i>=painted:
            scalar,actual,count=cluster(tokens,i,t['coverage']) if t['text'] in initials else (t['physical'],t['text'],1)
            painted=i+count
            if painted in suffixes:
                actual+=tokens[painted]['text']
                painted+=1
            writer.add(scalar,actual,t['path'],x,y,t['size'],color,t['scale'])
        source=gs[t['old']] if t['old'] is not None else None
        if source and abs(x-source['originX'])<.001 and abs(y-source['baseline'])<.001:
            box={k:source[k] for k in ('x','y','w','h')}
        else:
            # Reuse measured ink for an existing glyph of the same source face.
            # Font.glyph_bbox can return the *global font box* for some CID
            # subsets; that box can be twice as wide as this glyph's advance.
            ref=None if t['fallbackFont'] else source_ink.get((t['text'],t['fontKey'],t['size'],t['scale']*100))
            if ref:box={'x':x+ref['x']-ref['originX'],'y':y+ref['y']-ref['baseline'],'w':ref['w'],'h':ref['h']}
            else:
                estimated.add(i)
                box={'x':x,'y':y-t['size']*.85,'w':t['width'],'h':t['size']}
        mapped.append({**box,'start':t['start'],'end':t['end'],'originX':x,'baseline':y,'line':round(y,3),'size':t['size']})
    writer.finish()
    from text_semantics import expand_preview
    original_box,preview_bounds=expand_preview(page)
    svg=page.get_svg_image(text_as_path=True);page.set_mediabox(original_box)
    from font_metrics import subset_fonts
    subset_fonts(doc,writer.written_gids);blob=doc.tobytes(garbage=3,deflate=True);doc.close()
    from generated_cmaps import repair
    blob=repair(blob,generated=True)
    # PDFium can give an invisible trailing space an advance beyond the ink
    # bounds. It remains a caret position, but must not make an unchanged (or
    # same-width corrected) paragraph report overflow and demand reflow.
    f=m['frame']
    right,bottom=f['x']+f['width']+.5,f['y']+f['height']+.5
    def outside(g):
        return g['x']+g['w']>right or g['y']+g['h']>bottom
    overflow=any(outside(g) for g,t in zip(mapped,tokens) if not t['text'].isspace())
    if (overflow and exact and mode=='原始字位' and estimated and
            not any(i not in estimated and not t['text'].isspace() and outside(g)
                    for i,(g,t) in enumerate(zip(mapped,tokens)))):
        # The source frame ends at the painted outline. For a new character
        # without reference ink we only know its advance, including the right
        # side bearing. Confirm a possible overflow on the actual PDF fragment.
        from fit_ink import ink
        bounds=ink(blob)
        if bounds is not None:
            overflow=bounds[2]>right or m['pageHeight']-bounds[1]>bottom
    return {'engine':'Folio anchored layout / MuPDF','layoutMode':mode,'engineVersion':fitz.VersionBind,'fragment':base64.b64encode(blob).decode(),'svg':svg,'previewBounds':preview_bounds,'glyphs':mapped,'positions':[], 'anchors':[], 'frames':[[f['x'],f['y'],f['x']+f['width'],f['y']+f['height']]],'frameOverset':overflow,'overflow':overflow and not m.get('allowOverflow'),'mappingComplete':True,'fallbackCount':len(details),'fallbackDetails':details,'spacingLimited':False}
