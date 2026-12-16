"""Rebuild Type1 mappings with original cubic outlines and separate review hints."""
import hashlib, io, json, tempfile, os, re, sys
from collections import OrderedDict
from pathlib import Path
sys.path.insert(0,str(Path(__file__).parent/'vendor'))

_restored = OrderedDict()
_MAX_BYTES = 16 * 1024**2


_DELIMITER = re.compile(r'((?:paren|brace|bracket|floor|ceiling)(?:left|right))(?:big|Big|bigg|Bigg)')
_CORNERS = {'ceilingleft':'⌈','ceilingright':'⌉','floorleft':'⌊','floorright':'⌋'}
_REVIEW = '根据内嵌字体中的字形名称恢复了符号，请在应用前核对。'
# AMS and Latin Modern glyph names not covered by AGL. Limit the aliases to
# the corresponding families and embedded names, never a byte position alone.
_TEX_SYMBOLS = (
    (re.compile(r'MSAM\d+'), {'squaresolid':'■','squaresmallsolid':'⋅',
                             'forcesbar':'⊪','satisfies':'⊨','circleminus':'⊖'}),
    (re.compile(r'MSBM\d+'), {'epsiloninv':'϶'}),
    (re.compile(r'(?:LMMathSymbols\d+-Regular|CMSY\d+)'),
        {'equivasymptotic':'≍','negationslash':'\u0338'}),
    (re.compile(r'LMRoman\d+-Regular'), {'hyphendbl.alt':'⹀'}),
)


def _symbols(name):
    family=name.split('+')[-1]
    return next((aliases for pattern,aliases in _TEX_SYMBOLS if pattern.fullmatch(family)),{})


def cff_symbols(blob,name,face,coverage):
    """Resolve a Type1C built-in encoding only with an unambiguous charset."""
    symbols=_symbols(name)
    if not symbols or blob[:1]!=b'\x01':return None,{}
    from browser_fonts import read_cff
    _,top=read_cff(blob)
    if hasattr(top,'ROS') or not isinstance(top.Encoding,list):return None,{}
    gids={glyph:gid for gid,glyph in enumerate(top.charset)}
    if len(gids)!=len(top.charset):return None,{}
    mapping={cp:face.has_glyph(cp) for cp in coverage}
    hints={}
    for i,glyph in enumerate(top.Encoding[:256]):
        if glyph not in symbols or not gids.get(glyph):continue
        scalar=symbols[glyph]
        if mapping.setdefault(ord(scalar),gids[glyph])!=gids[glyph]:
            return None,{}
        hints[i]=scalar
    return (mapping,hints) if hints else (None,{})


def suggest_delimiter(obj,entry,operation,hints):
    """Relabel exact source bytes, never a tagged or substituted range."""
    if (not obj.get('flowEditable') or not obj.get('fontKey') or
            entry.get('semanticScopes') or entry.get('structureScopes') or
            'flowGroup' in entry or obj.get('renderMode') not in (0,2)):
        return
    from cid_variants import identity_codes
    codes=list(identity_codes(operation,True))
    glyphs=obj.get('glyphs',())
    text=obj.get('text','')
    if not codes or len(text)<len(glyphs) or text[len(glyphs):].strip(' '):
        return
    # A generated inter-word space has no ink or advance in the glyph list.
    # Skip it only when the show contains no space bytes and counts agree.
    indices=range(len(glyphs))
    if len(codes)!=len(glyphs) and 32 not in codes:
        indices=[i for i,g in enumerate(glyphs) if not
                 (g.get('text')==text[i]==' ' and g.get('w')==g.get('h')==0)]
    if len(indices)!=len(codes):return
    changes={}
    for code,i in zip(codes,indices):
        glyph=glyphs[i]
        if text[i]!=glyph.get('text'):return
        if code not in hints:continue
        if text[i]==hints[code]:continue
        if (text[i]!=chr(code) or not (glyph.get('w',0)>0 and glyph.get('h',0)>0)):
            return
        changes[i]=hints[code]
    if not changes:
        return
    new=list(text)
    for i,value in changes.items():
        new[i]=glyphs[i]['text']=value
    obj.update(text=''.join(new),outlineInferred=True,fontFallback=_REVIEW)


