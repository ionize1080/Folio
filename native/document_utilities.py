"""File-level utilities. All transformations return a new file, never overwrite input."""
import base64,io,json,zipfile

def form_fields(doc):
 import fitz
 for i,page in enumerate(doc):
  for w in page.widgets() or []:
   check=w.field_type==fitz.PDF_WIDGET_TYPE_CHECKBOX
   choice=w.field_type in (fitz.PDF_WIDGET_TYPE_COMBOBOX,fitz.PDF_WIDGET_TYPE_LISTBOX)
   radio=w.field_type==fitz.PDF_WIDGET_TYPE_RADIOBUTTON
   flags=w.field_flags or 0
   protected=flags & fitz.PDF_FIELD_IS_READ_ONLY or w.field_type==fitz.PDF_WIDGET_TYPE_TEXT and flags & fitz.PDF_TX_FIELD_IS_PASSWORD
   choices=[]
   if choice and w.choice_values:
    for item in w.choice_values:
     choices.append(item[0] if isinstance(item,(list,tuple)) and item else str(item))
   elif radio:
    states=(w.button_states() or {}).get('normal') or []
    choices=[s for s in states if s!='Off']
   yield {'page':i+1,'name':w.field_name,'type':w.field_type_string,'rect':list(w.rect),
          'value':None if protected and flags & fitz.PDF_TX_FIELD_IS_PASSWORD else w.field_value,
          'editable':bool(w.field_name and not protected and (check or choice or radio or w.field_type==fitz.PDF_WIDGET_TYPE_TEXT)),
          'checkbox':check,'checked':check and w.field_value not in (None,'Off',False,''),
          'choice':choice,'radio':radio,'options':choices,
          'multiline':not check and not choice and not radio and bool(flags & fitz.PDF_TX_FIELD_IS_MULTILINE),'maxLength':w.text_maxlen or 0}

def match_form_cjk(page,widget,value):
 # MuPDF may choose UniJIS for all Han characters when generating /AP,
 # leaving Simplified Chinese glyphs blank even though /V is correct.
 import re
 if not re.search(r'[\u3400-\u9fff]',value) or re.search(r'[\u3040-\u30ff]',value):return
 doc=page.parent
 kind,ref=doc.xref_get_key(widget.xref,'AP/N')
 if kind!='xref':return
 ap=int(ref.split()[0])
 key='Resources/Font/Mincho'
 if doc.xref_get_key(ap,key+'/Encoding')!=('name','/UniJIS-UTF16-H'):return
 # Only change the font resource of the new appearance, never the shared
 # original font. Do not use a colliding author-defined resource.
 font=page.insert_font(fontname='china-s')
 if doc.xref_get_key(font,'Encoding')==('name','/UniGB-UTF16-H'):
  doc.xref_set_key(ap,key,f'{font} 0 R')

def set_checkbox(doc,w,checked):
 # ISO 32000-1 12.7.4.2.3. Keep the author's appearance streams, including
 # nonstandard on-state names. The value lives on the field, AS on its widget.
 import pikepdf
 states=(w.button_states() or {}).get('normal') or []
 choices=[s for s in states if s!='Off']
 if len(choices)!=1 or type(checked)!=bool:raise ValueError('复选框状态无效')
 state=pikepdf.Name('/'+choices[0] if checked else '/Off').unparse().decode('ascii')
 target=w.xref
 if doc.xref_get_key(target,'T')[0]=='null':
  kind,parent=doc.xref_get_key(target,'Parent')
  if kind!='xref':raise ValueError('复选框状态无效')
  target=int(parent.split()[0])
 doc.xref_set_key(target,'V',state)
 doc.xref_set_key(w.xref,'AS',state)
 return state

