import { pairPreview } from "./bookmark-pairs.mjs";
import { t, translate } from "./i18n.mjs";

const $=id=>document.getElementById("pair-"+id);
const api=payload=>window.desktop.contentsBundle(payload);
const checkbox=(id,title)=>'<label class="bx-filter"><input type="checkbox" id="pair-'+id+'">'+title+'</label>';
const markup='<div class="bx-panel bx-pairs">'+
  '<div class="pair-folders"><button id="pair-browse"><i data-icon="folder"></i>选择 PDF 文件夹…</button>'+
  checkbox("separate","书签文件在另一文件夹")+checkbox("tree","包含子文件夹")+
  '<select id="pair-txt" aria-label="TXT 格式" title="TXT 格式">'+
  '<option value="">普通 TXT</option><option value="comma">AutoBookmark · 逗号</option>'+
  '<option value="tab">AutoBookmark · 制表符</option><option value="semicolon">AutoBookmark · 分号</option>'+
  '<option value="space">AutoBookmark · 空格</option></select></div>'+
  '<div class="pair-settings"><label>插入位置<select id="pair-position">'+
  '<option value="append">追加到末尾</option><option value="prepend">插入到开头</option>'+
  '<option value="replace">替换全部书签</option></select></label>'+
  '<label>页码偏移<input id="pair-offset" type="number" step="1" value="0" required></label>'+
  checkbox("show","打开时显示书签栏")+'</div>'+
  '<div class="pair-list" tabindex="0"><div id="pair-empty"><i data-icon="exchange"></i><b>为每份 PDF 导入同名书签文件</b><span>支持 TXT、CSV、XML、Folio JSON 和 PDF-XChange。包含子文件夹时按相对路径配对。</span></div>'+
  '<table id="pair-table" hidden><thead><tr><th><input type="checkbox" id="pair-all" aria-label="全选可导入的文件"></th>'+
  '<th>PDF 与书签文件</th><th>导入数</th><th>检查结果</th><th>预览</th></tr></thead><tbody id="pair-list"></tbody></table>'+
  '<div id="pair-detail" hidden></div></div>'+
  '<div class="pair-status"><div id="pair-status" role="status"></div>'+
  '<small>只保存勾选的 PDF 副本。原件不变，命名目标转为直接跳转。</small></div></div>';

function node(tag,value,raw=false) {
  const el=document.createElement(tag);
  if (raw) el.translate=false;
  if (value!=null) el.textContent=value;
  return el;
}

