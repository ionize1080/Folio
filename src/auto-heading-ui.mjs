import { createHeadingScan, selectHeadings, headingHierarchy, headingNodes } from "./auto-headings.mjs";
import { extractLines } from "./text-lines.mjs";
import { nativeRequest } from "./native-source.mjs";
import { normalizeTitle } from "./bookmark-tools.mjs";
import { t } from "./i18n.mjs";
import { localTarget } from "./model.mjs";
import { icon } from "./icons.mjs";

const el=(parent,tag,css,label)=>{
  const node=document.createElement(tag);
  if(css)node.className=css;
  if(label!=null)node.textContent=label;
  parent.append(node);
  return node;
};
const button=(parent,op,label,handler,symbol)=>{
  const b=el(parent,"button");
  b.type="button";b.dataset.auto=op;
  b.title=label;b.setAttribute("aria-label",label);b.onclick=handler;
  if(symbol)b.innerHTML=icon(symbol);else b.textContent=label;
  return b;
};
const normalized=s=>normalizeTitle(s).toLowerCase();
const key=(page,title)=>page+"/"+normalized(title);
const batchSize=24;

// Read the PDF the user is looking at. A changed page is already composed
// in the live preview, so original native runs on that page would be stale.
async function readPages({S,surface,pages,active,status}){
  const scan=createHeadingScan(),pdf=S.pdf;
  const changed=new Set((S.nativeEdits||[]).map(e=>e.page));
  const styles=!!window.desktop?.native;
  let fallback=0,empty=0;
  for(let i=0;i<pages.length;i+=8){
    if(!active())return;
    const group=pages.slice(i,i+8);
    status(t("正在分析 {0} / {1}",[i+1,pages.length]));
    const clean=styles?group.filter(page=>!changed.has(page)):[];
    const runs=clean.length?await nativeRequest({
      command:"heading-styles",bytes:S.bytes,pages:clean,
    }).catch(()=>null):null;
    for(const page of group){
      if(!active())return;
      const source=runs?.pages?.[page];
      const styledRuns=Array.isArray(source)&&source.length?source:null;
      const lines=await extractLines(pdf,page,surface.rotation(page),{
        ocr:S.ocr,styledRuns,source:"auto",visualRows:false,
      });
      if(!active())return;
      if(!lines.length)empty++;
      else if(!styledRuns&&lines.some(l=>l.source==="PDF"))fallback++;
      scan.addPage(lines);
    }
    // Yield between groups even when all text is already in the page cache.
    await new Promise(resolve=>setTimeout(resolve,0));
  }
  if(!active())return;
  if(pdf!==S.pdf)throw Error("文档已变化，本次结果未应用");
  return {...scan.finish(),fallback,empty};
}

// Render a small crop on demand instead of jumping the reader to another
// page. Cancel painting when the user changes rows or closes the dialog.
function pageDetail({S,surface,active}){
  let detail,source,task;
  function clear(){
    task?.cancel();task=null;
    detail?.remove();detail=null;
    source?.setAttribute("aria-expanded","false");source=null;
  }
  async function show(button,row,item){
    const hide=source===button;
    clear();
    if(hide)return;
    source=button;source.setAttribute("aria-expanded","true");
    const box=detail=el(row,"div","ah-detail");
    const {line}=item;
    const caption=el(box,"div","ah-caption");
    caption.textContent=t("第 {0} 页",[line.page])+" · "+(line.source||"PDF")+" · "+item.size+" pt"+
      (item.bold?" · "+t("粗体"):"")+(item.wrapped?" · "+t("跨行标题"):"");
    try{
      const page=await S.pdf.getPage(line.page);
      if(!active()||detail!==box)return;
      const width=Math.max(160,box.clientWidth-24);
      const scale=Math.min(2.5,width/Math.min(line.width,Math.max(180,line.right-line.left+60)));
      const px=Math.min(2,window.devicePixelRatio||1);
      const viewport=page.getViewport({rotation:surface.rotation(line.page),scale:scale*px});
      const canvas=el(box,"canvas");
      canvas.width=Math.min(Math.ceil(width*px),Math.ceil(viewport.width));
      canvas.height=Math.min(Math.ceil(180*px),Math.ceil(viewport.height),
        Math.ceil(Math.max(74,(line.bottom-line.top+40)*scale)*px));
      canvas.style.width=canvas.width/px+"px";
      const x=Math.max(0,Math.min(viewport.width-canvas.width,(line.left-25)*scale*px));
      const y=Math.max(0,Math.min(viewport.height-canvas.height,(line.top+line.bottom)*scale*px/2-canvas.height/2));
      task=page.render({canvasContext:canvas.getContext("2d"),viewport,transform:[1,0,0,1,-x,-y]});
      await task.promise;
      if(active()&&detail===box){task=null;box.scrollIntoView({block:"nearest"});}
    }catch(e){
      if(active()&&detail===box)el(box,"span","",e.message);
    }
  }
  return {show,clear};
}

