"""Batch positioned Unicode glyphs into one content stream.

The fonts, outlines and anchors are unchanged. Avoid one new PDF stream,
resource lookup, width-array walk and compression operation per character.
"""
import math


def number(value):
    return format(float(value),'.8f').rstrip('0').rstrip('.') or '0'


def _generated_width(doc, ref, gid):
    """Read one advance from the PDF we generated, including integer rounding."""
    import io, re
    from pypdf.generic import read_object
    if doc.xref_get_key(ref, 'Encoding') != ('name', '/Identity-H'):
        return None
    descendant = re.fullmatch(r'\[\s*(\d+)\s+0\s+R\s*\]', doc.xref_get_key(ref,'DescendantFonts')[1])
    if not descendant:
        return None
    kind, data = doc.xref_get_key(int(descendant[1]), 'W')
    if kind == 'xref':
        data = doc.xref_object(int(data.split()[0]), compressed=True)
    elif kind != 'array':
        return None
    widths = iter(read_object(io.BytesIO(data.encode('ascii')), None))
    for start in widths:
        span = next(widths)
        if isinstance(span, list):
            if start <= gid < start + len(span):
                return float(span[gid-start])
        else:
            width = next(widths)
            if start <= gid <= span:
                return float(width)
    return None


class GlyphWriter:
    def __init__(self,page):
        self.page=page;self.fonts={};self.parts=['q\nBT\n']
        self._written={}
        self._dash=None
        self._dash_widths={}

    def add(self,text,actual,path,x,y,size,color,scale=1,angle=0,bold=False,italic=False,stroke=0):
        import fitz
        if path not in self.fonts:
            name='F'+str(len(self.fonts));face=fitz.Font(fontfile=path)
            ref=self.page.insert_font(fontname=name,fontfile=path)
            self.fonts[path]=(name,face,ref)
        name,face,ref=self.fonts[path]
        gids=[face.has_glyph(ord(ch)) for ch in text]
        if any(not 0<gid<=65535 for gid in gids):raise ValueError('排版字体缺少可写入字形')
        written=self._written.setdefault(ref,{})
        for gid,ch in zip(gids,text):
            if written.setdefault(gid,ord(ch))!=ord(ch):
                written[gid]=None
        c=round(math.cos(math.radians(-angle)),12);s=round(math.sin(math.radians(-angle)),12);k=.22 if italic else 0
        encoded=''.join(f'{gid:04x}' for gid in gids)
        show=f'<{encoded}> Tj'
        previous,self._dash=self._dash,None
        # PDFium can discard the second of two short, separate hyphen shows
        # as duplicate ink. Keep both in a single TJ, with exact compensation
        # for the source positions. Never combine unrelated styles or columns.
        if text==actual=='-' and angle==0 and scale>0 and size>0:
            style=(path,size,color,scale,bold,italic,stroke,y)
            if previous and style==previous[0] and previous[1]<x:
                if path not in self._dash_widths:
                    from pypdf.errors import PdfReadError
                    try:
                        width=_generated_width(self.page.parent,ref,gids[0])
                    except (PdfReadError, ValueError, TypeError, StopIteration, RuntimeError):
                        # If the generated font uses an unexpected width layout,
                        # retain the two independent source matrices.
                        width=None
                    self._dash_widths[path]=width
                width=self._dash_widths[path]
                delta=width-(x-previous[1])*1000/(size*scale) if width is not None else None
                if delta is not None and abs(delta)<=10:
                    self.parts.pop()
                    x=previous[1]
                    actual='--'
                    show=f'[<{encoded}> {number(delta)} <{encoded}>] TJ'
            if actual=='-':self._dash=(style,x)
        matrix=(scale*c,scale*s,k*c-s,k*s+c,x,self.page.rect.height-y)
        rgb=' '.join(number(v) for v in color)
        semantic='FEFF'+actual.encode('utf-16-be').hex()
        self.parts.append(f'/{name} {number(size)} Tf\n'+ ' '.join(map(number,matrix))+' Tm\n'+
                          f'{rgb} rg {rgb} RG {2 if bold else 0} Tr {number((stroke or size*.025) if bold else 0)} w 1 M\n'+
                          f'/Span << /ActualText <{semantic}> >> BDC\n{show}\nEMC\n')

    @property
    def written_gids(self):
        return self._written

    def finish(self):
        from generated_cmaps import prefer_written_scalars
        doc=self.page.parent
        for font,uses in self._written.items():
            if doc.xref_get_key(font,'Encoding')!=('name','/Identity-H'):continue
            kind,ref=doc.xref_get_key(font,'ToUnicode')
            if kind!='xref':continue
            number=int(ref.split()[0])
            data=doc.xref_stream(number)
            corrected=prefer_written_scalars(data,uses)
            if corrected!=data:doc.update_stream(number,corrected)
        ref=doc.get_new_xref();doc.update_object(ref,'<<>>')
        doc.update_stream(ref,(''.join(self.parts)+'ET\nQ\n').encode('ascii'),compress=False)
        self.page.set_contents(ref)
