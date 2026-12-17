"""Remove painted strings while preserving the PDF text cursor via numeric TJ.
No invisible duplicate text is left in search/copy. Unsupported encodings fail closed.
"""
from functools import lru_cache
from pypdf.generic import ArrayObject, FloatObject, NameObject, TextStringObject


@lru_cache(maxsize=36)
def _standard_widths(face, codec):
    """Only built-in face/encoding pairs are shared between documents."""
    import fitz
    font = fitz.Font(face)
    widths = {}
    for code in range(256):
        try:
            scalar = ord(bytes([code]).decode(codec))
        except UnicodeDecodeError:
            continue
        widths[code] = font.glyph_advance(scalar) * 1000
    return widths

def font_metrics(font):
    if font.get('/Subtype') == '/Type3':
        matrix=list(map(float,font.get('/FontMatrix',(.001,0,0,.001,0,0))))
        if len(matrix)!=6 or abs(matrix[1])+abs(matrix[2])>1e-9 or matrix[0]<=0:
            raise ValueError('Type3 字体矩阵不支持水平独立编辑')
        values=font.get('/Widths',[])
        if hasattr(values,'get_object'):values=values.get_object()
        return 1,{int(font.get('/FirstChar',0))+i:float(v)*matrix[0]*1000 for i,v in enumerate(values)},None
    if font.get('/Subtype') == '/Type0':
        if font.get('/Encoding') != '/Identity-H':
            raise ValueError('此字体编码暂不能独立编辑共享文字组')
        cid = font['/DescendantFonts'][0].get_object()
        widths = {}; values = cid.get('/W', []); i = 0
        if hasattr(values,'get_object'):values=values.get_object()
        while i < len(values):
            first = int(values[i]); item = values[i+1]; i += 2
            if hasattr(item,'get_object'):item=item.get_object()
            if isinstance(item, ArrayObject):
                for j, width in enumerate(item): widths[first+j] = float(width)
            else:
                last = int(item); width = float(values[i]); i += 1
                for code in range(first, last+1): widths[code] = width
        return 2, widths, float(cid.get('/DW', 1000))
    if font.get('/Subtype') not in ('/Type1', '/TrueType', '/MMType1'):
        raise ValueError('此字体类型暂不能独立编辑共享文字组')
    values = font.get('/Widths')
    if hasattr(values,'get_object'):values=values.get_object()
    if values is not None:
        widths = {int(font.get('/FirstChar',0))+i:float(v) for i,v in enumerate(values)}
        descriptor = font.get('/FontDescriptor', {})
        if hasattr(descriptor, 'get_object'): descriptor = descriptor.get_object()
        return 1, widths, float(descriptor.get('/MissingWidth',0))
    # Standard 14 fonts have predefined widths, even without a Widths array.
    import fitz
    names={'Helvetica':'helv','Helvetica-Bold':'hebo','Helvetica-Oblique':'heit','Helvetica-BoldOblique':'hebi',
           'Times-Roman':'tiro','Times-Bold':'tibo','Times-Italic':'tiit','Times-BoldItalic':'tibi',
           'Courier':'cour','Courier-Bold':'cobo','Courier-Oblique':'coit','Courier-BoldOblique':'cobi'}
    name=str(font.get('/BaseFont',''))[1:]
    if name not in names: raise ValueError('字体缺少可靠字宽')
    encoding=font.get('/Encoding','/StandardEncoding')
    differences={}
    if hasattr(encoding,'get_object'): encoding=encoding.get_object()
    if isinstance(encoding,dict):
        from fontTools.agl import toUnicode
        code=0
        names_by_code=encoding.get('/Differences',[])
        if hasattr(names_by_code,'get_object'):names_by_code=names_by_code.get_object()
        for item in names_by_code:
            if isinstance(item,int):code=int(item)
            else:
                # The bundled MuPDF can return U+FFFD even for /i or /A.
                # Never advance the cursor by the replacement glyph's width.
                text=toUnicode(str(item)[1:])
                differences[code]=ord(text) if len(text)==1 else None
                code+=1
        encoding=encoding.get('/BaseEncoding','/StandardEncoding')
    codec={'/WinAnsiEncoding':'cp1252','/MacRomanEncoding':'mac_roman','/StandardEncoding':'ascii'}.get(str(encoding))
    if not codec:raise ValueError('字体编码缺少可靠字宽')
    # A document may remap individual codes or patch logical widths. Never
    # expose the cached dictionary to those document-specific changes.
    widths=_standard_widths(names[name],codec).copy()
    if differences:
        f=fitz.Font(names[name])
        for code,scalar in differences.items():
            if not 0<=code<256:continue
            if scalar is None:widths.pop(code,None)
            else:widths[code]=f.glyph_advance(scalar)*1000
    return 1,widths,None

