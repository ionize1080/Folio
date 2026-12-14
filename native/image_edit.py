"""Isolated image instances. Original resource and pixels are never modified."""
import base64,io,math
from pypdf import PdfReader
from pypdf.generic import NameObject,DictionaryObject,FloatObject

def operations(writer,page,original,matrix,ctm,crop,image_data=None,fit='contain',adjustments=None,preview_image=None,preview_limit=None,perspective=None,opacity=1,blend_mode='Normal',context=None):
 def numbers(v,n):
  if not isinstance(v,list) or len(v)!=n or any(not isinstance(x,(int,float)) or not math.isfinite(x) for x in v):raise ValueError('图片参数无效')
  return list(map(float,v))
 matrix=numbers(matrix,6);a,b,c,d,e,f=numbers(ctm,6);det=a*d-b*c
 if abs(matrix[0]*matrix[3]-matrix[1]*matrix[2])<1e-12:raise ValueError('图片变换不可逆')
 if abs(det)<1e-12:raise ValueError('图片变换不可逆')
 inv=[d/det,-b/det,-c/det,a/det,(c*f-d*e)/det,(b*e-a*f)/det]
 crop=numbers(crop or [0,0,0,0],4);left,top,right,bottom=[x/100 for x in crop]
 if min(crop)<0 or left+right>=.99 or top+bottom>=.99:raise ValueError('裁切后必须保留可见图片')
 draw=original
 if not isinstance(opacity,(float,int)) or not math.isfinite(opacity) or not 0<=opacity<=1:raise ValueError('图片不透明度应为 0–1')
 if blend_mode not in ('Normal','Multiply','Screen','Overlay','Darken','Lighten','ColorDodge','ColorBurn','HardLight','SoftLight','Difference','Exclusion','Hue','Saturation','Color','Luminosity'):raise ValueError('图片混合模式无效')
 styling=[]
 if opacity!=1 or blend_mode!='Normal':
  raw_res=page.get('/Resources',{});raw_res=raw_res.get_object() if hasattr(raw_res,'get_object') else raw_res
  resources=DictionaryObject(dict(raw_res));states=resources.get('/ExtGState',{});states=states.get_object() if hasattr(states,'get_object') else states;states=DictionaryObject(dict(states));j=1
  while NameObject('/FolioImageStyle'+str(j)) in states:j+=1
  name=NameObject('/FolioImageStyle'+str(j));states[name]=DictionaryObject({NameObject('/Type'):NameObject('/ExtGState'),NameObject('/ca'):FloatObject(opacity),NameObject('/CA'):FloatObject(opacity),NameObject('/BM'):NameObject('/'+blend_mode)})
  resources[NameObject('/ExtGState')]=states;page[NameObject('/Resources')]=resources;styling=[([name],b'gs')]
 from image_color import neutral
 if perspective or preview_image or (adjustments is not None and not neutral(adjustments)):
  from image_adjustments import read_image, process, add_image
  if preview_image:
   adjusted=read_image(page,original,preview_image)
   if max(adjusted.size)>1200:raise ValueError('预览图片超过预算')
  else:
   source=read_image(page,original,image_data,context);scale=1
   if preview_limit:
    original_width=source.width;source.thumbnail((1200,1200));scale=source.width/original_width
   adjusted=process(source,adjustments or {},scale)
  if perspective:
   from image_geometry import rectify
   adjusted=rectify(adjusted,perspective)
  # A stencil has no colour pixels (ISO 32000-1 8.9.6). For a uniform
  # adjusted ink preserve the one-bit mask and scope the colour to this Do.
  ink=None
  if not (image_data or perspective or preview_image or preview_limit) and original[1]==b'Do' and page['/Resources']['/XObject'][original[0][0]].get_object().get('/ImageMask',False):
   from PIL import ImageStat
   mask=adjusted.getchannel('A') if 'A' in adjusted.getbands() else None
   bounds=ImageStat.Stat(adjusted.convert('RGB'),mask=mask).extrema
   if all(lo==hi for lo,hi in bounds):ink=[FloatObject(lo/255) for lo,_ in bounds]
  if ink is not None:styling.append((ink,b'rg'))
  elif image_data:
   buf=io.BytesIO();adjusted.save(buf,format='PNG');image_data=base64.b64encode(buf.getvalue()).decode()
  else:draw=add_image(writer,page,adjusted,original)
 if not image_data and not any(crop) and all(math.isclose(x,y,rel_tol=1e-6,abs_tol=1e-5) for x,y in zip(matrix,ctm)):
  return [([],b'q'),*styling,draw,([],b'Q')]
 if image_data:
  data=base64.b64decode(image_data,validate=True)
  if len(data)>32*1024*1024:raise ValueError('替换图片限 32 MB')
  import fitz
  width=max(1,math.hypot(matrix[0],matrix[1]));height=max(1,math.hypot(matrix[2],matrix[3]))
  with fitz.open() as doc:
   p=doc.new_page(width=width,height=height)
   from PIL import Image
   from image_adjustments import validate_dimensions
   with Image.open(io.BytesIO(data)) as header:
    iw,ih=header.size;validate_dimensions(iw,ih)
   if fit not in ('contain','cover','stretch'):raise ValueError('图片适配方式无效')
   if fit=='stretch':rect=p.rect
   else:
    scale=(max if fit=='cover' else min)(width/iw,height/ih);w,h=iw*scale,ih*scale;rect=fitz.Rect((width-w)/2,(height-h)/2,(width+w)/2,(height+h)/2)
   p.insert_image(rect,stream=data,keep_proportion=False)
   source=PdfReader(io.BytesIO(doc.tobytes()));sp=source.pages[0]
   from pypdf.generic import DecodedStreamObject,ArrayObject
   form=DecodedStreamObject();form.set_data(sp.get_contents().get_data());form.update({NameObject('/Type'):NameObject('/XObject'),NameObject('/Subtype'):NameObject('/Form'),NameObject('/BBox'):ArrayObject([FloatObject(x) for x in [0,0,width,height]]),NameObject('/Matrix'):ArrayObject([FloatObject(x) for x in [1/width,0,0,1/height,0,0]]),NameObject('/Resources'):sp['/Resources'].clone(writer)})
   from pypdf.generic import NumberObject
   form[NameObject('/FolioLayerVersion')]=NumberObject(2)
   form[NameObject('/FolioLayerKind')]=NameObject('/Image')
   raw_res=page.get('/Resources',{});raw_res=raw_res.get_object() if hasattr(raw_res,'get_object') else raw_res
   resources=DictionaryObject(dict(raw_res));xs=resources.get('/XObject',{});xs=xs.get_object() if hasattr(xs,'get_object') else xs;xs=DictionaryObject(dict(xs));j=1
   while NameObject('/FolioImage'+str(j)) in xs:j+=1
   name=NameObject('/FolioImage'+str(j));xs[name]=writer._add_object(form);resources[NameObject('/XObject')]=xs;page[NameObject('/Resources')]=resources;draw=([name],b'Do')
 def vals(v):return [FloatObject(x) for x in v]
 return [([],b'q'),*styling,(vals(inv),b'cm'),(vals(matrix),b'cm'),(vals([left,bottom,1-left-right,1-top-bottom]),b're'),([],b'W'),([],b'n'),draw,([],b'Q')]
