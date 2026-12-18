"""Reorder pages with original resources, annotations and remapped outlines."""
import base64,io,math,tempfile
from pathlib import Path
from pypdf import PdfReader,PdfWriter,Transformation
from pypdf.generic import RectangleObject,ArrayObject,NameObject,NumberObject,Fit
from pdf_writer import clone_document


def intact_order(current,order):
    count=len(current.pages)
    return (len(order)==count and all(
        item.get('source','current')=='current' and not item.get('blank') and not item.get('replaces')
        and item.get('copyAnnotations') is not False and item.get('copyForms') is not False
        and type(item.get('page')) is int and 1<=item['page']<=count for item in order
    ) and len({item['page'] for item in order})==count)


def dimension(v):
    v=float(v)
    if not math.isfinite(v) or not 1<=v<=14400:raise ValueError('页面尺寸必须为 1–14400 pt')
    return v


def mark_properties(version,kind,template):
    if kind=='background':return b'/Type /Background'
    props=b'/Type /Pagination'
    if version>='/1.7':
        subtype={'watermark':'Watermark','header':'Header'}.get(kind,'Footer')
        if version>='/2.0' and kind!='watermark':
            if '{bates}' in template:subtype='Bates'
            elif '{page}' in template:subtype='PageNum'
        props+=b' /Subtype /'+subtype.encode('ascii')
    return props

def process(args):
    options=args.get('options') or {};order=options.get('order')
    current=PdfReader(args['input']);readers={'current':current}
    for item in options.get('sources',[]):
        data=base64.b64decode(item['data'],validate=True);extension=Path(item.get('name','file.pdf')).suffix.lower().lstrip('.')
        if extension!='pdf':
            from conversion_engines import office
            with tempfile.TemporaryDirectory(prefix='folio-organize-') as directory:
                file=Path(directory)/('input.'+extension);file.write_bytes(data)
                data=base64.b64decode(office({'input':str(file),'options':{'extension':extension}})['bytes'])
        readers[item['id']]=PdfReader(io.BytesIO(data))
    if not isinstance(order,list) or not 1<=len(order)<=100000:raise ValueError('至少保留一页；每份文档最多 100000 页')
    if intact_order(current,order):
        # A pure page mark needs no second object graph. Work from the exact
        # bytes already read, without reopening a possibly changed source path.
        if (options.get('marks') and not current.is_encrypted
                and isinstance(current.stream,io.BytesIO)
                and current.pdf_header in ('%PDF-1.4','%PDF-1.5','%PDF-1.6','%PDF-1.7','%PDF-2.0')
                and all(item['page']==number and type(item.get('rotation',0)) is int
                        and not item.get('rotation') and not item.get('size') and not item.get('crop')
                        for number,item in enumerate(order,1))):
            version=max('/'+current.pdf_header[5:],str(current.root_object.get('/Version','/1.0')))
            return write_result(current.stream.getvalue(),order,options['marks'],version)
        # Retain the catalog and the original page identities. Rebuilding the
        # catalog for a permutation disconnects AF, ParentTree and namespaces.
        writer=clone_document(current)
        pages=[writer.pages[item['page']-1] for item in order]
        writer.flattened_pages=pages
        writer.root_object['/Pages'][NameObject('/Kids')]=ArrayObject([p.indirect_reference for p in pages])
    else:
        writer=assemble_pages(current,readers,order)
    return finish_pages(writer,readers,order,options.get('marks'))