def advances(page, stream):
    fonts=page['/Resources'].get('/Font',{}); fonts=fonts.get_object() if hasattr(fonts,'get_object') else fonts
    state={'font':None,'size':0,'char':0,'word':0};stack=[];cache={};out={}
    widths_by_ref={}
    def metrics(font):
        if font.get('/Subtype')=='/Type0' and font.get('/Encoding')=='/Identity-H':
            cid=font['/DescendantFonts'][0].get_object()
            array=cid.get('/W')
            if hasattr(array,'idnum'):
                # The default width belongs to the descendant, independently
                # of the shared array. A resource name is local to a Form.
                key=(array.idnum,array.generation)
                if key not in widths_by_ref:
                    widths_by_ref[key]=font_metrics(font)[1]
                return 2,widths_by_ref[key],float(cid.get('/DW',1000))
        return font_metrics(font)
    for i,(args,op) in enumerate(stream.operations):
        if op==b'q':stack.append(state.copy())
        elif op==b'Q':state=stack.pop() if stack else {'font':None,'size':0,'char':0,'word':0}
        elif op==b'Tf':state.update(font=args[0],size=float(args[1]))
        elif op==b'Tc':state['char']=float(args[0])
        elif op==b'Tw':state['word']=float(args[0])
        elif op in (b'Tj',b'TJ',b"'",b'"'):
            if op==b'"':state.update(word=float(args[0]),char=float(args[1]))
            try:
                key=state['font']
                if key not in cache:cache[key]=metrics(fonts[key].get_object())
                step,widths,default=cache[key];size=state['size']
                if abs(size)<1e-12:raise ValueError('字号为零')
                values=args[0] if op==b'TJ' else [args[-1]];nums=[]
                for v in values:
                    if isinstance(v,(str,bytes)):
                        raw=v.original_bytes if isinstance(v,TextStringObject) else bytes(v)
                        if len(raw)%step:raise ValueError('字符边界不完整')
                        codes=[int.from_bytes(raw[j:j+step],'big') for j in range(0,len(raw),step)]
                        if default is None and any(c not in widths for c in codes):raise ValueError('未知标准字宽')
                        width=sum(widths.get(c,default) for c in codes)
                        spacing=state['char']*len(codes)+state['word']*(codes.count(32) if step==1 else 0)
                        nums.append(FloatObject(-width-spacing*1000/size))
                    else:nums.append(v)
                prefix=[]
                if op==b'"':prefix=[([args[0]],b'Tw'),([args[1]],b'Tc')]
                if op in (b"'",b'"'):prefix.append(([],b'T*'))
                out[i]=prefix+[([ArrayObject(nums)],b'TJ')]
            except (ValueError,KeyError,TypeError,IndexError):out[i]=None
    return out


def _keeps_text_font(page, args):
    """An ExtGState may select a font without a Tf operator."""
    if len(args) != 1 or not isinstance(args[0], str):
        return False
    value = page
    for key in ('/Resources', '/ExtGState', args[0]):
        if not isinstance(value, dict):
            return False
        value = value.get(key)
        if hasattr(value, 'get_object'):
            value = value.get_object()
    return isinstance(value, dict) and '/Font' not in value


