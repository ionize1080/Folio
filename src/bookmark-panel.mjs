import { pageFields, pageFieldsVisible, reviewPages } from "./bookmark-pages-ui.mjs";
import { reviewHeadings } from "./auto-heading-ui.mjs";
import { contentsFields, contentsEditor } from "./bookmark-contents.mjs";
import { bundleFields, fileSelection } from "./contents-bundle.mjs";
import { icon } from "./icons.mjs";
import { t, getLanguage } from "./i18n.mjs";
import { makeNode, depths, MODES } from "./model.mjs";
import { validExternal } from "./external-links.mjs";
import { topicIndex, joinAdjacent, sortOutline, appendChildTitles, flattenOutline } from "./bookmark-organize.mjs";
import { matchEditor, matchFields } from "./bookmark-match-ui.mjs";
import { chapterFields, chapterEditor, chapterWarnings } from "./bookmark-chapters.mjs";
import { batesFields, reviewBates } from "./bookmark-bates-ui.mjs";
import { proofLanguages, reviewTitles } from "./bookmark-proof-ui.mjs";
import { insertGenerated, pageRange } from "./generation.mjs";
import { fromBase64 } from "./portable-state.mjs";
import { nativeRequest, releaseSource } from "./native-source.mjs";
import {
  bookmarkPageOrder, fromDestinations, groupedEntries, headingPlan, localTarget,
  scopedBookmarks, sectionRanges, structureHeadings, targetPlan, plainBookmarks,
} from "./bookmark-navigation.mjs";

const tools = [
  ["collect","从标记生成","bookmark-plus","根据高亮、评语、链接或结构标题生成书签。"],
  ["auto","正文标题识别","auto-bookmark","按编号、字号和间距识别正文与 OCR 标题。预览后可以改名、调整层级或取消勾选。"],
  ["targets","转换跳转目标","target","保留原页面、坐标和缩放。转换时跳过外部链接和后续动作。"],
  ["bates","提取贝茨编号","page-target","从书签落点页或逻辑页码提取已有编号。核对标题后再写入。可撤销。"],
  ["number","分级编号","rules","按大纲层级重新编号，或清除标题中的原有编号。"],
  ["proof","校对标题","text-lines","拼写建议来自本机词典。中文检查重复标点、多余空格和异常字符。仅应用确认的修正。"],
  ["organize","整理层级","branch","将末级标题提到索引首层，原章节名指向对应小节。原书签保留在前。"],
  ["toc","创建目录页","contents","生成带跳转链接的目录页，原书签和批注随正文移动。"],
  ["chapters","封面与页边标题","text-lines","同页标题合并为一张封面。点击标题跳到原位置，正文页码和书签保持不变。"],
  ["binding","跨文件导航","folder","在每份 PDF 副本中加入共同书签，点击文件标题即可跳转。按下方顺序保存到新文件夹，原文件不变。"],
  ["match","书签关联文件","paperclip","为已有书签选择外部文件。重名时手动指定，PDF 可设置目标页。按副本保存位置生成相对路径。"],
  ["web-links","文件链接转网址","globe","把跨文件跳转和打开文件动作改为网页链接。预览不会访问文件或网站。"],
  ["links","标题转链接","link","将正文里匹配书签标题的文字链接到对应位置。保留原有链接和表单。"],
  ["pages","提取与删除页面","pages","按书签或批注筛选页面。预览后可另存，删除时也可应用到当前文档。"],
  ["sort","按书签排页","pages","每节从书签所在页开始。按同级书签的顺序移动整节，保留前置页。"],
  ["print","打印书签与章节","print","在打印预览中检查页码和纸张，或另存为 PDF。"],
  ["reading","书签偏好","settings","设置书签栏的显示和新增书签的默认外观。"],
];
const input = (key,label,type="text",attrs="") =>
  '<label>'+label+'<input data-field="'+key+'" type="'+type+'" '+attrs+'></label>';
const check = (key,label) => '<label class="bp-check"><input type="checkbox" data-field="'+key+'">'+label+'</label>';
const select = (key,label,items) => '<label>'+label+'<select data-field="'+key+'">'+
  items.map(([value,title])=>'<option value="'+value+'">'+title+'</option>').join("")+'</select></label>';
const options = [
  ["highlights","高亮和文字标记"],["comments","批注内容"],["links","链接标注"],
  ["structure","结构标签中的标题"],["destinations","现有命名目标"],["labels","页码标签"],["text","检索词列表"],
];