export async function reviewHeadings(ctx){
  const {pages,S,active,cache,value,yes,out,status,note,ready,apply,commit,invalidate}=ctx;
  if(!pages.length)throw Error("请选择至少一页");
  const range=pages.join(",");
  if(!cache.scan||cache.range!==range||cache.pdf!==S.pdf||cache.ocr!==S.ocr){
    const progress=el(out,"div","ah-progress");
    el(progress,"span","",t("正在识别正文标题…"));
    button(progress,"stop",t("停止识别"),invalidate);
    const scan=await readPages(ctx);
    if(!active()||!scan)return;
    progress.remove();
    Object.assign(cache,{scan,range,pdf:S.pdf,ocr:S.ocr});
  }
  const {scan}=cache;
  const {items}=selectHeadings(scan,{
    sensitivity:value("sensitivity"),depth:Number(value("depth")),
    skipMargins:yes("skipMargins"),join:yes("join"),
  });
  const replace=value("place")==="replace",messages=[];
  if(replace)messages.push(t("将替换全部书签，应用后可撤销。"));
  if(scan.empty)messages.push(t("{0} 页未提取到文字，可先运行 OCR。",[scan.empty]));
  if(scan.fallback)messages.push(t("{0} 页使用当前视图的文字和字号。",[scan.fallback]));
  note(messages.join(" "));
  if(!items.length){
    status(t("未发现标题，可放宽筛选或检查页面范围"));
    return;
  }
  const known=new Set();
  if(!replace)for(const n of S.nodes)if(localTarget(n.target))known.add(key(n.target.page,n.title));
  for(const it of items){
    const id=key(it.line.page,it.text);
    it.duplicate=known.has(id);known.add(id);
    it.key=[it.line.page,it.index,it.text].join("/");
    Object.assign(it,cache.edits.get(it.key));
    it.skip??=it.duplicate&&yes("skipExisting");
    it.title??=it.text;
  }
  // Reapplying settings must never wipe a manually corrected title.
  function record(item,changes){
    Object.assign(item,changes);
    cache.edits.set(item.key,{...cache.edits.get(item.key),...changes});
  }
  const detail=pageDetail(ctx);
  cache.clear=detail.clear;
  let start=0,filtered=items;
  const review=el(out,"div","ah-review");
  const bar=el(review,"div","ah-bar");
  const search=el(bar,"input");
  search.type="search";search.placeholder=t("筛选候选标题");
  search.setAttribute("aria-label",search.placeholder);
  search.value=cache.search||"";
  const filter=el(bar,"select");
  filter.setAttribute("aria-label",t("显示范围"));
  for(const [id,text] of [["all","全部标题"],["checked","已选标题"],["duplicate","同页同名"],["unchecked","已取消"]])
    filter.add(new Option(t(text),id));
  filter.value=cache.filter||"all";
  const count=el(bar,"span");
  const prev=button(bar,"prev",t("上一组"),()=>turn(-1),"chevron-left");
  const next=button(bar,"next",t("下一组"),()=>turn(1),"chevron-right");
  const heading=el(review,"div","ah-line ah-head");
  const all=el(heading,"input");all.type="checkbox";
  all.title=t("全选或取消所有筛选结果");all.setAttribute("aria-label",all.title);
  el(heading,"span","",t("页码"));
  el(heading,"span","",t("标题"));
  el(heading,"span","",t("层级"));
  const list=el(review,"div","ah-list");
  const tail=el(review,"div","ah-tail");
  el(tail,"span","",t("点页码查看原文。取消父标题时，子项自动提升。"));
  button(tail,"reset",t("还原识别结果"),()=>{
    cache.edits.clear();cache.search="";cache.filter="all";ctx.refresh();
  });
  const shown=new Map();
  function summary(){
    let n=0,invalid=false,checked=0;
    headingHierarchy(items,(it,parent,depth)=>{
      n++;it.depth=depth;
      if(!it.title.trim())invalid=true;
    });
    for(const row of filtered)if(!row.skip)checked++;
    all.disabled=!filtered.length;
    all.indeterminate=checked>0&&checked<filtered.length;
    all.checked=checked>0&&checked===filtered.length;
    for(const [item,controls] of shown){
      const {row,check,title}=controls;
      row.classList.toggle("ah-off",item.skip);
      row.style.setProperty("--depth",Math.min(6,(item.skip?item.level:item.depth)-1));
      check.checked=!item.skip;
      title.setAttribute("aria-invalid",String(!item.skip&&!item.title.trim()));
    }
    apply.disabled=true;
    if(invalid){status(t("书签标题不能为空"));return;}
    if(!n){status(t("请选择要生成的标题"));return;}
    ready(n,()=>commit(headingNodes(items,{
      pageCount:S.info.pageCount,offset:Number(value("offset")),zoomMode:value("zoomMode"),
    })));
    status(t("已选 {0} / {1} 条标题",[n,items.length]));
  }
  function render(){
    detail.clear();
    shown.clear();list.replaceChildren();
    const end=Math.min(start+batchSize,filtered.length);
    prev.disabled=!start;next.disabled=end>=filtered.length;
    count.textContent=(end?start+1+"–"+end:"0")+" / "+filtered.length;
    if(!end)el(list,"p","ah-empty",t("没有符合条件的标题"));
    for(let i=start;i<end;i++){
      const item=filtered[i],label=t("第 {0} 页",[item.line.page]);
      const row=el(list,"div","ah-line");
      const check=el(row,"input");check.type="checkbox";
      check.setAttribute("aria-label",t("生成书签")+" · "+item.title);
      check.onchange=()=>{
        record(item,{skip:!check.checked});
        if(["checked","unchecked"].includes(filter.value))refilter(false);else summary();
      };
      const go=button(row,"source",t("查看原文")+" · "+label,()=>detail.show(go,row,item));
      go.textContent=item.line.page;go.setAttribute("aria-expanded","false");
      const body=el(row,"div","ah-title");
      const title=el(body,"input");title.value=item.title;title.translate=false;title.dir="auto";
      title.setAttribute("aria-label",label+" · "+t("标题"));title.maxLength=32768;
      title.title=item.text;
      title.oninput=()=>{record(item,{title:title.value});summary();};
      if(item.duplicate)el(body,"small","",t("同页同名"));
      const level=el(row,"select");
      level.setAttribute("aria-label",label+" · "+t("层级"));
      for(let j=1;j<=12;j++)level.add(new Option(j,j));
      level.value=String(item.level);
      level.onchange=()=>{record(item,{level:Number(level.value)});summary();};
      shown.set(item,{row,check,title});
    }
    summary();
  }
  function turn(by){
    start+=batchSize*by;
    render();
    bar.scrollIntoView({block:"nearest"});
    list.scrollTop=0;
  }
  function refilter(reset=true){
    cache.search=search.value;
    cache.filter=filter.value;
    const term=normalized(search.value);
    filtered=items.filter(it=>
      (filter.value==="all"||filter.value==="checked"&&!it.skip||
        filter.value==="duplicate"&&it.duplicate||filter.value==="unchecked"&&it.skip)&&
      (!term||normalized(it.title).includes(term)||normalized(it.text).includes(term)));
    start=reset?0:Math.min(start,Math.max(0,Math.floor((filtered.length-1)/batchSize)*batchSize));
    render();
    list.scrollTop=0;
  }
  all.onchange=()=>{
    for(const it of filtered)record(it,{skip:!all.checked});
    refilter(false);
  };
  search.oninput=()=>refilter();
  filter.onchange=()=>refilter();
  refilter();
}
