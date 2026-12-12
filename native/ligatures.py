"""Restore only known source ligatures split into colocated logical scalars.

Keep logical offsets separate for selection. This is not general shaping: new
text with distinct origins is always painted as separately positioned glyphs.
"""
LIGATURES={'ffi':'\ufb03','ffl':'\ufb04','ff':'\ufb00','fi':'\ufb01','fl':'\ufb02','st':'\ufb06'}
FIELDS=('fontKey','path','size','scale','color','rotation','bold','italic','fontBold','fontItalic','strokeWidth')

def cluster(glyphs,index,coverage):
    first=glyphs[index]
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