function fields(tool,total,hasSelection) {
  const selection=hasSelection?[["selected","所选书签"],["branch","所选书签及子项"]]:[];
  const scope=select("scope","处理范围",[["all","全部书签"],...selection]);
  const level=input("level","只处理此层级（0 为全部）","number",'min="0" step="1" value="0"');
  const range=input("pages","页面范围","text",'value="1-'+total+'"');
  const parity=select("parity","页面子集",[["all","全部"],["odd","奇数页"],["even","偶数页"]]);
  const place=select("place","插入位置",[["append","追加到末尾"],...(hasSelection?[["after","所选书签之后"],["child","所选书签之下"]]:[]),["replace","替换全部书签"]]);
  if(tool==="auto")return range+select("sensitivity","识别范围",[
    ["strict","严格"],["balanced","均衡"],["broad","宽松"]])+place+
    '<details class="bp-long ah-options"><summary>识别与跳转选项</summary><div>'+
    parity+input("depth","最深层级","number",'required value="6" min="1" max="12" step="1"')+
    select("zoomMode","打开时的缩放",[["inherit","保持当前缩放"],["FitH","适合宽度"],["Fit","适合整页"]])+
    input("offset","标题上方留白（pt）","number",'required min="-1000" max="1000" step="any" value="16"')+
    check("join","合并跨行标题")+check("skipMargins","忽略重复页眉页脚")+
    check("skipExisting","默认跳过同页同名标题")+'</div></details>';
  if(tool==="collect")return select("source","书签来源",options)+place+
    range+parity+
    select("linkKind","链接范围",[["local","页内跳转链接"],["web","网址和联系方式"],["remote","跨 PDF 跳转"],["all","全部受支持的链接"]])+
    check("byPage","按来源页分组")+check("repairWeb","补全网址协议（默认 HTTPS）")+
    select("markup","标记类型",[["Highlight","高亮"],["Underline","下划线"],["StrikeOut","删除线"],["Squiggly","波浪线"],["all","全部文字标记"]])+
    select("group","分组方式",[["none","不分组"],["author","按作者"],["color","按标记颜色"],["pageLabel","按页面"],["subtype","按标记类型"]])+
    check("keepColor","沿用标记颜色")+check("replies","包含批注回复")+
    '<label class="bp-long">每行一个检索词<textarea data-field="terms" rows="4" maxlength="40000"></textarea></label>'+
    check("every","每页生成首个匹配");
  if(tool==="targets")return scope+level+select("operation","转换方式",[
    ["name","转为命名目标"],["direct","转为直接跳转"],["plain","转为普通书签"],["clear","移除跳转动作"]])+
    check("includeTags","包括标题、段落等其他结构书签")+input("prefix","名称前缀（可选）","text",'maxlength="80"');
  if(tool==="bates")return batesFields({scope,level,select,input,check});
  if(tool==="number")return scope+level+select("numbering","编号方式",[["number","分级编号"],["strip","清除开头编号"]])+
    select("separator","编号后缀",[["space","空格"],["dot","句点和空格"],["wide","顿号"],["dash","短横线"]])+check("strip","先移除已有编号");
  if(tool==="organize")return select("arrange","整理方式",[
    ["index","创建反向索引"],["order","同级书签排序"],["join","合并相邻同名项"],
    ["append","追加子标题"],["flat","展平书签层级"]])+scope+
    select("flatScope","处理范围",[["all","全部书签"],...(hasSelection?[["branch","所选书签及子项"]]:[])])+
    input("levels","保留层数","number",'min="1" step="1" required value="1"')+
    select("children","追加范围",[["direct","仅直接子项"],["branch","整个分支"]])+
    select("delimiter","标题分隔符",[["space","空格"],["dot","间隔号（·）"],["slash","斜线（/）"],["dash","破折号（—）"],["none","无分隔符"],["custom","自定义"]])+
    input("indexTitle","索引标题（可留空）","text",'maxlength="256"')+
    input("indexLevel","索引层级（0 为末级）","number",'min="0" step="1" value="0"')+
    select("ancestors","索引下显示",[["all","全部上级标题"],["parent","仅直接上级"]])+
    select("indexOrder","主题顺序",[["title","标题自然排序"],["source","按首次出现顺序"]])+
    check("combine","合并同名主题")+level+
    select("sortKey","排序依据",[["title","书签标题"],["page","目标页码"]])+
    select("sortDirection","排列顺序",[["asc","升序"],["desc","降序"]])+
    check("deeper","包含更深层级")+check("ignoreCase","忽略大小写")+
    check("loose","忽略空白和全半角差异")+
    check("keepFirst","目标不同时沿用第一项")+
    input("glue","自定义分隔符","text",'maxlength="256" placeholder="无分隔符"')+
    check("removeAppended","移除已追加的子书签");
  if(tool==="proof")return scope+select("dictionary","拼写词典",[["","仅检查排版"]])+
    check("punctuation","同时检查标点与空格")+check("capitals","检查全大写单词");
  if(tool==="chapters")return chapterFields({scope,level,input,select,check});
  if(tool==="toc")return contentsFields(scope,total,{input,check,select});
  if(tool==="binding")return input("bindingTitle","导航组及文件夹名称","text",'maxlength="128" required')+
    select("navPosition","插入位置",[["first","书签树开头"],["last","书签树末尾"]])+
    bundleFields({check,binding:true});
  if(tool==="match")return matchFields({scope,level,select,check,input});
  if(tool==="web-links")return select("scope","处理范围",[
    ["both","书签和页面链接"],["bookmarks","仅书签"],["links","仅页面链接"]])+
    select("pathMode","文件路径",[["relative","保留子目录"],["flat","只取文件名"]])+
    input("webRoot","目标根网址","text",'required maxlength="4096" placeholder="https://example.org/docs/" spellcheck="false" dir="ltr"')+
    input("fileRoot","原文件夹（相对路径可留空）","text",'maxlength="4096" placeholder="D:/PDF/" spellcheck="false" dir="ltr"')+
    check("pdfOnly","仅处理 PDF 文件")+check("keepTarget","保留目标页或命名目标");
  if(tool==="links")return scope+level+range+parity+
    check("whole","仅匹配整行")+check("case","区分大小写")+check("self","包括目标页上的标题")+check("underline","显示链接下划线");
  if(tool==="pages")return pageFields({select,scope,level,range,parity});
  if(tool==="sort")return input("level","用于排序的书签层级","number",'min="1" step="1" value="1"')+
    select("orderDestination","输出方式",[["copy","另存副本"],["current","调整当前文档（可撤销）"]]);
  if(tool==="print")return scope+select("extent","打印范围",[
    ["whole","书签及整节"],["page","仅书签所在页"],["list","书签清单"]])+
    input("listTitle","清单标题","text",'maxlength="160"')+
    select("listDestination","输出方式",[["preview","打印预览"],["pdf","可搜索的 PDF"]])+
    select("listLabels","条目显示",[["logical","逻辑页码"],["original","原始页序"],["none","不显示页码"]])+
    select("listPaper","纸张",[["a4","A4"],["a3","A3"],["a5","A5"],["b5","B5"],["letter","Letter"],["legal","Legal"]])+
    input("depth","结束层级（0 为全部）","number",'min="0" step="1" value="0" required')+
    input("listSize","基础字号（pt）","number",'min="6" max="36" value="11" required')+
    check("listStyle","沿用书签颜色和字形");
  return select("bookmarkSize","书签文字大小",[[11,"小 · 11 px"],[12,"标准 · 12 px"],[14,"中 · 14 px"],[16,"大 · 16 px"]])+
    select("bookmarkZoom","新书签默认缩放",[["inherit","继承当前缩放"],["current","记住当前比例"],["actual","实际大小"],["Fit","适合页面"],["FitH","适合宽度"],["FitV","适合高度"]])+
    check("wrap","长书签标题换行")+check("bookmarkCurrent","高亮当前书签")+check("bookmarkHide","跳转后隐藏书签栏")+
    check("bookmarkLabels","显示逻辑页码")+
    (window.desktop?.native?check("bookmarkMovePages","移动同级书签时同步移动章节"):"")+
    '<div class="bp-long bp-divider"></div>'+check("bookmarkStyle","设定新增书签外观")+input("bookmarkColor","默认文字颜色","color")+
    check("bookmarkBold","粗体")+check("bookmarkItalic","斜体");
}

