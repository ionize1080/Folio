"""Protect independently painted pronunciation labels on paragraph reflow."""
import base64, math, re

LATIN = re.compile(r'^[A-Za-z\u00c0-\u024f\u0300-\u036f\u02c7\u02c9-\u02cb\s]+$')
MATH_FACE = re.compile(r'^(?:[A-Z]{6}\+)?(?:CMMI\d+|KaTeX_Math-(?:Bold)?Italic|LatinModernMath|CambriaMath)(?:-Identity-H)?$',re.I)


def _em(o):
    return o.get('size',0)*math.hypot(*o.get('matrix',[1,0,0,1])[2:4])


def _separate_row(label, objects, em):
    """A math index or a row of aligned column labels belongs to that row."""
    face=label.get('labelFont') or label.get('fontOriginalName') or label.get('fontName')
    text=label.get('text','').strip()
    if not face or not em or not re.fullmatch('[A-Za-z]',text):
        return False
    left,bottom,_,_=label['bounds']
    if MATH_FACE.fullmatch(face):
        for obj in objects:
            if obj['type']!='text' or obj is label:continue
            _,y,right,_=obj['bounds']
            if (-.25*em <= left-right <= .35*em and abs(y-bottom)<=.65*em
                    and _em(obj)>em*1.05 and re.search(r'[A-Za-z0-9Α-Ωα-ω)\]]$',obj.get('text','').strip())):
                return True
    if not text.isupper():return False
    headings=set()
    for obj in objects:
        if obj['type']!='text' or abs(obj['bounds'][1]-bottom)>.12*em:continue
        tag=obj.get('labelFont') or obj.get('fontOriginalName') or obj.get('fontName')
        name=obj.get('text','').strip()
        if tag==face and abs(_em(obj)-em)<=.05*em and re.fullmatch('[A-Z]{1,4}',name):
            headings.add(name)
    return len(headings)>=4 and any(len(s)>1 for s in headings)


def anchors(objects, indices, height, page_cache=None):
    # These geometric limits match src/ruby-anchors.mjs.
    if page_cache is None:
        page_cache = {}
    if 'rubySources' not in page_cache:
        page_cache['rubySources'] = {o['index']:o for o in objects}
    selected = page_cache['rubySources']
    bases = [{**g,'em':(o.get('size',0)*math.hypot(*o.get('matrix',[1,0,0,1])[2:4])) or max(g['w'],g['h'])}
             for i in sorted(indices) if i in selected for o in (selected[i],) for g in o.get('glyphs', [])
             if any(0x3400 <= ord(c) <= 0x9fff or 0x20000 <= ord(c) <= 0x3134f for c in g.get('text', ''))
             and g['w'] >= 2]
    bases = [g for g in bases if g['em'] >= 7]
    if not bases:
        return []
    result = []
    if 'rubyLabels' not in page_cache:
        page_cache['rubyLabels'] = [o for o in objects if o['type']=='text'
                                    and 0 < len(text:=o.get('text','').strip()) <= 12 and LATIN.fullmatch(text)]
    for o in page_cache['rubyLabels']:
        if o['index'] in indices:
            continue
        x0, bottom, x1, top = o['bounds']
        y0, y1 = height-top, height-bottom
        width, h, center = x1-x0, y1-y0, (x0+x1)/2
        if h < 2.5 or width <= 0:
            continue
        # A Latin cell label on the preceding row may have much shorter
        # ink than a Han glyph despite sharing its full body text size.
        label_em = o.get('size',0)*math.hypot(*o.get('matrix',[1,0,0,1])[2:4])
        matches = [g for g in bases if label_em < g['em']*.95 and h <= g['em']*.85 and width <= g['em']*2.5
                   and g['y']-g['em']*.8 <= y1 <= g['y']+.5
                   and abs(center-g['x']-g['w']/2) <= g['em']*.6]
        if matches and not _separate_row(o,objects,label_em):
            base=min(matches, key=lambda g: abs(center-g['x']-g['w']/2))
            result.append({**base,'labelIndex':o['index']})
    return result