def text_line_site(stream, entries, scope, advances_by_show=None, *, page=None):
    """Preserve unselected shows inside a long, optionally marked text object.

    Split the text object at both marks and the first selected show. Each
    mark then encloses complete BT/ET pairs (ISO 32000-2, 14.6), including
    the new Form. Rebuild text line matrices only at known line boundaries.
    A later Td, TD or T* uses the line matrix, not any preceding glyph widths.
    If the next show continues the same line, restore the separate text
    matrix with verified numeric TJ operands, never with painted strings.
    """
    first = min(entry['at'] for entry in entries)
    begin, end = entries[0].get('begin'), entries[0].get('end')
    if (begin is None or end is None or end - begin > 16384 or
            not 0 <= begin < first < end < len(stream.operations) or
            any(entry.get('begin') != begin or entry.get('end') != end
                or entry.get('flowScope')
                or (scope is None and (entry.get('semanticScopes') or entry.get('structureScopes')))
                for entry in entries)):
        return None
    if scope is None:
        start, stop = begin, end
    else:
        start, stop = scope['at'], scope['end']
        if not (begin < start < first < stop < end or start < begin < first < end < stop):
            return None
    ops = stream.operations
    # Splitting before a ligature must never cut its ActualText wrapper in
    # two. check_editable and clear_actual_text verify and detach a selected
    # one-show span. Its MCID remains on the enclosing paragraph.
    cut = first
    selected_spans = {}
    for entry in entries:
        marks = entry.get('semanticScopes')
        if not marks:
            continue
        if len(marks) != 1 or marks[0]['count'] != 1 or not start < begin:
            return None
        left, right = marks[0]['at'], marks[0]['end']
        if not begin < left < entry['at'] < right < end:
            return None
        args, op = ops[left]
        if (op != b'BDC' or len(args) != 2 or args[0] != '/Span' or
                not isinstance(args[1], dict) or set(args[1]) != {'/ActualText'} or
                ops[right][1] != b'EMC'):
            return None
        selected_spans[left] = right
        if entry['at'] == first:
            if any(command not in (b'Tm', b'Td', b'TD', b'T*')
                   for _, command in ops[left + 1:first]):
                return None
            cut = left
    # A split cannot close an enclosing marked sequence or a clipping text
    # object. Keep quote operators and nested tags on the whole-scope path.
    # A font-neutral gs remains in place through ET/BT. Never replay it.
    neutral_gs = set()
    depth = 0
    last = max(entry['at'] for entry in entries)
    inline = None
    for i in range(begin + 1, end):
        args, op = ops[i]
        if op in (b'BDC', b'BMC'):
            # Untouched inline replacements on either side stay together.
            # Reject nested MCIDs, crossing marks and extra properties.
            if (start < begin and depth == 0 and op == b'BDC'
                    and (i < cut or i > last or i in selected_spans)
                    and len(args) == 2 and args[0] == '/Span'
                    and isinstance(args[1], dict) and set(args[1]) == {'/ActualText'}):
                inline = i
                depth = 1
                continue
            if start < i < stop or (i == start and depth):
                return None
            depth += 1
        elif op == b'EMC':
            if inline is not None:
                if inline < cut <= i or selected_spans.get(inline, i) != i:
                    return None
                inline = None
                depth = 0
                continue
            if start < i < stop or depth <= 0:
                return None
            depth -= 1
        elif op == b'ri':
            # Rendering intent survives ET/BT and has no effect on either
            # text matrix. Keep the original operator in place exactly once.
            if (len(args) != 1 or not isinstance(args[0], NameObject) or args[0] not in
                    ('/RelativeColorimetric', '/AbsoluteColorimetric', '/Perceptual', '/Saturation')):
                return None
        elif op == b'gs':
            if _keeps_text_font(page, args):
                neutral_gs.add(i)
                continue
            if i >= (start if begin < start else first):
                return None
        elif op not in (b'Tf', b'Tw', b'Tc', b'TL', b'Tm', b'Td', b'TD', b'T*', b'Tj', b'TJ',
                        b'Tz', b'Ts', b'i', b'g', b'G', b'rg', b'RG', b'k', b'K', b'cs', b'CS',
                        b'scn', b'SCN', b'sc', b'SC'):
            return None
    if depth:
        return None

    def replay(cut):
        if cut==end-1 and ops[cut][1]==b'EMC':
            return []
        leading = None
        moved = []
        compatible = True
        state = {}
        changed = set()
        sequence = []
        for pos in range(begin + 1, cut):
            args, op = ops[pos]
            if op in (b'Tm', b'Td', b'TD', b'T*'):
                moved.clear()
                changed.clear()
                compatible = True
            elif op in (b'Tf',b'Tz'):
                state[op]=args
                if moved:changed.add(op)
            elif op==b'gs' and pos not in neutral_gs:
                # An ExtGState can select a font via /Font. Never replay
                # unknown graphics-state effects to recover a string advance.
                state.pop(b'Tf',None)
                if moved:compatible=False
            if op == b'TL':
                leading = float(args[0])
            elif op == b'Tm':
                sequence = [(args, op)]
            elif op in (b'Td', b'TD'):
                if op == b'TD':
                    leading = -float(args[1])
                sequence.append((args, b'Td'))
            elif op == b'T*':
                # An inherited TL is still active when no TL or TD supersedes it.
                sequence.append(([FloatObject(0), FloatObject(-leading)], b'Td')
                                if leading is not None else ([], op))
            elif op in (b'Tj', b'TJ'):
                moved.append((pos,state.copy()))
        if leading is not None and any(op == b'T*' for _, op in sequence):
            return None
        if len(sequence)>128:
            # Collapse long word-by-word Td runs to a single equivalent Tm.
            # Unknown inherited leading cannot be inferred across a T*.
            a,b,c,d,e,f=1.,0.,0.,1.,0.,0.
            for values,operation in sequence:
                if operation==b'Tm':
                    a,b,c,d,e,f=map(float,values)
                elif operation==b'Td':
                    tx,ty=map(float,values)
                    e+=tx*a+ty*c
                    f+=tx*b+ty*d
                else:
                    return None
            sequence=[([FloatObject(n) for n in (a,b,c,d,e,f)],b'Tm')]
        if moved:
            for _, op in ops[cut:end]:
                if op in (b'Tm', b'Td', b'TD', b'T*'):
                    break
                if op in (b'Tj', b'TJ'):
                    if not compatible or not advances_by_show or len(moved)>256:
                        return None
                    # Numeric TJ operands use the font, size and horizontal
                    # scale of their original show. Replay explicit switches
                    # only, then restore the state inherited at the split.
                    # Tc and Tw are already included in the numbers.
                    applied=state.copy()
                    def select(target):
                        for key in sorted(changed):
                            if key not in target:
                                return False
                            if applied.get(key)!=target[key]:
                                sequence.append((target[key],key))
                                applied[key]=target[key]
                        return True
                    for pos,previous in moved:
                        shifts = advances_by_show.get(pos)
                        if (not shifts or any(command != b'TJ' for _, command in shifts)
                                or not select(previous)):
                            return None
                        sequence.extend(shifts)
                    if not select(state):return None
                    break
        return sequence

    boundaries = {}
    for at in ((start, stop) if begin < start else ()):
        commands = replay(at)
        if commands is None:
            return None
        boundaries[at] = [([], b'ET'), ops[at], ([], b'BT')] + commands
    resume = replay(cut)
    if resume is None:
        return None
    # A Form inherits the source text state. Restore normal character and
    # word spacing just for the newly typeset text, inside its own q/Q.
    reset = [([FloatObject(v)], op) for op, v in (
        (b'Tc', 0), (b'Tw', 0), (b'Tz', 100), (b'Ts', 0), (b'Tr', 0), (b'TL', 0))]
    return boundaries, (cut - 1, resume, reset)


