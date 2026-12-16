"""Preserve vertical Type 0 shows in their original PDF writing system.

The PDF text origin is the pen in writing mode 1. A glyph's horizontal
origin is offset by (-v1x, -v1y) in text space. Neither the ink bounds from a
fallback renderer nor the horizontal /DW alone determine the next pen.
"""
from functools import lru_cache
import math
import re

from pypdf.generic import ByteStringObject, FloatObject, NameObject, NumberObject, TextStringObject


_CMAP = re.compile(r"/Uni(?:JIS(?:2004)?|GB|CNS|KS)-(?:UTF16|UCS2)-V\Z")
_FAILURES = (ValueError, TypeError, OverflowError, KeyError, IndexError, AttributeError, RuntimeError)


def vertical_font(font):
    encoding = font.get('/Encoding')
    if font.get('/Subtype') != '/Type0':
        return False
    if hasattr(encoding, 'get_object'):
        encoding = encoding.get_object()
    if isinstance(encoding, NameObject):
        return encoding == '/V' or encoding.endswith('-V')
    return isinstance(encoding, dict) and encoding.get('/WMode') == 1


@lru_cache(maxsize=16)
def _cmap(name):
    # Only bundled predefined CMaps can be selected, never a file or path.
    if not _CMAP.fullmatch(name):
        raise ValueError('非预定义竖排 Unicode CMap')
    import fitz
    return fitz.mupdf.pdf_load_system_cmap(name[1:])


def _values(array, count):
    """Read both CID range formats without expanding a sparse range."""
    if hasattr(array, 'get_object'):
        array = array.get_object()
    if not isinstance(array, (list, tuple)) or len(array) > 131072:
        raise ValueError('无效 CID 度量')
    segments = []
    pos = 0
    while pos < len(array):
        first, item = int(array[pos]), array[pos+1]
        pos += 2
        if hasattr(item, 'get_object'):
            item = item.get_object()
        if isinstance(item, list):
            if len(item) % count:
                raise ValueError('不完整 CID 度量')
            last = first + len(item)//count - 1
            data, stride = item, count
        else:
            last = int(item)
            data, stride = array[pos:pos+count], 0
            pos += count
        if (first < 0 or last < first or last > 65535 or len(data) < count or
                (segments and first <= segments[-1][1])):
            raise ValueError('无效 CID 度量范围')
        segments.append((first, last, data, stride))

    def lookup(cid, fallback):
        from bisect import bisect_right
        j = bisect_right(segments, cid, key=lambda row:row[0]) - 1
        if j < 0 or segments[j][1] < cid:
            return fallback
        first, _, data, stride = segments[j]
        offset = (cid-first)*stride
        return tuple(float(v) for v in data[offset:offset+count])
    return lookup


class Metrics:
    def __init__(self, font):
        if font.get('/Subtype') != '/Type0':
            raise ValueError('竖排文字需要复合字体')
        self.cmap = _cmap(str(font['/Encoding']))
        cid = font['/DescendantFonts'][0].get_object()
        self.width = _values(cid.get('/W', []), 1)
        self.vertical = _values(cid.get('/W2', []), 3)
        self.dw = float(cid.get('/DW', 1000))
        self.vy, self.advance = map(float, cid['/DW2'] if '/DW2' in cid else (880, -1000))
        self.default = self.checked((-self.advance, self.dw/2, self.vy))

    @staticmethod
    def checked(values):
        if any(not math.isfinite(v) or abs(v)>10000 for v in values) or values[0] < 0:
            raise ValueError('竖排字距无效')
        return values

    def measure(self, ch):
        import fitz
        if not 32 <= ord(ch) <= 65535 or 0xd800 <= ord(ch) <= 0xdfff:
            raise ValueError('字符超出竖排 CMap 范围')
        cid = fitz.mupdf.pdf_lookup_cmap(self.cmap, ord(ch))
        if cid <= 0:
            raise ValueError('原竖排 CMap 未覆盖字符')
        width, = self.width(cid, (self.dw,))
        step, vx, vy = self.vertical(cid, (self.advance, width/2, self.vy))
        return self.checked((-step, vx, vy))


def show_text(op):
    args, operator = op
    if operator != b'Tj' or len(args) != 1 or not isinstance(args[0], (TextStringObject, bytes)):
        raise ValueError('需要独立竖排文字')
    data = args[0].original_bytes if isinstance(args[0], TextStringObject) else bytes(args[0])
    return data.decode('utf-16-be')


def _matches(text, obj, font):
    observed = obj.get('text','').rstrip(' ')
    if observed == text.rstrip(' '):
        return True
    # PDFium can return an empty string for a column whose fallback glyphs
    # all have zero horizontal ink. Only a predefined Unicode CMap with its
    # corresponding Adobe collection can establish the omitted characters.
    if observed or '/ToUnicode' in font or obj.get('renderMode') not in (0,2):
        return False
    cid = font['/DescendantFonts'][0].get_object()
    info = cid['/CIDSystemInfo']
    ordering = {'JIS':'Japan1','GB':'GB1','CNS':'CNS1','KS':'Korea1'}
    name = str(font['/Encoding'])
    return (bool(_CMAP.fullmatch(name)) and info.get('/Registry')=='Adobe' and
            any(name.startswith('/Uni'+k) and info.get('/Ordering')==v for k,v in ordering.items()))


