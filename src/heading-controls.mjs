import { usesHeadingStyle } from "./heading-rules.mjs";

const checked = v => v ? " checked" : "";
const selected = (v, value) => v === value ? " selected" : "";
const options = (current, values) => Object.entries(values).map(([key, title]) =>
  `<option value="${key}"${selected(current, key)}>${title}</option>`).join("");
const yesNo = { any: "不限", yes: "是", no: "否" };
const color = value => /^#[0-9a-f]{6}$/i.test(value || "") ? value : "#000000";
const chosen = card => card.querySelector(".rg-style-summary");

export function sourceFields(r, esc) {
  return `<div class="rg-inline"><label class="check"><input type="checkbox" data-field="ignoreCase"${checked(r.ignoreCase)}>忽略大小写</label>
    <button type="button" class="rg-sample-pick" data-get-styles>从当前页取样</button></div>
  <details class="rg-extra rg-match-style">
    <summary>字体与颜色<span class="rg-style-summary" translate="no"></span></summary>
    <div class="rg-extra-fields">
      <div class="rg-sample-picker" hidden><div class="rg-inline">
        <label class="check"><input type="checkbox" data-retain>保留当前正则表达式</label>
        <button type="button" data-hide-styles>收起样例</button>
      </div><div class="rg-samples" role="group" aria-label="当前页样式"></div></div>
      <label>字体名称<input data-field="matchFont" value="${esc(r.matchFont || "")}" placeholder="不限，可用分号分隔多个字体" spellcheck="false"></label>
      <div class="form-grid">
        <label>字号（pt）<input type="number" data-field="matchSize" min="0" step="any" value="${Number(r.matchSize) || ""}" placeholder="不限"></label>
        <label>字号容差（±pt）<input type="number" data-field="sizeTolerance" min="0" step="any" value="${Number(r.sizeTolerance ?? 0.25)}"></label>
      </div>
      <div class="form-grid">
        <label>粗体<select data-field="matchBold">${options(r.matchBold, yesNo)}</select></label>
        <label>斜体<select data-field="matchItalic">${options(r.matchItalic, yesNo)}</select></label>
      </div>
      <div class="form-grid">
        <div class="rg-match-ink"><label class="check"><input type="checkbox" data-field="matchInk"${checked(r.matchInk)}>文字颜色</label>
          <input type="color" data-field="matchColor" value="${color(r.matchColor)}" aria-label="匹配的文字颜色"></div>
        <label>匹配范围<select data-field="styleScope">${options(r.styleScope,{ first:"开头片段", any:"任一片段", all:"全部片段" })}</select></label>
      </div>
      <div class="rg-inline"><span class="hint">样式取自 PDF 文字层</span><button type="button" data-clear-styles>清除样式条件</button></div>
    </div>
  </details>`;
}

export function positionFields(r,esc,seed,index) {
  const input=(key,label)=>`<label>${label}<input type="number" step="any" data-field="${key}"
    value="${r[key]!=null&&r[key]!==""&&Number.isFinite(+r[key])?+r[key]:""}" placeholder="不限"></label>`;
  return `${index>0?`<label class="check rg-same-level"><input type="checkbox" data-field="sameLevel"${checked(r.sameLevel)}>与上一条规则同级</label>`:""}
    ${seed?`<div class="rg-picked">
      <div class="rg-inline"><strong>选区样例</strong><span translate="no">${esc(seed.font)} · ${seed.size} pt</span></div>
      <div class="rg-picked-text" translate="no" title="${esc(seed.text)}">${esc(seed.text)}</div>
      <div class="rg-inline"><button type="button" data-picked-style>应用样例样式</button>
        <button type="button" data-picked-inset>按样例位置筛选</button></div>
    </div>`:""}
    <details class="rg-extra rg-match-position">
      <summary>缩进与页边距<span class="rg-style-summary" translate="no"></span></summary>
      <div class="rg-extra-fields">
        <div class="form-grid">
          <label>从哪一边量起<select data-field="insetEdge">${options(r.insetEdge,{left:"页面左边",right:"页面右边",top:"页面上边",bottom:"页面下边"})}</select></label>
          <label>距离单位<select data-field="insetUnit">${options(r.insetUnit,{pt:"pt",mm:"mm","%":"%"})}</select></label>
        </div>
        <div class="form-grid">${input("insetMin","最小距离")}${input("insetMax","最大距离")}</div>
        <p class="hint">按显示方向测量标题首行。百分比按页宽或页高计算，留空表示不限。</p>
        <div class="rg-inline">
          ${seed?'<button type="button" data-picked-inset>样例位置 ±2 pt</button>':""}
          <button type="button" data-clear-inset>清除位置条件</button>
        </div>
      </div>
    </details>`;
}

