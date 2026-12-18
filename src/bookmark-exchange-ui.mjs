import { depths, portableBookmarks, withExchangeLinks } from "./model.mjs";
import { insertGenerated } from "./generation.mjs";
import { transferPlan, exchangeBudget, bookmarkPageMap, importSelection, selectedBranches } from "./bookmark-transfer.mjs";
import { pageEditor, pageEditorMarkup } from "./bookmark-page-editor.mjs";
import { t, getLanguage } from "./i18n.mjs";
import { pairDialog } from "./bookmark-pairs-ui.mjs";

const formats = [
  ["outline-pdf", "PDF", "直接复制另一份 PDF 的书签，可选择分支并匹配页码标签。", "file"],
  ["xcbkm", "PDF-XChange", "交换层级、样式和落点。命名目标导出为直接跳转。", "exchange"],
  ["xml", "XML", "交换 iText 书签，读取 AutoBookmark 标题和样式。缺少目标时可指定页码。", "branch"],
  ["csv", "CSV", "在电子表格中批量编辑层级、标题、页码、颜色和坐标。", "table"],
  ["json", "Folio JSON", "保留层级、样式、命名目标和视图参数。", "export"],
  ["txt", "TXT", "用缩进表示层级，以制表符分隔标题和页码。", "contents"],
  ["abtxt", "AutoBookmark TXT", "从控制文件读取层级、页码、样式和视图。忽略脚本和菜单命令。", "branch"],
  ["html", "HTML", "将目录与同名 PDF 放在一起，可在浏览器中跳转。", "globe"],
];
const $ = selector => document.querySelector(selector);
const total = n => n===1 ? t("1 个书签") : t("{0} 个书签",[n.toLocaleString()]);
const label = (value, title) => '<option value="'+value+'">'+title+'</option>';

function exchangeTask(input, signal) {
  return new Promise((resolve,reject) => {
    if (signal.aborted) return resolve(null);
    const worker = new Worker(new URL("./bookmark-exchange-worker.mjs",import.meta.url),{type:"module"});
    function done(value,error) {
      worker.terminate();
      signal.removeEventListener("abort",abort);
      clearTimeout(timeout);
      if (error) reject(Error(error)); else resolve(value);
    }
    const abort = () => done(null);
    const timeout = setTimeout(()=>done(null,"书签文件处理超时，请尝试分支导出"),120000);
    signal.addEventListener("abort",abort,{once:true});
    worker.onmessage = e => done(e.data,e.data.error);
    worker.onerror = e => done(null,e.message || "无法读取书签文件");
    worker.onmessageerror = () => done(null,"无法读取书签文件");
    try {
      // The picker returned a dedicated copy. Transfer large PDFs without
      // cloning another full file into the isolated reader.
      const bytes=input.bytes;
      const transfer=bytes?.buffer instanceof ArrayBuffer &&
        bytes.byteLength===bytes.buffer.byteLength ? [bytes.buffer] : [];
      worker.postMessage(input,transfer);
    }
    catch(e) { done(null,e.message); }
  });
}