def inspect_column(font, obj, entry, stream, state, height, cache):
    """Prefer normative vertical metrics to synthetic horizontal ink boxes."""
    try:
        key = state['font']
        if (height is None or not entry.get('single') or entry.get('semanticScopes') or
                obj.get('renderMode') not in (0, 1, 2) or state.get('charSpacing') or
                state.get('wordSpacing') or state.get('rise') or state.get('horizontalScale') != 100):
            return
        if key not in cache:
            cache[key] = None
            cache[key] = Metrics(font)
        metrics = cache[key]
        if metrics is None:
            return
        text = show_text(stream.operations[entry['at']])
        if not text or len(text)>100000 or not _matches(text,obj,font):
            return
        a,b,c,d,x,y = obj['matrix']
        size = obj['size']*d
        if (not .01<=size<=1296 or a<=0 or abs(a-d)>d*.00001 or
                max(abs(b),abs(c))>d*.00001):
            return
        pen = height-y
        values = {ch:metrics.measure(ch) for ch in set(text)}
        glyphs = []
        for ch in text:
            advance, vx, vy = values[ch]
            left = x - size*vx/1000
            baseline = pen + size*vy/1000
            glyphs.append(dict(text=ch,originX=left,baseline=baseline,
                               x=left,y=pen,w=size,h=size))
            pen += size*advance/1000
        # These boxes are for the interactive text layer. The worker retains
        # the raw PDFium source signature for authorization at write time.
        obj.update(text=text, glyphs=glyphs,
                   bounds=[min(g['x'] for g in glyphs),height-glyphs[-1]['y']-size,
                           max(g['x'] for g in glyphs)+size,y],
                   verticalMetrics={'values':values,'default':metrics.default})
    except _FAILURES:
        return


def _style_runs(model, original, default_color):
    glyphs = original['glyphs']
    first = glyphs[0]['style']
    if any(g['style'].get('fontKey') != first.get('fontKey') for g in glyphs):
        return
    end = 0
    text = model['text']
    spans = []
    for run in model.get('runs') or [dict(start=0,end=len(text))]:
        if not end == run['start'] < run['end'] <= len(text):
            return
        for key in ('size','fontKey','wordSpacing','charSpacing','horizontalScale'):
            default = 100 if key == 'horizontalScale' else None if key == 'fontKey' else 0
            if run.get(key,model.get(key,default)) != first.get(key,default):
                return
        for key in ('italic','syntheticItalic'):
            if bool(run.get(key,model.get(key))) != bool(first.get(key)):
                return
        if any(run.get(k,model.get(k)) not in (None, first.get('fontKey'))
               for k in ('cjkFontKey','latinFontKey')):
            return
        color = run.get('color',model.get('color'))
        if not re.fullmatch('#[0-9A-Fa-f]{6}', color):
            return
        color = None if color.lower()==default_color else color.lower()
        bold = bool(run.get('bold', model.get('bold')))
        if first.get('fontBold') and not bold:
            return
        style = (color, bold and not first.get('fontBold'))
        part = text[end:run['end']]
        if spans and spans[-1][0]==style:
            spans[-1] = style, spans[-1][1]+part
        else:
            spans.append((style,part))
        end = run['end']
    if end == len(text):
        return spans


def _owned_column(ops, entries):
    """Only replace exact generated q/BT/Tf/Tm/[rg]/Tj/ET/Q sequences."""
    scope = entries[0].get('flowScope')
    if not scope or len(entries)!=scope['count'] or any(e.get('flowScope')!=scope for e in entries):
        return
    i, end = scope['at'], scope['end']
    args, op = ops[i]
    if op!=b'BDC' or len(args)!=2 or args[0]!='/FolioParagraph':
        return
    color = args[1].get('/FolioColumnInk')
    if not isinstance(color,str) or not re.fullmatch('#[0-9a-f]{6}', color):
        return
    mode = args[1].get('/FolioColumnMode')
    if mode not in (0,2) or set(args[1]) != {'/FolioText','/FolioColumnInk','/FolioColumnMode'}:
        return
    at = i+1
    for e in entries:
        if [op for _,op in ops[at:at+4]] != [b'q',b'BT',b'Tf',b'Tm']:
            return
        if ops[at+2] != ops[i+3] or ops[at+3][0][:4] != ops[i+4][0][:4]:
            return
        at += 4
        for op in (b'rg',b'RG',b'w',b'Tr'):
            if ops[at][1]==op:
                at += 1
        if e['at']!=at or [op for _,op in ops[at:at+3]]!=[b'Tj',b'ET',b'Q']:
            return
        at += 3
    if at == end and ops[end][1]==b'EMC':
        return i, end, color, mode


