"""Wrap raw CFF into OpenType without substituting outlines or advances.
Chromium FontFace accepts sfnt/WOFF; PDF standard fonts may be raw CFF.
"""
import io,math,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).parent/'vendor'))
BROWSER_READY_VERSION = 4


def _normalize_cff(cff,top,*,wrap=False):
    """Keep graphics and advances intact when wrapping PDF-only CFF subsets."""
    changed=_normalize_cid(top,wrap=wrap)
    # Adobe CFF §7. PDF subsets sometimes put a full display name containing
    # spaces in the Name INDEX. Do not change the separate family names.
    reserved=set("[](){}<>/%")
    for i,name in enumerate(cff.fontNames):
        clean="".join(c for c in name if 33<=ord(c)<=126 and c not in reserved)[:127]
        if not clean:
            clean="FolioCFF"+str(i)
        if name!=clean:
            cff.fontNames[i]=clean
            changed=True
    # Chromium on Windows cannot instantiate some TeX CFF subsets with
    # an explicit zero ExpansionFactor. Omit that one optional private
    # dictionary entry on the derived face. Keep the charstrings and hints.
    for dictionary in [top,*getattr(top,"FDArray",())]:
        private=getattr(dictionary,"Private",None)
        if private and private.rawDict.get("ExpansionFactor")==0:
            del private.rawDict["ExpansionFactor"]
            private.__dict__.pop("ExpansionFactor",None)
            changed=True
    return changed


def _normalize_cid(top, *, wrap=False):
    """Normalize the derived OpenType copy, leaving the source CFF untouched."""
    if not hasattr(top, 'ROS'):
        return False
    changed = False
    # Some TeX subsets include a redundant identity matrix in a Font DICT.
    # The top-level transform already maps the outlines to the em. Windows
    # may reject the face, and PDF viewers can end up drawing blank glyphs
    # if they take the nested identity for the character-space scale.
    if list(top.FontMatrix) == [0.001, 0, 0, 0.001, 0, 0]:
        for fd in getattr(top, 'FDArray', ()):
            if fd.rawDict.get('FontMatrix') == [1, 0, 0, 1, 0, 0]:
                del fd.rawDict['FontMatrix']
                fd.__dict__.pop('FontMatrix', None)
                changed = True
    # MuPDF emits OpenType GIDs as the PDF character codes. Keep GID order,
    # metrics, hinting, subroutines and the FDSelect mapping intact.
    order = top.charset
    renamed = {name: ('.notdef' if not gid else 'cid%05d' % gid)
               for gid, name in enumerate(order)}
    if wrap or any(name != target for name, target in renamed.items()):
        top.CharStrings.charStrings = {renamed[name]: value
                                       for name, value in top.CharStrings.charStrings.items()}
        top.charset = [renamed[name] for name in order]
        top.ROS = ('Adobe', 'Identity', 0)
        top.CIDCount = len(order)
        changed = True
    return changed


def read_cff(blob):
    from fontTools.cffLib import CFFFontSet,CharsetConverter
    cff=CFFFontSet();cff.decompile(io.BytesIO(blob),None);top=cff.topDictIndex[0]
    if 'charset' not in top.rawDict and 'charset' not in top.__dict__:
        # CFF1's omitted charset means the predefined ISOAdobe charset, not
        # an absent Python attribute (fontTools intentionally has no default).
        top.charset=CharsetConverter()._read(top,0)
    if not top.charset:raise ValueError('CFF 字体缺少可核验的字符顺序')
    return cff,top

def cff_units(matrix):
    """Recover integral em units only for an unshifted, uniform FontMatrix."""
    if len(matrix)==6 and all(math.isfinite(v) for v in matrix):
        sx,b,c,sy,x,y=matrix
        if sx==sy and 1/16385 < sx < 1/15 and not (b or c or x or y):
            units=round(1/sx)
            # Decimal CFF operands can round 1/2048 to 0.00048828099.
            if 16<=units<=16384 and abs(sx*units-1)<=1e-5:
                return units
    raise ValueError('此 CFF 字体采用非常规坐标单位')