def _place(page, objects, indices, old, label, dx):
    """Move a single independent paint, never re-encode its pinyin glyphs."""
    if (not label.get('styleEditable') or label.get('clipBounds') or label.get('formScope')
            or label.get('tagEditProtection') or label.get('renderMode') != 0):
        return
    if not isinstance(dx,(int,float)) or not math.isfinite(dx) or abs(dx)>2*old['em']:
        return
    x0,y0,x1,y1=label['bounds']
    x0+=dx;x1+=dx
    if (x0<float(page.cropbox.left) or y0<float(page.cropbox.bottom)
            or x1>float(page.cropbox.right) or y1>float(page.cropbox.top)):
        return
    for o in objects:
        if o is label or o['index'] in indices:continue
        left,bottom,right,top=o['bounds']
        if min(x1,right)-max(x0,left)>.25 and min(y1,top)-max(y0,bottom)>.25:
            return
    matrix=list(label['matrix'])
    matrix[4]+=dx
    return {'type':'text','index':label['index'],'signature':label['signature'],
            'objectStyle':{},'matrix':matrix}


def _follow(page, objects, indices, old, label, painted, action):
    matches=[(x,y) for text,x,y in painted if text==old['text']]
    if len(matches)!=1 or sum(g.get('text')==old['text'] for o in objects if o['index'] in indices
                              for g in o.get('glyphs',[]))!=1:
        return
    x,y=matches[0]
    dx=x-old['originX']
    expected=action.get('dx')
    if (not isinstance(expected,(int,float)) or not math.isfinite(expected) or abs(dx-expected)>.25
            or abs(y-old['baseline'])>.75):
        return
    return _place(page,objects,indices,old,label,dx)


def validate(page, objects, indices, flow, *, page_cache=None, edits=()):
    required = anchors(objects, indices, float(page.mediabox.height), page_cache)
    if not required:
        return []
    model = flow.get('model') or {}
    painted = []
    if model.get('text'):
        raw = base64.b64decode(flow.get('fragment', ''), validate=True)
        if len(raw) > 32*1024*1024:
            raise ValueError('排版片段过大')
        import fitz
        with fitz.open(stream=raw, filetype='pdf') as document:
            if len(document) != 1:
                raise ValueError('排版片段须为单页')
            left = float(page.cropbox.left)
            top = float(page.mediabox.height)-float(page.cropbox.top)
            painted = [(chr(c[0]), c[2][0]+left, c[2][1]+top)
                       for span in document[0].get_texttrace() for c in span['chars']]
    # Decisions belong to the specific source label and edited paragraph.
    # A general preview/ignore-conflicts flag must never authorize this.
    decision=flow.get('ruby') or {}
    actions=decision.get('labels',[]) if decision.get('text')==model.get('text') else []
    moves=[]
    for old in required:
        if any(text == old['text'] and abs(x-old['originX']) <= .75 and abs(y-old['baseline']) <= .75
               for text, x, y in painted):
            continue
        label=next(o for o in objects if o['index']==old['labelIndex'])
        action=next((a for a in actions if a.get('index')==label['index'] and
                     a.get('signature')==label.get('signature') and a.get('base')==old['text']),{})
        if action.get('action')=='keep' and 'dx' not in action:continue
        if action.get('action') in ('follow','keep'):
            # A subsequent explicit edit of the label owns its placement,
            # including while that label is hidden for its editor backdrop.
            if any(e is not flow and (e.get('index')==label['index'] or
                   any(src.get('index')==label['index'] for src in e.get('sources',[]))) for e in edits):
                continue
            move=(_follow(page,objects,indices,old,label,painted,action)
                  if action['action']=='follow' else _place(page,objects,indices,old,label,action['dx']))
            if move:
                moves.append(move)
                continue
        raise ValueError('“'+old['text']+'”上方有独立注音，本次排版会使注音错位；请保留该字原位，草稿已保留')
    return moves