export function exchangeDialog(ctx) {
  const {S, session, modal, closeModal, guarded, choose, writeFile, saveProject, toast, cleanup} = ctx;
  const token = session.capture();
  const cancel = new AbortController();
  const range = label("all","全部书签") + (S.selected.size ?
    label("selected","所选书签")+label("branch","所选书签及子项") : "");
  const delimiter='<select id="xchg-delimiter" aria-label="控制文件分隔符" title="控制文件分隔符">'+
    label("comma","逗号")+label("tab","制表符")+label("semicolon","分号")+label("space","空格")+'</select>';
  const rows = formats.map(([kind,title,help,icon])=>
    '<div class="bx-format"><i data-icon="'+icon+'"></i><div><b>'+title+'</b>'+
    (kind==="xcbkm"?'<code>.xcbkm</code>':'')+'<small>'+help+'</small></div>'+
    (kind==="html"?'':'<button id="import-'+kind+'" aria-label="'+t("导入 {0}",[title])+'">导入…</button>')+
    (kind==="abtxt"?delimiter:kind==="outline-pdf"?'':'<button id="export-'+kind+'" aria-label="'+t("导出 {0}",[title])+'">导出…</button>')+'</div>').join("");
  modal("导入 / 导出与工作工程",
    '<div class="bx-panel"><div class="bx-head"><label>导出范围<select id="xchg-range">'+range+
    '</select></label><span id="xchg-count"></span></div><div class="bx-formats">'+rows+'</div>'+
    '<label class="bx-filter bx-links" hidden><input type="checkbox" id="xchg-export-links"><span></span></label>'+
    '<p class="hint" id="xchg-note" role="status"></p>'+
    '<div class="bx-project"><div><b>工作工程</b><small>保留原 PDF、修改记录和 OCR 校对，便于继续编辑。</small></div>'+
    '<button id="export-project">保存工作工程 .folio</button></div></div>',
    [...(window.desktop?.contentsBundle ? [{id:"import-pairs",text:"按文件名批量导入…",
      run:()=>{if(!busy)pairDialog(ctx,exchangeTask,()=>exchangeDialog(ctx));}}] : []),
      {text:"完成",run:closeModal}]);
  cleanup(()=>cancel.abort());
  const scope = $("#xchg-range"), note = $("#xchg-note"), box = $(".bx-panel");
  const linkOption=$("#xchg-export-links");
  let bundle, busy = false;
  function summary() {
    bundle = portableBookmarks(S.nodes,scope.value,S.selected,true);
    linkOption.parentElement.hidden = !bundle.links?.length;
    linkOption.checked = false;
    if(bundle.links?.length)linkOption.nextElementSibling.textContent =
      t("在 XML 和 HTML 中保留网页和相对 PDF 链接（{0} 项）",[bundle.links.length]);
    $("#xchg-count").textContent = total(bundle.nodes.length);
    note.textContent = bundle.skipped ?
      t("仅保留标题的书签有 {0} 项，包含外部、连续或无法解析的动作。",[bundle.skipped]) :
      t("导入前可以核对层级、调整页码和选择插入位置。");
    for (const button of box.querySelectorAll(".bx-format [id^=export-]"))
      button.disabled = !bundle.nodes.length;
  }
  linkOption.onchange=()=>{
    if(!linkOption.checked){summary();return;}
    const unicode=bundle.links.some(({target})=>target.remote&&/[^\x20-\x7e]/.test(target.remote.file));
    note.textContent=unicode?
      t("XML 中的非 ASCII 路径仅由 Folio 还原。与其他软件交换这些链接时请用 HTML。") :
      t("仅导出所选范围内的链接。请将关联 PDF 放在相同的相对路径下。");
  };
  scope.onchange = summary;
  summary();
  $("#export-project").onclick = saveProject;
  function handle(fn) {
    return () => guarded(async()=>{
      if (busy || cancel.signal.aborted) return;
      session.assert(token);
      busy = true;
      const controls = [...box.querySelectorAll("select:enabled,button:enabled,input:enabled")];
      if ($("#import-pairs")) controls.push($("#import-pairs"));
      controls.forEach(el=>{el.disabled=true;});
      const status = note.textContent;
      note.textContent = t("正在处理书签…");
      try { await fn(); }
      finally {
        busy = false;
        controls.forEach(el=>{el.disabled=false;});
        note.textContent = status;
      }
    });
  }
  for (const [kind] of formats) {
    if (kind!=="outline-pdf" && kind!=="abtxt") $("#export-"+kind).onclick = handle(async()=>{
      const source = String(S.name||"document.pdf").split(/[\\/]/).pop();
      const include=linkOption.checked&&bundle.links?.length&&(kind==="xml"||kind==="html");
      const nodes=include ? withExchangeLinks(bundle.nodes,bundle.links) : bundle.nodes;
      const result = await exchangeTask({kind,nodes,source,labels:{
        lang:getLanguage(), page:t("页码"),
        help:include ? t("将 HTML 与同名 PDF 放在同一文件夹，并保持关联 PDF 的相对位置。目录包含外部链接。") :
          t("将 HTML 与同名 PDF 放在同一文件夹。链接跳转到本地页码；外部和未解析动作仅显示标题。"),
      }},cancel.signal);
      if (!result || cancel.signal.aborted) return;
      session.assert(token);
      if (await writeFile("bookmarks."+kind,result.bytes,kind))
        toast(bundle.nodes.length===1 ? t("已导出 1 个书签") : t("已导出 {0} 个书签",[bundle.nodes.length]));
    });
    if (kind==="html") continue;
    $("#import-"+kind).onclick = handle(async()=>{
      const file = await choose(kind==="abtxt"?"txt":kind);
      if (!file || cancel.signal.aborted) return;
      if (kind!=="outline-pdf" && file.bytes.byteLength > exchangeBudget)
        throw Error("书签文件过大，请分支导出");
      const control = kind==="abtxt" ? {
        separator:$("#xchg-delimiter").value,labels:S.labels,pageCount:S.info.pageCount,
      } : undefined;
      const result = await exchangeTask({kind,bytes:file.bytes,control},cancel.signal);
      if (!result || cancel.signal.aborted) return;
      if (!result.nodes?.length) throw Error(kind==="outline-pdf"
        ? "来源 PDF 没有书签" : "文件中没有可导入的书签");
      const named = result.nodes.filter(n=>n.target.named);
      let reserved = [];
      if (named.length || result.references?.length) {
        try {
          reserved = await ctx.destinations();
          if (reserved) reserved = reserved.concat(S.nodes.filter(n=>n.target.named).map(n=>n.target));
          else reserved = named.map(n=>({name:n.target.named}));
        } catch {
          reserved = named.map(n=>({name:n.target.named}));
        }
      }
      if (cancel.signal.aborted) return;
      session.assert(token);
      if(result.references?.length){
        (await import("./bookmark-xml.mjs")).resolveXMLNames(result,reserved);
        session.assert(token);
      }
      preview(ctx,token,file.name,result,reserved);
    });
  }
}