def assemble_pages(current,readers,order):
    # Extracts and merges must not inherit the complete source catalog.
    writer=PdfWriter();i=0
    while i<len(order):
        entry=order[i]
        if entry.get('blank'):
            writer.add_blank_page(dimension(entry.get('width',595.276)),dimension(entry.get('height',841.89)));i+=1;continue
        source=entry.get('source','current');reader=readers.get(source)
        if reader is None:raise ValueError('页面来源不存在')
        group=[]
        while i<len(order) and not order[i].get('blank') and order[i].get('source','current')==source:
            entry=order[i];number=entry.get('page')
            if type(number)!=int or not 1<=number<=len(reader.pages):raise ValueError('页面编号无效')
            group.append(entry);i+=1
        start=len(writer.pages);writer.append(reader,pages=[e['page']-1 for e in group],import_outline=source!='current')
    # append() remaps links only within each imported group. A target can be in
    # another group after insertion/reordering, so rebuild internal links using
    # the final page map before any scale/crop changes their annotation rectangles.
    page_map={}
    ref_maps={source:{(p.indirect_reference.idnum,p.indirect_reference.generation):n for n,p in enumerate(reader.pages) if p.indirect_reference} for source,reader in readers.items()}
    for index,item in enumerate(order):
        if not item.get('blank'):page_map.setdefault((item.get('source','current'),item['page']-1),index)
        if item.get('replaces'):
            old=item['replaces'];page_map[(old.get('source','current'),old['page']-1)]=index
    # Import current outlines once against the final map. This preserves the
    # targets of replaced pages and avoids duplicating outlines per page group.
    def outlines(items,parent=None):
        previous=parent
        for item in items:
            if isinstance(item,list):outlines(item,previous);continue
            number=current.get_destination_page_number(item)
            target=page_map.get(('current',number))
            if target is None:previous=parent;continue
            previous=writer.add_outline_item(str(item.title),target,parent=parent,
                color=item.get('/C'),bold=bool(int(item.get('/F',0))&2),italic=bool(int(item.get('/F',0))&1),
                fit=Fit(str(item.typ),list(item.dest_array)[2:]),is_open=int(item.get('/Count',0))>=0)
    outlines(current.outline)
    for index,item in enumerate(order):
        if item.get('blank'):continue
        source=item.get('source','current');reader=readers[source];original=reader.pages[item['page']-1];page=writer.pages[index]
        links=[]
        for ref in original.get('/Annots',[]):
            annotation=ref.get_object();action=annotation.get('/A',{}).get_object() if hasattr(annotation.get('/A',{}),'get_object') else annotation.get('/A',{})
            if annotation.get('/Subtype')!='/Link' or ('/Dest' not in annotation and action.get('/S')!='/GoTo'):continue
            destination=annotation.get('/Dest',action.get('/D'))
            if isinstance(destination,str):destination=reader.named_destinations.get(destination)
            if hasattr(destination,'dest_array'):destination=destination.dest_array
            if hasattr(destination,'get_object'):destination=destination.get_object()
            if not isinstance(destination,list) or not destination:continue
            first=destination[0]
            target=ref_maps[source].get((first.idnum,first.generation)) if hasattr(first,'idnum') else None
            if target is None and isinstance(first,(int,NumberObject)):target=int(first)
            mapped=page_map.get((source,target))
            if mapped is None:continue
            clone=annotation.clone(writer,force_duplicate=True);clone.pop('/A',None)
            clone[NameObject('/Dest')]=ArrayObject([writer.pages[mapped].indirect_reference,*destination[1:]])
            clone[NameObject('/P')]=page.indirect_reference;links.append(writer._add_object(clone))
        existing=[]
        for ref in page.get('/Annots',[]):
            a=ref.get_object();act=a.get('/A',{}).get_object() if hasattr(a.get('/A',{}),'get_object') else a.get('/A',{})
            if not (a.get('/Subtype')=='/Link' and ('/Dest' in a or act.get('/S')=='/GoTo')):existing.append(ref)
        if existing or links:page[NameObject('/Annots')]=ArrayObject(existing+links)
        else:page.pop('/Annots',None)
    if current.metadata:writer.add_metadata({str(k):str(v) for k,v in current.metadata.items()})
    return writer


