import { readReview, writeReview } from "./ocr-review-store.mjs";
import { createOCRStream } from "./ocr-stream.mjs";
import { selectRegion } from "./region-select.mjs";
import { ocrPage } from "./ocr-data.mjs";
import { installPagePicker } from "./page-picker.mjs";
import { pageRange } from "./generation.mjs";
import { showContextMenu } from "./context-menu.mjs";
export async function ocrDialogV4(ctx) {
  const {
      S,
      surface,
      modal,
      closeModal,
      esc,
      commit,
      refreshNative,
      guarded,
      toast,
      setCleanup,
    } = ctx,
    $ = (s) => document.querySelector(s);
  if (!S.pdf) return;
  let closed = false,
    running = false,
    applying = false,
    cancelApply = false,
    nativeStarted = false,
    job = null,
    info = null,
    reviewPage = S.page,
    pageBlocks = [],
    selected = -1,
    epoch = 0,
    pollTimer,
    dirtyPage = false,
    draftDirty = false,
    keepRunning = false,
    loadedRevision = -1,
    saveChain = Promise.resolve(),
    stream = null,
    composing = false;
  const reviewKey = "folio-ocr-review-" + (S.fingerprint || S.name);
  const checked = new Set(
    JSON.parse(localStorage.getItem(reviewKey + "-checked") || "[]"),
  );
  const markKey = (p, b) => JSON.stringify([p, b.quad, b.text]);
  const localCorrections = await readReview(reviewKey),
    states = new Map();
  const preferences = () => ({
    languages: [
      ...document.querySelectorAll('[name="ocr-language"]:checked'),
    ].map((e) => e.value),
    allowOther: $("#ocr-other-language").checked,
    outputScript: $("#ocr-output-script").value,
  });
  const donePages = () =>
    [...states.values()]
      .filter((s) => ["done", "skipped"].includes(s.state))
      .map((s) => s.page);
  function mergeInfo(next) {
    if (!next || (job && next.id !== job)) return false;
    if (next.states) {
      states.clear();
      for (const s of next.states) states.set(s.page, s);
    }
    const oldSize = states.size;
    for (const s of next.changes || []) states.set(s.page, s);
    info = { ...next, done: donePages() };
    if (next.states || states.size !== oldSize) stream?.setPages([...states.keys()]);
    if (next.states) stream?.refresh();
    else if (next.changes?.length) stream?.refresh(next.changes);
    return true;
  }
  const api = async (data) => {
    if (!window.desktop?.ocrJob) throw Error("请使用完整 0.5 桌面运行包");
    return window.desktop.ocrJob(data);
  };
  modal(
    "离线 OCR · 双层 PDF",
    `<div class="ocr-shell">
<div class="ocr-toolbar ocr-review-nav">
<div class="ocr-nav" role="group" aria-label="校对 PDF 页">
<button id="ocr-prev" title="上一页" aria-label="上一页"><i data-icon="chevron-left"></i></button>
<input id="ocr-review-page" type="number" min="1" max="${S.info.pageCount}" value="${S.page}" aria-label="校对 PDF 页"><span class="ocr-total">/ ${S.info.pageCount}</span>
<button id="ocr-next" title="下一页" aria-label="下一页"><i data-icon="chevron-right"></i></button>
</div>
<div class="ocr-views" role="group" aria-label="显示">
<label class="ocr-chip"><input id="ocr-box-preview" type="checkbox" checked><span><i data-icon="scan"></i>识别框</span></label>
<label class="ocr-chip"><input id="ocr-text-preview" type="checkbox"><span><i data-icon="text-lines"></i>识别文字</span></label>
<label class="ocr-chip"><input id="ocr-image-preview" type="checkbox" checked><span><i data-icon="image-box"></i>原图</span></label>
</div>
<select id="ocr-scroll-mode" aria-label="校对浏览方式"><option value="continuous">连续滚动</option><option value="single">单页</option></select>
<select id="ocr-zoom" aria-label="预览缩放" title="预览缩放（Ctrl + 滚轮）"><option value="fit">适合宽度</option><option value="0.25">25%</option><option value="0.5">50%</option><option value="0.67">67%</option><option value="0.75">75%</option><option value="0.9">90%</option><option value="1">100%</option><option value="1.1">110%</option><option value="1.25">125%</option><option value="1.5">150%</option><option value="1.75">175%</option><option value="2">200%</option><option value="2.5">250%</option><option value="3">300%</option><option value="4">400%</option></select>
<span class="spacer ocr-edit-status"><span id="ocr-review-lock"></span></span>
<label class="ocr-pages">页状态<select id="ocr-page-filter"><option value="all">全部</option><option value="done">已识别</option><option value="low">需校对</option><option value="failed">失败</option><option value="skipped">跳过</option></select></label>
<select id="ocr-page-list" aria-label="识别页状态"></select>
</div>
<div class="native-workspace">
<div class="native-preview"><canvas id="ocr-canvas"></canvas><div id="ocr-boxes"></div></div>
<aside class="native-properties ocr-side">
<section class="ocr-job" id="ocr-job-card">
<div class="ocr-job-head"><div class="ocr-job-title-wrap"><strong id="ocr-job-title">准备就绪</strong><span id="ocr-job-meta" class="ocr-job-meta"></span></div><span id="ocr-job-pct" class="ocr-pct"></span><button type="button" id="ocr-job-toggle" class="ocr-job-toggle" hidden aria-expanded="false" title="展开或收起任务详情">详情</button></div>
<div id="ocr-bar" class="ocr-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div>
<div id="ocr-stats" class="ocr-stats"></div>
<p id="ocr-status" class="callout">完全离线 · 原扫描图保留 · 识别结果逐页保存；关闭后可按相同设置续做。</p>
<p id="ocr-render-warning" class="callout" role="status" hidden></p>
<div class="ocr-actions"><button id="ocr-start" class="primary"><i data-icon="play"></i>开始识别</button><button id="ocr-stop" disabled><i data-icon="stop"></i>停止并保留结果</button><button id="ocr-cancel-apply" hidden>取消应用</button></div>
<details id="ocr-errors" class="callout" hidden><summary>失败详情</summary><pre id="ocr-error-detail" style="white-space:pre-wrap;max-height:180px;overflow:auto;user-select:text"></pre></details>
</section>
<div class="ocr-tabs" role="tablist" aria-label="OCR">
<button id="ocr-tab-settings" role="tab" aria-selected="false" aria-controls="ocr-pane-settings"><i data-icon="sliders"></i>识别设置</button>
<button id="ocr-tab-review" role="tab" aria-selected="true" aria-controls="ocr-pane-review"><i data-icon="check"></i>校对<span id="ocr-tab-count" class="ocr-count" hidden></span></button>
</div>
<section id="ocr-pane-settings" class="ocr-pane ocr-settings" role="tabpanel" hidden>
<label>处理页面<input id="ocr-range" value="${S.page}"></label><div class="form-grid three"><label>模型<select id="ocr-profile"><option value="v6">PP-OCRv6 small</option><option value="v5">PP-OCRv5 mobile</option></select></label><label>分辨率<select id="ocr-dpi"><option>180</option><option>240</option><option>300</option></select></label><label>资源模式<select id="ocr-mode"><option value="auto">自动 · 兼顾内存与响应</option><option value="low">低占用</option><option value="high">高性能</option><option value="custom">自定义</option></select></label></div><div class="form-grid three" id="ocr-custom" hidden><label>并行页数<input id="ocr-workers" type="number" min="1" max="16" value="2"></label><label>每进程线程<input id="ocr-threads" type="number" min="1" value="2"></label><label>文字行批量<input id="ocr-batch" type="number" min="1" max="32" value="6"></label></div><div class="menu-grid"><label class="check"><input id="ocr-skip" type="checkbox" checked>跳过已有文字的整页</label><select id="ocr-skip-mode" aria-label="跳过策略"><option value="coverage">智能：正文文字充足才跳过</option><option value="any">任意已有文字（旧版策略）</option></select><label class="check"><input id="ocr-resume" type="checkbox" checked>续做相同文档与设置的已完成页</label></div><details><summary>语言与输出文字</summary><div class="menu-grid"><label class="check"><input type="checkbox" name="ocr-language" value="zh-Hans" checked>简体中文</label><label class="check"><input type="checkbox" name="ocr-language" value="zh-Hant">繁体中文</label><label class="check"><input type="checkbox" name="ocr-language" value="en" checked>英文</label></div><label class="check"><input id="ocr-other-language" type="checkbox" checked>保留引擎识别出的其他文字</label><label>输出字形<select id="ocr-output-script"><option value="preserve">保留原始识别</option><option value="simplified">统一为简体</option><option value="traditional">统一为繁体</option></select></label><p>语言勾选用于校对提示；不扩展模型的语言能力。字形转换在识别后进行，原始文字保留，置信度仍是引擎原始分数。</p></details><details><summary>局部识别区域</summary><p>相对左上角百分比：左、上、宽、高。局部识别不会因页面其他区域有文字而跳过。</p><input id="ocr-region" placeholder="例如 0,10,100,80"><button id="ocr-region-pick">在左侧拖框选择区域</button><button id="ocr-region-clear">清除区域</button></details></section>
<section id="ocr-pane-review" class="ocr-pane" role="tabpanel">
<div class="ocr-review-head"><p id="ocr-confidence"></p><div class="ocr-filter" role="group" aria-label="筛选识别结果"><button type="button" data-ocr-filter="all" aria-pressed="true">全部<span data-count-all></span></button><button type="button" data-ocr-filter="low" aria-pressed="false">待复核<span data-count-low></span></button></div></div>
<div class="ocr-search-row"><input id="ocr-search" type="search" placeholder="筛选本页识别文字…" aria-label="筛选本页识别文字" autocomplete="off"><button type="button" id="ocr-replace-toggle" title="本页批量查找替换">替换</button></div>
<div id="ocr-replace-bar" class="ocr-replace-bar" hidden><input id="ocr-find-text" placeholder="查找" aria-label="查找本页误识文字"><input id="ocr-replace-text" placeholder="替换为" aria-label="替换为"><button type="button" id="ocr-replace-run">本页替换</button></div>
<select id="ocr-results" class="ocr-results-source" size="7" aria-hidden="true" tabindex="-1" aria-label="本页识别结果"></select>
<div id="ocr-results-list" class="ocr-results-list" role="listbox" tabindex="0" aria-label="本页识别结果"></div>
<p id="ocr-empty" class="ocr-empty" hidden></p>
<div class="ocr-review-editor">
<div class="ocr-review-actions"><button id="ocr-low" title="Alt+↓">下一处待复核</button><button id="ocr-reviewed" class="primary" title="Ctrl+Enter">确认并下一处</button><button id="ocr-defer">暂缓</button></div>
<label>校对文字<textarea id="ocr-correction" rows="2" placeholder="在页面或列表中选择一条文字"></textarea></label>
<div class="ocr-editor-row"><label class="check"><input id="ocr-exclude" type="checkbox">不写入此条</label><button id="ocr-correct">保存此条校对</button></div>
<details id="ocr-diagnostics"><summary>方向与识别诊断</summary><pre id="ocr-evidence"></pre><div id="ocr-candidates"></div></details>
<details><summary>调整四角 PDF 坐标</summary><textarea id="ocr-quad" rows="2"></textarea></details>
<div id="ocr-font-issues" class="callout" hidden></div>
</div>
</section>
</aside>
</div></div>`,
    [
      {
        text: "收起并继续",
        run: async () => {
          if (applying) return;
          await savePage();
          keepRunning = true;
          closeModal();
        },
      },
      {
        text: "关闭",
        run: async () => {
          if (applying) return;
          await savePage();
          closeModal();
        },
      },
      {
        text: "跳过全部待校对并应用",
        id: "ocr-skip-review",
        run: () => applyResults(false, true),
      },
      {
        text: "应用 OCR 文字层",
        id: "ocr-apply",
        primary: true,
        run: () => applyResults(false),
      },
    ],
  );
  $("#modal").classList.add("native-dialog", "ocr-dialog");
  try {
    const pref = JSON.parse(
      localStorage.getItem("folio-ocr-language") || "null",
    );
    if (pref) {
      for (const el of document.querySelectorAll('[name="ocr-language"]'))
        el.checked = pref.languages.includes(el.value);
      $("#ocr-other-language").checked = pref.allowOther;
      $("#ocr-output-script").value = pref.outputScript;
    }
  } catch {}
  const closeButton = $("#modal-close"),
    previousClose = closeButton.onclick;
  const saveAndClose = () =>
    guarded(async () => {
      if (!applying) {
        await savePage();
        closeModal();
      }
    });
  closeButton.onclick = saveAndClose;
  const cancelDialog = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    saveAndClose();
  };
  $("#modal").addEventListener("cancel", cancelDialog, true);
  $("#ocr-cancel-apply").onclick = () => {
    cancelApply = true;
    if (nativeStarted) window.desktop?.cancelNative?.();
  };
  function setTab(name) {
    for (const t of ["settings", "review"]) {
      const on = t === name;
      $("#ocr-tab-" + t).setAttribute("aria-selected", String(on));
      $("#ocr-tab-" + t).tabIndex = on ? 0 : -1;
      $("#ocr-pane-" + t).hidden = !on;
    }
  }
  for (const t of ["settings", "review"]) {
    $("#ocr-tab-" + t).onclick = () => setTab(t);
    $("#ocr-tab-" + t).onkeydown = (e) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const next = e.key === "ArrowLeft" || e.key === "Home" ? "settings" : "review";
      setTab(next);
      $("#ocr-tab-" + next).focus();
    };
  }
  const isLow = (p, b) =>
    !b.excluded &&
    (b.confidence < 0.85 || (b.needsReview && !b.reviewAccepted && !b.corrected)) &&
    !checked.has(markKey(p, b));
  let jobExpanded = false;
  $("#ocr-job-toggle").onclick = () => {
    jobExpanded = !jobExpanded;
    renderJob();
  };
  function renderJob() {
    const lowPages = [...states.values()].reduce((n, s) => n + (s.low || 0), 0),
      count = $("#ocr-tab-count");
    count.hidden = !lowPages;
    count.textContent = lowPages > 99 ? "99+" : String(lowPages);
    if (!info) return;
    const total = info.total || 1,
      completed = info.counts.done + info.counts.skipped,
      pct = Math.round((100 * completed) / total),
      bar = $("#ocr-bar");
    bar.firstElementChild.style.width = pct + "%";
    bar.setAttribute("aria-valuenow", String(pct));
    bar.dataset.state = running ? "run" : info.stopped ? "stop" : "done";
    $("#ocr-job-pct").textContent = pct + "%";
    const finished = !running && completed >= info.total;
    const compact = finished && !jobExpanded && !(info.failed?.length);
    $("#ocr-job-card").dataset.compact = String(compact);
    const toggle = $("#ocr-job-toggle");
    toggle.hidden = !finished;
    toggle.setAttribute("aria-expanded", String(!compact));
    toggle.textContent = compact ? "详情" : "收起";
    $("#ocr-job-title").textContent = running ? "识别中" : info.stopped ? "已停止" : "已完成";
    $("#ocr-job-meta").textContent = compact
      ? `${completed}/${info.total} 页${lowPages ? ` · ${lowPages} 待复核` : " · 全部清晰"}`
      : "";
    // While running, speed and time left matter; afterwards only the outcome does.
    $("#ocr-stats").innerHTML = (running
      ? [
          [`${completed} / ${info.total}`, "已完成页"],
          [info.rate ? info.rate.toFixed(1) : "—", "页 / 分钟"],
          [duration(info.eta), "预计剩余"],
          [lowPages, "待复核"],
        ]
      : [
          [`${completed} / ${info.total}`, "已完成页"],
          [lowPages, "待复核"],
          [info.failed?.length || 0, "失败页"],
        ]
    )
      .map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`)
      .join("");
    $("#ocr-stats").dataset.columns = running ? "4" : "3";
    // After a complete run, applying is the next step and re-running becomes secondary.
    $("#ocr-start").classList.toggle("primary", !finished);
    $("#ocr-start").lastChild.textContent = finished || info.stopped ? "重新识别" : "开始识别";
    $("#ocr-apply")?.classList.toggle("ready", finished);
  }
  function duration(seconds) {
    if (seconds == null || !Number.isFinite(seconds)) return "—";
    if (seconds < 60) return "< 1 分钟";
    const m = Math.round(seconds / 60);
    return m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
  }
  const label = (b) =>
    `${b.excluded ? "× " : ""}${Math.round(b.confidence * 100)}% · ${b.text.slice(0, 400)}`;
  const rowTone = (p, b) =>
    b.excluded ? "excluded" : isLow(p, b) ? "low" : b.confidence >= 0.95 ? "high" : "mid";
  let filter = "all";
  function applyFilter() {
    const options = $("#ocr-results").options;
    const rows = $("#ocr-results-list").children;
    const query = ($("#ocr-search")?.value || "").trim().toLowerCase();
    let low = 0, visibleCount = 0;
    for (let i = 0; i < pageBlocks.length; i++) {
      const b = pageBlocks[i];
      const pending = isLow(reviewPage, b);
      if (pending) low++;
      const matchesFilter = filter === "all" || pending || i === selected;
      const matchesQuery = !query || (b.text || "").toLowerCase().includes(query);
      const hide = !(matchesFilter && matchesQuery);
      if (options[i]) options[i].hidden = hide;
      if (rows[i]) rows[i].hidden = hide;
      if (!hide) visibleCount++;
    }
    $("[data-count-all]").textContent = pageBlocks.length;
    $("[data-count-low]").textContent = low;
    const empty = $("#ocr-empty");
    empty.hidden = visibleCount > 0;
    empty.textContent = !pageBlocks.length
      ? states.get(reviewPage)?.state === "skipped"
        ? "本页已有文字，已跳过识别。"
        : "本页还没有识别结果。"
      : query
        ? "当前筛选条件下没有匹配条目。"
        : "本页没有待复核的文字。";
    $("#ocr-results-list").hidden = visibleCount === 0;
  }
  $("#ocr-search").oninput = applyFilter;
  $("#ocr-replace-toggle").onclick = () => {
    const bar = $("#ocr-replace-bar");
    bar.hidden = !bar.hidden;
    $("#ocr-replace-toggle").setAttribute("aria-pressed", String(!bar.hidden));
    if (!bar.hidden) $("#ocr-find-text").focus();
  };
  $("#ocr-replace-run").onclick = () =>
    guarded(async () => {
      const find = $("#ocr-find-text").value;
      if (!find) return;
      const rep = $("#ocr-replace-text").value;
      captureDraft();
      let changed = 0;
      for (let i = 0; i < pageBlocks.length; i++) {
        const b = pageBlocks[i];
        if (!b.excluded && b.text && b.text.includes(find)) {
          const nextText = b.text.split(find).join(rep);
          pageBlocks[i] = {
            ...b,
            originalText: b.originalText ?? b.rawText ?? b.text,
            text: nextText,
            rawText: nextText,
            corrected: true,
          };
          changed++;
        }
      }
      if (!changed) {
        toast("本页没有找到匹配文字");
        return;
      }
      dirtyPage = true;
      const prev = selected;
      list();
      if (prev >= 0 && pageBlocks[prev]) select(prev, false);
      await savePage();
      toast(`已替换本页 ${changed} 条识别文字`);
    });
  for (const b of document.querySelectorAll("[data-ocr-filter]"))
    b.onclick = () => {
      filter = b.dataset.ocrFilter;
      for (const x of document.querySelectorAll("[data-ocr-filter]"))
        x.setAttribute("aria-pressed", String(x === b));
      applyFilter();
    };
  const disposePicker = installPagePicker($("#ocr-range"), { S, surface });
  $("#ocr-mode").onchange = () =>
    ($("#ocr-custom").hidden = $("#ocr-mode").value !== "custom");
  function captureDraft() {
    if (!draftDirty || selected < 0) return;
    let q;
    try {
      q = JSON.parse($("#ocr-quad").value);
    } catch {
      throw Error("四角坐标须为四组有限数值");
    }
    if (
      !Array.isArray(q) ||
      q.length !== 4 ||
      q.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          p.some((x) => !Number.isFinite(x)),
      )
    )
      throw Error("四角坐标须为四组有限数值");
    const old = pageBlocks[selected];
    pageBlocks[selected] = {
      ...old,
      originalText: old.originalText ?? old.rawText ?? old.text,
      text: $("#ocr-correction").value,
      rawText: $("#ocr-correction").value,
      quad: q,
      excluded: $("#ocr-exclude").checked,
      corrected: true,
    };
    draftDirty = false;
    dirtyPage = true;
    const option = $("#ocr-results").querySelector(
      `option[value="${selected}"]`,
    );
    if (option) {
      option.textContent = label(pageBlocks[selected]);
      option.className = pageBlocks[selected].excluded ? "x" : isLow(reviewPage, pageBlocks[selected]) ? "low" : "";
    }
    const row = $("#ocr-results-list").children[selected];
    if (row) {
      const b = pageBlocks[selected];
      row.dataset.tone = rowTone(reviewPage, b);
      row.querySelector(".ocr-row-score").textContent = b.excluded ? "忽略" : `${Math.round(b.confidence * 100)}%`;
      row.querySelector(".ocr-row-text").textContent = b.text.slice(0, 400);
    }
  }
  async function savePage() {
    captureDraft();
    if (!dirtyPage) return saveChain;
    const p = reviewPage,
      blocks = structuredClone(pageBlocks);
    dirtyPage = false;
    const write = async () => {
      try {
        if (job && donePages().includes(p))
          await api({ action: "correct", id: job, page: p, blocks });
        await writeReview(reviewKey, p, blocks);
        localCorrections.set(p, blocks);
      } catch (e) {
        if (p === reviewPage) dirtyPage = true;
        throw e;
      }
    };
    saveChain = saveChain.then(write, write);
    return saveChain;
  }
  async function applyResults(excludeUnsupported, skipReview = false) {
    if (running || applying) return;
    applying = true;
    cancelApply = false;
    nativeStarted = false;
    $("#ocr-apply").disabled = true;
    $("#ocr-cancel-apply").hidden = false;
    const locked = [
      ...document.querySelectorAll(
        "#modal-body input, #modal-body textarea, #modal-body select, #modal-body button:not(#ocr-cancel-apply), #modal-footer button",
      ),
    ].map((el) => [el, el.disabled]);
    for (const [el] of locked) el.disabled = true;
    const unsubscribe = window.desktop?.onNativeProgress?.((p) => {
      if (!closed)
        $("#ocr-status").textContent =
          p.stage === "cache"
            ? "复用已构建内容，请稍候…"
            : `正在写入第 ${p.page} 页；完成后可撤销，请稍候…`;
    });
    try {
      await savePage();
      let base = S.ocr || [];
      for (const [p, bs] of localCorrections)
        base = base.filter((b) => b.page !== p).concat(bs);
      $("#ocr-status").textContent = "正在检查字体并准备文字层…";
      const r = await api({
        action: "collect",
        id: job || undefined,
        base,
        preferences: preferences(),
        excludeUnsupported,
        skipReview,
      });
      if (cancelApply) throw Error("应用已取消，识别结果仍保留");
      if (r.ok === false || !r.reference) {
        const host = $("#ocr-font-issues");
        host.hidden = false;
        host.innerHTML = `<strong>${r.count} 条文字含当前字体不支持的字符</strong><p>请先校对，或明确排除这些条目后应用其余结果。原 PDF 尚未改变。</p><div style="max-height:160px;overflow:auto">${r.issues.map((i) => `<p>第 ${i.page} 页 · ${esc(i.characters.join("、"))} · ${esc(i.text.slice(0, 80))}</p>`).join("")}</div><button id="ocr-exclude-unsupported">排除上述缺字条目并应用</button>`;
        host.scrollIntoView({ block: "nearest" });
        $("#ocr-exclude-unsupported").onclick = () =>
          guarded(() => applyResults(true, skipReview));
        $("#ocr-status").textContent = "字体检查发现问题，请在右侧处理后重试。";
        return;
      }
      nativeStarted = true;
      await refreshNative(S.nativeEdits || [], r.blocks, r.reference);
      if (cancelApply || closed) {
        if (!closed) $("#ocr-status").textContent = "已取消应用，原文档未改动。";
        return;
      }
      commit(structuredClone(S.nodes), {
        ocr: r.blocks,
        ocrReference: r.reference,
      });
      closeModal();
      toast(
        `已应用 ${r.blocks.filter((b) => !b.excluded).length} 条文字，可撤销；请保存 PDF${r.skippedReview ? `（已跳过 ${r.skippedReview} 条校对建议，保留识别文字）` : ""}${r.count ? `（已排除 ${r.count} 条缺字结果）` : ""}`,
      );
    } finally {
      unsubscribe?.();
      applying = false;
      for (const [el, disabled] of locked) el.disabled = disabled;
      if (!closed) $("#ocr-cancel-apply").hidden = true;
      if (!closed) $("#ocr-apply").disabled = false;
    }
  }
  let stopRegion;
  function boxes(view) {
    if (closed) return;
    if (view) boxes.view = view;
    view = boxes.view;
    if (!view) return;
    const host = $("#ocr-boxes");
    host.replaceChildren();
    const showBox = $("#ocr-box-preview").checked,
      showText = $("#ocr-text-preview").checked;
    $("#ocr-canvas").style.visibility = $("#ocr-image-preview").checked
      ? "visible"
      : "hidden";
    if (!showBox && !showText) return;
    pageBlocks.forEach((b, i) => {
      const q = b.quad.map((q) => view.convertToViewportPoint(...q)),
        xs = q.map((p) => p[0]),
        ys = q.map((p) => p[1]),
        el = document.createElement("button");
      el.className =
        "ocr-hit" +
        (showText ? " show-text" : "") +
        (i === selected ? " selected" : "") +
        (b.excluded ? " excluded" : "");
      el.title = b.text;
      el.textContent = showText ? b.text : "";
      el.style.cssText = `left:${Math.min(...xs)}px;top:${Math.min(...ys)}px;width:${Math.max(...xs) - Math.min(...xs)}px;height:${Math.max(...ys) - Math.min(...ys)}px;font-size:${(Math.max(...ys) - Math.min(...ys)) * 0.8}px;${showBox ? "" : "border-color:transparent;"}`;
      el.onclick = (e) => {
        e.stopPropagation();
        guarded(() => select(i, false));
      };
      el.dataset.index = i;
      host.append(el);
    });
  }
  function list() {
    if (closed) return;
    $("#ocr-results").innerHTML = pageBlocks
      .map(
        (b, i) =>
          `<option value="${i}"${b.excluded ? ' class="x"' : isLow(reviewPage, b) ? ' class="low"' : ""}>${esc(label(b))}</option>`,
      )
      .join("");
    const listEl = $("#ocr-results-list");
    const frag = document.createDocumentFragment();
    pageBlocks.forEach((b, i) => {
      const row = document.createElement("div");
      row.className = "ocr-row";
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", "false");
      row.dataset.index = i;
      row.dataset.tone = rowTone(reviewPage, b);
      const score = document.createElement("span");
      score.className = "ocr-row-score";
      score.textContent = b.excluded ? "忽略" : `${Math.round(b.confidence * 100)}%`;
      const text = document.createElement("span");
      text.className = "ocr-row-text";
      text.setAttribute("translate", "no");
      text.textContent = b.text.slice(0, 400);
      row.append(score, text);
      frag.append(row);
    });
    listEl.replaceChildren(frag);
    applyFilter();
    $("#ocr-confidence").textContent =
      `第 ${reviewPage} 页 · ${pageBlocks.length} 条文字`;
    const warning = $("#ocr-render-warning");
    warning.textContent = states.get(reviewPage)?.renderWarning ||
      pageBlocks.find(b => b.diagnostic?.renderWarning)?.diagnostic.renderWarning || "";
    warning.hidden = !warning.textContent;
    selected = -1;
    $("#ocr-correction").value = "";
    $("#ocr-quad").value = "";
    boxes();
  }
  function select(i, reveal = true) {
    if (closed) return;
    captureDraft();
    const b = pageBlocks[i];
    if (!b) return;
    const prior = selected;
    selected = i;
    stream?.pin();
    $("#ocr-results").value = i;
    $("#ocr-correction").value = b.text;
    $("#ocr-quad").value = JSON.stringify(b.quad);
    $("#ocr-exclude").checked = !!b.excluded;
    $("#ocr-confidence").textContent =
      `第 ${reviewPage} 页 · 置信度 ${(b.confidence * 100).toFixed(1)}%${b.confidence < 0.85 ? " · 建议核对" : ""}`;
    $("#ocr-confidence").textContent += b.normalized
      ? " · 已转换字形"
      : b.scriptIssue
        ? " · 字形与语言偏好不一致"
        : "";
    $("#ocr-evidence").textContent = b.diagnostic
      ? JSON.stringify(
          {
            方向: b.diagnostic.classifier,
            原因: b.diagnostic.reasons?.map(reason => reason === "image-decoding" ? "图像解码异常" : reason),
            阈值: b.diagnostic.threshold,
          },
          null,
          2,
        )
      : "旧结果无阶段诊断，可重新识别";
    $("#ocr-candidates").replaceChildren();
    if (b.needsReview && !b.reviewAccepted && !b.corrected)
      $("#ocr-confidence").textContent += " · 待确认，应用前须校对或排除";
    for (const c of b.diagnostic?.candidates || []) {
      const button = document.createElement("button");
      button.textContent = `${c.rotation}° · ${(c.score * 100).toFixed(1)}% · ${c.text || "空结果"}`;
      button.onclick = () => {
        $("#ocr-correction").value = c.text;
        $("#ocr-quad").value = JSON.stringify(c.quad);
        draftDirty = true;
      };
      $("#ocr-candidates").append(button);
    }
    $("#ocr-correction").title =
      `原始文字：${b.originalText ?? b.rawText ?? b.text}`;
    $("#ocr-boxes")
      .querySelector(`[data-index="${prior}"]`)
      ?.classList.remove("selected");
    $("#ocr-boxes")
      .querySelector(`[data-index="${i}"]`)
      ?.classList.add("selected");
    const listEl = $("#ocr-results-list");
    if (prior >= 0 && listEl.children[prior])
      listEl.children[prior].setAttribute("aria-selected", "false");
    const activeRow = listEl.children[i];
    if (activeRow) {
      activeRow.setAttribute("aria-selected", "true");
      const top = activeRow.offsetTop;
      const bottom = top + activeRow.offsetHeight;
      if (top < listEl.scrollTop) listEl.scrollTop = top;
      else if (bottom > listEl.scrollTop + listEl.clientHeight)
        listEl.scrollTop = bottom - listEl.clientHeight;
    }
    if (reveal && boxes.view) {
      const host = $("#ocr-canvas").closest(".native-preview");
      const q = b.quad.map((p) => boxes.view.convertToViewportPoint(...p));
      const canvas = $("#ocr-canvas"),
        cr = canvas.getBoundingClientRect(),
        hr = host.getBoundingClientRect();
      const x = cr.left - hr.left + host.scrollLeft - host.clientLeft;
      const y = cr.top - hr.top + host.scrollTop - host.clientTop;
      const revealAxis = (lo, hi, scroll, size) =>
        lo < scroll + 20
          ? Math.max(0, lo - 20)
          : hi > scroll + size - 20
            ? Math.max(0, Math.min(lo - 20, hi - size + 20))
            : scroll;
      host.scrollLeft = revealAxis(
        x + Math.min(...q.map((p) => p[0])),
        x + Math.max(...q.map((p) => p[0])),
        host.scrollLeft,
        host.clientWidth,
      );
      host.scrollTop = revealAxis(
        y + Math.min(...q.map((p) => p[1])),
        y + Math.max(...q.map((p) => p[1])),
        host.scrollTop,
        host.clientHeight,
      );
    }
  }
  async function loadPage(p, render = true, reveal = true) {
    if (composing) return;
    if (closed) return;
    if (!Number.isInteger(p) || p < 1 || p > S.info.pageCount)
      throw Error("校对页码超出范围");
    const rev = ++epoch;
    await savePage();
    if (closed || rev !== epoch) return;
    const revision = states.get(p)?.revision ?? info?.revision ?? 0;
    const blocks =
      job && ["done", "skipped"].includes(states.get(p)?.state)
        ? (
            await api({
              action: "page",
              id: job,
              page: p,
              preferences: preferences(),
            })
          ).blocks
        : structuredClone(localCorrections.get(p) || ocrPage(S.ocr, p));
    if (closed || rev !== epoch) return;
    const prior = !render && p === reviewPage ? pageBlocks[selected] : null;
    reviewPage = p;
    if (render) boxes.view = null;
    localStorage.setItem(reviewKey, JSON.stringify({ page: p }));
    pageBlocks = blocks;
    selected = -1;
    draftDirty = false;
    loadedRevision = revision;
    $("#ocr-review-page").value = p;
    $("#ocr-page-list").value = p;
    list();
    if (prior) {
      const i = blocks.findIndex(b => prior.id != null ? b.id === prior.id :
        JSON.stringify(b.quad) === JSON.stringify(prior.quad));
      if (i >= 0) select(i, false);
    }
    if (render) await stream?.move(p, reveal);
  }
  $("#ocr-results").onchange = () =>
    guarded(() => select(+$("#ocr-results").value));
  $("#ocr-results-list").onclick = (e) => {
    const row = e.target.closest(".ocr-row");
    if (row) guarded(() => select(+row.dataset.index));
  };
  // Right-click a recognised line: confirm, skip, exclude or copy without reaching for the side buttons.
  $("#ocr-results-list").oncontextmenu = (e) => {
    const row = e.target.closest(".ocr-row");
    if (!row) return;
    const index = +row.dataset.index;
    if (index !== selected) guarded(() => select(index));
    const excluded = !!pageBlocks[index]?.excluded;
    const text = pageBlocks[index]?.text || "";
    showContextMenu(
      e,
      [
        ["确认并下一处 Ctrl+Enter", () => $("#ocr-reviewed").click()],
        ["下一处待复核 Alt+↓", () => $("#ocr-low").click()],
        null,
        [excluded ? "恢复写入此条" : "不写入此条", () => $("#ocr-exclude").click()],
        ["复制识别文字", () => (window.desktop?.copyText ? window.desktop.copyText(text) : navigator.clipboard.writeText(text)).then(() => toast("已复制文字"))],
        ["编辑校对文字", () => $("#ocr-correction").focus()],
      ],
      { guard: guarded },
    );
  };
  $("#ocr-results-list").onkeydown = (e) => {
    const visible = [...$("#ocr-results-list").children].filter((r) => !r.hidden);
    if (!visible.length) return;
    const idx = visible.findIndex((r) => +r.dataset.index === selected);
    let next = idx;
    if (e.key === "ArrowDown") next = Math.min(visible.length - 1, idx + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, idx <= 0 ? 0 : idx - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = visible.length - 1;
    else return;
    e.preventDefault();
    guarded(() => select(+visible[next].dataset.index));
  };
  $("#ocr-zoom").onchange = e => stream?.zoom(e.target.value);
  for (const id of ["ocr-correction", "ocr-quad", "ocr-exclude"])
    $("#" + id).oninput = () => {
      draftDirty = true;
    };
  for (const id of ["ocr-box-preview", "ocr-text-preview", "ocr-image-preview"])
    $("#" + id).onchange = () => { boxes(); stream?.displayChanged(); };
  $("#ocr-prev").onclick = () =>
    guarded(() => loadPage(Math.max(1, reviewPage - 1)));
  $("#ocr-next").onclick = () =>
    guarded(() => loadPage(Math.min(S.info.pageCount, reviewPage + 1)));
  $("#ocr-review-page").onchange = () =>
    guarded(() => loadPage(+$("#ocr-review-page").value));
  $("#ocr-correct").onclick = () =>
    guarded(async () => {
      await savePage();
      boxes();
      toast("本页校对已保存");
    });
  const pageOptions = new Map();
  function pageList(changes) {
    const kind = $("#ocr-page-filter").value;
    const list = $("#ocr-page-list");
    const label = s => `第 ${s.page} 页 · ${{ pending: "等待", running: "识别中", done: "已识别", skipped: "已跳过", failed: "失败" }[s.state]}${s.low ? ` · ${s.low} 条待校对` : ""}`;
    // A worker update usually changes just one or two rows of a long list.
    if (kind === "all" && changes && pageOptions.size === states.size) {
      for (const s of changes) {
        const option = pageOptions.get(s.page);
        if (option) option.textContent = label(s);
      }
      return;
    }
    const options = document.createDocumentFragment();
    pageOptions.clear();
    for (const s of states.values()) {
      if (kind !== "all" && !(kind === "low" ? s.low > 0 : s.state === kind)) continue;
      const option = new Option(label(s), s.page);
      pageOptions.set(s.page, option);
      options.append(option);
    }
    list.replaceChildren(options);
    list.value = reviewPage;
  }
  $("#ocr-page-filter").onchange = () => pageList();
  $("#ocr-page-list").onchange = () =>
    guarded(() => loadPage(+$("#ocr-page-list").value));
  for (const el of document.querySelectorAll(
    '[name="ocr-language"], #ocr-other-language, #ocr-output-script',
  ))
    el.onchange = () =>
      guarded(() => {
        localStorage.setItem(
          "folio-ocr-language",
          JSON.stringify(preferences()),
        );
        return loadPage(reviewPage, false);
      });
  $("#ocr-low").onclick = () =>
    guarded(async () => {
      await savePage();
      const local = pageBlocks.findIndex(
        (b, i) =>
          i > selected &&
          !b.excluded &&
          (b.confidence < 0.85 ||
            (b.needsReview && !b.reviewAccepted && !b.corrected)) &&
          !checked.has(markKey(reviewPage, b)),
      );
      if (local >= 0) {
        select(local);
        return;
      }
      const pages = info?.done || [
        ...new Set((S.ocr || []).map((b) => b.page)),
      ];
      for (const p of [
        ...pages.filter((p) => p > reviewPage),
        ...pages.filter((p) => p <= reviewPage),
      ]) {
        const bs = job
          ? (
              await api({
                action: "page",
                id: job,
                page: p,
                preferences: preferences(),
              })
            ).blocks
          : localCorrections.get(p) || ocrPage(S.ocr, p);
        const i = bs.findIndex(
          (b) =>
            !b.excluded &&
            (b.confidence < 0.85 ||
              (b.needsReview && !b.reviewAccepted && !b.corrected)) &&
            !checked.has(markKey(p, b)),
        );
        if (i >= 0) {
          await loadPage(p);
          select(i);
          return;
        }
      }
      toast("已完成页中没有更多低置信度结果");
    });
  async function poll() {
    if (closed) return;
    const next = await api({ action: "status", since: info?.revision });
    if (closed || !mergeInfo(next)) return;
    running = info.running;
    const completed = info.counts.done + info.counts.skipped;
    // One complete sentence per state so the message translates as a whole;
    // failures are counted in the stats and listed under "失败详情".
    $("#ocr-status").dataset.state = running ? "run" : info.stopped ? "stop" : "done";
    $("#ocr-status").textContent = running
      ? info.active.length
        ? `正在识别第 ${info.active.join("、")} 页`
        : "正在识别"
      : info.stopped
        ? `已停止，保留 ${completed} 页结果。再次开始会从中断处继续。`
        : "识别完成。校对后点击“应用 OCR 文字层”写入 PDF。";
    // Scheduling details stay available for diagnosis without crowding the panel.
    const technical = `近期 ${info.rate.toFixed(1)} 页/分 · ${info.actualWorkers} / ${info.targetWorkers} 个进程 × ${info.plan.threads} 线程${info.reason ? `（${info.reason}）` : ""}`;
    $("#ocr-start").disabled = running;
    $("#ocr-stop").disabled = !running;
    $("#ocr-apply").disabled = running || applying;
    $("#ocr-skip-review").disabled = running || applying;
    $("#ocr-status").title = [technical, ...info.failed.map((f) => `第 ${f.page} 页：${f.error}`)].join("\n");
    const errors = $("#ocr-errors"),
      detail = $("#ocr-error-detail");
    errors.hidden = !info.failed.length;
    if (info.failed.length && !errors.dataset.shown) {
      errors.open = true;
      errors.dataset.shown = "true";
    }
    detail.textContent =
      info.failed
        .slice(0, 30)
        .map((f) => `第 ${f.page} 页：${f.error}`)
        .join("\n\n") +
      (info.failed.length > 30
        ? `\n\n另有 ${info.failed.length - 30} 页失败。`
        : "");
    if (next.states || next.changes?.length) pageList(next.states ? null : next.changes);
    renderJob();
    if (
      info.done.includes(reviewPage) &&
      loadedRevision < (states.get(reviewPage)?.revision ?? 0) &&
      !dirtyPage &&
      !draftDirty && !composing && document.activeElement !== $("#ocr-correction")
    )
      await loadPage(reviewPage, false, false);
    if (running) pollTimer = setTimeout(() => guarded(poll), 500);
  }
  $("#ocr-stop").onclick = () =>
    guarded(async () => {
      await api({ action: "stop" });
      await poll();
    });
  $("#ocr-start").onclick = () =>
    guarded(async () => {
      if (running) return;
      await savePage();
      const pages = pageRange($("#ocr-range").value, S.info.pageCount);
      if (!pages.length) throw Error("请至少选择一页");
      running = true;
      $("#ocr-start").disabled = true;
      $("#ocr-apply").disabled = true;
      $("#ocr-skip-review").disabled = true;
      try {
        let reviewBase = structuredClone(S.ocr || []);
        for (const [p, bs] of localCorrections)
          reviewBase = reviewBase.filter((b) => b.page !== p).concat(bs);
        const inputBytes = await S.pdf.getData();
        const inputHash = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", inputBytes)),
          (b) => b.toString(16).padStart(2, "0"),
        ).join("");
        const started = await api({
          action: "start",
          bytes: inputBytes,
          reviewBase,
          pages,
          profile: $("#ocr-profile").value,
          dpi: +$("#ocr-dpi").value,
          skipText: $("#ocr-skip").checked,
          skipMode: $("#ocr-skip-mode").value,
          region: $("#ocr-region").value.trim()
            ? $("#ocr-region")
                .value.split(",")
                .map((x) => Number(x) / 100)
            : null,
          mode: $("#ocr-mode").value,
          workers: +$("#ocr-workers").value,
          threads: +$("#ocr-threads").value,
          batch: +$("#ocr-batch").value,
          resume: $("#ocr-resume").checked,
          ...preferences(),
        });
        job = started.id;
        mergeInfo(started);
        pageList();
        S.ocrTask = { id: job, bytes: S.bytes, inputHash };
        setTab("review");
        await loadPage(pages.includes(reviewPage) ? reviewPage : pages[0]);
        await poll();
      } catch (e) {
        running = false;
        $("#ocr-start").disabled = false;
        $("#ocr-apply").disabled = false;
        $("#ocr-skip-review").disabled = false;
        throw e;
      }
    });
  $("#ocr-region-pick").onclick = () => {
    if (!boxes.view) return;
    stopRegion?.();
    stopRegion = selectRegion($("#ocr-canvas"), (r) => {
      const native = boxes.nativeView || boxes.view;
      const pts = [
        [r[0], r[1]],
        [r[2], r[1]],
        [r[2], r[3]],
        [r[0], r[3]],
      ].map((q) =>
        native.convertToViewportPoint(...boxes.view.convertToPdfPoint(...q)),
      );
      const x = Math.min(...pts.map((p) => p[0])),
        y = Math.min(...pts.map((p) => p[1]));
      $("#ocr-region").value = [
        (x / native.width) * 100,
        (y / native.height) * 100,
        ((Math.max(...pts.map((p) => p[0])) - x) / native.width) * 100,
        ((Math.max(...pts.map((p) => p[1])) - y) / native.height) * 100,
      ]
        .map((n) => n.toFixed(2))
        .join(",");
    });
  };
  $("#ocr-region-clear").onclick = () => {
    stopRegion?.();
    $("#ocr-region").value = "";
  };
  let scrollTimer;
  setCleanup(() => {
    stream?.destroy();
    stopRegion?.();
    closed = true;
    epoch++;
    clearTimeout(pollTimer);
    clearTimeout(scrollTimer);
    disposePicker();
    closeButton.onclick = previousClose;
    $("#modal").removeEventListener("cancel", cancelDialog, true);
    if (running && !keepRunning) api({ action: "stop" }).catch(() => {});
    $("#modal").classList.remove("native-dialog", "ocr-dialog");
  });
  const currentInputHash = S.ocrTask?.inputHash
    ? Array.from(
        new Uint8Array(
          await crypto.subtle.digest("SHA-256", await S.pdf.getData()),
        ),
        (b) => b.toString(16).padStart(2, "0"),
      ).join("")
    : null;
  if (closed) return;
  if (
    S.ocrTask?.bytes === S.bytes &&
    currentInputHash &&
    S.ocrTask.inputHash === currentInputHash
  ) {
    const existing = await api({ action: "status" });
    if (closed) return;
    if (existing?.id === S.ocrTask.id) {
      job = existing.id;
      mergeInfo(existing);
      running = existing.running;
    }
  }
  if (closed || !$("#ocr-canvas")) return;
  if (!states.size) {
    for (const p of [
      ...new Set([...S.ocr.map((b) => b.page), ...localCorrections.keys()]),
    ]) {
      const bs = localCorrections.get(p) || ocrPage(S.ocr, p);
      states.set(p, {
        page: p,
        state: "done",
        low: bs.filter(
          (b) =>
            !b.excluded &&
            (b.confidence < 0.85 ||
              (b.needsReview && !b.reviewAccepted && !b.corrected)) &&
            !checked.has(markKey(p, b)),
        ).length,
        revision: 0,
      });
    }
  }
  pageList();
  renderJob();
  const host = $("#ocr-canvas").closest(".native-preview");
  stream = createOCRStream({
    host,
    canvas: $("#ocr-canvas"),
    boxes: $("#ocr-boxes"),
    pdf: S.pdf,
    zoomControl: $("#ocr-zoom"),
    display: () => ({
      boxes: $("#ocr-box-preview").checked,
      text: $("#ocr-text-preview").checked,
      image: $("#ocr-image-preview").checked,
    }),
    onView(view, page) {
      boxes.nativeView = page.getViewport({ scale: 1 });
      boxes(view);
    },
    rotation: (p) => surface.rotation(p),
    toast,
    getBlocks: async (p) =>
      job && ["done", "skipped"].includes(states.get(p)?.state)
        ? (
            await api({
              action: "page",
              id: job,
              page: p,
              preferences: preferences(),
            })
          ).blocks
        : structuredClone(localCorrections.get(p) || ocrPage(S.ocr, p)),
    isLocked: () =>
      composing ||
      draftDirty ||
      document.activeElement === $("#ocr-correction"),
    onPage: async (p, index, reveal) => {
      if (p !== reviewPage) await loadPage(p, true, reveal && index === null);
      if (index !== null && p === reviewPage) select(index);
    },
  });
  const scope = states.size
    ? [...states.keys()]
    : S.ocr.length
      ? [...new Set(S.ocr.map((b) => b.page))]
      : [S.page];
  stream.setPages(scope);
  const mode = localStorage.getItem("folio-ocr-scroll-mode") || "continuous";
  $("#ocr-scroll-mode").value = mode;
  stream.setMode(mode === "continuous");
  $("#ocr-scroll-mode").onchange = () => {
    const v = $("#ocr-scroll-mode").value;
    localStorage.setItem("folio-ocr-scroll-mode", v);
    stream.setMode(v === "continuous");
  };
  $("#ocr-correction").addEventListener(
    "compositionstart",
    () => (composing = true),
  );
  $("#ocr-correction").addEventListener(
    "compositionend",
    () => (composing = false),
  );
  $("#ocr-correction").addEventListener(
    "focus",
    () => ($("#ocr-review-lock").textContent = `正在编辑第 ${reviewPage} 页`),
  );
  $("#ocr-correction").addEventListener(
    "blur",
    () => ($("#ocr-review-lock").textContent = ""),
  );
  $("#ocr-reviewed").onclick = () =>
    guarded(async () => {
      if (composing) return;
      await savePage();
      if (pageBlocks[selected]) {
        pageBlocks[selected] = {
          ...pageBlocks[selected],
          reviewAccepted: true,
        };
        dirtyPage = true;
        await savePage();
        checked.add(markKey(reviewPage, pageBlocks[selected]));
        localStorage.setItem(
          reviewKey + "-checked",
          JSON.stringify([...checked]),
        );
      }
      $("#ocr-low").click();
    });
  $("#ocr-defer").onclick = () => {
    if (!composing) $("#ocr-low").click();
  };
  $("#ocr-correction").addEventListener("keydown", (e) => {
    if (e.isComposing || composing) return;
    if (e.ctrlKey && e.key === "Enter") {
      e.preventDefault();
      $("#ocr-reviewed").click();
    }
    if (e.altKey && e.key === "ArrowDown") {
      e.preventDefault();
      $("#ocr-low").click();
    }
  });
  let remembered;
  try {
    remembered = JSON.parse(localStorage.getItem(reviewKey) || "null");
  } catch {}
  await loadPage(scope.includes(remembered?.page) ? remembered.page : scope[0]);
  if (closed) return;
  if (remembered?.offset) host.scrollTop += remembered.offset;
  host.addEventListener(
    "scroll",
    () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        if (closed) return;
        const shell = host.querySelector(`[data-page="${reviewPage}"]`);
        if (shell)
          localStorage.setItem(
            reviewKey,
            JSON.stringify({
              page: reviewPage,
              offset: host.scrollTop - shell.offsetTop,
            }),
          );
      }, 300);
    },
    { passive: true },
  );
  setTab(S.ocr.length || job ? "review" : "settings");
  if (job) await poll();
}