function preview(ctx,token,name,input,reserved) {
  const {modal, S, session, commit, toast, closeModal} = ctx;
  const picked = S.selected.has(S.activeId) ? S.activeId : S.selected.values().next().value;
  const where = label("append","追加到末尾")+label("prepend","插入到开头")+
    (picked ? label("before","所选书签之前")+label("after","所选书签之后")+label("child","所选书签之下"):"")+
    (S.nodes.length ? label("replace","替换全部书签") : "");
  const mapping = (input.labels || S.labels) && input.pageCount ?
    bookmarkPageMap(input.labels,input.pageCount,S.labels,S.info.pageCount) : null;
  const method = label("shift","指定偏移")+
    (input.nodes.some(n=>n.target.page) ? label("current","首个目标对齐当前页") : "")+
    (mapping ? label("labels","匹配页码标签") : "");
  modal("书签导入预览",
    '<div class="bx-panel"><div class="bx-file" translate="no"></div>'+
    '<div class="bx-controls"><label>插入位置<select id="xchg-position">'+where+'</select></label>'+
    '<label>页码匹配<select id="xchg-method">'+method+'</select></label>'+
    '<label>页码偏移<input type="number" id="xchg-shift" value="0" step="1"></label></div>'+
    (input.links?.length ? '<label class="bx-filter bx-links"><input type="checkbox" id="xchg-import-links"><span>'+
      t("保留网页和相对 PDF 链接（{0} 项），请先核对目标",[input.links.length])+'</span></label>' : '')+
    '<div id="xchg-report" role="status"></div>'+
    '<div class="bx-options"><label class="bx-filter"><input type="checkbox" id="xchg-only">只看需要核对的书签</label>'+
    '<small>勾选父书签会同时选择其子项</small></div>'+
    '<div class="bx-preview" tabindex="0"><table><thead><tr>'+
    '<th class="bx-check"><input type="checkbox" id="xchg-all" aria-label="'+t("选择全部书签")+'"></th>'+
    '<th>层级</th><th>标题</th><th>页码</th><th>跳转模式</th></tr></thead>'+
    '<tbody id="xchg-list" translate="no"></tbody></table></div>'+
    pageEditorMarkup+
    '<div class="bx-pages"><span></span><button id="xchg-prev">上一组</button><button id="xchg-next">下一组</button></div></div>',
    [{text:"返回",run:()=>exchangeDialog(ctx)},{text:"取消",run:closeModal},
      {text:"导入",primary:true,id:"xchg-apply",run:apply}]);
  $(".bx-file").textContent = name+(input.pageCount ? "  ·  "+t("{0} 页",[input.pageCount]) : "");
  const shift = $("#xchg-shift"), position = $("#xchg-position"), only = $("#xchg-only");
  const mode = $("#xchg-method"), all = $("#xchg-all");
  const list = $("#xchg-list"), submit = $("#xchg-apply"), report = $("#xchg-report");
  $(".bx-preview").style.setProperty("--bx-height",(34 + Math.min(input.nodes.length,11)*32)+"px");
  const levels = depths(input.nodes), skipped = new Set(input.skippedAt || []), size = 80;
  const pickedLevel=picked ? depths(S.nodes).get(picked) ?? 0 : 0;
  const selection=importSelection(input.nodes), overrides=new Map();
  const include=$("#xchg-import-links"), links=new Map((input.links||[]).map(x=>[x.index,x.target]));
  if(include)include.onchange=()=>update();
  const editPage=pageEditor({S,input,selection,overrides,refresh:update});
  const editor=$("#xchg-editor");
  ctx.cleanup(()=>{if (editor.matches(":popover-open")) editor.hidePopover();});
  let plan, chosen, previewLevels, indent, start = 0, issues = [], manual="0";
  function reason(i) {
    const t1 = input.nodes[i].target, t2 = plan.nodes[i].target;
    if (skipped.has(i) && !t2.external && !overrides.has(i)) return "未复制动作";
    if (t1.page && !t2.page) {
      if (mode.value==="labels")
        return mapping[t1.page-1]===-1 ? "页码标签重复" : "未匹配页码标签";
      return "页码超出范围";
    }
    if (t1.named && !t2.named) return "已改为直接跳转";
    return "";
  }
  function draw(keep=false) {
    const box=list.parentElement.parentElement, scroll=box.scrollTop;
    const focus=list.contains(document.activeElement) ? document.activeElement.id : "";
    list.replaceChildren();
    const n = only.checked ? issues.length : plan.nodes.length;
    start = Math.min(start,Math.max(0, Math.floor((n-1)/size)*size));
    const end = Math.min(start+size,n);
    const selected=only.checked ? issues.reduce((count,i)=>count+selection.enabled[i],0) : selection.count;
    all.checked=selected===n;
    all.indeterminate=selected>0 && !all.checked;
    all.ariaLabel=t(only.checked ? "选择全部问题项" : "选择全部书签");
    $(".bx-options small").textContent=t(only.checked ? "勾选仅影响筛选结果" : "勾选父书签会同时选择其子项");
    for (let j=start;j<end;j++) {
      const i = only.checked ? issues[j] : j;
      const node = plan.nodes[i], problem = reason(i);
      const level=selection.enabled[i] ? previewLevels.get(node.id)+indent : levels.get(node.id);
      const tr = list.insertRow();
      const check = document.createElement("input");
      check.type="checkbox";
      check.id="xchg-pick-"+i;
      check.checked=!!selection.enabled[i];
      check.indeterminate=!only.checked && selection.state(i)==="some";
      check.ariaLabel=node.title || t("无标题");
      if(!only.checked && selection.branch(i)>1) check.title=t("选择此分支，共 {0} 项",[selection.branch(i)]);
      const cell=tr.insertCell();
      cell.className="bx-check";
      cell.append(check);
      tr.classList.toggle("bx-unselected",!check.checked);
      check.onchange=()=>{
        if(only.checked)selection.setRows([i],check.checked);
        else selection.set(i,check.checked);
        update(true);
      };
      tr.onclick=e=>{if(e.target!==check && !window.getSelection()?.toString())check.click();};
      const rank=tr.insertCell();
      rank.textContent = check.checked ? level+1 : "—";
      rank.title=t("来源层级 {0}",[levels.get(node.id)+1]);
      const title = tr.insertCell();
      title.textContent = node.title || t("无标题");
      title.title = node.title;
      title.style.paddingInlineStart = (8 + 12*Math.min(8,level))+"px";
      title.style.fontWeight = node.bold ? "700":"400";
      title.style.fontStyle = node.italic ? "italic":"normal";
      title.style.setProperty("--bx-color",node.color);
      const target = node.target, original=input.nodes[i].target.page;
      const page=tr.insertCell();
      const edit=document.createElement("button");
      edit.className="bx-change-page";
      edit.id="xchg-edit-"+i;
      edit.disabled=!check.checked;
      edit.setAttribute("aria-haspopup","dialog");
      edit.ariaLabel=t("指定目标页");
      edit.onclick=e=>{e.stopPropagation();editPage(i,edit,target.page);};
      edit.textContent = target.page ?? "—";
      page.append(edit);
      edit.title=t("指定目标页");
      if(overrides.has(i))edit.classList.add("bx-custom");
      if (original) {
        const sourceLabel=input.labels?.[original-1];
        const destLabel=S.labels?.[target.page-1];
        const asLabel=(v,l)=>l && l!==String(v) ? v+" ("+l+")" : String(v);
        edit.title+=" · "+asLabel(original,sourceLabel)+" → "+asLabel(target.page??"—",destLabel);
        if(mode.value==="labels")edit.textContent=asLabel(target.page??"—",destLabel||(!target.page && sourceLabel));
      }
      const view = tr.insertCell();
      view.textContent = problem ? t(problem) : target.named || target.mode || t("无动作");
      view.title = target.page ? [target.named,target.mode,...target.args.map(a=>a??"–")].filter(v=>v!==undefined).join("  ") : view.textContent;
      const link=links.get(i);
      if(link&&!overrides.has(i)){
        const d=link.remote?.destination;
        const display=link.uri||link.remote.file+" → "+(d.page??d.legacy??String.fromCharCode(...d.bytes));
        view.textContent=target.external?display:t("未复制动作")+" · "+display;
        view.title=view.textContent;
        view.dir="ltr";
      }
      if (problem) view.className = target.page ? "bx-direct" : "bx-issue";
    }
    box.scrollTop = keep ? scroll : 0;
    if(focus)document.getElementById(focus)?.focus({preventScroll:true});
    $(".bx-pages").hidden = n<=size;
    $(".bx-pages span").textContent = (n ? start+1 : 0)+"–"+end+" / "+n;
    $("#xchg-prev").disabled = start===0;
    $("#xchg-next").disabled = end===n;
  }
  function update(keep=false) {
    const replace = position.value==="replace";
    const byLabel = mode.value==="labels";
    submit.textContent = t(replace ? "替换全部书签" : "导入");
    shift.disabled=mode.value!=="shift";
    if (mode.value==="current") {
      const first=input.nodes.find((n,i)=>selection.enabled[i] && n.target.page);
      shift.value=first ? S.page-first.target.page : 0;
    } else if (byLabel) shift.value=0;
    const offset = shift.valueAsNumber;
    if (!Number.isSafeInteger(offset)) {
      submit.disabled = true;
      report.textContent = t("页码偏移必须为整数");
      return;
    }
    plan = transferPlan(input.nodes,S.info.pageCount,offset,reserved,{
      mapping:byLabel ? mapping : null, enabled:selection.enabled, overrides
    });
    if(include?.checked)plan.nodes=withExchangeLinks(plan.nodes,input.links,overrides);
    $(".bx-preview").classList.toggle("bx-labels",byLabel);
    chosen=selection.count===input.nodes.length ? plan.nodes :
      selectedBranches(plan.nodes,selection.enabled);
    previewLevels=chosen===plan.nodes ? levels : depths(chosen);
    indent=position.value==="child" ? pickedLevel+1 :
      ["before","after"].includes(position.value) ? pickedLevel : 0;
    issues = [];
    let omitted=0, corrected=0, linked=0;
    for (let i=0;i<plan.nodes.length;i++) {
      if (reason(i)) issues.push(i);
      if (selection.enabled[i]) {
        if(overrides.has(i))corrected++;
        else if(plan.nodes[i].target.external)linked++;
        else if(skipped.has(i))omitted++;
      }
    }
    only.disabled = !issues.length;
    if (!issues.length) only.checked = false;
    const tooMany = selection.count + (replace ? 0 : S.nodes.length) > 200000;
    submit.disabled = !selection.count || tooMany;
    report.textContent = [selection.count===plan.nodes.length ? total(plan.nodes.length) :
      t("已选 {0} / {1} 项",[selection.count,plan.nodes.length]),
      input.bad && t("无法识别的行数为 {0}",[input.bad]),
      corrected && t("手动指定页码 {0} 项",[corrected]),
      linked && t("保留外部链接 {0} 项",[linked]),
      input.labels===false && t("来源页码标签无效，可按页码偏移导入"),
      (plan.outside || omitted) && t("仅保留标题 {0} 项",[omitted+plan.outside]),
      plan.direct && t("重名目标转为直接跳转 {0} 项",[plan.direct]),
      replace && t("将替换全部现有书签，可撤销"),
      tooMany && t("书签数量无效（最多 200,000 条）")].filter(Boolean).join(" · ");
    if(!keep)start=0;
    draw(keep);
  }
  function apply() {
    session.assert(token);
    update();
    if (submit.disabled) return;
    commit(insertGenerated(S.nodes,chosen,position.value,picked));
    closeModal();
    toast(chosen.length===1 ? t("已导入 1 个书签") : t("已导入 {0} 个书签",[chosen.length]));
  }
  $("#xchg-prev").onclick = ()=>{ start -= size; draw(); };
  $("#xchg-next").onclick = ()=>{ start += size; draw(); };
  only.onchange = ()=>{ start = 0; draw(); };
  all.onchange = ()=>{
    if(only.checked)selection.setRows(issues,all.checked);
    else selection.setAll(all.checked);
    update(true);
  };
  mode.onchange = ()=>{shift.value=manual;update();};
  shift.oninput = ()=>{manual=shift.value;update();};
  position.onchange = ()=>update();
  update();
}