def restore_type1(blob,unicode_map,name,segments=None,pdf_encoding=None,*,code_gids=None,code_hints=None,code_map=None):
    """Reuse converted outlines without retaining any PDF reader or source."""
    encoding = pdf_encoding.get_object() if hasattr(pdf_encoding, 'get_object') else pdf_encoding
    if isinstance(encoding, dict):
        # The same program may have a different Differences array on every
        # page. Include resets and glyph names in source order.
        encoding = (encoding.get('/BaseEncoding'), [
            int(v) if isinstance(v, int) else str(v)
            for v in encoding.get('/Differences', [])
        ])
    mapping = None if unicode_map is None else [
        (k, v) for k, v in unicode_map.items()
        if isinstance(k, str) and len(k) == 1 and isinstance(v, str)
    ]
    metadata = json.dumps([name, segments, encoding, mapping,code_hints is not None], ensure_ascii=True).encode('ascii')
    key = (hashlib.sha256(blob).digest(), hashlib.sha256(metadata).digest())
    if key in _restored:
        _restored.move_to_end(key)
        program, coverage, gids, hints, resolved = _restored[key]
        if code_map is not None:code_map.update(resolved)
        if code_gids is not None:code_gids.update(gids)
        if code_hints is not None:code_hints.update(hints)
        return program, set(coverage)
    hints={}
    program, coverage, gids, resolved = _convert(blob, unicode_map, name, segments, pdf_encoding,
                                                 hints if code_hints is not None else None)
    if code_map is not None:code_map.update(resolved)
    if code_gids is not None:code_gids.update(gids)
    if code_hints is not None:code_hints.update(hints)
    if len(program) <= _MAX_BYTES:
        _restored[key] = program, frozenset(coverage), gids, hints, resolved
        while len(_restored) > 48 or sum(len(v[0]) for v in _restored.values()) > _MAX_BYTES:
            _restored.popitem(last=False)
    return program, coverage