export function bookmarkPanel(ctx,initial="collect") {
  const {S,settings,writeFile,session,exportPDF,rpc,selectedNode,commit,reveal,toast}=ctx;
  if(!S.pdf||document.querySelector(".bookmark-panel"))return;
  document.querySelector(".more-tools").open=false;
  const capture=session.capture(), total=S.info.pageCount, startNodes=S.nodes;
  const previous=document.activeElement;
  const chosen=new Set(S.selected), origin=selectedNode()?.id;
  const dialog=document.createElement("dialog");
  dialog.className="document-tools bookmark-panel";
  dialog.setAttribute("aria-label",t("书签工具"));
  dialog.innerHTML='<header><div><h2>书签工具</h2><p translate="no"></p></div><button data-close aria-label="关闭">'+icon("close")+'</button></header>'+
    '<div class="document-tools-body"><nav aria-label="书签工具"></nav><section class="document-tool-detail">'+
    '<h3></h3><p class="hint"></p><div class="form-grid bp-fields"></div><p class="bp-note" hidden></p>'+
    '<div class="bp-preview"></div></section></div><footer><span role="status" aria-live="polite"></span>'+
    '<button data-preview>预览</button><button data-apply class="primary">应用</button></footer>';
  const q=s=>dialog.querySelector(s), all=s=>[...dialog.querySelectorAll(s)], field=k=>q('[data-field="'+k+'"]');
  const value=k=>field(k)?.value, yes=k=>!!field(k)?.checked;
  const out=q(".bp-preview"),message=q("footer span"),apply=q("[data-apply]"),preview=q("[data-preview]");
  const fieldsBox=q(".bp-fields");
  q("header p").textContent=S.name;
  const history=new Map();
  const proofDraft={},headingCache={edits:new Map()};
  let tool,rev=0,closed=false,writing=false,snapshot,names,execute;
  let pageInventory;
  const inventoryPages=()=>pageInventory??=native({operation:"page-inventory"}).catch(e=>{
    pageInventory=null;throw e;
  });
  let contents,contentsState,chapters,livePreview=false,debounce,zoomed=false,previewIndex=1;
  const inventory=()=>names??=rpc("destinations",{includeAliases:true});
  const current=id=>!closed && rev===id;
  const status=s=>{message.textContent=s;message.title=s;};
  const note=s=>{q(".bp-note").hidden=!s;q(".bp-note").textContent=s;};
  const bundle=fileSelection({context:S,yes,value,fieldsBox,status,write:()=>toast("已保存总目录")});
  const matcher=matchEditor({fieldsBox,out,value,yes,status,note,ready,apply,refresh,toast,sourceBytes,S,checkSession});
  const master=()=>tool==="toc" && value("position")==="bundle";
  const close=()=>{
    if(writing)return;
    closed=true;rev++;clearTimeout(debounce);
    headingCache.clear?.();
    bundle.close();matcher.close();
    snapshot?.then(bytes=>{if(bytes!==S.bytes)void releaseSource(bytes);},()=>{});
    dialog.close();dialog.remove();previous?.focus({preventScroll:true});
  };
  function checkSession(){
    session.assert(capture);
    if(startNodes!==S.nodes)throw Error("书签已更改，请重新打开工具");
  }
  async function sourceBytes() {
    checkSession();
    if(!snapshot)snapshot=Promise.resolve(exportPDF()).catch(e=>{snapshot=null;throw e;});
    const bytes=await snapshot;
    checkSession();
    if(closed)throw Error("文档已变化，本次结果未应用");
    return bytes;
  }
  async function native(options,saveCopy) {
    const bytes=await sourceBytes();
    return nativeRequest({command:"document-utilities",action:"bookmark-tools",bytes,options,saveCopy});
  }
  function storeFields() {
    if(!tool)return;
    if(contents)contentsState=contents.store();
    history.set(tool,Object.fromEntries(all("[data-field]").map(el=>[el.dataset.field,el.type==="checkbox"?el.checked:el.value])));
  }
  const scope=()=>scopedBookmarks(startNodes,value("scope"),chosen,Number(value("level")||0));
  const pages=()=>pageRange(value("pages"),total,value("parity"));
  function visibility() {
    const show=(key,on)=>{if(field(key))field(key).parentElement.hidden=!on;};
    if(tool==="pages")pageFieldsVisible({field,value,show,apply});
    if(tool==="match"){
      const create=value("matchTask")==="create";
      for(const k of ["scope","level","matchMode","replaceMode"])show(k,!create);
      for(const k of ["folderGroups","fileGroup","keepExt"])show(k,create);
      q(".hint").textContent=t(create?
        "按文件名新建书签，附加到原有书签之后。可修改标题、排除文件或指定 PDF 目标页。":
        tools.find(row=>row[0]==="match")[3]);
    }
    if(tool==="sort")apply.textContent=t(value("orderDestination")==="current"?"调整页序":"另存副本…");
    if(tool==="web-links")show("fileRoot",value("pathMode")!=="flat");
    if(chapters)q(".hint").textContent=chapters.visibility(show);
    contents?.visibility();
    if(contents){
      const on=master();
      bundle.sync(on);
      apply.textContent=t(on?"保存总目录…":"另存副本…");
      q(".hint").textContent=t(on?"生成独立 PDF，点击条目可打开源文件。选中的文件不会被修改。":tools.find(row=>row[0]==="toc")[3]);
    }
    const src=value("source"), marks=src==="comments"||src==="highlights";
    show("linkKind",src==="links");show("byPage",src==="links");
    show("repairWeb",src==="links"&&["all","web"].includes(value("linkKind")));
    show("markup",src==="highlights");show("group",marks);show("replies",src==="comments");
    show("terms",src==="text");show("every",src==="text");
    show("keepColor",marks);
    show("prefix",value("operation")==="name");
    show("includeTags",value("operation")==="plain");
    if(tool==="targets")q(".hint").textContent=t(value("operation")==="plain"?
      "解除书签与文档结构元素的关联，保留正文标签、层级和原跳转。默认只转文档级结构书签，可撤销。":
      tools.find(r=>r[0]==="targets")[3]);
    show("strip",value("numbering")==="number");show("separator",value("numbering")==="number");
    if(tool==="auto")field("offset").disabled=value("zoomMode")==="Fit";
    if(tool==="bates"){
      show("side",value("region")!=="labels");
      show("margin",["edges","top","bottom"].includes(value("region")));
    }
    if(tool==="print"){
      const list=value("extent")==="list";
      for(const k of ["listTitle","listDestination","listLabels","listPaper","depth","listSize","listStyle"])show(k,list);
      apply.textContent=t(list&&value("listDestination")==="pdf"?"保存清单 PDF…":"打开打印预览");
      q(".hint").textContent=t(list?
        "按书签层级缩进。无页码的标题也会列出，外部动作不会执行。正文保持不变。":
        tools.find(row=>row[0]==="print")[3]);
    }
    if(tool==="proof"){
      show("punctuation",!!value("dictionary"));
      show("capitals",!!value("dictionary"));
      field("capitals").disabled=!value("dictionary");
      field("punctuation").disabled=!value("dictionary");
    }
    if (tool==="organize") {
      const mode=value("arrange");
      const index=mode==="index",order=mode==="order",flat=mode==="flat",append=mode==="append";
      show("scope",!flat);show("flatScope",flat);show("levels",flat);
      for(const key of ["children","delimiter","removeAppended"])show(key,append);
      show("glue",append&&value("delimiter")==="custom");
      for (const key of ["indexTitle","indexLevel","ancestors","indexOrder","combine"])show(key,index);
      show("level",!index&&!flat);show("deeper",!index&&!flat);
      field("deeper").disabled=!Number(value("level"));
      show("sortKey",order);show("sortDirection",order);show("ignoreCase",order);
      field("ignoreCase").disabled=value("sortKey")!=="title";
      show("loose",index||mode==="join");field("loose").disabled=index&&!yes("combine");
      show("keepFirst",mode==="join");
      q(".hint").textContent=t(flat?
        "保留一层时，所有子项按原顺序移到上级书签之后。选择分支时，从所选书签开始计层。":
        append?"按书签树顺序把子标题加到上级末尾。分隔符默认为一个空格，可自定义或留空。":
        index?tools.find(row=>row[0]==="organize")[3]:order?
        "书签连同子项一起移动，未选中的同级项保持原位。文档页序不变。":
        "合并连续的同名书签，保留第一项的外观和全部子项。外部链接和动作链会保留为单独的书签。");
      apply.textContent=t(flat?"展平层级":append?"追加子标题":index?"添加索引":order?"应用排序":"合并书签");
    }
    for(const k of ["bookmarkColor","bookmarkBold","bookmarkItalic"])if(field(k))field(k).disabled=!yes("bookmarkStyle");
  }
  function rows(items,render) {
    const list=document.createElement("ol");
    list.className="bp-rows";list.translate=false;
    for (let i=0;i<Math.min(items.length,120);i++) {
      const item=items[i], line=document.createElement("li");
      const [title,info,page,depth,color,heading]=render(item,i);
      const left=document.createElement("div"),b=document.createElement("bdi"),right=document.createElement("span");
      b.textContent=title;b.title=title;left.append(b);
      if(depth)left.style.marginInlineStart=Math.min(6,depth)*16+"px";
      if(color && color!=="#263449")left.style.setProperty("--bp-color",color);
      if(heading)line.classList.add("bp-heading");
      if(info){const sub=document.createElement("small");sub.textContent=info;sub.title=info;left.append(sub);}
      if(page!=null)right.textContent=page;
      line.append(left,right);list.append(line);
    }
    out.replaceChildren(list);
    if(items.length>120) {
      const extra=document.createElement("small");extra.textContent=t("预览前 120 项，应用时处理全部结果");out.append(extra);
    }
  }
  function ready(count,fn,skip=0) {
    if(!count){status("没有符合条件的书签");return;}
    status(t("共 {0} 项",[count])+(skip?" · "+t("已跳过 {0} 项",[skip]):""));
    execute=fn;apply.disabled=false;
  }
  const saveCopy=async(options,suffix,nodes)=>{
    const name=S.name.replace(/\.pdf$/i,"")+"-"+suffix+".pdf";
    const copy={name,handle:S.handle,copyTitle:t("无法写入原位置，请另存副本")};
    let r;
    if(nodes){
      const bytes=await ctx.exportOutline(nodes);
      try{
        checkSession();
        r=await nativeRequest({command:"document-utilities",action:"bookmark-tools",
          bytes,options,saveCopy:copy});
      } finally {await releaseSource(bytes);}
    }else r=await native(options,copy);
    if(!r.pdfCopy && !r.bytes)throw Error("当前范围没有可写入的结果");
    checkSession();
    const dest=r.pdfCopy?r.saved:await writeFile(name,fromBase64(r.bytes),"pdf");
    if(dest){toast("已另存副本");return true;}
    return false;
  };
  function selectedEntries(){
    const d=depths(startNodes),max=Number(value("depth")||0),min=Number(value("minLevel")||1);
    if(max && min>max)throw Error("起始层级不能大于结束层级");
    const entries=[];
    let skipped=0;
    const selected=new Set(scope().map(n=>n.id));
    const parents=[];
    for (const n of startNodes) {
      const level=d.get(n.id)+1;
      while(parents.length && parents.at(-1)>=level)parents.pop();
      if (!selected.has(n.id) || level<min || (max && level>max)) continue;
      const title=tool==="print"||tool==="chapters"?n.title.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g,"").trim():n.title;
      const head={title,level:parents.length+min,color:n.color,bold:n.bold,italic:n.italic};
      if (!title?.trim()) {skipped++;continue;}
      if (localTarget(n.target,total)) {
        const {page,mode,args,named}=n.target;
        entries.push({...head,page,mode,args,named});
      } else if (tool==="print"||value("invalid")==="heading") entries.push({...head,headingOnly:true});
      else {skipped++;continue;}
      parents.push(level);
    }
    return {entries,skipped};
  }
  async function collect(id) {
    const selection=pages(),source=value("source");
    if(!selection.length)throw Error("请选择至少一页");
    let nodes,skipped=0,outside=0;
    if(source==="destinations"){
      const allowed=new Set(selection);
      const targets=(await inventory()).filter(t=>allowed.has(t.page));
      nodes=fromDestinations(targets,total);
    }else if(source==="structure"){
      nodes=await structureHeadings(S.pdf,selection,()=>current(id),(n,m)=>status(t("正在分析 {0} / {1}",[n,m])));
    }else if(source==="labels"){
      nodes=selection.map(page=>makeNode(S.labels?.[page-1]||String(page),page));
    }else{
      const result=await native({operation:"collect",source,pages:selection,linkKind:value("linkKind"),repairWeb:yes("repairWeb"),markup:value("markup"),
        replies:yes("replies"),terms:value("terms").split(/\r?\n/).map(v=>v.trim()).filter(Boolean),every:yes("every")});
      if(!current(id))return;
      const marks=["comments","highlights"].includes(source);
      skipped=result.skipped;
      outside=result.outside||0;
      const group=marks?value("group"):source==="links"&&yes("byPage")?"pageLabel":"none";
      const entries=result.items.filter(row=>{
        if(row.target.kind!=="external"||validExternal(row.target,MODES))return true;
        skipped++;return false;
      }).map(row=>({
        ...row,author:row.author||t("未署名"),pageLabel:t("第 {0} 页",[row.page]),
        color:row.color||t("未设置颜色"),
      }));
      nodes=groupedEntries(entries,group);
      if(!yes("keepColor"))for (const n of nodes)n.color="#263449";
    }
    if(!current(id))return;
    const d=depths(nodes);
    rows(nodes,n=>{
      const {uri,remote,page}=n.target;
      const detail=uri||remote?.file;
      const label=n.target.repaired?t("已补全"):uri?t("网址"):remote?t("外部 PDF"):page;
      return [n.title,detail===n.title?"":detail,label,d.get(n.id),n.color];
    });
    const notes=[];
    if(value("place")==="replace")notes.push(t("将替换全部书签，应用后可撤销。"));
    if(outside)notes.push(t("另有 {0} 条链接不在所选范围内。",[outside]));
    note(notes.join(" "));
    ready(nodes.length,()=>addNodes(nodes),skipped);
    if(!nodes.length&&source==="links")status(t("未找到匹配的链接"));
  }
  function addNodes(nodes){
    const next=insertGenerated(startNodes,nodes,value("place"),origin);
    S.selected=new Set([nodes[0].id]);
    commit(next);reveal(nodes[0].id);
    toast(t("已生成 {0} 条书签",[nodes.length]));
  }


  function organize() {
    const operation=value("arrange");
    const chosenNodes=scopedBookmarks(startNodes,value("scope"),chosen);
    const options={level:Number(value("level")),deeper:yes("deeper"),loose:yes("loose"),locale:getLanguage()};
    if(operation==="index"){
      const plan=topicIndex(startNodes,chosenNodes,{...options,level:Number(value("indexLevel")),
        title:value("indexTitle"),combine:yes("combine"),alphabetical:value("indexOrder")==="title",
        parentOnly:value("ancestors")==="parent"});
      if(!plan.links){status("请选择有上级标题和页内目标的书签");return;}
      const d=depths(plan.added);
      rows(plan.added,n=>[n.title,"",n.target.page,d.get(n.id),n.color,n.target.kind==="none"]);
      if(plan.skipped)note(t("已跳过 {0} 项",[plan.skipped]));
      ready(plan.links,()=>{
        const next=plan.apply(), first=plan.added[0].id;
        S.selected=new Set([first]);commit(next);reveal(first);
        toast(t("已添加 {0} 个索引链接",[plan.links]));
      });
      status(t("{0} 个主题 · {1} 个链接",[plan.groups,plan.links]));
      return;
    }
    if(operation==="flat"||operation==="append"){
      const flat=operation==="flat";
      const plan=flat?flattenOutline(startNodes,{
        roots:value("flatScope")==="branch"?chosen:null,levels:Number(value("levels")),
      }):appendChildTitles(startNodes,chosenNodes,{...options,
        separator:({space:" ",dot:" · ",slash:" / ",dash:" — ",none:""})[value("delimiter")]??value("glue"),
        branch:value("children")==="branch",remove:yes("removeAppended")});
      const warnings=[];
      if(plan.skipped)warnings.push(t("{0} 个标题会过长，已跳过。",[plan.skipped]));
      if(plan.removed?.size)warnings.push(t("将移除 {0} 条子书签，包含 {1} 个跳转。",[plan.removed.size,plan.links]));
      if(plan.protectedCount)warnings.push(t("已保留 {0} 条带有特殊动作或仍有子项的书签。",[plan.protectedCount]));
      if(warnings.length)note(warnings.join(" "));
      if(!plan.rows.length){
        status(t(flat?"当前层级已符合设置":"没有可追加的子标题"));return;
      }
      const depth=depths(startNodes);
      rows(plan.rows,row=>[
        flat?row.node.title:row.after,
        flat?t("层级 {0} → {1}",[row.from,row.to]):t("原题为「{0}」，追加 {1} 项",[row.node.title,row.count]),
        row.node.target.page,flat?row.to-1:depth.get(row.node.id),row.node.color,
      ]);
      ready(plan.rows.length,()=>{
        const next=plan.apply();
        if(plan.removed?.size)S.selected=new Set([...S.selected].map(id=>plan.removed.get(id)??id));
        commit(next);
        toast(t("已更新 {0} 条书签",[plan.rows.length]));
      },plan.skipped);
      return;
    }
    const order=operation==="order";
    const plan=order?sortOutline(startNodes,chosenNodes,{...options,by:value("sortKey"),
      descending:value("sortDirection")==="desc",ignoreCase:yes("ignoreCase")}):
      joinAdjacent(startNodes,chosenNodes,{...options,keepFirst:yes("keepFirst")});
    if(!plan.rows.length){
      status(order?"没有需要移动的书签":"没有可合并的相邻同名项");
      if(plan.skipped)note(t("已跳过 {0} 项",[plan.skipped]));
      return;
    }
    const d=depths(startNodes);
    const location=target=>{
      if(!target.page)return "—";
      const view=target.args.map(x=>x??"–").join(", ");
      return [target.page,target.named,target.mode,view].filter(Boolean).join(" · ");
    };
    rows(plan.rows,row=>{
      let info=order?t("同级位置 {0} → {1}",[row.from,row.to]):t("合并到「{0}」",[row.kept.title]);
      let page=row.node.target.page;
      if(row.changedTarget){
        if(page===row.kept.target.page)
          info=location(row.node.target)+" → "+location(row.kept.target);
        else page=(page??"—")+" → "+(row.kept.target.page??"—");
      }
      return [row.node.title,info,page,d.get(row.node.id),row.node.color];
    });
    if(plan.conflicts)note(t("{0} 项将沿用前一书签的目标，原跳转会移除。",[plan.conflicts]));
    ready(plan.rows.length,()=>{
      const next=plan.apply();
      if(!order){
        const kept=new Map(plan.rows.map(row=>[row.node.id,row.kept.id]));
        S.selected=new Set([...S.selected].map(id=>kept.get(id)??id));
      }
      commit(next);
      toast(t("已更新 {0} 条书签",[plan.rows.length]));
    },plan.skipped);
  }

  function previewSheet(result) {
    const box=document.createElement("div");
    box.className="bp-sheet";
    const controls=document.createElement("div");
    const setPage=offset=>{
      const button=document.createElement("button");
      button.type="button";
      button.ariaLabel=t(offset<0?"上一页":"下一页");
      button.textContent=offset<0?"‹":"›";
      button.disabled=offset<0?result.page<=1:result.page>=result.count;
      button.onclick=()=>refresh(result.page+offset);
      return button;
    };
    const indicator=document.createElement("span");
    indicator.textContent=result.page+" / "+result.count;
    controls.append(setPage(-1),indicator,setPage(1));
    const image=new Image();
    previewIndex=result.page;
    image.alt=t(chapters?"页面预览":"目录预览");image.src="data:image/png;base64,"+result.preview;
    const zoom=document.createElement("button");
    const area=document.createElement("div");
    area.className="bp-paper";
    function positionSheet(){
      if (!area.isConnected || !image.naturalWidth) return;
      const vertical=chapters?value("position"):"top";
      const horizontal=chapters?value("align"):"left";
      area.scrollTop=zoomed?(area.scrollHeight-area.clientHeight)*(vertical==="cover" ? .5 : vertical==="bottom" ? 1 : 0):0;
      area.scrollLeft=zoomed?(area.scrollWidth-area.clientWidth)*(horizontal==="center" ? .5 : horizontal==="right" ? 1 : 0):0;
    }
    image.onload=positionSheet;
    image.width=Math.max(1,Math.round(result.width||1));
    image.height=Math.max(1,Math.round(result.height||1));
    function updateZoom(){
      image.classList.toggle("enlarged",zoomed);
      zoom.innerHTML=icon(zoomed?"zoom-out":"zoom");
      zoom.title=zoom.ariaLabel=t(zoomed?"适合页面":"放大预览");
      positionSheet();
    }
    zoom.onclick=image.onclick=()=>{zoomed=!zoomed;updateZoom();};
    updateZoom();
    controls.append(zoom);
    const dimensions=document.createElement("small");
    dimensions.textContent=[result.width,result.height].map(v=>Number((v*25.4/72).toFixed(1))).join(" × ")+" mm";
    controls.append(dimensions);
    area.append(image);box.append(controls,area);out.replaceChildren(box);
    out.classList.remove("bp-stale");
    if (!livePreview && window.innerWidth<1000)
      out.scrollIntoView({block:"start",behavior:"instant"});
    livePreview=true;
  }
  const needsPreview=()=>["collect","auto","toc","links","binding","bates","chapters","web-links","pages"].includes(tool);
  function invalidate() {
    rev++;
    headingCache.clear?.();
    headingCache.clear=null;
    execute=null;
    apply.disabled=true;preview.disabled=false;
    clearTimeout(debounce);
    note("");status("");
    if(tool==="binding")bundle.resetDetails();
    if ((contents||chapters) && livePreview) out.classList.add("bp-stale");
    else {
      out.classList.remove("bp-stale");
      out.replaceChildren();
      if (contents||chapters) {
        const empty=document.createElement("div");
        empty.className="bp-no-sheet";
        empty.innerHTML=icon("contents");
        const text=document.createElement("span");
        text.textContent=t("预览后可翻页检查排版和页码");
        empty.append(text);out.append(empty);
      }
    }
    visibility();
    if(needsPreview())status("请预览后应用");
  }
  async function refresh(page=1) {
    if(closed || writing)return;
    invalidate();
    const id=rev;
    try{
      checkSession();
      const invalid=all("[data-field]").find(el=>!el.parentElement.hidden && !el.checkValidity());
      if(invalid){
        const group=invalid.closest("details");
        if (group) group.open=true;
        invalid.focus({preventScroll:true});
        invalid.scrollIntoView({block:"nearest"});
        status(invalid.validationMessage);return;
      }
      preview.disabled=true;
      status("正在准备预览…");
      if(tool==="collect")return await collect(id);
      if(tool==="match")return matcher.review(scope());
      if(tool==="web-links"){
        const options={operation:tool,scope:value("scope"),webRoot:value("webRoot"),
          fileRoot:value("fileRoot"),flatten:value("pathMode")==="flat",
          pdfOnly:yes("pdfOnly"),keepTarget:yes("keepTarget")};
        const r=await native({...options,preview:true});
        if(!current(id))return;
        rows(r.items,item=>[item.title?item.title+" · "+item.path:item.path,item.url,
          item.page?t("第 {0} 页",[item.page]):t("书签")]);
        const warnings=[];
        if(r.unmatched)warnings.push(t("{0} 项未匹配路径或类型。",[r.unmatched]));
        if(r.unsupported)warnings.push(t("{0} 项含动作链或不支持的文件目标。",[r.unsupported]));
        if(r.partial)warnings.push(t("{0} 项保留目标，省略不确定的视图坐标。",[r.partial]));
        if(r.signed)warnings.push(t("另存副本会使副本中的签名失效。"));
        if(r.count>r.items.length)warnings.push(t("预览前 120 项，应用时处理全部结果"));
        note(warnings.join(" "));
        ready(r.count,()=>saveCopy(options,"web-links"));
        status(r.count?t("书签 {0} 条 · 页面链接 {1} 条",[r.bookmarks,r.links]):t("没有匹配的文件链接"));
        if(r.count && window.innerWidth<1000)out.scrollIntoView({block:"nearest"});
        return;
      }
      if(tool==="bates")return await reviewBates({S,surface:ctx.surface,nodes:startNodes,selected:scope(),
        value,yes,out,active:()=>current(id),ready,status,note,apply,commit,toast,inventory});
      if(tool==="auto")return await reviewHeadings({
        S,surface:ctx.surface,pages:pages(),active:()=>current(id),cache:headingCache,
        value,yes,out,status,note,ready,apply,commit:addNodes,invalidate,refresh,
      });
      if(tool==="organize")return organize();
      if(tool==="proof")return await reviewTitles({nodes:scope(),all:startNodes,field,out,draft:proofDraft,
        current:()=>current(id),status,apply,preview,commit,ready});
      if(tool==="binding"){
        const result=await bundle.inspectBinding();
        if(!current(id))return;
        bundle.describeBinding(result);
        const warnings=[];
        const unchanged=result.included-result.ready;
        if(unchanged)warnings.push(unchanged===1?t("1 份文件将按原样复制，仅用作跳转目标。"):
          t("{0} 份文件仅作为跳转目标，保留原始字节。",[unchanged]));
        if(result.files.length>result.included)
          warnings.push(t("已跳过 {0} 项。",[result.files.length-result.included]));
        if(result.files.some(f=>f.renamed))warnings.push(t("部分文件已调整副本名称，请核对列表。"));
        if(result.differentFolders||result.files.some(f=>f.renamed))
          warnings.push(t("原有相对链接保持不变，请核对跨目录引用。"));
        note(warnings.join(" "));
        if(!result.ready||result.included<2){status("请至少添加两份 PDF，其中一份可编辑");return;}
        ready(result.links,()=>bundle.publish(result.previewId,q("footer"),toast));
        status(t("{0} 份副本 · {1} 个跨文件链接",[result.included,result.links]));
        return;
      }
      if(tool==="number" || tool==="targets"){
        if(tool==="targets"&&value("operation")==="plain"){
          const plan=plainBookmarks(startNodes,scope(),yes("includeTags"));
          rows(plan.rows,row=>[row.title,"/"+row.tag+" → "+t("普通书签"),row.page]);
          if(plan.skipped)note(t("保留了 {0} 条依赖结构视图、后续动作或缺少页内目标的书签。",[plan.skipped]));
          ready(plan.rows.length,()=>{
            commit(plan.apply());toast(t("已更新 {0} 条书签",[plan.rows.length]));
          },plan.skipped);
          if(!plan.rows.length)status(t("没有可转换的结构书签"));
          return;
        }
        const inv=tool==="targets" && value("operation")==="name"?await inventory():[];
        if(!current(id))return;
        const plan=tool==="targets"?
          targetPlan(startNodes,scope(),value("operation"),inv,value("prefix")):
          headingPlan(startNodes,scope(),value("numbering"),{space:" ",dot:". ",wide:"、",dash:" – "}[value("separator")],yes("strip"));
        if(value("operation")==="clear")note("将移除所选范围的所有动作，包括网址和后续动作。可撤销。");
        rows(plan.rows,row=>tool==="targets"?[row.title,(row.before||"—")+" → "+row.after,row.page]:[row.after,row.title,row.page]);
        ready(plan.rows.length,()=>{
          commit(plan.apply());
          toast(t("已更新 {0} 条书签",[plan.rows.length]));
        },plan.skipped);
        return;
      }
      if(tool==="print") {
        if (value("extent")==="list") {
          const {entries,skipped}=selectedEntries();
          const numbering=value("listLabels"), style=yes("listStyle");
          const items=entries.map(({title,level,page,color,bold,italic})=>({
            title,level,color,bold,italic,
            label:!page||numbering==="none"?"":numbering==="logical"&&S.labels?.[page-1]!=null ?
              S.labels[page-1] : String(page),
          }));
          rows(items,r=>[r.title,"",r.label,r.level-1,style?r.color:null]);
          const options={entries:items,title:value("listTitle").trim()||t("书签清单"),
            paper:value("listPaper"),size:Number(value("listSize")),style};
          const save=value("listDestination")==="pdf";
          ready(items.length,async()=>{
            const result=await nativeRequest({command:"bookmark-list",options});
            checkSession();
            const name=S.name.replace(/\.pdf$/i,"")+"-"+t("书签清单")+".pdf";
            const bytes=fromBase64(result.bytes);
            if (result.missing)toast(t("有 {0} 个字符缺少字形，请核对清单。",[result.missing]));
            if (!save) {
              ctx.printRange(null,{name,bytes,count:result.count});
              return true;
            }
            if (!await writeFile(name,bytes,"pdf"))return false;
            if(!result.missing)toast(t("已保存 {0} 页书签清单",[result.count]));
            return true;
          },skipped);
          return;
        }
        const selected=scope().filter(n=>localTarget(n.target,total));
        const range=sectionRanges(startNodes,new Set(selected.map(n=>n.id)),total,value("extent")==="whole");
        if(range){
          const label=document.createElement("label"),control=document.createElement("input");
          label.textContent="打印页码";
          control.value=range;control.readOnly=true;control.dataset.printRange="";
          label.append(control);out.append(label);
        }
        ready(selected.length,()=>{ctx.printRange(range);});
        return;
      }
      if(tool==="pages")return await reviewPages({S,nodes:startNodes,scope,pages,value,
        inventory:inventoryPages,active:()=>current(id),rows,note,ready,status,saveCopy,
        applyBookmarkOrder:ctx.applyBookmarkOrder,out});
      if(tool==="sort"){
        const plan=bookmarkPageOrder(startNodes,total,Number(value("level")));
        rows(plan.sections,row=>[row.title,row.start+"–"+row.end,"→ "+row.at]);
        if(plan.duplicates)note(t("同页的 {0} 个额外书签随该页移动。",[plan.duplicates]));
        if(!plan.moved){status("页序已匹配或没有可移动的章节");return;}
        const current=value("orderDestination")==="current";
        if(current&&(S.nativeEdits.length||S.ocr.length))
          note([q(".bp-note").textContent,t("排页时将合入正文编辑和 OCR 文字，撤销排页可恢复原编辑记录。")].filter(Boolean).join(" "));
        ready(plan.moved,()=>current?ctx.applyBookmarkOrder(startNodes,plan.pages):
          saveCopy({operation:"reorder",order:plan.pages},"ordered"));
        status(t("将移动 {0} 页",[plan.moved]));
        return;
      }
      if(chapters) {
        const {entries,skipped}=selectedEntries();
        if(!entries.length){status("当前范围没有可用的本地跳转书签");return;}
        const options=chapters.options(entries);
        const result=await native({...options,preview:true,previewPage:page});
        if(!current(id))return;
        note(chapterWarnings(result,skipped));
        if(!result.count) {
          out.replaceChildren();livePreview=false;
          status(t("当前范围没有可写入的结果"));return;
        }
        previewSheet(result);
        ready(result.items,()=>saveCopy(options,options.position==="cover"?"covers":"titles"));
        status(t("{0} 个标题 · {1} 页 · 正文第 {2} 页 · {3} pt",
          [result.items,result.count,result.target,result.usedSize]));
        return;
      }
      if(tool==="toc" || tool==="links") {
        const multi=master();
        const {entries,skipped}=multi?{entries:[],skipped:0}:selectedEntries();
        if(!multi&&!entries.length){status("当前范围没有可用的本地跳转书签");return;}
        if(tool==="toc") {
          const options={...contents.read(),entries};
          const result=multi?await bundle.preview(options,page):await native({...options,preview:true,previewPage:page});
          if(!current(id))return;
          previewSheet(result);
          const warnings=[];
          if(multi){
            bundle.describe(result);
            if(result.firstOnly)warnings.push(t("{0} 份文件没有匹配的书签，已链接到首页",[result.firstOnly]));
            if(result.skipped)warnings.push(t("已跳过 {0} 项",[result.skipped]));
          }
          if (result.replaced)warnings.push(t("将更新原有的 {0} 页目录",[result.replaced]));
          if (result.missing)warnings.push(t("有 {0} 种字符缺少字形，请检查目录预览。",[result.missing]));
          if (skipped)warnings.push(t("已跳过 {0} 项",[skipped]));
          if (result.untargeted)warnings.push(t("{0} 项仅保留标题",[result.untargeted]));
          if (result.shortened)warnings.push(t("{0} 个过长标签已改用页序",[result.shortened]));
          note(warnings.join(" · "));
          ready(result.items,multi?()=>bundle.save(result.previewId):()=>saveCopy(options,"contents"));
          status(t("目录共 {0} 页，包含 {1} 项",[result.count,result.items]));
        } else {
          const options={operation:"links",entries,pages:pages(),case:yes("case"),whole:yes("whole"),
            self:yes("self"),underline:yes("underline")};
          if(!options.pages.length)throw Error("请选择至少一页");
          const result=await native({...options,preview:true});
          if(!current(id))return;
          rows(result.items,row=>[row.title,"",row.page+" → "+row.destination]);
          if(result.ambiguous)note(t("有 {0} 个标题指向多处，已跳过。",[result.ambiguous]));
          ready(result.count,()=>saveCopy(options,"linked"),result.skipped);
          if(!result.count)status("未找到可添加链接的文字");
          else if(result.count>result.items.length)note([q(".bp-note").textContent,t("预览前 120 项，应用时处理全部结果")].filter(Boolean).join(" "));
        }
        return;
      }
      if(tool==="reading"){
        const example=document.createElement("div");
        example.className="bp-example";
        const label=document.createElement("span");
        label.textContent=selectedNode()?.title||t("新建书签");
        label.translate=false;
        label.style.fontSize=value("bookmarkSize")+"px";
        if(yes("bookmarkStyle")){
          label.style.fontWeight=yes("bookmarkBold")?"700":"400";
          label.style.fontStyle=yes("bookmarkItalic")?"italic":"normal";
          label.style.color=value("bookmarkColor");
        }
        example.innerHTML=icon("bookmark-plus");example.append(label);out.append(example);
        if(yes("bookmarkMovePages"))note(t("同级书签的起始页明确时才移动整节，按 Ctrl+Z 可撤销。"));
        execute=()=>{
          for(const el of all("[data-field]")) {
            const k=el.dataset.field;
            if(!(k in settings))continue;
            settings[k]=el.type==="checkbox"?el.checked:k==="bookmarkSize"?Number(el.value):el.value;
          }
          ctx.applySettings(false,true);toast("书签偏好已更新");
        };
        status("");apply.disabled=false;
      }
    }catch(e){
      if(current(id))status(e.message||String(e));
    }finally{
      if(current(id))preview.disabled=false;
    }
  }
  function choose(key) {
    if(closed||writing)return;
    storeFields();
    const aliases={"remove-pages":"pages",master:"toc","print-list":"print","page-titles":"chapters",plain:"targets","from-files":"match"};
    const entry=tools.find(row=>row[0]===(aliases[key]||key))||tools[0];
    tool=entry[0];
    contents=chapters=null;livePreview=false;zoomed=false;previewIndex=1;
    dialog.classList.toggle("bp-web-links",tool==="web-links");
    dialog.classList.toggle("bp-toc",tool==="toc"||tool==="chapters");
    dialog.classList.toggle("bp-chapters",tool==="chapters");
    dialog.classList.toggle("bp-binding",tool==="binding");
    dialog.classList.toggle("bp-auto",tool==="auto");
    dialog.classList.toggle("bp-bates",tool==="bates");
    dialog.classList.toggle("bp-pages",tool==="pages");
    dialog.classList.toggle("bp-proof",tool==="proof");
    // Keep skipped files and name collisions visible when the list scrolls.
    (["binding","organize"].includes(tool)?q("footer"):out).before(q(".bp-note"));
    for(const button of all("nav button")) button.setAttribute("aria-pressed",String(button.dataset.tool===tool));
    q("h3").textContent=entry[1];q(".hint").textContent=entry[3];
    fieldsBox.innerHTML=fields(tool,total,chosen.size>0);
    const defaults=history.get(tool)||(tool==="reading"?settings:{
      compactSpaces:true,repeatTitle:true,footer:true,includeBookmark:true,whole:true,strip:true,keepColor:true,title:t("目录"),
      matchPDF:true,pdfOnly:true,keepTarget:true,fileHeadings:true,masterOutline:true,newWindow:true,
      matchTask:startNodes.length?"match":"create",folderGroups:true,fileGroup:t("相关文件"),
      indexTitle:t("主题索引"),combine:true,listTitle:t("书签清单"),
      sensitivity:"balanced",join:true,skipMargins:true,skipExisting:true,avoid:true,rule:true,compact:true,
      bindingTitle:t("相关文档"),showPanel:true,updateGroup:true,punctuation:true,
      scope:tool==="web-links"?"both":chosen.size&&["targets","number","print","bates","chapters","match","pages"].includes(tool)?"selected":"all",
    });
    for(const el of all("[data-field]")) {
      const v=defaults[el.dataset.field];
      if(v==null)continue;
      if(el.type==="checkbox")el.checked=v;
      else el.value=v;
    }
    if(tool==="pages"&&key==="remove-pages")field("pageTask").value="delete";
    if (tool==="toc") {
      if(key==="master"&&window.desktop?.contentsBundle){
        field("position").value="bundle";field("title").value=t("跨文件总目录");
      }
      bundle.bind();
      let depth=master()?6:1;
      for (const v of depths(startNodes).values())depth=Math.max(depth,v+1);
      contents=contentsEditor({fieldsBox,field,value,yes,
        show:(key,on)=>field(key).parentElement.hidden=!on,depth,
        stored:contentsState,page:S.page,total,writeFile,loadGroups:()=>native({operation:"contents-list"})});
    }
    if(tool==="chapters"){
      chapters=chapterEditor({field,value,yes,defaults});
      if(key==="page-titles")field("position").value="top";
    }
    if(tool==="binding")bundle.bind();
    if(tool==="match"){
      if(key==="from-files")field("matchTask").value="create";
      matcher.bind();
    }
    if(key==="print-list")field("extent").value="list";
    if(key==="plain")field("operation").value="plain";
    fieldsBox.scrollTop=0;
    q(".document-tool-detail").scrollTop=0;
    preview.hidden=!needsPreview();
    apply.textContent=tool==="print"?"打开打印预览":["toc","links","sort","chapters","web-links","match"].includes(tool)?"另存副本…":["collect","auto"].includes(tool)?"生成书签":"应用";
    if(tool==="binding")apply.textContent=t("选择保存位置…");
    invalidate();
    if(tool==="proof"){
      apply.textContent=t("应用修正");
      const select=field("dictionary");
      select.disabled=true;
      status(t("正在读取本机词典…"));
      proofLanguages(select,defaults.dictionary).then(()=>{
        if(!closed&&select.isConnected)refresh();
      });
      return;
    }
    if(!needsPreview())refresh();
  }
  for(const [key,title,name] of tools){
    if((key==="binding"||key==="match")&&!window.desktop?.contentsBundle)continue;
    const button=document.createElement("button");
    button.dataset.tool=key;button.innerHTML=icon(name);
    button.append(document.createTextNode(title));
    button.onclick=()=>choose(key);q("nav").append(button);
  }
  fieldsBox.oninput=event=>{
    if(writing)return;
    if(contents&&event.target.dataset.field==="position")livePreview=false;
    contents?.change(event.target.dataset.field);
    if (contents && ["stylePart","units"].includes(event.target.dataset.field)) return;
    if(tool==="print" && value("extent")==="list" && startNodes.length>8000) {
      invalidate();debounce=setTimeout(()=>refresh(),140);
    } else if(tool==="organize" && (startNodes.length>8000 || event.target===field("indexTitle"))) {
      invalidate();debounce=setTimeout(()=>refresh(),160);
    } else if(needsPreview()) {
      invalidate();
      if(tool==="auto"&&headingCache.scan&&!["pages","parity"].includes(event.target.dataset.field))
        debounce=setTimeout(()=>refresh(),120);
      if (contents && livePreview) debounce=setTimeout(()=>refresh(),420);
      if (chapters && livePreview && startNodes.length<150) debounce=setTimeout(()=>refresh(previewIndex),480);
    }
    else refresh();
  };
  preview.onclick=()=>{
    if(chapters&&window.innerWidth<1000)livePreview=false;
    refresh(chapters?previewIndex:1);
  };
  apply.onclick=async()=>{
    if(writing||!execute)return;
    const run=execute;
    writing=true;
    const locks=all("button,input,textarea,select").filter(el=>!el.disabled);
    for(const el of locks)el.disabled=true;
    status("正在应用…");
    let done=false;
    try{
      checkSession();
      done=await run()!==false;
      if(!done)status("已取消保存");
    }catch(e){
      status(e.message||String(e));
    }finally{
      writing=false;
      if(done)close();
      else for(const el of locks)el.disabled=false;
    }
  };
  q("[data-close]").onclick=close;
  dialog.oncancel=e=>{e.preventDefault();if(writing)q("[data-stop-binding]")?.click();else close();};
  document.body.append(dialog);choose(initial);dialog.showModal();
  q('nav [aria-pressed="true"]')?.scrollIntoView({block:"nearest",inline:"nearest"});
}