export function formatFields(r, esc) {
  return `<details class="rg-extra rg-title-options">
    <summary>整理标题与替换文字</summary>
    <div class="rg-extra-fields">
      <label class="check"><input type="checkbox" data-field="stripNumber"${checked(r.stripNumber)}>去掉开头的章节编号</label>
      <label class="check"><input type="checkbox" data-field="joinHyphens"${checked(r.joinHyphens)}>连接跨行断词并去掉连字符</label>
      <label class="check"><input type="checkbox" data-field="keepSpaces"${checked(r.keepSpaces)}>保留连续空格</label>
      <div class="form-grid">
        <label>查找文字<input data-field="titleFind" value="${esc(r.titleFind || "")}" spellcheck="false"></label>
        <label>替换为<input data-field="titleReplace" value="${esc(r.titleReplace || "")}" spellcheck="false"></label>
      </div>
      <label class="check"><input type="checkbox" data-field="titleRegex"${checked(r.titleRegex)}>用正则表达式替换</label>
      <div class="form-grid">
        <label>大小写<select data-field="titleCase">${options(r.titleCase, { keep:"保持原样", upper:"全部大写", lower:"全部小写", title:"每词首字母大写", sentence:"首字母大写" })}</select></label>
        <label>保留的拼写<input data-field="caseExceptions" placeholder="PDF, iOS, and" value="${esc(r.caseExceptions || "")}" spellcheck="false"></label>
      </div>
      <div class="form-grid">
        <label>前缀<input data-field="prefix" value="${esc(r.prefix || "")}"></label>
        <label>后缀<input data-field="suffix" value="${esc(r.suffix || "")}"></label>
      </div>
      <p class="hint">{n} 同级序号 · {page} 物理页码 · {label} 页码标签</p>
      <label>标题字数上限<input type="number" data-field="titleLimit" min="0" max="32768" value="${Number(r.titleLimit) || ""}" placeholder="不限"></label>
    </div>
  </details>`;
}

export function viewFields(r) {
  return `<div class="form-grid rg-view-fields">
    <label>打开时的缩放<select data-field="zoomMode">${options(r.zoomMode, { inherit:"保持当前缩放", FitH:"适合宽度", Fit:"适合整页", fixed:"指定比例" })}</select></label>
    <label class="rg-zoom" ${r.zoomMode === "fixed" ? "" : "hidden"}>缩放比例（%）<input type="number" data-field="zoomPercent" min="8.33" max="6400" step="any" value="${Number(r.zoomPercent) || 100}"></label>
    <label class="check"><input data-field="open" type="checkbox"${checked(r.open !== false)}>展开子书签</label>
  </div>`;
}

export function syncStyleFields(card, rule) {
  const detail = card.querySelector(".rg-match-style");
  detail.dataset.filtered = String(usesHeadingStyle(rule));
  chosen(card).textContent = [rule.matchFont, Number(rule.matchSize) ? Number(rule.matchSize) + " pt" : "",
    rule.matchInk ? color(rule.matchColor).toUpperCase() : ""].filter(Boolean).join(" · ");
  const position=card.querySelector(".rg-match-position");
  if(position){
    const {insetMin:a,insetMax:b,insetUnit:unit="pt"}=rule;
    const active=[a,b].some(v=>v!=null&&v!=="");
    position.dataset.filtered=String(active);
    const edge=position.querySelector('[data-field="insetEdge"]');
    chosen(position).textContent=active?[edge.selectedOptions[0].textContent,
      [a,b].map(v=>v==null||v===""?"…":v).join(" – ")+" "+unit].join(" · "):"";
  }
  card.querySelector(".rg-zoom").hidden = rule.zoomMode !== "fixed";
  const freeTitle = rule.titleMode === "line" || rule.titleMode === "match";
  card.querySelector('[data-field="template"]').disabled = freeTitle;
  for (const el of card.querySelectorAll(".rg-token-chips, [data-field=requireGroups]")) {
    (el.closest("label") || el).hidden = freeTitle;
  }
}

const samplePool = new WeakMap();
function samples(runs, scale) {
  const byStyle = new Map();
  for (const run of runs) {
    const size = Math.round(run.height * scale * 100) / 100;
    const key = JSON.stringify([run.font, size, run.bold, run.italic, run.color]);
    const text = run.str.trim();
    if (!text || !size) continue;
    const prev = byStyle.get(key);
    if (!prev || (prev.text.length < 60 && text.length > prev.text.length)) {
      byStyle.set(key, { font: run.font, bold: run.bold, italic: run.italic, color: run.color, size, text });
    }
  }
  return [...byStyle.values()].sort((a, b) => b.size - a.size);
}

export async function pickHeadingStyle(card, getSample, esc) {
  const box = card.querySelector(".rg-sample-picker");
  const list = box.querySelector(".rg-samples");
  card.querySelector(".rg-match-style").open = true;
  box.hidden = false;
  list.textContent = "正在读取当前页样式…";
  try {
    const {runs, scale} = await getSample();
    const items = samples(runs, scale);
    samplePool.set(card, items);
    if (!items.length) { list.textContent = "当前页没有可取样的 PDF 文字"; return; }
    list.innerHTML = items.map((s, i) => `<button type="button" data-sample="${i}" title="${esc(s.text.slice(0, 240))}" translate="no">
      <i style="background:${color(s.color)}"></i>
      <span><strong>${esc(s.text.slice(0, 120))}</strong><small>${esc(s.font)} · ${color(s.color).toUpperCase()}</small></span>
      <b>${s.size} pt</b></button>`).join("");
    list.querySelector("button")?.focus({preventScroll:true});
  } catch (error) {
    list.textContent = error.message;
  } finally {
    if (box.isConnected && !box.hidden) box.scrollIntoView({block:"nearest"});
  }
}

// One undo step for a complete style sample, including the pattern and title.
export function stylePatch(card, sampleButton) {
  const s = sampleButton && samplePool.get(card)?.[Number(sampleButton.dataset.sample)];
  if (!s) return { matchFont:"", matchSize:0, matchInk:false, matchBold:"any", matchItalic:"any", styleScope:"first" };
  return sampledStyle(s, card.querySelector("[data-retain]").checked);
}
export function sampledStyle(s, retain=false) {
  return {
    ...(retain ? {} : { pattern:"^.+$", titleMode:"line", targetGroup:0 }),
    matchFont:s.font, matchSize:s.size, matchColor:s.color, matchInk:!!s.color,
    matchBold:s.bold ? "yes" : "no", matchItalic:s.italic ? "yes" : "no",
    styleScope:"any",
  };
}