def _convert(blob,unicode_map,name,segments,pdf_encoding,hints):
    from fontTools.t1Lib import T1Font
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.t2CharStringPen import T2CharStringPen
    if segments and not blob.startswith(b'\x80\x01'):
        a,b,c=segments
        # A PDF FontFile may deliberately omit the PFA padding/trailer. Accept
        # that form only when the descriptor lengths bound the entire program.
        if c==0 and a>0 and b>0 and a+b==len(blob) and b'eexec' in blob[max(0,a-64):a]:
            blob+=b'\n'+b'0'*512+b'\ncleartomark\n'
    with tempfile.NamedTemporaryFile(suffix='.pfa',delete=False) as f:
        f.write(blob);path=f.name
    try:
        font=T1Font(path)
        try:font.parse()
        except KeyError as error:
            # Subrs is optional when no charstring calls a local subroutine.
            # fontTools has already parsed the dictionary at this point, but
            # has not decrypted any charstring. Resume that bounded step.
            if error.args!=('Subrs',):raise
            from fontTools.misc import eexec,psCharStrings
            private=font.font['Private'];subrs=private.setdefault('Subrs',[])
            length=private.get('lenIV',4)
            if length<0:raise ValueError('Unsupported Type1 lenIV')
            for glyph,data in list(font.font['CharStrings'].items()):
                decoded,_=eexec.decrypt(data,4330)
                font.font['CharStrings'][glyph]=psCharStrings.T1CharString(decoded[length:],subrs=subrs)
            del font.data
    finally:os.unlink(path)
    matrix=font['FontMatrix']
    if any(abs(a-b)>1e-8 for a,b in zip(matrix,[.001,0,0,.001,0,0])):raise ValueError('Nonstandard Type1 matrix')
    glyphs=font.getGlyphSet();order=['.notdef']+[g for g in glyphs if g!='.notdef'];encoding=list(font['Encoding']);cmap={}
    # PDF Differences override the font program's built-in encoding. TeX
    # subsets commonly place ff at code 11 even when the program does not.
    if pdf_encoding:
        if hasattr(pdf_encoding,'get_object'):pdf_encoding=pdf_encoding.get_object()
        base=pdf_encoding.get('/BaseEncoding') if isinstance(pdf_encoding,dict) else pdf_encoding
        if base:
            if str(base)=='/StandardEncoding':
                from fontTools.encodings.StandardEncoding import StandardEncoding
                encoding=list(StandardEncoding)
            else:
                from pypdf._codecs import charset_encoding
                from fontTools.agl import UV2AGL
                if str(base) not in charset_encoding:raise ValueError('Unsupported Type1 PDF encoding')
                encoding=[UV2AGL.get(ord(c),'.notdef') if len(c)==1 else '.notdef' for c in charset_encoding[str(base)]]
        if isinstance(pdf_encoding,dict):
            index=0
            for value in pdf_encoding.get('/Differences',[]):
                if isinstance(value,int):index=value
                else:
                    if 0<=index<len(encoding):encoding[index]=str(value).removeprefix('/')
                    index+=1
    if unicode_map is None:
        from fontTools.agl import toUnicode
        unicode_map={chr(i):u for i,g in enumerate(encoding)
                     if g in glyphs and g!='.notdef' and (u:=toUnicode(g))}
    if hints is not None:
        # TeX extension programs often map only some sizes of a delimiter.
        # Do not infer from the byte value or replace any existing ToUnicode.
        # Preserve each outline by GID, even for multiple sizes of one bracket.
        from fontTools.agl import toUnicode
        symbols=_symbols(name)
        for i,g in enumerate(encoding[:256]):
            if chr(i) in unicode_map or g not in glyphs:continue
            if g in symbols:
                hints[i]=symbols[g]
                continue
            match=_DELIMITER.fullmatch(g)
            if match:
                scalar=_CORNERS.get(match[1]) or toUnicode(match[1])
                if scalar in ('(',')','{','}','[',']','⌈','⌉','⌊','⌋'):hints[i]=scalar
        if hints:
            unicode_map={**{chr(i):s for i,s in hints.items()},**unicode_map}
    from ligatures import mapped_scalar
    glyph_ids={name:gid for gid,name in enumerate(order)}
    gids={}
    for code,char in unicode_map.items():
        if not isinstance(code,str) or len(code)!=1 or not isinstance(char,str):continue
        # ToUnicode often expands Type1 ligatures to multiple logical scalars.
        # Keep a verified Unicode ligature glyph so colocated scalars can be
        # painted once with their original outline and ActualText (e.g. ff).
        char=mapped_scalar(char)
        if len(char)!=1:continue
        n=ord(code)
        if n<len(encoding) and encoding[n] in glyphs and encoding[n]!='.notdef':
            cmap[ord(char)]=encoding[n]
            gids[n]=glyph_ids[encoding[n]]
    if not cmap:raise ValueError('No verified Unicode mapping')
    chars={};metrics={}
    for g in order:
        pen=T2CharStringPen(None,glyphs);glyphs[g].draw(pen);width=round(glyphs[g].width)
        pen.width=width;chars[g]=pen.getCharString();metrics[g]=(width,0)
    fb=FontBuilder(1000,isTTF=False);fb.setupGlyphOrder(order);fb.setupCharacterMap(cmap)
    fb.setupHorizontalMetrics(metrics);fb.setupHorizontalHeader(ascent=1000,descent=-250)
    ps='FolioRestored-'+''.join(c for c in name.split('+')[-1] if c.isalnum())[:45]
    info=font.font.get('FontInfo',{});weight=str(info.get('Weight','Regular'))
    angle=float(info.get('ItalicAngle',0));bold=any(v in weight.lower() for v in ('bold','demi','black'));italic=bool(angle)
    style=' '.join(v for v,on in [('Bold',bold),('Italic',italic)] if on) or 'Regular'
    fb.setupNameTable({'familyName':name.split('+')[-1],'styleName':style,'uniqueFontIdentifier':ps,'fullName':name.split('+')[-1],'psName':ps})
    fb.setupOS2(sTypoAscender=1000,sTypoDescender=-250,usWinAscent=1100,usWinDescent=300,usWeightClass=700 if bold else 400,fsSelection=(32 if bold else 0)|(1 if italic else 0)|(64 if not bold and not italic else 0))
    fb.setupPost(italicAngle=angle);fb.setupCFF(ps,{'FullName':name.split('+')[-1],'FamilyName':name.split('+')[-1],'Weight':weight,'ItalicAngle':angle},chars,{})
    fb.font['head'].macStyle=(1 if bold else 0)|(2 if italic else 0)
    fb.font.recalcTimestamp=False
    fb.font['head'].created=fb.font['head'].modified=2082844800
    out=io.BytesIO();fb.save(out)
    return out.getvalue(),set(cmap),gids,{chr(i):unicode_map[chr(i)] for i in gids}