def opentype(blob,mapping=None):
    if blob[:4] in (b'OTTO',b'\0\1\0\0',b'true'):
        from font_sfnt import normalize,tables,build
        if blob[:4]==b'OTTO':
            parts=tables(blob)
            if b'CFF ' in parts:
                cff,top=read_cff(parts[b'CFF '])
                if _normalize_cff(cff,top):
                    from types import SimpleNamespace
                    out=io.BytesIO();cff.compile(out,SimpleNamespace(recalcBBoxes=False,getGlyphOrder=lambda:top.charset))
                    parts[b'CFF ']=out.getvalue();blob=build(blob[:4],parts)
        return normalize(blob)
    if blob.startswith((b'%!', b'\x80\x01')):
        from type1_restore import restore_type1
        return restore_type1(blob,None,'Embedded Type1')[0]
    if blob[:1]!=b'\x01':raise ValueError('此字体格式尚不能用于快速预览，请使用精排模式')
    import fitz
    from fontTools.fontBuilder import FontBuilder
    from fontTools.ttLib import newTable
    from fontTools.pens.boundsPen import BoundsPen
    cff,top=read_cff(blob)
    _normalize_cff(cff,top,wrap=True)
    order=list(top.charset)
    face=fitz.Font(fontbuffer=blob);cmap={}
    source=mapping if mapping is not None else {cp:face.has_glyph(cp) for cp in face.valid_codepoints()}
    for cp,gid in source.items():
        if 0<gid<len(order):cmap[cp]=order[gid]
    if not cmap:raise ValueError('字体缺少可核验的 Unicode 映射')
    units=cff_units(top.FontMatrix)
    if units!=1000 and any('FontMatrix' in fd.rawDict for fd in getattr(top,'FDArray',[])):
        raise ValueError('此 CFF 字体包含独立的字形变换')
    metrics={}
    from fontTools.misc.arrayTools import unionRect, intRect
    bbox=None
    min_left=min_right=max_extent=None
    for name in order:
        old=top.CharStrings[name];pen=BoundsPen(top.CharStrings);old.draw(pen);width=round(old.width)
        lsb=round(pen.bounds[0]) if pen.bounds else 0
        metrics[name]=(width,lsb)
        if pen.bounds:
            bbox=pen.bounds if bbox is None else unionRect(bbox,pen.bounds)
            extent=lsb+math.ceil(pen.bounds[2])-math.floor(pen.bounds[0])
            min_left=lsb if min_left is None else min(min_left,lsb)
            min_right=width-extent if min_right is None else min(min_right,width-extent)
            max_extent=extent if max_extent is None else max(max_extent,extent)
    bold=bool(face.flags.get('bold'));italic=bool(face.flags.get('italic'));name=face.name
    fb=FontBuilder(units,isTTF=False);fb.setupGlyphOrder(order);fb.setupCharacterMap(cmap);fb.setupHorizontalMetrics(metrics)
    ascent=round(face.ascender*units);descent=round(face.descender*units)
    fb.setupHorizontalHeader(ascent=ascent,descent=descent)
    ps='FolioFast-'+(''.join(c for c in name if c.isascii() and c.isalnum())[:45] or 'Embedded')
    fb.setupNameTable({'familyName':name,'styleName':('Bold' if bold else '')+(' Italic' if italic else '') or 'Regular','uniqueFontIdentifier':ps,'fullName':name,'psName':ps})
    fb.setupOS2(sTypoAscender=ascent,sTypoDescender=descent,usWinAscent=max(units,ascent),usWinDescent=max(units//4,-descent),usWeightClass=700 if bold else 400,fsSelection=(32 if bold else 0)|(1 if italic else 0)|(64 if not bold and not italic else 0))
    fb.setupPost(italicAngle=-12 if italic else 0)
    # Preserve the original CharStrings, hints, FDSelect, FDArray and all local
    # and global subroutines. CID is mapped via charset, never treated as GID.
    cff.otFont=fb.font;fb.font.sfntVersion='OTTO'
    fb.font['CFF ']=newTable('CFF ');fb.font['CFF '].cff=cff
    fb.font['head'].macStyle=(1 if bold else 0)|(2 if italic else 0)
    # Reuse the exact Bézier bounds measured for the side bearings. Otherwise
    # fontTools interprets every CFF program two more times, for CFF and hhea.
    top.FontBBox=list(intRect(bbox)) if bbox is not None else [0,0,0,0]
    head=fb.font['head']
    head.xMin,head.yMin,head.xMax,head.yMax=top.FontBBox
    hhea=fb.font['hhea']
    hhea.advanceWidthMax=max(width for width,_ in metrics.values())
    hhea.minLeftSideBearing=min_left or 0
    hhea.minRightSideBearing=min_right or 0
    hhea.xMaxExtent=max_extent or 0
    fb.font.recalcBBoxes=False
    # This wrapper is derived data. Wall-clock timestamps made identical PDF
    # fonts acquire a new key on every inspection, defeating font reuse.
    fb.font.recalcTimestamp=False
    fb.font['head'].created=fb.font['head'].modified=2082844800
    out=io.BytesIO();fb.save(out);return out.getvalue()