export function pairDialog(ctx,exchangeTask,back) {
  const {modal,closeModal,cleanup,toast,guarded}=ctx;
  const controller=new AbortController(), {signal}=controller;
  let previewId, rows=[], busy=false, detail=null, error="", savedScroll=0;
  const release=id=>id && api({op:"release-pairs",previewId:id}).catch(()=>{});
  modal("按文件名批量导入书签",markup,[
    {id:"pair-back",text:"返回",run:()=>{if(detail&&!busy)details(null);else back();}},
    {id:"pair-save",text:"保存副本…",primary:true,run:save},
  ]);
  const progress=window.desktop.onBindingProgress?.(p=>{
    if (p.previewId===previewId && !signal.aborted)
      status(t("正在创建副本 {0} / {1}",[p.current,p.total]));
  });
  cleanup(()=>{controller.abort();progress?.();void release(previewId);});
  const list=$("list"), all=$("all"), table=$("table"), empty=$("empty");
  const offset=$("offset"), position=$("position"), box=list.closest(".pair-list");
  const shift=()=>offset.value.trim()&&offset.validity.valid&&Number.isSafeInteger(offset.valueAsNumber)?
    offset.valueAsNumber:null;
  function status(text,invalid=false){
    $("status").textContent=text;
    $("status").classList.toggle("bx-issue",invalid);
  }
  function update(){
    const available=rows.filter(r=>r.enabled),chosen=available.filter(r=>r.checked);
    const total=chosen.reduce((n,r)=>n+r.plan.items.length,0);
    const chars=chosen.reduce((n,r)=>n+r.data.characters,0);
    const many=total>200000 || chars>32*1024*1024;
    const invalid=shift()===null;
    all.checked=available.length>0&&chosen.length===available.length;
    all.indeterminate=chosen.length>0&&!all.checked;
    all.disabled=busy||!available.length;
    $("save").disabled=busy||!total||invalid||many||!!detail;
    $("back").textContent=t(busy?"取消":detail?"返回文件列表":"返回");
    for (const id of ["browse","separate","tree","txt"]) $(id).disabled=busy||!!detail;
    for (const el of [offset,position,$("show")]) el.disabled=busy;
    for (const row of rows) {
      row.check.disabled=busy||!row.enabled;
      row.check.checked=!!row.checked&&row.enabled;
      row.tr.classList.toggle("pair-muted",!row.check.checked);
      row.view.disabled=busy||!row.plan;
      if (row.picker) row.picker.disabled=busy;
      if (row.recover) row.recover.disabled=busy;
    }
    if (busy) return;
    if (error) return status(error,true);
    if (invalid) return status(t("页码偏移必须为整数"),true);
    if (many) return status(t("所选书签过多，请分批保存。"),true);
    if (!rows.length) return status(t("每批最多 100 份 PDF。"));
    if (detail) return;
    const attention=chosen.filter(r=>r.plan.warning).length;
    let text=t("已选 {0} / {1} 份 PDF · 导入 {2} 个书签",[chosen.length,rows.length,total.toLocaleString()]);
    if (attention) text+=" · "+t("有 {0} 份需核对",[attention]);
    if (position.value==="replace"&&chosen.length) text+=" · "+t("将替换副本中的全部书签");
    status(text,!!attention||position.value==="replace"&&!!chosen.length);
  }
  function plan(row,reset=false){
    if (!row.data) return;
    const p=row.plan=pairPreview(row.data,row.pages,shift()??0,row.bookmarks,position.value);
    const notes=[];
    if (row.repaired) {
      notes.push(t("索引修复已验证，请核对后勾选"));
      p.warning=true;
    }
    if (p.outside) notes.push(t("{0} 项页码越界，保留标题",[p.outside]));
    if (row.data.bad) notes.push(t("{0} 行无法解析，将跳过",[row.data.bad]));
    if (row.data.skipped) notes.push(t("{0} 项特殊动作仅保留标题",[row.data.skipped]));
    if (row.data.named) notes.push(t("{0} 项改为直接跳转",[row.data.named]));
    if (!p.items.length) notes.push(t("文件中没有可导入的书签"));
    if (p.tooMany) notes.push(t("书签数量无效（最多 200,000 条）"));
    row.enabled=!!p.items.length&&!p.tooMany;
    if (!row.enabled || reset || !row.manual) row.checked=row.enabled&&!p.warning;
    row.amount.textContent=p.items.length.toLocaleString();
    row.note.textContent=notes.join(" · ") || t("{0} 页 · 原有 {1} 项",[row.pages,row.bookmarks]);
    row.note.classList.toggle("bx-issue",p.warning||!row.enabled);
  }
  function details(row,start=0) {
    if (!detail) savedScroll=box.scrollTop;
    detail=row;
    const div=$("detail");
    div.replaceChildren();
    div.hidden=!row;table.hidden=!!row;
    update();
    if (!row) {box.scrollTop=savedScroll;return;}
    const items=row.plan.items, end=Math.min(start+60,items.length);
    const head=node("div");head.className="pair-head";
    const title=node("b",row.name,true);title.title=row.name;
    head.append(title,node("span",(start+1)+"–"+end+" / "+items.length));
    for (const [label,step,disabled] of [["上一组",-60,!start],["下一组",60,end===items.length]]){
      const b=node("button",t(label));b.disabled=disabled;
      b.onclick=()=>details(row,start+step);head.append(b);
    }
    div.append(head);
    for(let i=start;i<end;i++){
      const [level,name,page,mode,,flags,color]=items[i];
      const line=node("div"), label=node("span",name,true);
      label.style.paddingInlineStart=Math.min(level,12)*14+"px";
      label.style.fontWeight=flags&2?"bold":"normal";
      label.style.fontStyle=flags&1?"italic":"normal";
      label.style.setProperty("--pair-color",color);
      label.title=name;
      line.className="pair-sample";
      const missing=page===null&&row.data.items[i][2]!==null;
      const target=node("span",page===null?t(missing?"页码越界":"仅标题"):page+" · "+mode);
      if (missing) target.className="bx-issue";
      line.append(label,target);
      div.append(line);
    }
    box.scrollTop=0;
    status(row.note.textContent,row.plan.warning);
  }
  function render(row) {
    const tr=row.tr=node("tr"), check=row.check=node("input");
    check.type="checkbox";check.ariaLabel=row.name;
    check.onchange=()=>{row.manual=true;row.checked=check.checked;update();};
    const cell=node("td");cell.append(check);
    const file=node("td"), title=node("strong",row.name,true);
    title.title=row.name;file.append(title);
    if (row.output!==row.name.split("/").pop()) file.append(node("small","→ "+row.output,true));
    const note=row.note=node("td"), amount=row.amount=node("td","—"), end=node("td");
    const view=row.view=node("button",t("预览"));
    view.onclick=()=>details(row);
    end.append(view);
    tr.append(cell,file,amount,note,end);
    if (row.choices.length>1) {
      const select=row.picker=node("select");
      select.ariaLabel=t("选择同名书签文件");
      select.add(new Option(t("选择同名书签文件"),""));
      for(const c of row.choices) {
        const option=new Option(c.name,c.token);option.translate=false;select.add(option);
      }
      select.onchange=()=>guarded(()=>run(()=>read(row,select.value)));
      note.textContent=t("有多个匹配项");file.append(select);
    } else if(row.choices.length) {
      file.append(node("small",row.choices[0].name,true));
      note.textContent=t("正在处理书签…");
    } else note.textContent=t("未匹配到书签文件");
    list.append(tr);
  }
  async function read(row,token,repair=false) {
    Object.assign(row,{token,enabled:false,manual:false,checked:false,plan:null,data:null});
    row.amount.textContent="—";row.note.classList.remove("bx-issue");
    row.note.textContent=t("正在处理书签…");row.recover=null;
    if (!token) {row.note.textContent=t("有多个匹配项");return;}
    try {
      const separator=$("txt").value;
      const result=await api({op:"read-pair",previewId,token,repair,control:!!separator});
      if (signal.aborted) return;
      if(result.status!=="ready") {
        const reason={signed:"含签名，已跳过",locked:"已加密，已跳过",outline:"书签树异常，已跳过"};
        row.note.textContent=t(reason[result.status]||"无法读取，将跳过");
        if (result.canRepair) {
          const button=row.recover=node("button",t("尝试修复副本"));
          button.disabled=busy;
          button.onclick=()=>guarded(()=>run(()=>read(row,token,true)));
          row.note.append(document.createElement("br"),button);
        }
        return;
      }
      row.pages=result.pages;row.bookmarks=result.bookmarks;row.repaired=result.repaired;
      const control=result.kind==="txt"&&separator ?
        {separator,labels:result.labels,pageCount:result.pages}:undefined;
      row.data=await exchangeTask({bytes:result.bytes,kind:control?"abtxt":result.kind,
        pair:true,control,reserved:result.reserved},signal);
      if (!signal.aborted) plan(row,true);
    } catch(e) {
      if (!signal.aborted) {
        row.note.classList.add("bx-issue");
        row.note.textContent=translate(e.message || "无法读取书签文件");
      }
    }
  }
  async function run(fn) {
    if (busy||signal.aborted) return;
    busy=true;error="";update();status(t("正在处理书签…"));
    try {await fn();}
    catch(e){error=translate(e.message||"无法读取书签文件");}
    finally {busy=false;if(!signal.aborted)update();}
  }
  async function scan() {
    void release(previewId);previewId=null;
    list.replaceChildren();table.hidden=true;empty.hidden=false;rows=[];
    const result=await api({op:"pick-pairs",recursive:$("tree").checked,separate:$("separate").checked,
      pdfLabel:t("选择 PDF 文件夹"),dataLabel:t("选择书签文件夹")});
    if (!result) return;
    if (signal.aborted) return void release(result.previewId);
    previewId=result.previewId;rows=result.rows;
    rows.forEach(render);table.hidden=false;empty.hidden=true;
    update();
    for (const [i,row] of rows.entries()) {
      if (signal.aborted) return;
      if (row.choices.length!==1) continue;
      status(t("正在检查文件 {0} / {1}",[i+1,rows.length]));
      await read(row,row.choices[0].token);
    }
  }
  function save() {
    if ($("save").disabled) return;
    const selections=rows.filter(r=>r.checked&&r.enabled).map(r=>({token:r.token,items:r.plan.items}));
    return run(async()=>{
      const result=await api({op:"save-pairs",previewId,selections,position:position.value,
        show:$("show").checked,title:t("已导入书签"),buttonLabel:t("在此创建文件夹")});
      if (result.saved&&!signal.aborted) {
        closeModal();
        toast(t("已在「{0}」中创建 {1} 份副本",[result.folder,result.count]));
      }
    });
  }
  all.onchange=()=>{
    for(const row of rows)if(row.enabled){row.checked=all.checked;row.manual=true;}
    update();
  };
  function replan() {
    error="";
    rows.forEach(r=>plan(r));
    if (detail) details(detail);
    else update();
  }
  $("browse").onclick=()=>guarded(()=>run(scan));
  $("txt").onchange=()=>guarded(()=>run(async()=>{
    for(const row of rows){
      if(signal.aborted)return;
      if(!row.token||!row.choices.some(c=>c.token===row.token&&c.kind==="txt"))continue;
      const excluded=row.manual&&!row.checked;
      await read(row,row.token,!!row.repaired);
      if(excluded){row.manual=true;row.checked=false;}
    }
  }));
  offset.oninput=position.onchange=replan;
  update();
}
