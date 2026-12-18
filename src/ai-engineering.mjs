import {inspectPage,nativeRequest,releaseSource} from './native-source.mjs';
import {liveParagraphs,upsertParagraph,checkParagraph,currentParagraphIds} from './ai-paragraphs.mjs';
import {frameBoundsOnPage} from './frame-transform.mjs';
export function compactUtilityResult(result){
 const {report,...out}=result;
 if(out.validation){const {report,...validation}=out.validation;out.validation=validation;}
 if(out.standards?.fonts){
  const {fonts, ...standards}=out.standards;
  out.standards=standards;
 }
 return out;
}
export function installEngineeringTools({S,exportPDF,session,writeFile,rev,approve,liveContext,documentUtilities,applyContent}){
 return async (name,a,approved=false,timely=()=>{})=>{
  if(!approved&&!approve(a))throw Error('用户拒绝操作');
  const before=rev(),capture=session.capture();
  if(a.revision&&a.revision!==before)throw Error('Stale document revision');
  const imageResult=(r)=>{const {image,mimeType,...info}=r;return {content:[{type:'text',text:JSON.stringify({...info,revision:before})},{type:'image',mimeType,data:image}]};};
  if(name==='folio_structure'){
   if(!a.revision)throw Error('请先获取当前文档版本');
   return {revision:before,...compactUtilityResult(await documentUtilities({action:a.action,options:a.options||{}}))};
  }
  if(name==='folio_fonts'&&['paragraphs','apply'].includes(a.action)){
   if(!S.pdf||S.busy)throw Error('请先打开文档并等待处理完成');
   const page=a.page??liveContext().currentPage;
   if(!Number.isSafeInteger(page)||page<1||page>S.info.pageCount)throw Error('页码无效');
   const bytes=S.bytes,current=S.nativeEdits;
   const fresh=()=>{
    timely();session.assert(capture);
    if(S.busy||S.flowDraftDirty||S.imageEdit?.editing)throw Error('请先完成当前页面编辑');
    if(S.bytes!==bytes||S.nativeEdits!==current||rev()!==before)throw Error('正文已变化，请重新读取段落');
   };
   fresh();
   if(a.action==='apply'&&a.revision!==before)throw Error('字体修改需要最新文档版本');
   const inspected=await inspectPage(bytes,page);fresh();
   const candidates=liveParagraphs(inspected,page,current).filter(c=>!c.model.requiresOCR);
   if(a.action==='paragraphs')return {page,revision:before,paragraphs:candidates.map(c=>({
    id:c.id,text:c.model.text,fontKey:c.model.fontKey,frame:c.model.frame,reason:c.reason||"",edited:!!c.existing,
    ...(c.model.frameTransform?{frameTransform:c.model.frameTransform,pageBounds:frameBoundsOnPage(c.model)}:{})
   }))};
   const o=a.options||{},candidate=candidates.find(c=>c.id===o.paragraphId);
   if(!candidate||candidate.reason)throw Error(candidate?.reason||'段落 ID 无效');
   if(typeof o.fontKey!=='string'||!o.fontKey.trim()||o.size!==undefined&&(!Number.isFinite(o.size)||o.size<=0))
    throw Error('字体或字号无效');
   if(o.frame!==undefined&&(!o.frame||typeof o.frame!=='object'||Array.isArray(o.frame)||
      Object.entries(o.frame).some(([k,v])=>!['x','y','width','height'].includes(k)||!Number.isFinite(v)||
       (k==='height'||k==='width')&&v<=0)))throw Error('文本框参数无效');
   const model=structuredClone(candidate.model);
   const coverage=await nativeRequest({command:'font-tools',action:'coverage',options:{fontKey:o.fontKey,text:model.text}});
   fresh();
   if(!coverage.complete)throw Error('字体缺少字符：'+coverage.missing.join(''));
   const font=await nativeRequest({command:'font-tools',action:'inspect',options:{fontKey:o.fontKey}});
   fresh();
   if(font.embeddingFlags&2)throw Error('字体声明限制嵌入');
   const style={fontKey:font.fontKey,cjkFontKey:font.fontKey,latinFontKey:font.fontKey,...(o.size!==undefined?{size:o.size}:{})};
   Object.assign(model,style);model.runs=model.runs?.map(r=>({...r,...style}));
   delete model.originalLayout;delete model.fastLayout;
   delete model.acceptPaintOrder;delete model.fitFrame;delete model.allowOverflow;
   if(o.frame)model.frame={...model.frame,...o.frame};
   const layout=await window.desktop.flowLayout(model);fresh();
   const next=[...current],entry=upsertParagraph(next,candidate,model,layout,page);
   const warnings=checkParagraph(entry,inspected,next,layout);
   await nativeRequest({command:'flow-background',bytes,page,edits:next,ocr:S.ocrReference?[]:S.ocr,ocrReference:S.ocrReference});
   fresh();
   await applyContent(next,S.ocr);
   return {applied:true,page,revision:rev(),currentId:currentParagraphIds(S.nativeEdits,page).get(entry.id),fontKey:font.fontKey,warnings,next:'使用 folio_render 查看实际字形和版式，可撤销。'};
  }
  if(name==='folio_fonts'&&a.action!=='document'){
   const r=await nativeRequest({command:'font-tools',action:a.action,options:a.options||{}});
   if(r.image)return imageResult(r);
   if(r.bytes){const bytes=Uint8Array.from(atob(r.bytes),c=>c.charCodeAt(0));return {saved:!!await writeFile('font.'+r.extension,bytes,r.extension),size:r.size};}
   return r;
  }
  if(!S.pdf)throw Error('请先打开文档');
  const page=a.page??liveContext().currentPage,bytes=await exportPDF();
  session.assert(capture);
  try{
   if(name==='folio_fonts'){
    const result=await nativeRequest({command:'inspect',bytes,page});session.assert(capture);
    return {page,revision:before,fonts:result.fonts,objects:result.objects?.filter(o=>o.type==='text').slice(0,500).map(({index,signature,fontKey,fontName,text})=>({index,signature,fontKey,fontName,text:text?.slice(0,200)}))};
   }
   const r=await nativeRequest({command:'document-utilities',bytes,action:'render-page',options:{page,dpi:a.dpi??144,region:a.region??[0,0,1,1],layers:a.layers,annotations:a.annotations}});
   session.assert(capture);return imageResult(r);
  }finally{if(bytes!==S.bytes)await releaseSource(bytes);}
 };
}
