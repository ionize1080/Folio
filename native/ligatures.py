"""Restore only known source ligatures split into colocated logical scalars.

Keep logical offsets separate for selection. This is not general shaping: new
text with distinct origins is always painted as separately positioned glyphs.
"""
LIGATURES={'ffi':'\ufb03','ffl':'\ufb04','ff':'\ufb00','fi':'\ufb01','fl':'\ufb02','st':'\ufb06'}
FIELDS=('fontKey','path','size','scale','color','rotation','bold','italic','fontBold','fontItalic','strokeWidth')

def variation_selector(char):
    return len(char)==1 and (0xfe00<=ord(char)<=0xfe0f or 0xe0100<=ord(char)<=0xe01ef)

def mapped_scalar(text):
    """A single PDF code may identify a base plus its variation selector."""
    if (len(text)==2 and variation_selector(text[1]) and not variation_selector(text[0])
            and text[0].isprintable() and not text[0].isspace()):
        return text[0]
    return LIGATURES.get(text,text)

def split_suffix(glyphs, mapping, index, coverage):
    """A legacy code can survive deletion of the first letter of a ligature.

    Keep it with the surviving final letter, never with an inserted or
    unrelated neighbour. Verify the complete original cluster first.
    """
    if not 1<=index<len(mapping) or mapping[index] is None or mapping[index-1]!=mapping[index]-1:
        return False
    end=mapping[index]
    if not 0<=end<len(glyphs) or len(glyphs[end]['text'])!=1 or not 0x80<=ord(glyphs[end]['text'])<=0x9f:
        return False
    for sequence,scalar in LIGATURES.items():
        start=end-len(sequence)
        if start<0 or ord(scalar) not in coverage:
            continue
        _,actual,count=cluster(glyphs,start,coverage)
        if count==len(sequence)+1 and actual==sequence+glyphs[end]['text']:
            return True
    return False

def cluster(glyphs,index,coverage):
    first=glyphs[index]
    if index+1<len(glyphs) and variation_selector(glyphs[index+1]['text']):
        second=glyphs[index+1]
        logical=first['text']+second['text']
        if (mapped_scalar(logical)==first['text'] and ord(first['text']) in coverage
                and not first.get('synthetic') and not second.get('synthetic')
                and first['end']==second['start']
                and all(first.get(k)==second.get(k) for k in FIELDS)
                and abs(first['originX']-second['originX'])<.001
                and abs(first['baseline']-second['baseline'])<.001):
            return first['text'],logical,2
    for text,scalar in LIGATURES.items():
        group=glyphs[index:index+len(text)]
        if len(group)!=len(text) or ''.join(g['text'] for g in group)!=text or ord(scalar) not in coverage:continue
        if any(g.get('synthetic') or any(g.get(k)!=first.get(k) for k in FIELDS)
               or abs(g['originX']-first['originX'])>.001 or abs(g['baseline']-first['baseline'])>.001 for g in group):continue
        if any(a['end']!=b['start'] for a,b in zip(group,group[1:])):continue
        # Some ToUnicode maps append the original C1 code to a ligature
        # (e.g. <8D> -> <FB01008D>). PDFium exposes all three logical
        # characters at one origin. Keep the suffix in ActualText rather
        # than drawing a second, unrelated fallback glyph over the ligature.
        suffix = glyphs[index + len(group)] if index + len(group) < len(glyphs) else None
        if (suffix and len(suffix['text']) == 1 and 0x80 <= ord(suffix['text']) <= 0x9f
                and not suffix.get('synthetic') and suffix['start'] == group[-1]['end']
                and all(suffix.get(k) == first.get(k) for k in FIELDS)
                and abs(suffix['originX'] - first['originX']) <= .001
                and abs(suffix['baseline'] - first['baseline']) <= .001):
            return scalar, text + suffix['text'], len(group) + 1
        return scalar,text,len(group)
    return first['text'],first['text'],1
