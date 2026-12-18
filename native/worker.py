"""Local JSON-lines service: native PDFium objects, offline OCR, Windows atomic replace."""
import sys,os,json,base64,io,ctypes as C,math,hashlib,traceback,time
from pathlib import Path
from functools import lru_cache
@lru_cache(maxsize=4)
def font_bytes(name):return (ROOT/"fonts"/name).read_bytes()
ROOT=Path(__file__).resolve().parent
# Windows embeddable Python uses python312._pth and excludes the script directory.
# Resolve only trusted modules shipped beside this service, independent of CWD.
if str(ROOT) not in sys.path:sys.path.insert(0,str(ROOT))
def sample_memory():
 try:
  from memory import resident_bytes
  return resident_bytes()
 except Exception as exc:
  print('Memory statistics unavailable: '+str(exc),file=sys.stderr,flush=True)
  return 0
ENGINES={};SUPPORTED=None;CACHED_PDF=None;CACHED_PATH=None
FALLBACK=None;ALL_SUPPORTED=None
IGNORABLE="\u200b\ufeff"
def clean_text(text):return str(text).translate({ord(c):None for c in IGNORABLE})
def supported():
 global SUPPORTED,FALLBACK,ALL_SUPPORTED
 if SUPPORTED is None:SUPPORTED=set(json.loads((ROOT/"fonts/codepoints.json").read_text()))
 if FALLBACK is None:FALLBACK=set(json.loads((ROOT/"fonts/fallback-codepoints.json").read_text()))
 if ALL_SUPPORTED is None:ALL_SUPPORTED=SUPPORTED|FALLBACK
 return ALL_SUPPORTED
def preflight(blocks,*,searchable=False):
 if searchable:from ocr_text import encodable
 allowed=supported();issues=[];count=0;normalized=0
 for i,b in enumerate(blocks):
  if b.get("excluded"):continue
  t=str(b.get("text",""));normalized+=sum(c in IGNORABLE for c in t);missing=sorted({c for c in t if ord(c) not in allowed and c not in "\n\r\t"+IGNORABLE and not (searchable and encodable(c))})
  if missing:
   count+=1
   if len(issues)<200:issues.append({"id":b.get("id",str(i)),"page":b.get("page",1),"text":t[:100],"characters":[{"text":c,"code":f"U+{ord(c):04X}"} for c in missing]})
 return {"count":count,"issues":issues,"normalized":normalized}
def read_blocks(args):
 if args.get("ocrFile"):
  with open(args["ocrFile"],encoding="utf-8") as f:
   for line in f:
    if line.strip():yield json.loads(line)
 else:yield from sorted(args.get("ocr",[]),key=lambda x:x["page"])

def number(v,lo=-100000,hi=100000):
 v=float(v)
 if not math.isfinite(v) or not lo<=v<=hi:raise ValueError('参数超出有效范围')
 return v

def replace(source,target):
 if os.name!='nt':os.replace(source,target);return True
 dll=C.WinDLL('kernel32',use_last_error=True)
 if os.path.exists(target):
  fn=dll.ReplaceFileW;fn.argtypes=[C.c_wchar_p,C.c_wchar_p,C.c_wchar_p,C.c_uint32,C.c_void_p,C.c_void_p];ok=fn(target,source,None,0,None,None)
 else:
  fn=dll.MoveFileExW;fn.argtypes=[C.c_wchar_p,C.c_wchar_p,C.c_uint32];ok=fn(source,target,8)
 if not ok:
  n=C.get_last_error();raise OSError(n,{5:'目标只读或没有写入权限',32:'目标文件被其他程序占用',33:'目标文件被锁定'}.get(n,'Windows 文件替换失败')+f' (Windows {n})')
 return True

def get_color(r,obj,stroke=False):
 vals=[C.c_uint() for _ in range(4)];(r.FPDFPageObj_GetStrokeColor if stroke else r.FPDFPageObj_GetFillColor)(obj,*map(C.byref,vals));return [v.value for v in vals]
def contains_ink_clip(r,clip,bounds=None,rectangles=None):
 """Only closed, axis-aligned rectangles; optionally require complete ink.
 Keep curves, holes, partial glyph clipping and unknown paths read-only.
 PDFium clip segments and object bounds are both in page coordinates.
 """
 from clip_contract import CLIP_TOLERANCE, _rect_clip
 if not clip or r.FPDFClipPath_CountPaths(clip)<=0:return True
 for i in range(r.FPDFClipPath_CountPaths(clip)):
  n=r.FPDFClipPath_CountPathSegments(clip,i)
  if n not in (4,5):return False
  pts=[]
  for j in range(n):
   s=r.FPDFClipPath_GetPathSegment(clip,i,j)
   if r.FPDFPathSegment_GetType(s)!=(r.FPDF_SEGMENT_MOVETO if j==0 else r.FPDF_SEGMENT_LINETO):return False
   x,y=C.c_float(),C.c_float()
   if not r.FPDFPathSegment_GetPoint(s,C.byref(x),C.byref(y)):return False
   pts.append((x.value,y.value))
  if not r.FPDFPathSegment_GetClose(s):return False
  if n==5:
   if math.dist(pts[0],pts[-1])>.001:return False
   pts.pop()
  # PDFium reports float32 corners, even when the stream CTM was a
  # higher precision inverse. Enforce the same inscribed clip in both paths.
  rect=_rect_clip(pts)
  if rect is None:return False
  if rectangles is not None:rectangles.append(list(rect))
  if bounds is not None and not (rect[0]<=bounds[0]+CLIP_TOLERANCE and rect[1]<=bounds[1]+CLIP_TOLERANCE and rect[2]>=bounds[2]-CLIP_TOLERANCE and rect[3]>=bounds[3]-CLIP_TOLERANCE):return False
 return True