def embedded_images(doc,pages):
 buf=io.BytesIO();images={};skipped=0
 with zipfile.ZipFile(buf,'w',zipfile.ZIP_STORED) as z:
  for n in pages:
   for item in doc[n-1].get_image_info(xrefs=True):
    ref=item.get('xref',0)
    if not ref:
     skipped+=1;continue
    if ref in images:
     if n not in images[ref]['pages']:images[ref]['pages'].append(n)
     continue
    if item['width']*item['height']>40_000_000:raise ValueError('嵌入图片超过 4000 万像素')
    data=doc.extract_image(ref)
    if not data:
     skipped+=1;continue
    stem=f'page-{n:04}-image-{ref}'
    entry={'pages':[n],'width':data['width'],'height':data['height'],'file':stem+'.'+data['ext']}
    z.writestr(entry['file'],data['image'])
    if data.get('smask'):
     mask=doc.extract_image(data['smask'])
     if not mask:raise ValueError('无法提取透明蒙版')
     entry['softMask']=stem+'-mask.'+mask['ext']
     z.writestr(entry['softMask'],mask['image'])
    images[ref]=entry
    if buf.tell()>256*1024*1024:raise ValueError('导出超过 256 MB，请缩小范围')
  if not images:raise ValueError('所选页没有可提取的嵌入图片')
  z.writestr('manifest.json',json.dumps({'images':list(images.values()),'skipped':skipped},indent=2))
 return {'bytes':base64.b64encode(buf.getbuffer()).decode(),'extension':'zip','imageCount':len(images),'skipped':skipped}