def earlier_paint_site(stream, entries, cache):
    """Try the original first show when waiting for ET would cover other ink."""
    end = entries[0].get('end')
    if end is None or end >= _first_text_clip(stream.operations, cache):
        return None
    site = text_line_site(stream, entries, None, cache.get('advances'))
    return site[1] if site else None


def _first_text_clip(ops, cache):
    if 'first_text_clip' not in cache:
        cache['first_text_clip'] = next((i for i,(args,op) in enumerate(ops)
            if op == b'Tr' and (not args or args[0] not in (0,1,2,3))), len(ops))
    return cache['first_text_clip']


def _absolute_sites(ops, begin, end):
    """Identify independently positioned shows in one BT, in a single pass.

    Map and chart producers often put hundreds of labels in one text object.
    Each Tm resets both text matrices. At the first show after Tm we can
    close BT, place the isolated Form, and replay exactly that matrix. The
    font, colour, spacing, rise and scale survive ET/BT. A clipping run or
    marked sequence inside the text object would invalidate this proof.
    """
    state = {b'Tf', b'Tz', b'Tc', b'Tw', b'Ts', b'TL', b'g', b'G', b'rg', b'RG', b'k', b'K'}
    sites = {}
    matrix = None
    for pos in range(begin+1, end):
        args, op = ops[pos]
        if op == b'Tm' and len(args) == 6:
            matrix = ops[pos]
        elif op in (b'Td', b'TD', b'T*', b"'", b'"'):
            # A relative line move invalidates the pending absolute matrix.
            # It can still follow a split: the replayed Tm restores BOTH
            # matrices, and ET/BT does not reset the active leading.
            matrix = None
        elif op in (b'Tj', b'TJ'):
            if matrix is not None:
                sites[pos] = matrix
            matrix = None
        elif op not in state:
            return {}
    return sites