def finish_pages(writer,readers,order,marks):
    for offset,item in enumerate(order):
        page=writer.pages[offset];page.pdf=writer;rotation=item.get('rotation',0)
        if item.get('copyAnnotations') is False or item.get('copyForms') is False:
            kept=[]
            for ref in page.get('/Annots',[]):
                a=ref.get_object();widget=a.get('/Subtype')=='/Widget'
                if (widget and item.get('copyForms') is not False) or (not widget and item.get('copyAnnotations') is not False):kept.append(ref)
            page[NameObject('/Annots')]=ArrayObject(kept)
        if item.get('keepTargetAnnotations') and item.get('replaces'):
            old=item['replaces'];target=readers[old.get('source','current')].pages[old['page']-1]
            kept=list(page.get('/Annots',[]))
            for ref in target.get('/Annots',[]):
                a=ref.get_object().clone(writer,force_duplicate=True);a[NameObject('/P')]=page.indirect_reference
                kept.append(writer._add_object(a))
            page[NameObject('/Annots')]=ArrayObject(kept)
        if type(rotation)!=int or rotation%90:raise ValueError('页面旋转须为 90° 的倍数')
        if rotation:page.rotate(rotation)
        if item.get('size') or item.get('crop'):
            from page_geometry import edges
            page.mediabox=RectangleObject(edges(page.mediabox))
            page.cropbox=RectangleObject(edges(page.cropbox))
        if item.get('size'):
            width,height=map(dimension,item['size']);resize=item.get('resize') or {}
            if resize.get('canvasOnly'):
                b=page.mediabox;page.mediabox=RectangleObject([b.left,b.bottom,b.left+width,b.bottom+height]);page.cropbox=page.mediabox
            elif resize.get('keepAspect'):
                b=page.mediabox;scale=min(width/float(b.width),height/float(b.height))
                dx=(width-float(b.width)*scale)/2-float(b.left)*scale;dy=(height-float(b.height)*scale)/2-float(b.bottom)*scale
                page.scale(scale,scale);page.add_transformation(Transformation().translate(dx,dy))
                # pypdf's scale() updates /Rect but not /QuadPoints (ISO 32000-2 §12.5.6.10).
                from pypdf.generic import FloatObject
                for ref in page.get('/Annots',[]):
                    a=ref.get_object()
                    if '/Rect' in a:
                        a[NameObject('/Rect')]=ArrayObject([FloatObject(float(v)+(dx if i%2==0 else dy)) for i,v in enumerate(a['/Rect'])])
                    if '/QuadPoints' in a:
                        a[NameObject('/QuadPoints')]=ArrayObject([FloatObject(float(v)*scale+(dx if i%2==0 else dy)) for i,v in enumerate(a['/QuadPoints'])])
                page.mediabox=RectangleObject([0,0,width,height]);page.cropbox=page.mediabox
            else:
                b=page.mediabox;sx=width/float(b.width);sy=height/float(b.height)
                page.scale_to(width,height)
                from pypdf.generic import FloatObject
                for ref in page.get('/Annots',[]):
                    a=ref.get_object()
                    if '/QuadPoints' in a:
                        a[NameObject('/QuadPoints')]=ArrayObject([FloatObject(float(v)*(sx if i%2==0 else sy)) for i,v in enumerate(a['/QuadPoints'])])
        if item.get('crop'):
            left,top,right,bottom=map(float,item['crop']);box=page.cropbox
            if not all(math.isfinite(v) and v>=0 for v in (left,top,right,bottom)) or left+right>=box.width or top+bottom>=box.height:raise ValueError('裁剪须保留可见页面')
            page.cropbox=RectangleObject([box.left+left,box.bottom+bottom,box.right-right,box.top-top])
    version=max('/'+writer.pdf_header[5:],str(writer.root_object.get('/Version','/1.0')))
    if marks and version<'/1.4':
        writer.pdf_header='%PDF-1.4'
        version='/1.4'
    buf=io.BytesIO();writer.write(buf);data=buf.getvalue()
    return write_result(data,order,marks,version)