def process(args):
 import pikepdf
 action=args.get('action');options=args.get('options') or {}
 if action=='bookmark-tools':
  from bookmark_output import process as bookmarks
  return bookmarks(args)
 if action=='text-outlines':
  from text_outlines import process as outlines
  return outlines(args)
 if action=='organize-pages':
  from page_organization import process as organize
  return organize(args)
 if action in ('page-labels','viewer-preferences','attachments','redact','signatures','annotations-report','flatten'):
  from pdf_standards import page_labels,viewer_preferences,attachments,redact,signatures,annotations_report,flatten
  return {'page-labels':page_labels,'viewer-preferences':viewer_preferences,'attachments':attachments,'redact':redact,'signatures':signatures,'annotations-report':annotations_report,'flatten':flatten}[action](args)
 if action in ('layers','tags','render-page'):
  from pdf_structure import layers,tags,render
  return {'layers':layers,'tags':tags,'render-page':render}[action](args)
 if action in ('pdfx','preflight-pdfx'):
  from pdf_print import process as print_process
  return print_process(args)
 if action=='validate-pdfua':
  from conversion_engines import validate
  standard=options.get('standard','ua1')
  if standard not in ('ua1','ua2'):raise ValueError('支持 PDF/UA-1 或 PDF/UA-2')
  return {**validate(args['input'],standard),'humanReviewRequired':True,'note':'机器检查不判断阅读顺序和替代文字的语义质量。'}
 if action=='compress' and options.get('preset','lossless')!='lossless':
  from image_compression import process as compress
  return compress(args)
 if action in ('pdfa','validate-pdfa'):
  from conversion_engines import pdfa
  return pdfa(args)
 if action=='import-office':
  from conversion_engines import office
  return office(args)
 if action in ('conversion-plan','export-word','export-excel'):
  from office_export import process as convert
  return convert(args)
 if action in ('inspect','metadata','linearize','compress','encrypt'):
  # The worker owns an immutable snapshot. Mapping avoids a separate file
  # seek for every font, field or structure element during inspection.
  access=pikepdf.AccessMode.mmap if action=='inspect' else pikepdf.AccessMode.default
  with pikepdf.open(args['input'],password=options.get('password',''),access_mode=access) as pdf:
   info={'pages':len(pdf.pages),'metadata':{str(k).lstrip('/'):str(v) for k,v in pdf.docinfo.items()},'encrypted':pdf.is_encrypted,'linearized':pdf.is_linearized}
   if action=='inspect':
    if options.get('metadataOnly') is True:return info
    from pdf_standards import document_health
    info['standards']=document_health(args['input'],document=pdf)
    return info
   if action=='metadata':
    fields=options.get('fields',{})
    if not isinstance(fields,dict) or len(fields)>200:raise ValueError('元数据字段无效')
    normalized={}
    for key,value in fields.items():
     clean=str(key).lstrip('/')
     key='/'+clean
     if key=='/' or len(key)>256 or (value is not None and (not isinstance(value,str) or len(value)>65536)):raise ValueError('元数据字段无效')
     normalized[clean]=value
     if value is None:
      if key in pdf.docinfo:del pdf.docinfo[key]
     else:pdf.docinfo[key]=value
    # Keep mapped XMP fields synchronized without overwriting custom creator/producer.
    mapping={'Title':'dc:title','Author':'dc:creator','Subject':'dc:description','Keywords':'pdf:Keywords','Creator':'xmp:CreatorTool','Producer':'pdf:Producer','CreationDate':'xmp:CreateDate','ModDate':'xmp:ModifyDate'}
    with pdf.open_metadata(set_pikepdf_as_editor=False,update_docinfo=False) as xmp:
     for key,tag in mapping.items():
      if key not in normalized:continue
      value=normalized[key]
      if value is None:
       if tag in xmp:del xmp[tag]
      elif key in ('CreationDate','ModDate'):
       import re,datetime
       m=re.fullmatch(r"D:(\d{14})(Z|[+-]\d{2}'?\d{2}'?)?",value)
       if not m:raise ValueError('日期请使用 D:YYYYMMDDHHmmSSZ 或带时区的 PDF 日期')
       dt=datetime.datetime.strptime(m[1],'%Y%m%d%H%M%S');zone=m[2] or ''
       xmp[tag]=dt.isoformat()+('Z' if zone=='Z' else zone.replace("'",'')[:3]+':'+zone.replace("'",'')[3:] if zone else '')
      else:xmp[tag]=[value] if key=='Author' else value
   save={'linearize':action=='linearize','encryption':True if pdf.is_encrypted else False}
   if action=='compress':
    level=options.get('level',6)
    if type(level)!=int or not 1<=level<=9:raise ValueError('压缩级别必须为 1–9')
    # qpdf compression remains lossless, retaining searchable text and forms.
    pikepdf.settings.set_flate_compression_level(level)
    save.update(compress_streams=True,recompress_flate=True,object_stream_mode=pikepdf.ObjectStreamMode.generate)
   if action=='encrypt':
    owner=options.get('ownerPassword','');user=options.get('userPassword','')
    if not isinstance(owner,str) or not owner or not isinstance(user,str):raise ValueError('请设置所有者密码')
    save['encryption']=pikepdf.Encryption(owner=owner,user=user,R=6)
   buf=io.BytesIO()
   try:pdf.save(buf,**save)
   finally:
    if action=='compress':pikepdf.settings.set_flate_compression_level(6)
   data=buf.getvalue()
   with pikepdf.open(io.BytesIO(data),password=options.get('ownerPassword',options.get('password',''))) as check:
    if len(check.pages)!=info['pages']:raise ValueError('页数校验失败')
    if action=='linearize' and not check.is_linearized:raise ValueError('线性化校验失败')
    info['encrypted']=check.is_encrypted
    info['linearized']=check.is_linearized
   return {**info,'bytes':base64.b64encode(data).decode(),'extension':'pdf','size':len(data)}
 if action in ('forms','fill','create-form','export-images','export-text'):
  import fitz
  with fitz.open(args['input']) as doc:
   if doc.needs_pass and not doc.authenticate(options.get('password','')):raise ValueError('需要正确的文档密码')
   if action=='forms':return {'fields':list(form_fields(doc))}
   if action=='fill':
    fields=options.get('fields',{});found=set();states={}
    if not isinstance(fields,dict) or not fields:raise ValueError('尚未修改字段')
    for page in doc:
     for w in page.widgets() or []:
      name=w.field_name
      if name not in fields:continue
      value=fields[name];flags=w.field_flags or 0
      if flags & fitz.PDF_FIELD_IS_READ_ONLY:raise ValueError('字段为只读')
      if w.field_type==fitz.PDF_WIDGET_TYPE_CHECKBOX:
       state=set_checkbox(doc,w,value)
       if states.setdefault(name,state)!=state:raise ValueError('复选框状态无效')
      elif w.field_type==fitz.PDF_WIDGET_TYPE_TEXT and not flags & fitz.PDF_TX_FIELD_IS_PASSWORD:
       if not isinstance(value,str) or w.text_maxlen and len(value)>w.text_maxlen:raise ValueError('字段内容无效或过长')
       w.field_value=value;w.update();match_form_cjk(page,w,value)
      elif w.field_type in (fitz.PDF_WIDGET_TYPE_COMBOBOX,fitz.PDF_WIDGET_TYPE_LISTBOX):
       if not isinstance(value,str):raise ValueError('下拉框字段值无效')
       w.field_value=value;w.update();match_form_cjk(page,w,value)
      elif w.field_type==fitz.PDF_WIDGET_TYPE_RADIOBUTTON:
       if not isinstance(value,str):raise ValueError('单选框字段值无效')
       w.field_value=value;w.update()
      else:raise ValueError('此字段类型暂不支持填写')
      found.add(name)
    if set(fields)-found:raise ValueError('表单字段不存在: '+', '.join(set(fields)-found))
   if action=='create-form':
    fields=options.get('fields',[])
    if not isinstance(fields,list) or not 1<=len(fields)<=200:raise ValueError('一次创建 1–200 个字段')
    names={w.field_name for p in doc for w in p.widgets() or []}
    for field in fields:
     name=field['name'];number=field['page'];rect=fitz.Rect(field['rect'])
     if not isinstance(name,str) or not name.strip() or '.' in name or name in names or type(number)!=int or not 1<=number<=len(doc):raise ValueError('字段名称或页码无效')
     page=doc[number-1]
     if rect.is_empty or rect.is_infinite or not page.rect.contains(rect):raise ValueError('字段矩形超出页面')
     rect=rect*page.derotation_matrix
     names.add(name);w=fitz.Widget();w.field_name=name;w.field_type={'text':fitz.PDF_WIDGET_TYPE_TEXT,'checkbox':fitz.PDF_WIDGET_TYPE_CHECKBOX}.get(field.get('type','text'))
     if w.field_type is None:raise ValueError('支持文本框和复选框')
     check=w.field_type==fitz.PDF_WIDGET_TYPE_CHECKBOX
     w.rect=rect;w.field_value=field.get('value',False if check else '');w.field_label=field.get('label',name)
     w.field_flags=fitz.PDF_TX_FIELD_IS_MULTILINE if not check and field.get('multiline') else 0
     w.border_color=(.3,.4,.55);w.border_width=1;added=page.add_widget(w)
     if not check and w.field_value:match_form_cjk(page,added,w.field_value)
   if action=='export-images':
    dpi=options.get('dpi',150);pages=options.get('pages',list(range(1,len(doc)+1)))
    if type(dpi)!=int or not 72<=dpi<=600 or not 1<=len(pages)<=100:raise ValueError('图像导出限 1–100 页、72–600 DPI')
    if any(type(n)!=int or not 1<=n<=len(doc) for n in pages):raise ValueError('导出页码无效')
    if options.get('mode')=='embedded':return embedded_images(doc,pages)
    buf=io.BytesIO()
    with zipfile.ZipFile(buf,'w',zipfile.ZIP_DEFLATED) as z:
     for number in pages:
      page=doc[number-1]
      if page.rect.width*page.rect.height*(dpi/72)**2>40_000_000:raise ValueError('单页像素超出限制，请降低 DPI')
      z.writestr(f'page-{number:04}.png',page.get_pixmap(dpi=dpi).tobytes('png'))
      if buf.tell()>256*1024*1024:raise ValueError('导出超过 256 MB，请缩小范围')
    return {'bytes':base64.b64encode(buf.getvalue()).decode(),'extension':'zip'}
   if action=='export-text':
    text='\n\n'.join(p.get_text(sort=True) for p in doc)
    return {'bytes':base64.b64encode(text.encode('utf-8')).decode(),'extension':'txt','note':'扫描页需先 OCR；这是文字提取，不包含版式重建。'}
   return {'bytes':base64.b64encode(doc.tobytes(garbage=3,deflate=True,encryption=fitz.PDF_ENCRYPT_KEEP)).decode(),'extension':'pdf'}
 raise ValueError('未知文档工具')