def shared_line_site(stream, entries, cache=None):
    """Split a simple, unmarked BT at an explicit line start without losing cursor state."""
    if not entries or any(entry.get('structureScopes') or entry.get('semanticScopes') or
                          entry.get('flowScope') for entry in entries):
        return None
    selected = {entry['at'] for entry in entries}
    first, last = min(selected), max(selected)
    begin, end = entries[0].get('begin'), entries[0].get('end')
    if begin is None or end is None or first <= begin + 1:
        return None
    if any(entry.get('begin') != begin or entry.get('end') != end for entry in entries):
        return None
    ops = stream.operations
    if first==last and first<end-1 and 0<=begin<first<end<len(ops):
        if cache is None:cache={}
        sites=cache.setdefault('absolute_sites',{})
        if (begin,end) not in sites:
            sites[begin,end]=_absolute_sites(ops,begin,end) if end<_first_text_clip(ops,cache) else {}
        matrix=sites[begin,end].get(first)
        if matrix is not None:
            return first-1,[matrix],[]
    if end > 32768 or end - begin > 4096:
        return None
    # A font selection between Tm and the first show does not advance either
    # matrix. Insert after Tf so the resumed line still inherits that font.
    positioned = first - 1
    while positioned > begin and ops[positioned][1] == b'Tf':
        positioned -= 1
    if ops[positioned][1] not in (b'Tm', b'Td', b'TD'):
        return None
    # Restrict to conventional positioned text. Marked content, graphics saves,
    # clipping modes, nondefault text state and ExtGState may span the split.
    if any(op in (b'BMC', b'BDC', b'gs', b'Tr', b'Ts', b'Tz', b'Tw', b'Tc', b'"') for _, op in ops[:end]):
        return None
    if any(op not in (b'Tf', b'Tm', b'Td', b'TD', b'Tj', b'TJ') for _, op in ops[begin + 1:end]):
        return None
    if any(op in (b'Tj', b'TJ') and i not in selected
           for i, (_, op) in enumerate(ops[first:last + 1], first)):
        return None
    if not any(op in (b'Tj', b'TJ') for _, op in ops[last + 1:end]):
        return None
    # Only font and leading can change in the remainder of this simple BT.
    # Give the isolated Form exactly the state it formerly inherited after ET.
    form_state = {}
    for args, op in ops[first:end]:
        if op == b'Tf':
            form_state[b'Tf'] = args
        elif op == b'TD':
            form_state[b'TL'] = [FloatObject(-args[1])]
    # BT initializes both matrices. At this line-start boundary Tm == Tlm.
    # Replay original positioning exactly, converting TD to Td so that the
    # already-active leading survives. No font metrics or advances are guessed.
    replay = [(args, b'Td' if op == b'TD' else op) for args, op in ops[begin + 1:first]
              if op in (b'Tm', b'Td', b'TD')]
    return first - 1, replay, [(args, op) for op, args in form_state.items()]