def apply_marks(data, marks, version):
    """Isolate numbering, backgrounds and watermarks from shared page state."""
    import fitz
    import pikepdf as p
    from page_geometry import geometry, place_sheet

    with p.open(io.BytesIO(data)) as pdf:
        pages=marks.get('pages',list(range(1,len(pdf.pages)+1)))
        if not isinstance(pages,list) or not pages or any(type(n)!=int or not 1<=n<=len(pdf.pages) for n in pages):
            raise ValueError('标记页码无效')
        start=marks.get('start',1);digits=marks.get('digits',6)
        if type(start)!=int or not 0<=start<=999999999 or type(digits)!=int or not 1<=digits<=12:
            raise ValueError('请检查编号起始值和位数')
        alignment={'left':0,'center':1,'right':2}.get(marks.get('align','center'))
        if alignment is None:raise ValueError('标记对齐方式无效')
        template=str(marks.get('text','{page}'))
        size=dimension(marks.get('size',12));margin=float(marks.get('margin',24))
        kind=marks.get('kind','footer')
        color=str(marks.get('color','#667085')).lstrip('#')
        if len(color)!=6:raise ValueError('颜色须为 #RRGGBB')
        rgb=tuple(int(color[j:j+2],16)/255 for j in (0,2,4))
        opacity=float(marks.get('opacity',.2 if kind=='watermark' else 1))
        if not 0<=opacity<=1:raise ValueError('不透明度应为 0–1')
        props=mark_properties(version,kind,template)
        plans=[]
        # Use a separate, upright page per visible crop. Resource names such
        # as /helv in the input may refer to unrelated subset fonts.
        with fitz.open() as sheets:
            for offset,number in enumerate(sorted(set(pages))):
                target=pdf.pages[number-1]
                # Only a transient Form XObject uses the physical dimensions.
                # Large-format drawings may exceed 14,400 points via /UserUnit.
                placement=geometry(target,minimum=1,maximum=14400*75000)
                if not placement:
                    raise ValueError('页面尺寸必须为 1–14400 pt')
                width,height,matrix=placement
                sheet=sheets.new_page(width=width,height=height)
                if kind=='background':
                    sheet.draw_rect(sheet.rect,color=None,fill=rgb)
                else:
                    if not math.isfinite(margin) or margin<0:
                        raise ValueError('标记边距无效')
                    text=(template.replace('{page}',str(number)).replace('{pages}',str(len(pdf.pages)))
                          .replace('{bates}',str(start+offset).zfill(digits)))
                    if not text.strip():raise ValueError('请填写标记文字')
                    font='china-s' if any(ord(c)>255 for c in text) else 'helv'
                    pt,pad=size,margin
                    fit=marks.get('fit') is True
                    if fit:
                        advance=max(1,fitz.get_text_length(text,fontname=font,fontsize=1))
                        if width-2*pad<advance*pt or height-2*pad<pt*2:
                            pad=min(pad,min(width,height)*.1)
                            pt=min(pt,(width-2*pad)/(advance+.04),(height-2*pad)/2)
                    if pad>=min(width,height)/2:raise ValueError('标记边距无效')
                    for _ in range(10 if fit else 1):
                        y=pad if kind=='header' else height/2-pt if kind=='watermark' else height-pad-pt*1.5
                        rect=fitz.Rect(pad,y,width-pad,min(height,y+pt*2))
                        if y>=0 and not rect.is_empty and sheet.insert_textbox(rect,text,fontsize=pt,
                                color=rgb,align=alignment,fontname=font,fill_opacity=opacity)>=0:
                            break
                        pt*=.92
                    else:
                        raise ValueError('标记文字放不下，请缩小字号或减少文字')
                plans.append((target,matrix))
            extra=sheets.tobytes(deflate=True)
        with p.open(io.BytesIO(extra)) as forms:
            for i,(target,matrix) in enumerate(plans):
                place_sheet(pdf,target,forms.pages[i],matrix,props,behind=kind=='background',key='/FolioMark')
        output=io.BytesIO()
        pdf.save(output,min_version='1.4',fix_metadata_version=False,stream_decode_level=p.StreamDecodeLevel.none)
        return output.getvalue()


def write_result(data,order,marks,version):
    if marks:
        data=apply_marks(data,marks,version)
    return {'bytes':base64.b64encode(data).decode(),'extension':'pdf','pageCount':len(order),'size':len(data)}
