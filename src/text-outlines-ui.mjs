import { icon } from "./icons.mjs";
import { t, translate } from "./i18n.mjs";
import { pageRange } from "./generation.mjs";
import { fromBase64 } from "./portable-state.mjs";
import { nativeRequest, releaseSource } from "./native-source.mjs";

export function textOutlines({S,session,exportPDF,writeFile,toast}) {
  if(!S.pdf||S.busy||document.querySelector(".outline-text-dialog"))return;
  const token=session.capture(), previous=document.activeElement, total=S.info.pageCount;
  const dialog=document.createElement("dialog");
  dialog.className="document-tools outline-text-dialog";
  dialog.setAttribute("aria-label",t("文本转曲"));
  dialog.innerHTML='<header><div><h2>文本转曲</h2><p translate="no"></p></div><button data-close aria-label="关闭">'+icon("close")+'</button></header>'+
    '<div class="ot-body"><section class="ot-options">'+
    '<label>页面范围<select data-scope><option value="current">当前页</option><option value="all">全部页面</option><option value="custom">自定义范围</option></select></label>'+
    '<label>页码<input data-pages placeholder="1-5,8,12-20"></label>'+
    '<label>页面子集<select data-parity><option value="all">全部</option><option value="odd">奇数页</option><option value="even">偶数页</option></select></label>'+
    '<label>转换字体<select data-font><option value="">所有可转曲字体</option></select></label>'+
    '<label class="ot-check"><input type="checkbox" data-forms checked>包括嵌套图形中的文字</label>'+
    '<p class="ot-info">将可见文字转换为矢量路径。已转曲文字将无法搜索或作为文字编辑。不可见的 OCR 文字、批注和表单域会保留。</p>'+
    '<div class="ot-details"></div></section>'+
    '<section class="ot-review">'+
    '<div class="ot-bar"><button data-prev aria-label="上一页">‹</button><span data-page-number></span><button data-next aria-label="下一页">›</button>'+
    '<select data-zoom aria-label="预览缩放"><option value="fit">适合页面</option><option value="width">适合宽度</option><option value="1">100%</option><option value="2">200%</option><option value="4">400%</option></select></div>'+
    '<div class="ot-view" tabindex="0"><div class="ot-paper" hidden><img data-original alt="转曲前"><img data-result alt="转曲后"><i></i></div>'+
    '<p class="ot-loading"></p></div>'+
    '<label class="ot-split">转曲前<input data-split aria-label="转曲前后对比" type="range" min="0" max="100" value="50">转曲后</label>'+
    '</section></div>'+
    '<footer><span aria-live="polite" role="status"></span><button data-refresh>刷新预览</button><button data-save class="primary">另存副本…</button></footer>';
  const q=s=>dialog.querySelector(s);
  const pages=q("[data-pages]"),scope=q("[data-scope]"),parity=q("[data-parity]"),font=q("[data-font]");
  const view=q(".ot-view"),paper=q(".ot-paper"),original=q("[data-original]"),result=q("[data-result]"),zoom=q("[data-zoom]");
  const loading=q(".ot-loading"),info=q(".ot-details"),save=q("[data-save]"),refresh=q("[data-refresh]"),status=q('[role="status"]');
  const prev=q("[data-prev]"),next=q("[data-next]"),split=q("[data-split]");
  q("header p").textContent=S.name;
  pages.value=String(S.page);
  let closed=false,revision=0,writing=false,snapshot,timer,selection=[],index=0,inflight=false,pending=false;
  const availableFonts=new Set();
  function message(text){status.textContent=text;status.title=text;}
  function close(){
    if(writing)return;
    closed=true;revision++;clearTimeout(timer);
    snapshot?.then(bytes=>{if(bytes!==S.bytes)void releaseSource(bytes);},()=>{});
    resize.disconnect();
    dialog.close();dialog.remove();previous?.focus({preventScroll:true});
  }
  const valid=id=>!closed&&revision===id;
  function layout() {
    if(paper.hidden || !original.naturalWidth)return;
    const width=Math.max(80,view.clientWidth-26),height=Math.max(80,view.clientHeight-26);
    const w=original.naturalWidth,h=original.naturalHeight;
    const scale=zoom.value==="fit"?Math.min(width/w,height/h):zoom.value==="width"?width/w:Number(zoom.value);
    paper.style.width=Math.round(w*scale)+"px";
    paper.style.height=Math.round(h*scale)+"px";
  }
  function updateZoom(action,x=view.clientWidth/2,y=view.clientHeight/2) {
    if(paper.hidden)return;
    const rect=paper.getBoundingClientRect(),pos=view.getBoundingClientRect();
    const px=(pos.left+x-rect.left)/rect.width,py=(pos.top+y-rect.top)/rect.height;
    if(action)zoom.selectedIndex=Math.max(0,Math.min(zoom.options.length-1,zoom.selectedIndex+action));
    layout();
    const b=paper.getBoundingClientRect();
    view.scrollBy(b.left-pos.left+px*b.width-x,b.top-pos.top+py*b.height-y);
  }
  const resize=new ResizeObserver(layout);
  resize.observe(view);
  view.onwheel=e=>{
    if(!(e.ctrlKey||e.metaKey))return;
    e.preventDefault();
    const b=view.getBoundingClientRect();
    updateZoom(e.deltaY<0?1:-1,e.clientX-b.left,e.clientY-b.top);
  };
  zoom.onchange=()=>updateZoom(0);
  split.oninput=()=>paper.style.setProperty("--split",split.value+"%");
  function pageButtons(){
    prev.disabled=writing||index<=0;
    next.disabled=writing||index+1>=selection.length;
    q("[data-page-number]").textContent=selection.length?t("第 {0} 页",[selection[index]]):"—";
  }
  function line(s) {
    const el=document.createElement("p");el.textContent=s;info.append(el);
  }
  function report(data,preview){
    info.replaceChildren();
    const s=data.summary;
    if(preview){
      const page=data.report[0];
      line(t("可转曲字形 {0} 个",[s.glyphs]));
      if(page.verified&&page.glyphs)
        line(t("显著变化的像素占 {0}%",[page.changed]));
      for(const name of Object.keys(data.fonts)){
        if(!availableFonts.has(name)){
          availableFonts.add(name);
          const option=new Option(name,name);option.translate=false;font.append(option);
        }
      }
    }else line(t("已转换 {0} 页，共 {1} 个字形",[s.converted||0,s.glyphs]));
    if(s.invisible)line(t("已保留 {0} 处不可见文字",[s.invisible]));
    if(s.unsupported)line(t("已保留 {0} 处无法可靠转曲的文字",[s.unsupported]));
    if(s.skippedForms)line(t("跳过 {0} 个嵌套图形",[s.skippedForms]));
    if(data.tagged)line("此文件含结构标签。转曲后请复核无障碍阅读顺序和替代文字。");
    const failures=data.report.filter(row=>row.error);
    for(const row of failures.slice(0,12))line(t("第 {0} 页",[row.page])+" · "+translate(row.error));
    if(failures.length>12)line(t("另有 {0} 页保留原内容",[failures.length-12]));
    if(!preview)info.scrollIntoView({block:"nearest"});
  }
  async function request(preview){
    session.assert(token);
    const options={pages:selection,preview,previewPage:selection[index],forms:q("[data-forms]").checked,font:font.value};
    if(!snapshot)snapshot=Promise.resolve(exportPDF()).catch(e=>{snapshot=null;throw e;});
    const bytes=await snapshot;
    session.assert(token);
    if(closed)throw Error("文档已变化，本次结果未应用");
    const saveCopy=preview?undefined:{name:S.name.replace(/\.pdf$/i,"")+"-outlines.pdf",
      handle:S.handle,copyTitle:t("无法写入原位置，请另存副本")};
    return nativeRequest({command:"document-utilities",action:"text-outlines",bytes,options,saveCopy});
  }
  async function preview(){
    if(closed||writing||!selection.length)return;
    if(inflight){pending=true;return;}
    inflight=true;
    const id=revision;
    refresh.disabled=true;save.disabled=true;
    try{
      const data=await request(true);
      if(!valid(id))return;
      session.assert(token);
      report(data,true);
      if(data.before && data.after){
        original.src="data:image/png;base64,"+data.before;
        result.src="data:image/png;base64,"+data.after;
        await Promise.all([original.decode(),result.decode()]);
        if(!valid(id))return;
        loading.hidden=true;paper.hidden=false;
        layout();view.scrollTo(0,0);
      }else loading.textContent=data.report[0].error||"暂无预览";
      message(data.report[0].error||(!data.summary.glyphs?"本页没有可转曲的文字":t("已选择 {0} 页",[selection.length])));
      save.disabled=!data.summary.glyphs && selection.length===1;
    }catch(e){
      if(valid(id)){message(e.message);loading.textContent=e.message;}
    }finally{
      inflight=false;
      if(valid(id))refresh.disabled=false;
      if(pending){pending=false;preview();}
    }
  }
  function schedule(immediate=false) {
    if(writing||closed)return;
    revision++;clearTimeout(timer);pending=false;
    info.replaceChildren();paper.hidden=true;loading.hidden=false;
    save.disabled=true;refresh.disabled=false;
    try{
      selection=pageRange(pages.value,total,parity.value);
      if(!selection.length)throw Error("请选择至少一页");
      index=Math.min(index,selection.length-1);
      loading.textContent="正在准备预览…";message(t("已选择 {0} 页",[selection.length]));
      if(immediate)preview();
      else timer=setTimeout(preview,350);
    }catch(e){
      selection=[];index=0;
      message(e.message);loading.textContent=e.message;
    }
    pageButtons();
  }
  prev.onclick=()=>{index--;schedule(true);};
  next.onclick=()=>{index++;schedule(true);};
  pages.oninput=()=>{scope.value="custom";index=0;schedule();};
  scope.onchange=()=>{
    if(scope.value==="all")pages.value="1-"+total;
    if(scope.value==="current")pages.value=String(S.page);
    if(scope.value==="custom"){pages.focus();pages.select();}
    index=scope.value==="all"?Math.max(0,S.page-1):0;
    if(scope.value==="current")parity.value="all";
    schedule();
  };
  q("[data-forms]").onchange=()=>schedule();
  parity.onchange=()=>{index=0;schedule();};
  font.onchange=()=>schedule();
  refresh.onclick=()=>schedule(true);
  save.onclick=async()=>{
    if(writing||!selection.length)return;
    writing=true;clearTimeout(timer);
    const buttons=[pages,scope,parity,font,save,refresh,q("[data-forms]"),q("[data-close]")];
    for(const el of buttons)el.disabled=true;
    pageButtons();message("正在转曲并逐页校验…");
    let done=false;
    try{
      const data=await request(false);
      session.assert(token);
      report(data,false);
      if(!data.pdfCopy && !data.bytes){message("没有可写入副本的转曲结果");return;}
      const dest=data.pdfCopy?data.saved:await writeFile(S.name.replace(/\.pdf$/i,"")+"-outlines.pdf",fromBase64(data.bytes),"pdf");
      if(!dest){message("已取消保存");return;}
      const s=data.summary;
      const summary=t("已转换 {0} 页，共 {1} 个字形",[s.converted,s.glyphs]);
      message(summary);toast(summary);
      done=!(s.errors||s.unsupported||s.skippedForms);
    }catch(e){message(e.message);}
    finally{
      writing=false;
      if(done)close();
      else{for(const el of buttons)el.disabled=false;pageButtons();}
    }
  };
  q("[data-close]").onclick=close;
  dialog.oncancel=e=>{e.preventDefault();close();};
  document.body.append(dialog);dialog.showModal();schedule(true);
}