def describe(r,obj,i,tp):
 typ=r.FPDFPageObj_GetType(obj);m=r.FS_MATRIX();r.FPDFPageObj_GetMatrix(obj,C.byref(m));b=[C.c_float() for _ in range(4)];r.FPDFPageObj_GetBounds(obj,*map(C.byref,b))
 out={'index':i,'type':{1:'text',2:'path',3:'image',4:'shading',5:'form'}.get(typ,'other'),'bounds':[v.value for v in b],'matrix':[m.a,m.b,m.c,m.d,m.e,m.f],'fill':get_color(r,obj),'stroke':get_color(r,obj,True)}
 if typ==1:
  n=r.FPDFTextObj_GetText(obj,tp,None,0);buf=(C.c_ushort*((n+1)//2))();r.FPDFTextObj_GetText(obj,tp,buf,n);size=C.c_float();r.FPDFTextObj_GetFontSize(obj,C.byref(size));out.update(text=bytes(buf)[:n].decode('utf-16-le',errors='replace').rstrip('\0'),size=size.value,renderMode=r.FPDFTextObj_GetTextRenderMode(obj))
 if typ==1:
  width=C.c_float();r.FPDFPageObj_GetStrokeWidth(obj,C.byref(width));out['strokeWidth']=width.value*math.hypot(m.a,m.b)
  font=r.FPDFTextObj_GetFont(obj);flags=r.FPDFFont_GetFlags(font) if font else 0;weight=r.FPDFFont_GetWeight(font) if font else 0
  # Source evidence for distinguishing small math subscripts and table
  # headers from independent pinyin, including during a headless save.
  word=out['text'].strip()
  if font and 1<=len(word)<=4 and word.isascii() and word.isalpha():
   name=C.create_string_buffer(256)
   if 0<r.FPDFFont_GetBaseFontName(font,name,len(name))<=len(name):
    out['labelFont']=name.value.decode('utf-8',errors='replace')
  out['fontBold']=weight>=600;out['fontItalic']=bool(flags & 64);out['bold']=out['fontBold'] or out['renderMode']==2
  out['syntheticItalic']=abs(m.a*m.c+m.b*m.d)>0.03*max(.00001,math.hypot(m.a,m.b)*math.hypot(m.c,m.d));out['italic']=out['fontItalic'] or out['syntheticItalic']
 if typ==2:
  segs=[]
  for j in range(r.FPDFPath_CountSegments(obj)):
   seg=r.FPDFPath_GetPathSegment(obj,j);x,y=C.c_float(),C.c_float();r.FPDFPathSegment_GetPoint(seg,C.byref(x),C.byref(y));segs.append({'type':r.FPDFPathSegment_GetType(seg),'x':x.value,'y':y.value,'close':bool(r.FPDFPathSegment_GetClose(seg))})
  width=C.c_float();r.FPDFPageObj_GetStrokeWidth(obj,C.byref(width));fill,stroke=C.c_int(),C.c_int();r.FPDFPath_GetDrawMode(obj,C.byref(fill),C.byref(stroke));n=max(0,r.FPDFPageObj_GetDashCount(obj));dash=(C.c_float*n)();r.FPDFPageObj_GetDashArray(obj,dash,n);phase=C.c_float();r.FPDFPageObj_GetDashPhase(obj,C.byref(phase));out.update(segments=segs,width=width.value,fillMode=fill.value,stroked=bool(stroke.value),cap=r.FPDFPageObj_GetLineCap(obj),join=r.FPDFPageObj_GetLineJoin(obj),dash=list(dash),dashPhase=phase.value)
 # Image replacement stays at its original Do, inside the existing clip. Unlike
 # text reflow, a rectangular partial image crop does not discard source ink.
 clip=r.FPDFPageObj_GetClipPath(obj);out['editable']=typ in (1,2,3) and (typ!=1 or out['renderMode']==0) and (not clip or r.FPDFClipPath_CountPaths(clip)<=0 or (typ==3 and contains_ink_clip(r,clip)))
 rectangles=[]
 if contains_ink_clip(r,clip,rectangles=rectangles):out['clipBounds']=rectangles
 out['simpleText']=typ==1 and out['renderMode'] in (0,2) and contains_ink_clip(r,clip,out['bounds'])
 if typ==1 and not out['simpleText'] and out['renderMode'] in (0,2) and rectangles:
  from clip_contract import inherited_ink_clips,validate_ink
  try:
   validate_ink([out['bounds']],inherited_ink_clips(rectangles,[out['bounds']]))
   out['simpleText']=True;out['clippedOverhang']=True
  except ValueError:pass
 if not out['editable']:out['reason']='复杂裁剪、嵌套或特殊绘制模式暂为只读'
 out['signature']=hashlib.sha256(json.dumps({k:out[k] for k in ['type','matrix','bounds']+(['text'] if typ==1 else [])},sort_keys=True).encode()).hexdigest()[:20];return out

def setmatrix(r,obj,m):
 if len(m)!=6:raise ValueError('变换矩阵须含六个数字')
 v=r.FS_MATRIX(*[number(x) for x in m])
 if not r.FPDFPageObj_SetMatrix(obj,C.byref(v)):raise ValueError('对象变换失败')
def settext(r,obj,text):
 global SUPPORTED
 if SUPPORTED is None:SUPPORTED=set(json.loads((ROOT/'fonts/codepoints.json').read_text()))
 text=clean_text(text)
 missing={c for c in text if ord(c) not in supported() and c not in '\n\r\t'}
 if missing:raise ValueError('内置字体暂不支持：'+''.join(sorted(missing))[:30])
 if len(text)>20000:raise ValueError('单个文字对象过长')
 data=text.encode('utf-16-le')+b'\0\0';buf=(C.c_ushort*(len(data)//2)).from_buffer_copy(data)
 if not r.FPDFText_SetText(obj,buf):raise ValueError('无法写入文字')

def render_fragment(pdf,r,edits):
 pages={};objects={};font=None;buffers=[];seen=set();font_cache={}
 pdf._folio_fonts=font_cache
 def page_for(p,inspect=True):
  if not isinstance(p,int) or not 1<=p<=len(pdf):raise ValueError('页码无效')
  if p not in pages:
   page=pdf[p-1];pages[p]=page
   if inspect:
    tp=page.get_textpage();objects[p]=[(r.FPDFPage_GetObject(page,i),describe(r,r.FPDFPage_GetObject(page,i),i,tp)) for i in range(r.FPDFPage_CountObjects(page))];tp.close()
  return pages[p]
 def font_for(fallback=False):
  key='DejaVuSans.ttf' if fallback else 'NotoSansSC.ttf'
  if key not in font_cache:
   data=font_bytes(key);buf=(C.c_ubyte*len(data)).from_buffer_copy(data);buffers.append(buf);f=r.FPDFText_LoadFont(pdf,buf,len(data),r.FPDF_FONT_TRUETYPE,True)
   if not f:raise ValueError('加载内置字体失败')
   font_cache[key]=f
  return font_cache[key]
 def text_objects(text,size):
  supported();runs=[]
  for c in clean_text(text).replace('\n',' ').replace('\r',' ').replace('\t',' '):
   fallback=ord(c) not in SUPPORTED
   if runs and runs[-1][0]==fallback:runs[-1][1]+=c
   else:runs.append([fallback,c])
  out=[];x=0
  for fallback,t in runs:
   f=font_for(fallback);obj=r.FPDFPageObj_CreateTextObj(pdf,f,size);settext(r,obj,t)
   b=[C.c_float() for _ in range(4)];r.FPDFPageObj_GetBounds(obj,*map(C.byref,b))
   # Advances use glyph metrics where available, bounds as conservative fallback.
   advance=0
   for c in t:
    width=C.c_float()
    if r.FPDFFont_GetGlyphWidth(f,ord(c),size,C.byref(width)):advance+=width.value
    else:advance+=size
   out.append((obj,x));x+=max(advance,.1)
  return out,max(x,.1)
 for e in edits:
  p=e['page'];page=page_for(p);idx=e.get('index');old=None;d={}
  if idx is not None:
   if not isinstance(idx,int) or idx<0 or idx>=len(objects[p]) or (p,idx) in seen:raise ValueError('对象编号无效或重复')
   seen.add((p,idx));old,d=objects[p][idx]
   if e.get('signature')!=d['signature']:raise ValueError('对象已变化，无法安全应用修改')
   if not d['editable']:raise ValueError(d['reason'])
  if e.get('delete'):
   if old:r.FPDFPage_RemoveObject(page,old);r.FPDFPageObj_Destroy(old)
   continue
  typ=e.get('type',d.get('type'));obj=old
  if typ=='text':
   size=number(e.get('size',d.get('size',12)),1,1000);matrix=e.get('matrix',d.get('matrix',[1,0,0,1,72,720]));text=str(e.get('text',d.get('text','')))
   width=float(e.get('boxWidth',0) or 0);lines=[]
   if width>0:
    line='';advance=0
    for c in clean_text(text):
     f=font_for(ord(c) not in supported() or ord(c) not in SUPPORTED);cw=C.c_float();r.FPDFFont_GetGlyphWidth(f,ord(c),size,C.byref(cw));w=cw.value or size
     if c=='\n' or (line and advance+w>width):lines.append(line);line='';advance=0
     if c!='\n':line+=c;advance+=w
    if line:lines.append(line)
   else:lines=text.splitlines() or ['']
   if len(lines)*size*float(e.get('lineHeight',1.4))>float(e.get('boxHeight',100000)):raise ValueError('文字超出文本框高度，请扩大范围或减少内容')
   for row,line in enumerate(lines):
    runs,_=text_objects(line,size)
    for item,x in runs:
     a,b,c,d0,tx,ty=matrix;y=-row*size*float(e.get('lineHeight',1.4));setmatrix(r,item,[a,b,c,d0,tx+a*x+c*y,ty+b*x+d0*y]);color=e.get('fill',[0,0,0,255]);r.FPDFPageObj_SetFillColor(item,*color);r.FPDFPage_InsertObject(page,item)
   continue
  elif typ=='path' and (old is None or e.get('segments',d.get('segments'))!=d.get('segments')):
   segs=e.get('segments',[])
   if not segs or len(segs)>10000 or segs[0]['type']!=2:raise ValueError('路径须以移动节点(2)开始')
   obj=r.FPDFPageObj_CreateNewPath(number(segs[0]['x']),number(segs[0]['y']));i=1
   while i<len(segs):
    q=segs[i];t=q['type']
    if t==0:r.FPDFPath_LineTo(obj,number(q['x']),number(q['y']))
    elif t==2:r.FPDFPath_MoveTo(obj,number(q['x']),number(q['y']))
    elif t==1:
     group=segs[i:i+3]
     if len(group)!=3 or any(q['type']!=1 for q in group):raise ValueError('贝塞尔曲线须含三个连续控制点')
     r.FPDFPath_BezierTo(obj,*[number(q[k]) for q in group for k in ('x','y')]);q=group[-1];i+=2
    else:raise ValueError('路径节点类型无效')
    if q.get('close'):r.FPDFPath_Close(obj)
    i+=1
   setmatrix(r,obj,e.get('matrix',d.get('matrix',[1,0,0,1,0,0])));r.FPDFPageObj_SetLineCap(obj,d.get('cap',0));r.FPDFPageObj_SetLineJoin(obj,d.get('join',0));dash=d.get('dash',[]);r.FPDFPageObj_SetDashArray(obj,(C.c_float*len(dash))(*dash),len(dash),d.get('dashPhase',0))
  if not obj:raise ValueError('不支持的对象')
  if 'matrix' in e:setmatrix(r,obj,e['matrix'])
  for key,fn in [('fill',r.FPDFPageObj_SetFillColor),('stroke',r.FPDFPageObj_SetStrokeColor)]:
   vals=e.get(key,d.get(key,[0,0,0,255]))
   if len(vals)!=4 or any(not isinstance(x,int) or not 0<=x<=255 for x in vals):raise ValueError('RGBA 颜色无效')
   fn(obj,*vals)
  if typ=='path':r.FPDFPageObj_SetStrokeWidth(obj,number(e.get('width',d.get('width',1)),0,1000));r.FPDFPath_SetDrawMode(obj,int(e.get('fillMode',d.get('fillMode',0))),bool(e.get('stroked',d.get('stroked',True))))
  if obj!=old:
   if old:
    place=next(i for i in range(r.FPDFPage_CountObjects(page)) if C.cast(r.FPDFPage_GetObject(page,i),C.c_void_p).value==C.cast(old,C.c_void_p).value);r.FPDFPage_RemoveObject(page,old);r.FPDFPageObj_Destroy(old);tail=[]
    while r.FPDFPage_CountObjects(page)>place:
     q=r.FPDFPage_GetObject(page,place);r.FPDFPage_RemoveObject(page,q);tail.append(q)
    r.FPDFPage_InsertObject(page,obj)
    for q in tail:r.FPDFPage_InsertObject(page,q)
   else:r.FPDFPage_InsertObject(page,obj)
 for page in pages.values():
  if not r.FPDFPage_GenerateContent(page):raise ValueError('页面内容生成失败')
 for page in pages.values():page.close()
 out=io.BytesIO();pdf.save(out);return out.getvalue()

def searchable_text(page,r,mode=None):
 # A large text layer can be a sequence of glyph indices, particularly in
 # bitmap Type 3 books. Sample independent positions, ignoring generated gaps.
 tp=page.get_textpage()
 try:
  text=tp.get_text_range().strip()
  if mode=='any':return len(text)>4
  if len(text)<=80:return False
  w,h=page.get_size()
  middle=tp.get_text_bounded(0,h*.15,w,h*.85).strip()
  if len(middle)<=50:return False
  invalid=sum((ord(c)<32 and c not in '\t\r\n') or '\x7f'<=c<='\x9f' or c=='\ufffd' for c in middle)
  if invalid>max(4,len(middle)//10):return False
  n=tp.count_chars()
  probe=getattr(r,'FPDFText_HasUnicodeMapError',None)
  if not probe or not n:return True
  # Explicitly sample the last part of the page even for very large text layers.
  count=min(192,n)
  errors=sum(probe(tp,(2*i+1)*n//(2*count))==1 for i in range(count))
  return errors*4<count
 finally:tp.close()

def recognize(pdf,r,args):
 if args.get('paragraphPreview') is True and not args.get('region'):
  raise ValueError('段落识别需要有效选区，请重新选择文字')
 import numpy as np
 import onnxruntime as ort
 ort.disable_telemetry_events()
 started=time.perf_counter();page=pdf[args['page']-1];bmp=None;img=None
 try:
  if args.get('skipText',True) and not args.get('region'):
   if searchable_text(page,r,args.get('skipMode')):
    return {'blocks':[],'skipped':True,'skipReason':'existing-text-coverage'}
  profile='v5' if args.get('profile')=='v5' else 'v6'
  threads=max(1,min(os.cpu_count() or 1,int(args.get('threads',4))));batch=max(1,min(32,int(args.get('batch',6))));key=(profile,threads,batch)
  if key not in ENGINES:
   ENGINES.clear()
   from rapidocr import RapidOCR,OCRVersion,ModelType
   names=['ch_PP-OCRv5_det_mobile','ch_PP-OCRv5_rec_mobile'] if profile=='v5' else ['multi_PP-OCRv6_det_small','multi_PP-OCRv6_rec_small'];params={'Global.log_level':'error','Global.max_side_len':3200,'Global.text_score':.3,'Rec.rec_batch_num':batch,'EngineConfig.onnxruntime.intra_op_num_threads':threads,'EngineConfig.onnxruntime.inter_op_num_threads':1}
   for task,name in zip(['Det','Rec','Cls'],names+['ch_ppocr_mobile_v2.0_cls_mobile']):
    file=ROOT/'models'/f'{name}.onnx'
    if not file.exists():raise ValueError('离线模型缺失：'+file.name)
    params[task+'.model_path']=str(file)
    if task!='Cls':params[task+'.ocr_version']=OCRVersion.PPOCRV5 if profile=='v5' else OCRVersion.PPOCRV6;params[task+'.model_type']=ModelType.MOBILE if profile=='v5' else ModelType.SMALL
   ENGINES[key]=RapidOCR(params=params)
  loaded=time.perf_counter()
  from ocr_raster import resolution,uses_jpx,jpx_image
  scale=resolution(page,number(args.get('dpi',180),72,300))
  jpx=uses_jpx(page);recovered=False;excluded=0;proof_slots=[];proof_line=[]
  if jpx and args.get('_readerBitmap'):
   from ocr_raster import verified_bitmap
   img=verified_bitmap(page,scale,args['_readerBitmap']);recovered=True
  elif jpx:
   import subprocess
   try:img,recovered=jpx_image(page,args,scale)
   except (ValueError,OSError,subprocess.TimeoutExpired) as exc:
    if args.get('_readerAvailable'):
     from ocr_raster import fallback_request
     return {'readerRequest':fallback_request(page,args,scale)}
    raise ValueError('此页的 JPEG 2000 图像无法解码，原件未更改。可单独重试此页。') from exc
  else:
   from ocr_raster import paragraph_bitmap
   selection=args.get('paragraphSelection') if args.get('region') and args.get('paragraphPreview') is True else None
   bmp,excluded=paragraph_bitmap(page,scale,selection,proof_slots,proof_line)
   img=bmp.to_pil().convert('RGB')
  w,h=img.size;rx=ry=0;region=args.get('region')
  if region:
   x,y,rw,rh=[number(v,0,1) for v in region];rx=int(x*w);ry=int(y*h)
   right=min(w,int((x+rw)*w));bottom=min(h,int((y+rh)*h))
   if right<=rx or bottom<=ry:raise ValueError('OCR 选区为空，请重新框选')
   crop=img.crop((rx,ry,right,bottom));img.close();img=crop
  preview=bool(region and args.get('paragraphPreview') is True)
  cw,ch=img.size
  angle=page.get_rotation()%360 if preview else 0
  if angle:
   # The paragraph editor uses original, unrotated page coordinates. Undo
   # /Rotate on the small crop only, never on the shared document handle.
   from PIL import Image
   upright=img.transpose({90:Image.Transpose.ROTATE_90,180:Image.Transpose.ROTATE_180,270:Image.Transpose.ROTATE_270}[angle])
   img.close();img=upright
  rendered=time.perf_counter()
  from ocr_diagnostics import recognize_with_evidence
  evidence,diagnostics=recognize_with_evidence(ENGINES[key],np.asarray(img));recognized=time.perf_counter();blocks=[]
  diagnostics.update(rasterizer=('PDF.js' if args.get('_readerBitmap') else 'Ghostscript') if jpx else 'PDFium',effectiveDpi=round(72*scale,2))
  if recovered:diagnostics['renderWarning']='原文件中的 JPEG 2000 图像有解码异常，请对照原页核对识别结果'
  if preview:
   if excluded:diagnostics['excludedTextObjects']=excluded
   with img.copy() as small:
    small.thumbnail((1800,1600))
    picture=io.BytesIO();small.save(picture,'PNG')
    diagnostics['paragraphPreview']=base64.b64encode(picture.getvalue()).decode('ascii')
  def native(pt):
   u,v=map(float,pt)
   if angle==90:u,v=cw-v,u
   elif angle==180:u,v=cw-u,ch-v
   elif angle==270:u,v=v,ch-u
   x,y=C.c_double(),C.c_double();r.FPDF_DeviceToPage(page,0,0,w,h,0,round(u+rx),round(v+ry),C.byref(x),C.byref(y));return [x.value,y.value]
  region_quad=[native(pt) for pt in [[0,0],[img.width,0],[img.width,img.height],[0,img.height]]] if region else None
  if proof_slots and len(evidence)<len(proof_slots):
   from ocr_diagnostics import recover_slots
   extra=recover_slots(ENGINES[key],np.asarray(img),region_quad,proof_slots,evidence)
   if extra:
    evidence.extend(extra)
    diagnostics['recoveredSlots']=len(extra)
    recognized=time.perf_counter()
  for b in evidence:
   if recovered:
    b['needsReview']=True
    b['diagnostic']['reasons'].append('image-decoding')
    b['diagnostic']['renderWarning']=diagnostics['renderWarning']
   b['quad']=[native(v) for v in b['quad']]
   for candidate in b['diagnostic']['candidates']:candidate['quad']=[native(v) for v in candidate['quad']]
   b['diagnostic']['detectedQuad']=[native(v) for v in b['diagnostic']['detectedQuad']]
   blocks.append({**b,'page':args['page']})
  # Spatial duplicate suppression preserves legitimate repeated words at distinct locations.
  unique=[];buckets={}
  for b in blocks:
   k=''.join(b['text'].split());seen=buckets.setdefault(k,[])
   if any(max(abs(b['quad'][j][v]-x['quad'][j][v]) for j in range(4) for v in (0,1))<2 for x in seen):continue
   seen.append(b);unique.append(b)
  from ocr_reading_order import reading_order
  ordered=reading_order(unique)
  if proof_line:
   from ocr_diagnostics import recover_line
   candidate=recover_line(ENGINES[key],np.asarray(img),region_quad,proof_line,ordered)
   if candidate:diagnostics['lineCandidate']=candidate
   recognized=time.perf_counter()
  if preview and not angle and not jpx and args.get('maskBoxes'):
   try:
    from bitmap_font import restore_line
    face=restore_line(page,ordered,args['maskBoxes'])
    if face:diagnostics['maskFont']=face
   except (ValueError,RuntimeError,TypeError,ArithmeticError,OSError):
    # OCR and manual correction are still available without a source face.
    diagnostics['maskFontUnavailable']=True
  return {'regionQuad':region_quad,'rss':sample_memory(),'blocks':ordered,'skipped':False,'seconds':recognized-rendered,'diagnostics':diagnostics,'profile':profile,'timing':{'load':loaded-started,'render':rendered-loaded,'recognize':recognized-rendered,'total':time.perf_counter()-started},'engine':'RapidOCR / ONNX Runtime CPU','threads':threads,'batch':batch}
 finally:
  if img is not None:img.close()
  if bmp is not None:bmp.close()
  page.close()

def run(args, *, _preview=False, _tagged_preview_page=None, _column_ids=None, _patch_streams=None):
 global CACHED_PDF,CACHED_PATH
 if args.get('command') in ('large-info','large-save','large-page','large-text'):
  from large_pdf import process
  return process(args,emit)
 if args.get('command') in ('qpdf-status','qpdf-decrypt','qpdf-repair'):
  from qpdf_tools import process
  return process(args)
 if args.get('command')=='replace':return replace(args['source'],args['target'])
 if args.get('command')=='preflight':return preflight(read_blocks(args),searchable=args.get('searchable') is True)
 if args.get('command') in ('font-scan','font-warm'):
  from font_warmup import scan,warm
  return scan(args) if args['command']=='font-scan' else warm(args)
 if args.get('command')=='font-recommend':
  from font_similarity import recommend
  return {'fonts':recommend(args.get('fontKey'),str(args.get('missing',''))[:100000],str(args.get('sample',''))[:500])}
 if args.get('command')=='font-tools':
  from font_tools import process
  return process(args)
 if args.get('command')=='font-catalog':
  from system_fonts import list_fonts
  return list_fonts()
 if args.get('command')=='font-fast':
  from fast_layout import font_data
  return font_data(args.get('fontKey'))
 if args.get('command')=='font-data':
  from font_match import load_font
  font=load_font(args.get('fontKey'))
  if not font:raise ValueError('字体不可用')
  label=str(args.get('previewText',''))[:160]
  if label:
   from font_preview import preview_font
   return {'base64':preview_font(font['path'],label)}
  sample=''.join(c for c in '文字示例中文测试 Aa 123' if ord(c) in font['coverage'])
  if len(sample.strip())<4:sample=''.join(chr(c) for c in sorted(font['coverage']) if c>=0x4e00 and c<=0x9fff)[:8] or sample
  return {'base64':base64.b64encode(Path(font['path']).read_bytes()).decode(),'sample':sample or 'Aa'}
 if args.get('command')=='font-select':
  from system_fonts import select_font
  return select_font(args.get('fontId'))
 if args.get('command')=='table-export':
  from table_export import export
  return export(args['table'],args['format'])
 if args.get('command')=='table-render':
  from table_render import render
  return render(args['table'])
 if args.get('command')=='fit-ink':
  from fit_ink import process as fit_ink
  return fit_ink(args)
 if args.get('command')=='flow-prime-layout':
  import fitz, fast_layout, font_match, browser_fonts, generated_cmaps
  return {'ready':True}
 if args.get('command')=='flow-layout':
  from story import layout,fit_frame
  if args['model'].get('fitFrame') is True:return fit_frame(args['model'])
  return layout(args['model'])
 if args.get('command')=='layout':
  from story import analyze
  return analyze(Path(args['input']),args.get('page',1))
 if args.get('command')=='heading-styles':
  from heading_styles import collect
  return collect(args)
 if args.get('command')=='contents-bundle':
  from contents_bundle import process
  return process(args)
 if args.get('command')=='font-label-outlines':
  from indexed_outlines import process
  return process(args)
 if args.get('command')=='bookmark-list':
  from bookmark_output import print_bookmark_list
  return print_bookmark_list(args.get('options'))
 if args.get('command')=='bookmark-spelling':
  from bookmark_spelling import process
  return process(args)
 if args.get('command')=='bookmark-match':
  from bookmark_match import process
  return process(args)
 if args.get('command')=='bookmark-binding':
  from bookmark_binding import process
  return process(args)
 if args.get('command')=='document-utilities':
  from document_utilities import process
  return process(args)
 if args.get('command')=='document-assemble':
  from document_assembly import assemble
  return assemble(args)
 if args.get('command')=='vector-list':
  from pypdf import PdfReader
  from vector_graphics import list_graphics
  with open(args['input'],'rb') as stream:
   pg=PdfReader(stream).pages[args['page']-1]
   return {'graphics':list_graphics(pg)}
 if args.get('command')=='studio-list':
  from pypdf import PdfReader
  from creative_graphics import inspect as studio_inspect
  with open(args['input'],'rb') as stream:
   return {'graphics':studio_inspect(PdfReader(stream).pages[args['page']-1],args.get('id'))}
 if args.get('command')=='studio-reference':
  from creative_graphics import reference
  return reference(Path(args['input']).read_bytes() if 'input' in args else base64.b64decode(args['bytes']),args['page'],args.get('maxSide',1600))
 if args.get('command')=='studio-raster':
  import fitz
  with fitz.open(stream=base64.b64decode(args['pdfData']),filetype='pdf') as doc:
   return {'imageData':base64.b64encode(doc[0].get_pixmap(matrix=fitz.Matrix(2,2),alpha=True).tobytes('png')).decode()}
 if args.get('command')=='image-export':
  if args.get('studio'):
   from image_studio import export_image
   return export_image(args)
  from image_adjustments import source_image, process, bounded
  image=process(source_image(args),args.get('adjustments') or {})
  if args.get('perspective'):
   from image_geometry import rectify
   image=rectify(image,args['perspective'])
  if args.get('crop'):
   from PIL import Image, ImageDraw
   l,t,r,b=[bounded(v,0,99,'crop')/100 for v in args['crop']]
   if l+r>=1 or t+b>=1:raise ValueError('裁剪范围无效')
   image=image.convert('RGBA');mask=Image.new('L',image.size,0)
   ImageDraw.Draw(mask).rectangle((round(l*image.width),round(t*image.height),round((1-r)*image.width)-1,round((1-b)*image.height)-1),fill=255)
   from PIL import ImageChops
   image.putalpha(ImageChops.multiply(image.getchannel('A'),mask))
  buf=io.BytesIO();image.save(buf,format='PNG')
  return {'imageData':base64.b64encode(buf.getvalue()).decode()}
 if args.get('command')=='image-replace':
  from image_adjustments import replace_pixels
  return replace_pixels(args)
 if args.get('command')=='image-preview':
  from image_adjustments import preview
  return preview(args)
 if args.get('command')=='flow-prime-preview':
  # Import the same engines used by the first background render. No document,
  # canvas or layout is opened until a paragraph is selected.
  import pypdfium2, preview_page
  return {'ready':True}
 if args.get('command')=='flow-background':
  from preview_page import preview_source, compact_preview
  number=args.get('page',1);page_data,target,tagged=preview_source(args)
  edits=[{**e,'page':target} for e in args.get('edits',[]) if e['page']==number]
  if args.get('imagePreviews') is not None:
   for edit in edits:
    if edit.get('type')=='image':
     edit['_previewLimit']=1200
     edit['_previewImage']=args['imagePreviews'].get(str(edit.get('index')))
  blocks=[{**b,'page':target} for b in read_blocks(args) if b['page']==number]
  column_ids=set()
  streams=[] if (args.get('contentPatch') is True and not tagged and not blocks and
                  len(edits)==len(args.get('edits',[]))==1 and not args.get('ocr') and
                  not args.get('ocrFile') and args.get('imagePreviews') is None) else None
  data=run({'command':'apply','page':target,'bytes':base64.b64encode(page_data).decode(),'edits':edits,'blocks':blocks,'ocr':blocks,'resolvedForms':True},_preview=True,_tagged_preview_page=target if tagged else None,_column_ids=column_ids,_patch_streams=streams)['bytes']
  if args.get('imagePreviews') is not None:data=compact_preview(data)
  result={'pdf':data,**({'preservedColumns':sorted(column_ids)} if column_ids else {})}
  if streams and len(streams)==1:
   from targeted_save import content_patch
   patch=content_patch(args,streams[0])
   if patch:result['contentPatch']=patch
  return result
 import pypdfium2 as p
 # Keep a document open across requests only for OCR jobs (stable input path,
 # worker killed when the job ends). One-off OCR inputs are per-request temp or
 # source-store files; an open handle on Windows blocks their deletion.
 if args.get('command')=='ocr' and 'input' in args and args.get('cacheInput'):
  if CACHED_PATH!=args['input']:
   if CACHED_PDF:CACHED_PDF.close()
   CACHED_PDF=p.PdfDocument(args['input']);CACHED_PATH=args['input']
  page=args.get('page',1)
  if not isinstance(page,int) or not 1<=page<=len(CACHED_PDF):raise ValueError('页码无效')
  return recognize(CACHED_PDF,p.raw,args)
 if args.get('command')=='inspect' and not args.get('resolvedForms'):
  from inspection_source import inspection_source
  source=Path(args['input']) if 'input' in args else base64.b64decode(args['bytes'])
  data,selected=inspection_source(source,args.get('page',1),args.get('inspectionSourceHash'))
  args={**args,'page':selected}
 else:
  data=Path(args['input']).read_bytes() if 'input' in args else base64.b64decode(args['bytes'])
 if args.get('command')=='apply' and not args.get('resolvedForms'):
  from form_compat import reopen
  numbers=[e.get('page',1) for e in args.get('edits',[])]
  data=reopen(data,numbers,edit_view=True)
 with p.PdfDocument(data) as pdf:
  cmd=args['command'];page=args.get('page',1)
  if not isinstance(page,int) or not 1<=page<=len(pdf):raise ValueError('页码无效')
  if cmd=='inspect':
   page_no=page;page=pdf[page-1];rotation=page.get_rotation();page.set_rotation(0);box=page.get_mediabox();crop=page.get_bbox()
   artwork=args.get('imagesOnly') or args.get('graphicsOnly')
   count=p.raw.FPDFPage_CountObjects(page)
   if artwork:
    kinds=(3,) if args.get('imagesOnly') else (2,3)
    # Count only top-level page objects, just like the full editor. Text-only
    # pages need neither a text page nor a second parse to return no artwork.
    if not any(p.raw.FPDFPageObj_GetType(p.raw.FPDFPage_GetObject(page,i)) in kinds for i in range(count)):
     page.close()
     left,bottom,right,top=crop
     return {'objects':[],'size':[right-left,top-bottom],'pageRotation':rotation,'pageBox':list(crop),
             'pageOrigin':[left,bottom],'editSummary':{'editableTextObjects':0,'nestedTextObjects':0,
             'message':'本页没有可安全替换的文字；扫描页可先 OCR，也可添加文字'}}
   tp=page.get_textpage()
   out={'objects':[describe(p.raw,p.raw.FPDFPage_GetObject(page,i),i,tp) for i in range(count)],
        'size':[box[2]-box[0],box[3]-box[1]],'pageRotation':rotation,'pageBox':list(box)}
   if not artwork:
    from form_diagnostics import annotate
    annotate(p.raw,page,out['objects'])
    from original_layout import inspect as inspect_origins
    inspect_origins(p.raw,page,tp,out['objects'],out['size'][1])
   tp.close()
   if not artwork:
    from original_layout import restore_owned_origins
    restore_owned_origins(p.raw,page,out['objects'],out['size'][1])
   page.close()
   from content import check_editable,map_objects
   from pypdf import PdfReader
   pg=PdfReader(io.BytesIO(data)).pages[page_no-1]
   try:
    parsed=map_objects(pg)
   except NotImplementedError:
    # Unsupported stream filters must never be rewritten as empty streams.
    # Keep the byte stream untouched and allow independent additions.
    parsed=None;mapped=None
    for o in out['objects']:
     o.update(editable=False,flowEditable=False,styleEditable=False,reason='原内容使用了不支持的编码，已保留原始数据')
   else:mapped=check_editable(pg,out['objects'],parsed,artwork_only=artwork)
   if artwork:
    kinds=('image',) if args.get('imagesOnly') else ('image','path')
    out['objects']=[o for o in out['objects'] if o['type'] in kinds]
   else:
    from font_match import inspect_fonts
    out['fonts']=inspect_fonts(data,page_no,out['objects'],mapped,parsed[0],source_page=pg,
                               page_height=out['size'][1]) if parsed else {}
    from table_geometry import inspect_tables
    out['tables']=inspect_tables(data,page_no)
   # PDFium object coordinates are in PDF user space; the visible editor uses
   # the CropBox's top-left origin. Keep raw signatures for write ownership.
   left,bottom,right,top=crop;old_height=out['size'][1]
   from content import visible_owned_groups
   visible_groups=visible_owned_groups(mapped,out['objects'],crop) if not artwork else set()
   for o in out['objects']:
    o['bounds']=[o['bounds'][0]-left,o['bounds'][1]-bottom,o['bounds'][2]-left,o['bounds'][3]-bottom]
    # An off-page glyph can only participate in its verified saved paragraph.
    # Never offer it as a standalone object or style target.
    if o['type']=='text':
     x0,y0,x1,y1=o['bounds']
     if x1<0 or y1<0 or x0>right-left or y0>top-bottom:
      o.update(editable=False,flowEditable=o.get('flowGroup') in visible_groups,
               styleEditable=False,reason='文字位于页面裁剪区域之外')
    o['matrix'][4]-=left;o['matrix'][5]-=bottom
    for g in o.get('glyphs',[]):
     g['x']-=left;g['originX']-=left;g['y']-=old_height-top;g['baseline']-=old_height-top
    # PDFium can suppress the second of two tightly spaced, identical
    # letters. A verified one-glyph show has its own text matrix and ink
    # bounds, including for a label that crosses the page edge. Recover that
    # origin directly, without extrapolating a neighbouring advance.
    if (o.get('flowGroup') in visible_groups and not o.get('glyphs') and
        o.get('textSpacingExplicit') and o.get('flowEditable')):
     entry=mapped[o['index']]
     actual=entry.get('actualText','')
     if (isinstance(actual,str) and len(actual)==1 and not actual.isspace()
         and actual==o['text'].rstrip(' ') and x1>x0 and y1>y0):
      o['glyphs']=[dict(text=actual,originX=o['matrix'][4],baseline=top-bottom-o['matrix'][5],
                        x=x0,y=top-bottom-y1,w=x1-x0,h=y1-y0)]
   out['size']=[right-left,top-bottom];out['pageOrigin']=[left,bottom];out['pageBox']=list(crop)
   editable=sum(bool(o.get('flowEditable')) for o in out['objects'])
   nested=sum(o.get('nestedContent',{}).get('text',0) for o in out['objects'])
   out['editSummary']={'editableTextObjects':editable,'nestedTextObjects':nested}
   if parsed is None:
    out['editSummary']['message']='部分原内容无法解码，已保留原始数据。仍可添加文字和批注。'
    out['editSummary']['unsupportedEncoding']=True
   elif not editable:
    out['editSummary']['message']=('文字位于受保护的复合对象内，暂不能安全替换；可添加文字' if nested else '本页没有可安全替换的文字；扫描页可先 OCR，也可添加文字')
   return out
  if cmd=='apply':
   from content import compose
   report=preflight(read_blocks(args),searchable=True);editreport=preflight([e for e in args.get('edits',[]) if e.get('type')=='text' and not e.get('delete')])
   if report['count'] or editreport['count']:
    bad=(report['issues']+editreport['issues'])[0];raise ValueError(f"第 {bad['page']} 页有字体未覆盖字符："+' '.join(c['code'] for c in bad['characters'])+'；请在 OCR 问题列表校对或排除此条')
   def inspect(number):
    page=pdf[number-1];page.set_rotation(0);tp=page.get_textpage();des=[describe(p.raw,p.raw.FPDFPage_GetObject(page,i),i,tp) for i in range(p.raw.FPDFPage_CountObjects(page))]
    from original_layout import inspect as inspect_origins
    box=page.get_mediabox();inspect_origins(p.raw,page,tp,des,box[3]-box[1])
    tp.close();page.close();return des
   def fragment(width,height,edits):
    d=p.PdfDocument.new();pg=d.new_page(width,height);pg.close()
    try:return render_fragment(d,p.raw,[{**e,'page':1} for e in edits])
    finally:
     for font in getattr(d,"_folio_fonts",{}).values():p.raw.FPDFFont_Close(font)
     d.close()
   def progress(number):
    if args.get('progress'):emit({'progress':{'page':number,'stage':'write'}})
   data=compose(data,args.get('edits',[]),read_blocks(args),inspect,fragment,progress,preview=_preview,
                tagged_preview_page=_tagged_preview_page,targeted=not args.get('ocrFile') and not args.get('ocr'),column_ids=_column_ids,patch_streams=_patch_streams)
   if 'output' in args:Path(args['output']).write_bytes(data);return {'bytes':len(data)}
   return {'bytes':base64.b64encode(data).decode()}
  if cmd=='ocr':return recognize(pdf,p.raw,args)
  raise ValueError('未知命令')
PROTOCOL_OUT = None
PROTOCOL_CONTEXT = {}
def emit(message):
 print(json.dumps({**PROTOCOL_CONTEXT,**message},ensure_ascii=True),file=PROTOCOL_OUT or sys.__stdout__,flush=True)

if __name__=='__main__':
 # Retain a dedicated protocol descriptor before redirecting fd1. Native library
 # printf/logging now goes to stderr, including calls outside redirect_stdout.
 PROTOCOL_OUT=os.fdopen(os.dup(sys.stdout.fileno()),'w',encoding='utf-8',buffering=1)
 os.dup2(sys.stderr.fileno(),sys.stdout.fileno())
 sys.stdout=sys.stderr
 for line in sys.stdin:
  PROTOCOL_CONTEXT={}
  try:
   args=json.loads(line)
   PROTOCOL_CONTEXT={k:args[k] for k in ('requestId','epoch') if k in args}
   result=run(args)
   emit({'result':result})
  except Exception as e:
   traceback.print_exc(file=sys.stderr);emit({'error':str(e)})
