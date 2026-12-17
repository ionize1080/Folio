import { depths, portableBookmarks } from "./model.mjs";
import { insertGenerated } from "./generation.mjs";
import { transferPlan, exchangeBudget } from "./bookmark-transfer.mjs";
import { t, getLanguage } from "./i18n.mjs";

const formats = [
  ["xcbkm", "PDF-XChange", "交换层级、样式和落点。命名目标导出为直接跳转。", "exchange"],
  ["csv", "CSV", "在电子表格中批量编辑层级、标题、页码、颜色和坐标。", "table"],
  ["json", "Folio JSON", "保留层级、样式、命名目标和视图参数。", "export"],
  ["txt", "TXT", "用缩进表示层级，以制表符分隔标题和页码。", "contents"],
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
    try { worker.postMessage(input); }
    catch(e) { done(null,e.message); }
  });
}

export function exchangeDialog(ctx) {
  const {S, session, modal, closeModal, guarded, choose, writeFile, saveProject, toast, cleanup} = ctx;
  const token = session.capture();
  const cancel = new AbortController();
  const range = label("all","全部书签") + (S.selected.size ?
    label("selected","所选书签")+label("branch","所选书签及子项") : "");
  const rows = formats.map(([kind,title,help,icon])=>
    '<div class="bx-format"><i data-icon="'+icon+'"></i><div><b>'+title+'</b>'+
    (kind==="xcbkm"?'<code>.xcbkm</code>':'')+'<small>'+help+'</small></div>'+
    (kind==="html"?'':'<button id="import-'+kind+'" aria-label="'+t("导入 {0}",[title])+'">导入…</button>')+
    '<button id="export-'+kind+'" aria-label="'+t("导出 {0}",[title])+'">导出…</button></div>').join("");
  modal("导入 / 导出与工作工程",
    '<div class="bx-panel"><div class="bx-head"><label>导出范围<select id="xchg-range">'+range+
    '</select></label><span id="xchg-count"></span></div><div class="bx-formats">'+rows+'</div>'+
    '<p class="hint" id="xchg-note" role="status"></p>'+
    '<div class="bx-project"><div><b>工作工程</b><small>保留原 PDF、修改记录和 OCR 校对，便于继续编辑。</small></div>'+
    '<button id="export-project">保存工作工程 .folio</button></div></div>',
    [{text:"完成",run:closeModal}]);
  cleanup(()=>cancel.abort());
  const scope = $("#xchg-range"), note = $("#xchg-note"), box = $(".bx-panel");
  let bundle, busy = false;
  function summary() {
    bundle = portableBookmarks(S.nodes,scope.value,S.selected);
    $("#xchg-count").textContent = total(bundle.nodes.length);
    note.textContent = bundle.skipped ?
      t("仅保留标题的书签有 {0} 项，包含外部、连续或无法解析的动作。",[bundle.skipped]) :
      t("导入前可以核对层级、调整页码和选择插入位置。");
    for (const [kind] of formats) $("#export-"+kind).disabled = !bundle.nodes.length;
  }
  scope.onchange = summary;
  summary();
  $("#export-project").onclick = saveProject;
  function handle(fn) {
    return () => guarded(async()=>{
      if (busy || cancel.signal.aborted) return;
      session.assert(token);
      busy = true;
      const controls = [...box.querySelectorAll("select:enabled,button:enabled")];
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
    $("#export-"+kind).onclick = handle(async()=>{
      const source = String(S.name||"document.pdf").split(/[\\/]/).pop();
      const result = await exchangeTask({kind,nodes:bundle.nodes,source,labels:{
        lang:getLanguage(), page:t("页码"),
        help:t("将 HTML 与同名 PDF 放在同一文件夹。链接跳转到本地页码；外部和未解析动作仅显示标题。"),
      }},cancel.signal);
      if (!result || cancel.signal.aborted) return;
      session.assert(token);
      if (await writeFile("bookmarks."+kind,result.bytes,kind))
        toast(bundle.nodes.length===1 ? t("已导出 1 个书签") : t("已导出 {0} 个书签",[bundle.nodes.length]));
    });
    if (kind==="html") continue;
    $("#import-"+kind).onclick = handle(async()=>{
      const file = await choose(kind);
      if (!file || cancel.signal.aborted) return;
      if (file.bytes.byteLength > exchangeBudget) throw Error("书签文件过大，请分支导出");
      const result = await exchangeTask({kind,bytes:file.bytes},cancel.signal);
      if (!result || cancel.signal.aborted) return;
      if (!result.nodes?.length) throw Error("文件中没有可导入的书签");
      const named = result.nodes.filter(n=>n.target.named);
      let reserved = [];
      if (named.length) {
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
  modal("书签导入预览",
    '<div class="bx-panel"><div class="bx-file" translate="no"></div>'+
    '<div class="bx-controls"><label>插入位置<select id="xchg-position">'+where+'</select></label>'+
    '<label>页码偏移<input type="number" id="xchg-shift" value="0" step="1"></label></div>'+
    '<div id="xchg-report" role="status"></div><label class="bx-filter"><input type="checkbox" id="xchg-only">只看需要核对的书签</label>'+
    '<div class="bx-preview" tabindex="0"><table><thead><tr><th>层级</th><th>标题</th><th>页码</th><th>跳转模式</th></tr></thead>'+
    '<tbody id="xchg-list" translate="no"></tbody></table></div>'+
    '<div class="bx-pages"><span></span><button id="xchg-prev">上一组</button><button id="xchg-next">下一组</button></div></div>',
    [{text:"返回",run:()=>exchangeDialog(ctx)},{text:"取消",run:closeModal},
      {text:"导入",primary:true,id:"xchg-apply",run:apply}]);
  $(".bx-file").textContent = name;
  const shift = $("#xchg-shift"), position = $("#xchg-position"), only = $("#xchg-only");
  const list = $("#xchg-list"), submit = $("#xchg-apply"), report = $("#xchg-report");
  $(".bx-preview").style.setProperty("--bx-height",(34 + Math.min(input.nodes.length,11)*32)+"px");
  const levels = depths(input.nodes), skipped = new Set(input.skippedAt || []), size = 80;
  let plan, start = 0, issues = [];
  function reason(i) {
    const t1 = input.nodes[i].target, t2 = plan.nodes[i].target;
    if (skipped.has(i)) return "未复制动作";
    if (t1.page && !t2.page) return "页码超出范围";
    if (t1.named && !t2.named) return "已改为直接跳转";
    return "";
  }
  function draw() {
    list.replaceChildren();
    const n = only.checked ? issues.length : plan.nodes.length;
    const end = Math.min(start+size,n);
    for (let j=start;j<end;j++) {
      const i = only.checked ? issues[j] : j;
      const node = plan.nodes[i], level = levels.get(node.id), problem = reason(i);
      const tr = list.insertRow();
      tr.insertCell().textContent = level+1;
      const title = tr.insertCell();
      title.textContent = node.title || t("无标题");
      title.title = node.title;
      title.style.paddingInlineStart = (8 + 12*Math.min(8,level))+"px";
      title.style.fontWeight = node.bold ? "700":"400";
      title.style.fontStyle = node.italic ? "italic":"normal";
      title.style.setProperty("--bx-color",node.color);
      const target = node.target;
      tr.insertCell().textContent = target.page ?? "—";
      const view = tr.insertCell();
      view.textContent = problem ? t(problem) : target.named || target.mode || t("无动作");
      view.title = target.page ? [target.named,target.mode,...target.args.map(a=>a??"–")].filter(v=>v!==undefined).join("  ") : view.textContent;
      if (problem) view.className = target.page ? "bx-direct" : "bx-issue";
    }
    list.parentElement.parentElement.scrollTop = 0;
    $(".bx-pages").hidden = n<=size;
    $(".bx-pages span").textContent = (n ? start+1 : 0)+"–"+end+" / "+n;
    $("#xchg-prev").disabled = start===0;
    $("#xchg-next").disabled = end===n;
  }
  function update() {
    const offset = shift.valueAsNumber;
    const replace = position.value==="replace";
    submit.textContent = t(replace ? "替换全部书签" : "导入");
    if (!Number.isSafeInteger(offset)) {
      submit.disabled = true;
      report.textContent = t("页码偏移必须为整数");
      return;
    }
    plan = transferPlan(input.nodes,S.info.pageCount,offset,reserved);
    issues = [];
    for (let i=0;i<plan.nodes.length;i++) if (reason(i)) issues.push(i);
    only.disabled = !issues.length;
    if (!issues.length) only.checked = false;
    const tooMany = plan.nodes.length + (replace ? 0 : S.nodes.length) > 200000;
    submit.disabled = tooMany;
    report.textContent = [total(plan.nodes.length),
      input.bad && t("无法识别的行数为 {0}",[input.bad]),
      (plan.outside || input.skipped) && t("仅保留标题 {0} 项",[(input.skipped||0)+plan.outside]),
      plan.direct && t("重名目标转为直接跳转 {0} 项",[plan.direct]),
      replace && t("将替换全部现有书签，可撤销"),
      tooMany && t("书签数量无效（最多 200,000 条）")].filter(Boolean).join(" · ");
    start = 0;
    draw();
  }
  function apply() {
    session.assert(token);
    update();
    if (submit.disabled) return;
    commit(insertGenerated(S.nodes,plan.nodes,position.value,picked));
    closeModal();
    toast(plan.nodes.length===1 ? t("已导入 1 个书签") : t("已导入 {0} 个书签",[plan.nodes.length]));
  }
  $("#xchg-prev").onclick = ()=>{ start -= size; draw(); };
  $("#xchg-next").onclick = ()=>{ start += size; draw(); };
  only.onchange = ()=>{ start = 0; draw(); };
  shift.oninput = position.onchange = update;
  update();
}