def patch_column(page, stream, entries, descriptions, model):
    """Reuse verified CMap codes and graphics state, including pattern fills.

    Only a terminal, absolute Tm show can change advance without moving a
    later show. Colored ranges use independent text objects outside the
    original BT/ET, so both the inherited pattern and its local origin survive.
    """
    try:
        original = model.get('originalLayout')
        text = model.get('text')
        if (not original or not text or not entries or len(text)>100000 or
                model.get('writingMode')!='vertical-rl' or model.get('rotation') or
                model.get('layoutMode')=='reflow' or model.get('frames') or
                model.get('behindPage') or model.get('layerOrder') is not None or
                model.get('cell') or model.get('columns',1)!=1 or model.get('fittedInk') or
                any(model.get(k)!=v for k,v in original.get('settings',{}).items()) or
                any(abs(model['frame'][k]-original['frame'][k])>.01 for k in ('x','y','width','height'))):
            return
        if any(not e.get('single') or e.get('semanticScopes') or e.get('structureScopes') or
               e.get('clipBounds') or e.get('formScope') is not None or e.get('complexGraphics')
               for e in entries):
            return
        ops = stream.operations
        first = entries[0]
        at = first['at']
        old = [show_text(ops[e['at']]) for e in entries]
        if ''.join(old)!=original.get('text'):
            return
        if 'flowGroup' in first:
            owner = _owned_column(ops, entries)
            if not owner:
                return
            start, end, default_color, base_mode = owner
        else:
            if len(entries)!=1 or first['end']!=at+1:
                return
            start = end = at
            default_color = '#' + ''.join('%02x'%v for v in descriptions[0]['fill'][:3])
            base_mode = descriptions[0]['renderMode']
            if base_mode not in (0,2):
                return
        spans = _style_runs(model, original, default_color)
        if not spans:
            return
        # A simple local text matrix is necessary when restarting the pen
        # for a colored range. Never replay arbitrary surrounding operators.
        before = ops[first['begin']+1:at]
        if not before or before[-1][1] not in (b'Tm',b'rg',b'RG',b'w',b'Tr'):
            return
        tf = next(args for args,op in reversed(before) if op==b'Tf')
        tm = next(args for args,op in reversed(before) if op==b'Tm')
        if (len(tf)!=2 or len(tm)!=6 or float(tf[1])<=0 or
                any(op in (b'Td',b'TD',b'T*',b'Tc',b'Tw',b'Ts',b'Tz',b'cm') for _,op in before)):
            return
        font = page['/Resources']['/Font'][tf[0]]
        metrics = Metrics(font)
        if any(not _matches(s,d,font) for s,d in zip(old,descriptions)):
            return
        # Subsets and explicit ToUnicode maps can omit arbitrary codes. New
        # characters then require the ordinary measured fallback-font path.
        if set(text).difference(original['text']):
            cid = font['/DescendantFonts'][0].get_object()
            fd = cid['/FontDescriptor'] if '/FontDescriptor' in cid else {}
            if ('/ToUnicode' in font or '/CIDToGIDMap' in cid or
                    any(k in fd for k in ('/FontFile','/FontFile2','/FontFile3'))):
                return
        widths = {ch:metrics.measure(ch)[0] for ch in set(text)}
        def show(s):
            return [ByteStringObject(s.encode('utf-16-be'))], b'Tj'
        if start==at and len(spans)==1 and spans[0][0]==(None,base_mode==2):
            return {at:[show(text)]}
        from text_semantics import paragraph_operations
        parts = []
        shift = 0
        for (color,bold),part in spans:
            pos = list(tm)
            for k in (4,5):
                pos[k] = FloatObject(float(tm[k])-float(tm[k-2])*shift)
            parts.extend([([],b'q'),([],b'BT'),(tf,b'Tf'),(pos,b'Tm')])
            def rgb(value):
                return [FloatObject(int(value[j:j+2],16)/255) for j in (1,3,5)]
            if color is not None:
                parts.append((rgb(color),b'rg'))
            if bold and (color is not None or base_mode==0):
                parts.append((rgb(color or default_color),b'RG'))
            if bold and base_mode==0:
                parts.append(([FloatObject(float(tf[1])*.025)],b'w'))
            if bold != (base_mode==2):
                parts.append(([NumberObject(2 if bold else 0)],b'Tr'))
            parts.extend([show(part),([],b'ET'),([],b'Q')])
            shift += sum(widths[ch] for ch in part)*float(tf[1])/1000
        out = paragraph_operations(parts,text)
        out[0][0][1][NameObject('/FolioColumnInk')] = TextStringObject(default_color)
        out[0][0][1][NameObject('/FolioColumnMode')] = NumberObject(base_mode)
        if start==at:
            out = [([],b'ET'),([NameObject('/FolioOwnedContent')],b'BMC')] + out + [([],b'EMC'),([],b'BT')]
        return {i:out if i==start else [] for i in range(start,end+1)}
    except (*_FAILURES, StopIteration):
        return
