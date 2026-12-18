import { boundedCanvasScale } from "./canvas-budget.mjs";
import { pdfLoadingOptions } from './pdf-loading.mjs';
import { constrainedDelta, nudgeDelta } from "./object-movement.mjs";
import {frameHandles, handleCursor} from "./frame-controls.mjs";
import {frameBox, frameBoundsOnPage, frameMatrix, framePose, setFramePose, localPoint,
  displayGlyphs, resizePose, unitTransform} from "./frame-transform.mjs";
import {installFrameTools} from "./frame-panel.mjs";
import { editWarnings } from "./edit-warnings.mjs";
import { fitClippedEdit } from "./fit-ink.mjs";
import { rubyResolution, movedRubyCandidate, rubyBackdrop } from "./ruby-anchors.mjs";
import { t } from "./i18n.mjs";
import {
  FastFonts,
  fastLayout,
  canFast,
  decodeBase64,
} from "./fast-layout.mjs";
import { analyzePage, inspectPage, nativeRequest, releaseSource, flowPageRequest } from "./native-source.mjs";
import { fontLabel } from "./font-label.mjs";
import {hasSourceShapes,needsTranscription} from "./transcribed-text.mjs";
import {paragraphRegion, paragraphSelection, paragraphText, reviewParagraph, suspectEncoding} from "./paragraph-ocr.mjs";
import {reviewedBitmapText} from "./bitmap-text.mjs";
import { visualCaretMove } from "./text-navigation.mjs";
import { mergeSelectionRects } from "./selection-geometry.mjs";
import { displayToPage, pageTransform, turn } from "./page-coordinates.mjs";
import { joinModels, splitModel, unionFrames } from "./flow-structure.mjs";
import { editStyles, editSoftBreaks, rangeStyle, textChangeRange } from "./flow-style.mjs";
import { icons } from "./icons.mjs";
import {
  pageCandidates,
  flowConflicts,
  growthLimit,
  horizontalLimit,
  suggestGrowth,
  frameBounds,
  createHitTester,
  hitGlyph,
  hitOffset,
  caretRect,
} from "./flow-page-model.mjs";

const previewFontCache = new Map();
let fontCatalogPromise = null;
let previewWarmup;
let fontPreviewQueue = Promise.resolve();

// The hidden native input owns IME / clipboard. MuPDF's vector page owns every
// visible glyph in precise mode; fast canvas and PDF share explicit glyph anchors.
export function installFlowUI(ctx) {
  const { S, surface, commit, refreshNative, guarded, toast, clone } = ctx;
  let session = null,
    opening = false,
    openingEpoch = 0;
  let backgroundWorker;
  const $ = (s) => document.querySelector(s);
  const b64 = (s) => btoa(unescape(encodeURIComponent(s)));
  const imageURL = (svg) => "data:image/svg+xml;base64," + b64(svg);
  const call = (command, options = {}) =>
    nativeRequest({
      command,
      ...(!command.startsWith("font-") ? { bytes: S.bytes } : {}),
      ...options,
    });
  // Font conversion and browser decoding run alongside page inspection. They
  // share prepare()'s promises without retaining document or editor state.
  const warmFallback = () => FastFonts.preloadFallback(call).catch(() => {});
  function readFontCatalog() {
    if (!fontCatalogPromise)
      fontCatalogPromise = call("font-catalog").catch((error) => {
        fontCatalogPromise = null;
        throw error;
      });
    return fontCatalogPromise;
  }
  let warmTimer;
  const warm = event => {
    if(!event.target?.closest?.('[data-action="flow-edit"],[data-ribbon-command="flow-edit"],#ribbon-tab-edit'))return;
    clearTimeout(warmTimer);
    const source=S.bytes,page=S.page;
    warmTimer=setTimeout(()=>{
      if(!S.pdf||S.busy||opening||session||source!==S.bytes||page!==S.page)return;
      inspectPage.warm(source,page).catch(()=>{});
      void warmFallback();
    },180);
  };
  document.addEventListener('pointerover',warm);
  document.addEventListener('focusin',warm);
  async function start() {
    await S.imageEdit?.finish(true);
    if (session) {
      const samePage = session.page === S.page;
      await session.finish(true);
      if (samePage) return;
    }
    if (opening || !S.pdf) return;
    if (!window.desktop?.flowLayout) throw Error("页面编辑需要完整桌面运行包");
    const page = S.page,
      info = S.info.pages[page - 1];
    if (surface.rotation(page) % 90 || !Number.isFinite(info.userUnit) || info.userUnit <= 0)
      throw Error("此页坐标原点或单位暂不支持页面编辑，原文已保留");
    opening = true;
    // Source fonts consult the system catalog for missing glyphs. Its worker
    // can resolve the catalog while a separate worker inspects this text page.
    if (S.currentText?.items?.some((item) => item.str?.trim())) {
      void readFontCatalog().catch(() => {});
      previewWarmup ||= nativeRequest({ command: "flow-prime-preview" }).catch(() => {
        previewWarmup = null;
      });
    }
    void warmFallback();
    const dismissOpening = toast.pending?.("正在识别当前页的文字与版面…");
    const source = S.bytes,
      request = ++openingEpoch;
    const openedAt=performance.now();
    try {
      const result = await inspectPage(source, page);
      const ai = { regions: [], pending: true };
      if (source !== S.bytes || page !== S.page || request !== openingEpoch) {
        toast("页面已切换，请在当前页重新进入编辑");
        return;
      }
      const [w, h] = result.size;
      if (
        Math.abs(w - info.box.width) > 0.1 ||
        Math.abs(h - info.box.height) > 0.1
      )
        throw Error("此页裁剪框与原页尺寸不同，暂不支持原位编辑");
      session = createSession({ page, w, h, result, ai, source });
      S.flowEdit = session;
      await session.mount();
      dismissOpening?.();
      performance.measure('folio:page-edit-open',{start:openedAt,end:performance.now()});
      const active = session;
      analyzePage(source, page)
        .then((r) => active.updateAI(r))
        .catch((e) => active.updateAI({ regions: [], error: e.message }));
      if (S.pendingFlowDraft?.page === page) {
        const saved = S.pendingFlowDraft;
        S.pendingFlowDraft = null;
        await session.restoreDraft(saved);
      }
    } catch (e) {
      session?.destroy();
      session = null;
      S.flowEdit = null;
      toast("未能打开页面编辑：" + e.message);
      throw e;
    } finally {
      dismissOpening?.();
      opening = false;
    }
  }
  function createSession({ page, w, h, result, ai, source }) {
    let model = null,
      id = null,
      initial = null,
      preview = null,
      revision = 0,
      validRevision = -1;
    let running = null,
      timer = null,
      composing = false,
      closed = false,
      busy = false,
      background = null,
      backgroundTask = null,
      backgroundSerial = 0,
      backgroundTimer = null,
      drag = null;
    let preferredCaretX = null;
    let pendingEdit = null,
      history = [],
      future = [],
      candidates = pageCandidates(
        result.objects,
        w,
        h,
        ai.regions,
        result.tables || [],
      ),
      newMode = false,
      linkMode = false;
    const bar = document.createElement("div");
    bar.className = "page-edit-bar";
    bar.innerHTML = `<div class="pe-primary"><strong>页面编辑</strong><button id="pe-new" title="添加文字" aria-label="添加文字" aria-pressed="false">添加文字</button><button id="pe-font" title="选择字体">原文样式</button><label>字号 <input id="pe-size" type="number" min="0.01" max="1296" step="any" value="12"></label><button id="pe-bold" title="粗体">B</button><button id="pe-italic" title="斜体"><i>I</i></button><input id="pe-color" type="color" value="#202020" aria-label="文字颜色"><select id="pe-align" aria-label="对齐"><option value="left">左对齐</option><option value="justify">两端对齐</option><option value="center">居中</option><option value="right">右对齐</option></select><button id="pe-more" aria-expanded="false"><i data-icon="sliders"></i>格式</button></div><div class="pe-actions"><button id="pe-cancel">取消本段</button><button id="pe-done" class="primary">完成编辑</button></div><aside class="pe-properties" hidden><div class="pe-panel-heading"><strong>文字与布局</strong><button id="pe-close-properties" aria-label="关闭格式面板">×</button></div><div class="pe-properties-grid"><label>排版方式<select id="pe-layout-mode"><option value="preserve">优先保留原字位</option><option value="reflow">重新排版整段</option></select></label><label>字距（pt）<input id="pe-spacing" type="number" min="-2" max="10" step="0.1" value="0"></label><label>行距（倍）<input id="pe-leading" type="number" min="1" max="3" step="0.1" value="1.4"></label><label>分栏<select id="pe-columns"><option value="1">单栏</option><option value="2">双栏续排</option><option value="3">三栏续排</option></select></label><label>首行缩进（pt）<input id="pe-indent" type="number" min="0" step="0.5" value="0"></label><label>段前距（pt）<input id="pe-before" type="number" min="0" max="100" value="0"></label><label>段后距（pt）<input id="pe-after" type="number" min="0" max="100" value="0"></label><label>扩展方向<select id="pe-growth"><option value="auto">自动预选</option><option value="down">向下</option><option value="right">向右</option><option value="fixed">固定文本框</option></select></label></div><p id="pe-growth-reason"></p><details class="pe-position"><summary>位置与尺寸</summary><div class="pe-properties-grid"><label>X（pt）<input data-frame="x" type="number" step="1"></label><label>Y（pt）<input data-frame="y" type="number" step="1"></label><label>宽度（pt）<input data-frame="width" type="number" min="1"></label><label>高度（pt）<input data-frame="height" type="number" min="1"></label></div></details><button id="pe-recommend">重新评估方向</button><div class="pe-object-tools"><button id="pe-tables"><i data-icon="table"></i>表格单元格</button><button id="pe-link">接续段落</button><button id="pe-compare">本段原文对照</button><button id="pe-full-diff">全页输出对照</button><label>格式刷范围<select id="pe-style-scope"><option value="all">字符与段落</option><option value="character">仅字符</option><option value="paragraph">仅段落</option></select></label><button id="pe-copy-style">吸取样式</button><button id="pe-paste-style" disabled>应用样式</button><button id="pe-problems">查看遮挡</button><button id="pe-default-style">设为新增默认</button><label>新增样式<select id="pe-new-style"><option value="nearby">沿用附近文字</option><option value="default">使用默认样式</option></select></label></div><details class="pe-layers"><summary>叠放与选择</summary><label>相对原页面<select id="pe-page-layer"><option value="above">位于原页面上方</option><option value="below">位于原页面下方</option></select></label><div class="pe-object-tools"><button data-order="up">上移一层</button><button data-order="down">下移一层</button><button data-order="top">置于顶层</button><button data-order="bottom">置于底层</button></div><select id="pe-overlap-select" aria-label="选择重叠段落"><option value="">选择重叠段落…</option></select></details><p class="pe-scope">修改范围：当前段落。接续后仅影响所选段落。</p></aside><aside class="pe-font-panel" hidden><div class="pe-panel-heading"><strong>选择字体</strong><button id="pe-close-font" aria-label="关闭字体选择">×</button></div><button id="pe-font-match">按原文字形推荐</button><p id="pe-font-evidence">缺字自动优先匹配原字体轮廓与字宽。</p><input id="pe-font-search" type="search" placeholder="搜索字体名称…" aria-label="搜索字体"><label>应用于<select id="pe-font-script"><option value="all">全部文字</option><option value="latin">英文字母与数字</option><option value="cjk">中文等非拉丁文字</option></select></label><div id="pe-font-list"></div><p>有选区时应用于选区；没有选区时用于后续输入。换行效果直接显示在原页。</p></aside><div class="pe-notice" hidden><span id="pe-warning"></span><button id="pe-accept">保留重叠</button><button id="pe-overflow">显示溢出并保留</button><label class="pe-session-warning"><input id="pe-warning-only" type="checkbox">本次仅标记</label></div><div class="pe-status-row"><span id="pe-font-source" title="当前字符的字体解析来源"></span><span id="pe-status" role="status" aria-live="polite"></span><button id="pe-resolve-font" hidden>选择整段替代字体</button><button id="pe-fallback" hidden>字体替代详情</button></div><aside id="pe-fallback-panel" class="pe-font-panel" hidden></aside>`;
    let fontCatalog = null,
      styleClipboard = null,
      lastConflicts = [],
      acceptedConflicts = "",
      ignoreConflicts = false,
      noticeOpen = false;
    const warningSummary = document.createElement("button");
    const fitText = document.createElement("button");
    fitText.id = "pe-fit-text";
    fitText.textContent = "缩放文字以适合框";
    fitText.title = "保留框尺寸，按比例缩小整段字号，最多缩小一半";
    fitText.hidden = true;
    bar.querySelector("#pe-overflow").before(fitText);
    warningSummary.id = "pe-warning-summary";
    warningSummary.className = "pe-warning-summary";
    warningSummary.hidden = true;
    bar.querySelector(".pe-status-row").append(warningSummary);
    warningSummary.addEventListener("click", () => {
      noticeOpen = !noticeOpen;
      updateWarnings(preview, lastConflicts);
    });
    function updateWarnings(res, conflicts = []) {
      if (!model) return;
      const warning = editWarnings(model, res, conflicts);
      const gs = displayGlyphs(model,res?.glyphs) || [],
        z = scale();
      let left = 0,
        top = 0,
        right = w,
        bottom = h;
      for (const g of gs) {
        left = Math.min(left, g.x);
        top = Math.min(top, g.y);
        right = Math.max(right, g.x + g.w);
        bottom = Math.max(bottom, g.y + g.h);
      }
      let hit = layer.querySelector(".page-edit-overflow-hit");
      if (!hit) {
        hit = document.createElement("div");
        hit.className = "page-edit-overflow-hit";
        layer.prepend(hit);
      }
      Object.assign(hit.style, {
        left: left * z + "px",
        top: top * z + "px",
        width: (right - left) * z + "px",
        height: (bottom - top) * z + "px",
      });
      warningSummary.hidden = !warning.messages.length;
      warningSummary.textContent = warning.pageClipped
        ? "页外内容 · 查看"
        : warning.frameOverset
          ? "文本框溢出 · 可继续"
          : model.characterWarning
            ? "字符待核对 · 查看"
            : warning.overlap
              ? `${warning.overlap} 处遮挡 · 可继续`
              : "结构提示 · 查看";
      warningSummary.title = warning.messages.join("；");
      warningSummary.classList.toggle("page-clipped", warning.pageClipped);
      warningSummary.setAttribute("aria-expanded", String(noticeOpen));
      bar.querySelector("#pe-warning").textContent =
        warning.messages.join("；");
      bar.querySelector(".pe-notice").hidden =
        !noticeOpen || !warning.messages.length || ignoreConflicts;
      bar.querySelector("#pe-accept").hidden = true;
      bar.querySelector("#pe-overflow").hidden =
        !warning.frameOverset && !warning.pageClipped;
      bar.querySelector("#pe-overflow").textContent = "定位输入末尾";
      fitText.hidden = !warning.frameOverset || !!model.frames || !!model.rotation ||
        model.writingMode?.startsWith("vertical") || !model.text.trim();
      return warning;
    }
    function sizeInk(res) {
      const b = res?.previewBounds || { width: w, height: h };
      ink.style.left = (100 * (b.x || 0)) / w + "%";
      ink.style.top = (100 * (b.y || 0)) / h + "%";
      ink.style.width = (100 * b.width) / w + "%";
      ink.style.height = (100 * b.height) / h + "%";
    }
    const fastFonts = new FastFonts(
      call,
      () => {
        if (!closed && model && !composing && fastReady && !showingPrecise)
          queue();
      },
      { preloadFallback: true },
    );
    let fastReady = false,
      precise = null,
      preciseTimer = null,
      preciseRunning = false,
      showingPrecise = false,
      collisionTimer = null;
    const fastInk = document.createElement("canvas");
    fastInk.className = "page-edit-fast";
    fastInk.hidden = true;
    const tools = document.createElement("div");
    tools.className = "pe-fast-tools";
    tools.innerHTML =
      '<span id="pe-direction-badge">横排 · 左→右</span><button id="pe-refine" disabled>后台精排中</button><button id="pe-keep-fast" hidden>保留快速排版</button><button id="pe-use-refined" hidden>应用精排</button>';
    bar.querySelector(".pe-status-row").append(tools);
    tools.hidden = true;
    bar.querySelector("#pe-cancel").disabled = true;
    const directionLabel = document.createElement("label");
    directionLabel.textContent = "书写方向";
    directionLabel.innerHTML +=
      '<select id="pe-writing-mode"><option value="horizontal-tb">横排 · 向下换行</option><option value="horizontal-rtl">横排 · 从右到左</option><option value="vertical-rl">竖排 · 向左换列</option><option value="vertical-lr">竖排 · 向右换列</option></select>';
    bar.querySelector(".pe-properties-grid").append(directionLabel);
    const input = document.createElement("textarea");
    input.className = "page-edit-input";
    input.setAttribute("aria-label", "当前页面段落文字");
    input.spellcheck = false;
    input.wrap = "off";
    const layer = document.createElement("div");
    layer.className = "page-edit-layer";
    const base = document.createElement("canvas");
    base.className = "page-edit-background";
    base.alt = "";
    base.draggable = false;
    base.hidden = true;
    const ink = document.createElement("img");
    ink.className = "page-edit-ink";
    ink.alt = "";
    ink.draggable = false;
    ink.hidden = true;
    const marks = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    marks.classList.add("page-edit-marks");
    marks.setAttribute("viewBox", `0 0 ${w} ${h}`);
    const caret = document.createElement("div");
    caret.className = "page-edit-caret pixel-caret";
    caret.hidden = true;
    const hits = document.createElement("div");
    hits.className = "page-edit-hits";
    const frame = document.createElement("div");
    frame.className = "page-edit-frame";
    frame.hidden = true;
    const handles=frameHandles.map(edge=>{
      const handle=document.createElement("button");
      handle.className="page-edit-grip"+(edge==="se" ? " page-edit-resize" : "");
      handle.dataset.edge=edge;
      handle.tabIndex=-1;
      handle.title="拖动调整文本框，按住 Ctrl 保持宽高比";
      handle.style.left=edge.includes("w") ? "0%" : edge.includes("e") ? "100%" : "50%";
      handle.style.top=edge.includes("n") ? "0%" : edge.includes("s") ? "100%" : "50%";
      frame.append(handle);
      return handle;
    });
    const resize=handles[frameHandles.indexOf("se")];
    const edges=["n","e","s","w"].map(side=>{
      const edge=document.createElement("button");
      edge.className="page-edit-edge";
      edge.dataset.side=side;
      edge.tabIndex=-1;
      edge.title="移动文本框";
      frame.prepend(edge);
      return edge;
    });
    const move = document.createElement("button");
    move.className = "page-edit-move";
    move.title =
      "拖动移动文本框 · Shift 水平/垂直约束 · 方向键 1 pt / Shift 10 pt";
    move.setAttribute("aria-label", "移动文本框");
    move.innerHTML = '<i data-icon="move"></i>';
    icons(move);
    frame.append(move);
    const composition = document.createElement("span");
    composition.className = "page-edit-composition";
    composition.hidden = true;
    // Only the paragraph is transformed. Keep its neighbours, hover
    // targets, the collision overlay and the page itself in page space.
    const content=document.createElement("div");
    content.className="page-edit-content";
    content.append(ink,fastInk,marks,input,composition,caret);
    layer.append(base,content,hits,frame);
    const collisionMarks = document.createElementNS(marks.namespaceURI, "svg");
    collisionMarks.classList.add("page-edit-collisions");
    collisionMarks.setAttribute("viewBox", `0 0 ${w} ${h}`);
    layer.append(collisionMarks);
    const signal = new AbortController(),
      listen = (el, type, fn, opts = {}) =>
        el.addEventListener(type, fn, { ...opts, signal: signal.signal });
    const zoomPicker = document.querySelector("#zoom");
    const frameTools=installFrameTools({
      bar,frame,layer,viewport:surface.host,listen,current:()=>model,point,scale,userUnit:S.info.pages[page-1].userUnit,
      enabled:()=>!closed && !busy && !composing && !!model,
      toggle:togglePanel,close:closePanel,undo:restoreDraftHistory,
      commit(pose,record,fields,original) {
        if (record) remember();
        setFramePose(model,pose);
        model.growth="fixed";
        model.editedFrame=true;
        if (original) {
          for (const key of ["growth","editedFrame"]) {
            if (original[key]===undefined) delete model[key];
            else model[key]=original[key];
          }
        }
        if (fields) showFields();
        else positionFrame();
        queue();
      },
    });
    let resumeAfterZoom = false;
    listen(document, "mousedown", (event) => {
      if (event.button !== 0) return;
      if (event.target === zoomPicker) {
        resumeAfterZoom = document.activeElement === input;
        return;
      }
      if (event.target.closest?.("#zoom")) return;
      resumeAfterZoom = false;
      if (document.activeElement !== input) return;
      const button = event.target.closest?.("button");
      const action = button?.dataset.action || button?.dataset.ribbonCommand;
      if (["zoom-in", "zoom-out", "fit", "width", "actual"].includes(action))
        event.preventDefault();
    });
    listen(zoomPicker, "change", () => {
      if (resumeAfterZoom) requestAnimationFrame(() => {
        // Chromium restores the SELECT's focus when its option popup closes.
        if (!closed && model && [zoomPicker, document.body].includes(document.activeElement))
          input.focus({ preventScroll: true });
      });
      resumeAfterZoom = false;
    }, { capture: true });
    listen(zoomPicker, "keydown", (event) => {
      if (event.key === "Escape" || event.key === "Tab") resumeAfterZoom = false;
    });
    document
      .querySelectorAll("[data-flow-target]")
      .forEach((button) =>
        button.addEventListener(
          "click",
          () => bar.querySelector("#" + button.dataset.flowTarget)?.click(),
          { signal: signal.signal },
        ),
      );
    const readParagraph=document.createElement("button");
    let recognizing=false;
    readParagraph.id="pe-recognize";
    readParagraph.hidden=true;
    readParagraph.textContent="识别本段";
    readParagraph.title="从原页图像重新识别本段文字，可修正乱码";
    bar.querySelector("#pe-resolve-font").before(readParagraph);
    listen(readParagraph,"click",()=>guarded(async()=>{
      if (!model || composing || busy || activationRunning || readParagraph.disabled) return;
      const region=paragraphRegion(model,result);
      if (!region) return;
      const rev=revision, activeId=id, target=model;
      const current=()=>!closed && !busy && !activationRunning && id===activeId &&
        target===model && revision===rev && source===S.bytes;
      recognizing=readParagraph.disabled=true;
      readParagraph.textContent="正在识别…";
      try {
        const recognized=await call("ocr",{page,region,dpi:260,threads:3,skipText:false,paragraphPreview:true,
          paragraphSelection:paragraphSelection(model,result)});
        if (!current()) return;
        const review=needsTranscription(model)?{model,request:call,pageBox:result.pageBox}:null;
        reviewParagraph(ctx,recognized,(text,draft)=>{
          if (!current()) {toast("段落已更改，请重新识别");return;}
          if (text===model.text&&!draft) {input.focus({preventScroll:true});return;}
          remember();
          pendingEdit=null;
          const range={start:0,end:model.text.length};
          input.value=text;
          input.setSelectionRange(text.length,text.length);
          if(draft)model=draft;
          else applyTextChange(range);
          delete model.fastLayout;
          showFields();
          queue();
          input.focus({preventScroll:true});
        },review);
      } finally {
        recognizing=false;
        readParagraph.disabled=activationRunning;
        readParagraph.textContent="识别本段";
      }
    }));
    listen(bar.querySelector("#pe-resolve-font"), "click", () => {
      if (!model) return;
      input.setSelectionRange(0, input.value.length);
      bar.querySelector("#pe-font-script").value = "all";
      if (bar.querySelector(".pe-font-panel").hidden) bar.querySelector("#pe-font").click();
      else bar.querySelector("#pe-font-search").focus();
    });
    const status = (text, bad = false) => {
      bar.querySelector("#pe-status").textContent = text;
      bar.querySelector("#pe-status").title = text;
      bar.querySelector("#pe-status").classList.toggle("error", bad);
    };
    const structure = document.createElement("details");
    structure.className = "pe-structure";
    structure.innerHTML = `<summary>结构与文本链</summary><div class="pe-properties-grid"><label>区域类型<select id="pe-region-kind"><option value="text">正文</option><option value="title">标题</option><option value="caption">图注</option></select></label><label>所属栏<input id="pe-region-column" type="number" min="1" value="1"></label><label>阅读顺序<input id="pe-region-order" type="number" min="1" value="1"></label><label class="check"><input id="pe-region-lock" type="checkbox" checked>锁定人工结构</label></div><div class="pe-object-tools"><button id="pe-merge">合并段落</button><button id="pe-split">在光标处拆分</button><button id="pe-structure-save">保存结构纠正</button><button id="pe-structure-reset">恢复自动结构</button></div><ol id="pe-chain-list"></ol><p class="hint">拆分会先显示两个结果；确认后整批提交，可撤销。结构随工程与恢复草稿保存。</p>`;
    bar.querySelector(".pe-properties").append(structure);
    const chainList = () => {
      const list = bar.querySelector("#pe-chain-list");
      list.replaceChildren();
      (model?.frames || []).forEach((f, i) => {
        const li = document.createElement("li");
        li.textContent = `框 ${i + 1} · ${Math.round(f.x)}, ${Math.round(f.y)} · ${Math.round(f.width)} × ${Math.round(f.height)} `;
        for (const [label, delta] of [
          ["上移", -1],
          ["下移", 1],
        ]) {
          const b = document.createElement("button");
          b.textContent = label;
          b.disabled = i + delta < 0 || i + delta >= model.frames.length;
          b.onclick = () => {
            remember();
            [model.frames[i], model.frames[i + delta]] = [
              model.frames[i + delta],
              model.frames[i],
            ];
            chainList();
            queue();
          };
          li.append(b);
        }
        if (i) {
          const b = document.createElement("button");
          b.textContent = "在此断开";
          b.onclick = () =>
            guarded(async () => {
              await reflow();
              const g = preview.glyphs.find(
                (g) =>
                  g.x >= f.x - 1 &&
                  g.x < f.x + f.width &&
                  g.y >= f.y - 1 &&
                  g.y < f.y + f.height,
              );
              if (!g) throw Error("此框没有文字，请先调整文本链");
              await splitCurrent(g.start);
            });
          li.append(b);
        }
        list.append(li);
      });
    };
    async function splitCurrent(at) {
      if (!model) return;
      await reflow();
      const parts = splitModel(model, at, preview?.glyphs || []),
        layouts = [];
      for (const part of parts) {
        const r = await window.desktop.flowLayout(part);
        if (r.overflow || !r.mappingComplete)
          throw Error(
            "拆分后的文本框容不下全部文字，请先扩大范围或换一个拆分位置",
          );
        layouts.push(r);
      }
      const dlg = document.createElement("dialog");
      dlg.className = "split-flow-preview";
      const title = document.createElement("h2");
      title.textContent = "确认拆分为两个独立段落";
      dlg.append(title);
      parts.forEach((p, i) => {
        const text = document.createElement("p");
        text.setAttribute("translate", "no");
        text.textContent = `${i + 1}. ${p.text}`;
        dlg.append(text);
      });
      const cancel = document.createElement("button");
      cancel.textContent = "取消";
      cancel.onclick = () => {
        dlg.close();
        dlg.remove();
      };
      dlg.append(cancel);
      const ok = document.createElement("button");
      ok.className = "primary";
      ok.textContent = "确认拆分";
      ok.onclick = () =>
        guarded(async () => {
          ok.disabled = true;
          try {
            const edits = (S.nativeEdits || []).filter((e) => e.id !== id);
            parts.forEach((part, i) =>
              edits.push({
                id: i ? crypto.randomUUID() : id,
                page,
                type: "flow",
                index: null,
                sources: clone(part.sources),
                model: part,
                fragment: layouts[i].fragment,
                ink: layouts[i].glyphs,
              }),
            );
            await refreshNative(edits, S.ocr || [], S.ocrReference);
            commit(clone(S.nodes), { nativeEdits: edits });
            cancelDraft(true, true);
            dlg.close();
            dlg.remove();
            mount();
          } finally {
            ok.disabled = false;
          }
        });
      dlg.append(ok);
      document.body.append(dlg);
      dlg.addEventListener("cancel", () => dlg.remove());
      dlg.showModal();
    }
    listen(bar.querySelector("#pe-merge"), "click", () => {
      if (!model) {
        status("先选择第一段");
        return;
      }
      linkMode = "merge";
      hits.style.pointerEvents = "auto";
      status("点击要合并的另一段：保留字符样式，合并为一个范围");
    });
    listen(bar.querySelector("#pe-split"), "click", () =>
      guarded(() => splitCurrent(input.selectionStart)),
    );
    listen(bar.querySelector("#pe-structure-save"), "click", () =>
      guarded(async () => {
        if (!model) return;
        const corrections = clone(S.structures || []),
          sources = clone(model.sources);
        const key =
          sources.map((s) => s.index + ":" + s.signature).join("|") || id;
        const entry = {
          page,
          key,
          sources,
          model: clone({ ...model, fastLayout: undefined }),
          kind: bar.querySelector("#pe-region-kind").value,
          column: +bar.querySelector("#pe-region-column").value,
          order: +bar.querySelector("#pe-region-order").value,
          locked: bar.querySelector("#pe-region-lock").checked,
        };
        if (
          !Number.isInteger(entry.column) ||
          entry.column < 1 ||
          !Number.isInteger(entry.order) ||
          entry.order < 1
        )
          throw Error("栏与顺序须为正整数");
        entry.model.structureLocked = entry.locked;
        if (S.flowDraftDirty) await finish(false);
        commit(clone(S.nodes), {
          structures: [
            ...corrections.filter((c) => c.page !== page || c.key !== key),
            entry,
          ],
        });
        status("结构纠正已保存；重新识别时保留锁定范围");
      }),
    );
    listen(bar.querySelector("#pe-structure-reset"), "click", () => {
      if (!model) return;
      const ids = new Set(model.sources.map((s) => s.index));
      commit(clone(S.nodes), {
        structures: (S.structures || []).filter(
          (c) => c.page !== page || !c.sources.some((s) => ids.has(s.index)),
        ),
      });
      status("已恢复自动结构；退出本段后重新选择");
    });
    // renderFast() writes styles between several scale() reads; each read
    // would force a synchronous layout. The layer size cannot change inside
    // one renderFast() call, so it pins the value for its duration.
    let pinnedScale = null;
    function scale() {
      if (pinnedScale != null) return pinnedScale;
      return (
        layer.getBoundingClientRect().width /
          (turn(surface.rotation(page)) % 180 ? h : w) || 1
      );
    }
    function point(e) {
      const r = layer.getBoundingClientRect(),
        z = scale();
      return displayToPage(
        (e.clientX - r.left) / z,
        (e.clientY - r.top) / z,
        w,
        h,
        surface.rotation(page),
      );
    }
    function positionLayer() {
      const shell = layer.parentElement;
      if (!shell) return;
      const angle = turn(surface.rotation(page)),
        z = shell.clientWidth / (angle % 180 ? h : w);
      layer.style.width = w * z + "px";
      layer.style.height = h * z + "px";
      layer.style.transformOrigin = "0 0";
      layer.style.transform =
        "matrix(" + pageTransform(w * z, h * z, angle).join(",") + ")";
    }
    function mount() {
      if (closed) return;
      if (S.bytes !== source) {
        destroy();
        return;
      }
      const shell = surface.entries.get(page)?.shell;
      if (shell && layer.parentElement !== shell) {
        shell.append(layer);
        if (model && (!busy || firstBackground?.id === id) && document.activeElement === document.body)
          input.focus({ preventScroll: true });
      }
      if (!bar.isConnected)
        surface.host.parentElement.insertBefore(bar, surface.host);
      document.body.classList.add("page-edit-mode");
      document
        .querySelector('[data-action="flow-edit"]')
        ?.setAttribute("aria-pressed", "true");
      positionLayer();
      positionFrame();
    }
    const observer = new MutationObserver(() => {
      if (!closed && layer.parentElement !== surface.entries.get(page)?.shell)
        mount();
    });
    observer.observe(surface.host, { childList: true, subtree: true });
    const resizeObserver = new ResizeObserver((entries) => {
      if (closed || !layer.isConnected) return;
      fitPanels();
      positionLayer();
      positionFrame();
      if (fastReady && preview?.version === 1 && !showingPrecise && !fastInk.hidden)
        fastFonts.paint(
          fastInk,
          preview,
          w,
          h,
          paintScale(),
          model.allowOverflow ? null : model.frame,
        );
      // Zoom keeps the pointer's PDF position anchored. Updating the caret
      // must not pull the view away from that anchor.
      selection(!entries.some(entry => entry.target === layer));
      clearTimeout(backgroundTimer);
      backgroundTimer = setTimeout(() => guarded(paintBackground), 100);
    });
    resizeObserver.observe(surface.host);
    resizeObserver.observe(bar);
    // A zoom can replace the page shell without resizing the host or toolbar.
    // The layer follows that replacement, including fit-width and wheel zoom.
    resizeObserver.observe(layer);
    function fitPanels() {
      bar.style.setProperty(
        "--pe-panel-height",
        Math.max(
          0,
          window.innerHeight - bar.getBoundingClientRect().bottom - 26,
        ) + "px",
      );
    }
    function paintScale() {
      const {scaleX,scaleY}=model?.frameTransform||unitTransform;
      return scale()*Math.max(1,scaleX,scaleY);
    }
    function frameStyle(el,m) {
      const t=m.frameTransform;
      el.style.transform=t?"rotate("+t.angle+"deg) skewX("+t.skew+"deg)":"";
    }
    function positionFrame() {
      if (!model) return;
      const f=frameBox(model);
      const t=model.frameTransform||unitTransform;
      if (model.frameTransform) {
        const matrix=frameMatrix(model),z=scale();
        matrix[4]*=z;
        matrix[5]*=z;
        content.style.transform="matrix("+matrix.join(",")+")";
      } else content.style.transform="";
      frameTools.refresh(model);
      frame.classList.toggle("in-cell", !!model.cell);
      for (const handle of handles) {
        const edge=handle.dataset.edge;
        handle.hidden=!!model.frames || (!!model.cell && (edge!=="se" || !!model.cell.inferred));
        handle.style.cursor=handleCursor(edge,turn(surface.rotation(page))+t.angle);
      }
      for (const edge of edges) edge.hidden=!!model.cell || !!model.frames;
      frame.style.cssText = `left:${(100 * f.x) / w}%;top:${(100 * f.y) / h}%;width:${(100 * f.width) / w}%;height:${(100 * f.height) / h}%`;
      frameStyle(frame,model);
    }
    function tableRows(extra = model) {
      const rows = new Map();
      for (const e of [
        ...(S.nativeEdits || []).filter((e) => e.page === page && e.id !== id),
        ...(extra ? [{ model: extra }] : []),
      ]) {
        const g = e.model?.tableGrowth;
        if (!g) continue;
        const key = g.tableId + ":" + g.y;
        if (g.delta > (rows.get(key)?.delta || 0)) rows.set(key, g);
      }
      return [...rows.values()];
    }
    function positioned(m, rows = tableRows()) {
      if (!m.cell) return m;
      const b = m.tableBaseCell || m.cell.bounds,
        f = m.tableBaseFrame || m.frame,
        gs = rows.filter((g) => g.tableId === m.cell.tableId);
      const shift = gs
          .filter((g) => g.y <= b[1] + 0.5)
          .reduce((v, g) => v + g.delta, 0),
        extra = gs
          .filter((g) => g.y > b[1] + 0.5 && g.y <= b[3] + 0.5)
          .reduce((v, g) => v + g.delta, 0);
      return {
        ...m,
        tableBaseFrame: f,
        tableBaseCell: b,
        frame: { ...f, y: f.y + shift, height: f.height + extra },
        cell: { ...m.cell, bounds: [b[0], b[1] + shift, b[2], b[3] + shift + extra] },
      };
    }
    async function arrangedEdits(edits) {
      const gs = new Map();
      for (const e of edits) {
        const g = e.page === page && e.model?.tableGrowth;
        if (g) {
          const k = g.tableId + ":" + g.y;
          if (g.delta > (gs.get(k)?.delta || 0)) gs.set(k, g);
        }
      }
      for (let i = 0; i < edits.length; i++) {
        const e = edits[i];
        if (e.page === page && e.model?.cell) {
          const m = positioned(e.model, [...gs.values()]);
          if (JSON.stringify(m.frame) !== JSON.stringify(e.model.frame)) {
            const r = await window.desktop.flowLayout(m);
            if (r.overflow)
              throw Error("表格行高调整后仍有文字溢出，请调整布局");
            edits[i] = { ...e, model: m, fragment: r.fragment, ink: r.glyphs };
          }
        }
      }
      return edits;
    }
    function tableObstacles(current) {
      const rows = tableRows(current);
      const move = (b) => {
        const gs = rows.filter(
          (g) =>
            b[0] >= g.bounds[0] - 2 &&
            b[2] <= g.bounds[2] + 2 &&
            b[1] >= g.bounds[1] - 2 &&
            b[3] <= g.bounds[3] + 2,
        );
        return [
          b[0],
          b[1] +
            gs
              .filter((g) => b[1] >= g.y - 0.5)
              .reduce((v, g) => v + g.delta, 0),
          b[2],
          b[3] +
            gs
              .filter((g) => b[3] >= g.y - 0.5)
              .reduce((v, g) => v + g.delta, 0),
        ];
      };
      const objects = result.objects.map((o) => {
        const b = move([
          o.bounds[0],
          h - o.bounds[3],
          o.bounds[2],
          h - o.bounds[1],
        ]);
        return { ...o, bounds: [b[0], h - b[3], b[2], h - b[1]] };
      });
      const edits = (S.nativeEdits || []).map((e) => {
        if (e.page !== page || !e.model?.cell) return e;
        const p = positioned(e.model, rows),
          dy = p.frame.y - e.model.frame.y;
        return {
          ...e,
          model: p,
          ink: e.ink?.map((g) => ({ ...g, y: g.y + dy })),
        };
      });
      return { objects, edits };
    }
    function candidateButtons() {
      const buttons = document.createDocumentFragment();
      const guideTargets=[];
      const rows = tableRows();
      const edits = (S.nativeEdits || []).filter((e) => e.page === page);
      // An empty cell has no source text index. While it is active or has
      // a pending edit, the blank candidate must not remain focusable behind
      // the replacement. Keep unrelated paragraphs in the same cell.
      const occupiedCells = new Set(
        edits.filter((e) => e.type === "flow" && !e.tableModel && e.model?.cell)
          .map((e) => e.model.cell.id),
      );
      if (model?.cell) occupiedCells.add(model.cell.id);
      const used = new Set(
        edits
          .filter((e) => e.type === "flow")
          .flatMap((e) => e.sources.map((s) => s.index)),
      );
      const add = (f, text, fn, disabled = false, cell = null, placed=null) => {
        if (placed?.frameTransform) f=frameBox(placed);
        if (cell) {
          const [x,y,right,bottom] = cell.bounds;
          f = {x,y,width:right-x,height:bottom-y};
        }
        guideTargets.push(placed?.frameTransform ? frameBoundsOnPage(placed) : f);
        const el = document.createElement("button");
        el.className = "page-edit-hit";
        el.title = disabled || text;
        el.setAttribute("aria-label", text.slice(0, 100));
        el.style.cssText = `left:${(100 * f.x) / w}%;top:${(100 * f.y) / h}%;width:${(100 * f.width) / w}%;height:${(100 * f.height) / h}%`;
        if (placed?.frameTransform) frameStyle(el,placed);
        if (disabled) el.classList.add("unavailable");
        if (cell) {
          el.classList.add("table-cell-hit");
          el.dataset.cellId = cell.id;
          el.title = `表格 · 第 ${cell.row + 1} 行，第 ${cell.column + 1} 列 · ${text || "空单元格"}`;
          el.setAttribute("aria-label", el.title);
        }
        el.onclick = (e) =>
          guarded(async () => {
            e.stopPropagation();
            if (disabled) {
              status(disabled, true);
              return;
            }
            await fn(e);
          });
        buttons.append(el);
      };
      const corrections = (S.structures || []).filter(
        (c) =>
          c.page === page &&
          c.locked &&
          c.sources.every((s) =>
            result.objects.some(
              (o) => o.index === s.index && o.signature === s.signature,
            ),
          ),
      );
      const corrected = new Set(
        corrections.flatMap((c) => c.sources.map((s) => s.index)),
      );
      const automatic = corrected.size
        ? pageCandidates(
            result.objects.filter((o) => !corrected.has(o.index)),
            w,
            h,
            ai.regions || [],
            result.tables || [],
            {includeGrids:layer.classList.contains("show-table-cells")},
          )
        : candidates;
      [
        ...automatic.filter(
          (c) => !c.model.sources.some((s) => corrected.has(s.index)),
        ),
        ...corrections
          .sort((a, b) => a.order - b.order)
          .map((c) => ({ model: c.model, original: c.model.frame })),
      ]
        .filter(
          (c) =>
            !(c.model.cell && !c.model.sources.length && occupiedCells.has(c.model.cell.id)) &&
            !c.model.sources.some(
              (s) =>
                used.has(s.index) ||
                model?.sources.some((a) => a.index === s.index),
            ),
        )
        .forEach((candidate) => {
          const c = movedRubyCandidate(candidate, edits);
          const m = positioned(c.model, rows);
          const review=hasSourceShapes(m)&&needsTranscription(m);
          add(
            c.original,
            m.requiresOCR ? "位图文字，点击识别并核对" : review ? "原字体缺少文字映射，点击核对原字形" : m.text,
            (e) => m.requiresOCR||review ? readEncodedLine(m,review) : activate(m, null, e),
            c.reason,
            m.cell,
            m,
          );
        });
      edits
        .filter(
          (e) => e.type === "flow" && !e.tableModel && e.model && e.id !== id,
        )
        .forEach((e) =>
          add(
            e.model.frame,
            e.model.text,
            (q) => activate(e.model, e.id, q),
            false,
            e.model.cell,
            e.model,
          ),
        );
      hits.replaceChildren(buttons);
      frameTools.targets(guideTargets);
    }
    function fieldScale(key) {
      const t=model?.frameTransform||unitTransform;
      if (["charSpacing","firstIndent"].includes(key)) return t.scaleX;
      if (["size","paragraphBefore","paragraphGap"].includes(key)) return t.scaleY;
      return 1;
    }
    function showFields() {
      if (model) {
        tools.hidden = false;
        bar.querySelector("#pe-cancel").disabled = false;
        input.dir = model.direction === "rtl" ? "rtl" : "ltr";
        bar.querySelector("#pe-writing-mode").value =
          model.direction === "rtl" ? "horizontal-rtl" : model.writingMode || "horizontal-tb";
        bar.querySelector("#pe-direction-badge").textContent =
          model.writingMode?.startsWith("vertical")
            ? "竖排 · " +
              (model.writingMode === "vertical-lr" ? "向右换列" : "向左换列")
            : `横排 · ${model.direction === "rtl" ? "右→左" : "左→右"}${model.rotation ? " · 旋转 " + model.rotation + "°" : ""}`;
      }
      if (!model) return;
      for (const [key, name] of [
        ["size", "size"],
        ["lineHeight", "leading"],
        ["charSpacing", "spacing"],
        ["color", "color"],
        ["align", "align"],
        ["columns", "columns"],
        ["firstIndent", "indent"],
        ["paragraphBefore", "before"],
        ["paragraphGap", "after"],
      ])
        bar.querySelector("#pe-" + name).value = [
          "size",
          "lineHeight",
          "charSpacing",
        ].includes(key)
          ? +((model[key] || 0)*fieldScale(key)).toFixed(2)
          : typeof model[key]==="number" ? +(model[key]*fieldScale(key)).toFixed(3) : (model[key] ?? 0);
      for (const k of ["bold", "italic"])
        bar.querySelector("#pe-" + k).setAttribute("aria-pressed", !!model[k]);
      bar.querySelector("#pe-font").textContent =
        fontLabel(model.fontName) || "内置替代字体";
      readParagraph.hidden=!model.sources?.length;
      readParagraph.classList.toggle("recommended",suspectEncoding(model.text));
      bar.querySelector("#pe-resolve-font").hidden = !(model.runs?.length
        ? model.runs.some(
            (r) => r.fontResolution === "unresolved" && !r.fontKey,
          )
        : model.fontResolution === "unresolved" && !model.fontKey);
      bar.querySelector("#pe-font").title =
        (model.fontKey
          ? "已匹配原文嵌入字体："
          : "原字体不可复用，请选择替代字体：") +
        (model.fontName || "Noto Sans SC");
      bar.querySelector("strong").textContent = model.cell
        ? "表格编辑"
        : "页面编辑";
      bar.querySelector("#pe-layout-mode").value =
        model.layoutMode || "preserve";
      bar.querySelector("#pe-growth").value = model.growth || "auto";
      bar.querySelector("#pe-growth-reason").textContent =
        model.growth && model.growth !== "auto"
          ? {
              down: "手动：保持栏宽，向下增加高度",
              right: "手动：保持左侧位置，向右增加宽度",
              fixed: "手动：保留框尺寸，溢出由你决定",
            }[model.growth]
          : `自动预选 → ${{ down: "向下", right: "向右", fixed: "固定文本框" }[model.growthDirection || "down"]} · ${model.growthReason || ""}`;
      bar.querySelector("#pe-columns").disabled = !!model.cell;
      bar.querySelector("#pe-link").disabled = !!model.cell;
      bar.querySelector("#pe-page-layer").value = model.behindPage
        ? "below"
        : "above";
      bar.querySelector("#pe-page-layer").disabled = !!model.cell;
      const box=frameBox(model);
      bar.querySelectorAll("[data-frame]").forEach((e) => {
        e.value = +box[e.dataset.frame].toFixed(2);
        e.disabled =
          !!model.frames ||
          !!model.cell?.inferred ||
          (!!model.cell && e.dataset.frame !== "height");
      });
      move.hidden = !!model.cell || !!model.frames;
      resize.title = model.cell
        ? "拖动增加行高，同一行及后续行同步调整"
        : "拖动调整文本框，按住 Ctrl 保持宽高比";
      frame.hidden = false;
      chainList();
      positionFrame();
    }
    let firstBackground = null, committedInk = null;
    async function readEncodedLine(candidate,review) {
      if (recognizing || busy || composing || activationRunning) return;
      const region = paragraphRegion(candidate, result);
      if (!region) return;
      const currentRevision = revision, currentId = id;
      const current = () => !closed && source === S.bytes && revision === currentRevision &&
        id === currentId && !busy && !activationRunning;
      status("正在识别…");
      recognizing = readParagraph.disabled = true;
      try {
        const recognized = await call("ocr", {page,region,dpi:260,threads:3,skipText:false,paragraphPreview:true,
          paragraphSelection:paragraphSelection(candidate,result),maskBoxes:candidate.maskBoxes});
        if (!current()) return;
        status("核对段落文字");
        reviewParagraph(ctx, recognized, (value,transcribed) => guarded(async () => {
          if (!current()) { toast("段落已更改，请重新识别"); return; }
          const draft = transcribed || reviewedBitmapText(candidate, value, recognized.diagnostics?.maskFont, paragraphText(recognized.blocks));
          await activate(draft, null, null, true);
        }),review?{model:candidate,request:call,pageBox:result.pageBox}:null);
      } finally {
        recognizing = false;
        readParagraph.disabled = activationRunning;
      }
    }
    let pendingActivation = null,
      activationTask = null,
      finishTask = null,
      activationRunning = false,
      activationTimer = null;
    function activate(m, flowId, e, reviewed = false) {
      // Retain the document-space click while background preparation may scroll.
      if (e && Number.isFinite(e.clientX)) {
        const p = localPoint(m,point(e));
        e = { pdfX: p.x, pdfY: p.y };
      }
      return new Promise((resolve, reject) => {
        pendingActivation?.resolve(false);
        pendingActivation = { m, flowId, e, reviewed, resolve, reject };
        status("已选择段落，正在准备编辑…");
        drainActivation();
      });
    }
    function drainActivation() {
      clearTimeout(activationTimer);
      if (closed) {
        pendingActivation?.resolve(false);
        pendingActivation = null;
        return;
      }
      if (!pendingActivation) return;
      if (busy || composing || activationRunning || finishTask) {
        activationTimer = setTimeout(drainActivation, 30);
        return;
      }
      const intent = pendingActivation;
      pendingActivation = null;
      activationRunning = true;
      const formatPanels = bar.querySelectorAll(
        ".pe-primary, .pe-properties, .pe-font-panel, .pe-transform-panel",
      );
      for (const panel of formatPanels) panel.inert = true;
      bar.querySelector("#pe-resolve-font").disabled = true;
      readParagraph.disabled=true;
      const task = activateNow(intent.m, intent.flowId, intent.e, intent.reviewed);
      activationTask = task;
      task
        .then(intent.resolve, intent.reject)
        .finally(() => {
          if (activationTask === task) activationTask = null;
          activationRunning = false;
          for (const panel of formatPanels) panel.inert = false;
          bar.querySelector("#pe-resolve-font").disabled = false;
          readParagraph.disabled=recognizing;
          if (!closed) input.disabled = false;
          drainActivation();
        });
    }
    async function activateNow(m, flowId, e, reviewed) {
      if (linkMode && model && !flowId) {
        if (m.cell || model.cell) {
          status("单元格独立编辑，Tab 可切换下一格");
          return;
        }
        remember();
        model = joinModels(model, m, linkMode === "chain");
        linkMode = false;
        bar.querySelector("#pe-link").setAttribute("aria-pressed", "false");
        input.value = model.text;
        await prepareBackground();
        showFields();
        queue();
        return;
      }
      if (m.directionSupported === false)
        throw Error("此阅读方向或倾斜角度尚不支持可靠编辑，原文已保留");
      if (model) await finish(false, false, true);
      if (closed) return false;
      // Candidate hit regions borrow immutable page evidence. Only the active
      // draft needs its own editable frame, sources and style runs.
      model = clone(positioned(m, tableRows(null)));
      // A previous stacking decision applies only to the committed version.
      delete model.acceptPaintOrder;
      model.allowOverflow = true;
      model.text = model.text.replace(/\r\n?/g, "\n");
      id = flowId || crypto.randomUUID();
      if (!model.growthDirection) {
        const suggested = suggestGrowth(
          model,
          result.objects,
          ai.regions || [],
          S.nativeEdits || [],
          page,
          id,
        );
        model.growthDirection = suggested.direction;
        model.growthReason = suggested.reason;
      }
      model.growth ||= "fixed";
      frameTools.begin(model);
      delete model.typingStyle;
      setInitial();
      if (reviewed) {
        // The user confirmed the transcription. The source has no reliable
        // Unicode text, so Apply must persist it even without a new keystroke.
        initial = JSON.stringify({ ...model, text: "" });
        S.flowDraftDirty = true;
        window.desktop?.setDirty?.(true);
        ctx.scheduleRecovery?.();
      }
      history = [];
      future = [];
      preview = null;
      validRevision = -1;
      input.value = model.text;
      candidateButtons();
      showFields();
      const activeId = id;
      const activationRevision = revision;
      const activationSelection = [input.selectionStart, input.selectionEnd];
      fastReady = false;
      precise = null;
      showingPrecise = false;
      const fast = canFast(model);
      bar.querySelector("#pe-refine").hidden = !fast || model.layoutMode === "reflow";
      // A saved paragraph may have different glyphs from originalLayout.
      // Give it focus immediately using its committed positions. Waiting for
      // the new backdrop used to send a quick End key to the document.
      const previous = flowId && fast && !model.cell && !model.rotation &&
        !model.writingMode?.startsWith("vertical") &&
        S.nativeEdits?.find(e => e.id === flowId && e.page === page && e.type === "flow");
      committedInk = previous?.ink?.length && previous.model?.fastLayout?.text === model.text
        ? { frame: previous.model.frame, glyphs: previous.model.fastLayout.glyphs || previous.ink, anchors: previous.model.fastLayout.anchors }
        : null;
      const originalPreview = !!committedInk || (!flowId && model.originalLayout?.text === model.text);
      const stage = originalPreview && fast && !model.cell && !model.rotation &&
        !model.writingMode?.startsWith("vertical") && (committedInk || model.originalLayout?.glyphs?.length)
        ? { id: activeId, revision, task: null, error: "" }
        : null;
      if (stage) {
        firstBackground = stage;
        showSourceInk();
        input.disabled = false;
        focusAtClick(e, activationSelection);
      }
      const backgroundReady = stage ? ensureFirstBackground(stage) : prepareBackground();
      const fontsReady = fast
          ? fastFonts
              .prepare(model)
              .then(() => {
                if (id === activeId && revision === activationRevision)
                  fastReady = true;
              })
              .catch((e) => {
                if (id !== activeId || revision !== activationRevision) return;
                fastReady = false;
                const button = bar.querySelector("#pe-refine");
                button.textContent = "快速字体不可用";
                button.title = e.message;
                status("原文字位已保留；快速字体不可用：" + e.message, true);
              })
          : Promise.resolve();
      // The original PDF already paints every untouched glyph. Accept focus and
      // input as soon as the clean backdrop is safe to display on the first edit.
      if (originalPreview) await backgroundReady;
      else await Promise.all([backgroundReady, fontsReady]);
      if (
        closed ||
        !model ||
        id !== activeId ||
        revision !== activationRevision ||
        composing
      )
        return false;
      if (fastReady) {
        renderFast();
        schedulePrecise();
      } else if (originalPreview) {
        showSourceInk();
        if (fast) void fontsReady.then(() => {
          if (closed || id !== activeId || revision !== activationRevision || !fastReady || composing) return;
          renderFast();
          schedulePrecise();
        });
      } else await reflow();
      if (closed || !model || id !== activeId) return false;
      input.disabled = false;
      if (!stage) focusAtClick(e, activationSelection);
      else selection();
    }
    function showSourceInk() {
      // Activation displays the original PDF, even when a rare glyph needs
      // fallback on subsequent edits. Do not change cell geometry just to focus.
      const original = committedInk || model.originalLayout,
        dx = model.frame.x - original.frame.x,
        dy = model.frame.y - original.frame.y;
      preview = {
        glyphs: original.glyphs.map((g) => ({
          ...g,
          x: g.x + dx,
          y: g.y + dy,
          originX: g.originX + dx,
          baseline: g.baseline + dy,
          size: g.style?.size || model.size,
        })),
        anchors: !dx && !dy ? original.anchors || [] : [],
        overflow: false,
        mappingComplete: true,
        layoutMode: "原始字位",
      };
      validRevision = revision;
      base.hidden = true;
      ink.hidden = true;
      fastInk.hidden = true;
      status(`原始字位完成 · ${model.text.length} 字符`);
    }
    function focusAtClick(e, activationSelection) {
      // Font/background preparation can finish after the user has already
      // opened the font picker or selected a range. Keep that newer intent.
      if (
        !bar.contains(document.activeElement) &&
        input.selectionStart === activationSelection[0] &&
        input.selectionEnd === activationSelection[1]
      ) {
        input.focus({ preventScroll: true });
        const offset = e
          ? hitOffset(preview?.glyphs || [], e.pdfX, e.pdfY, preview?.anchors)
          : 0;
        input.setSelectionRange(offset, offset);
      }
      selection();
    }
    // The original PDF stays visible until both replacement ink and its clean
    // backdrop are ready. Only source removal is independent of text revisions.
    function ensureFirstBackground(stage) {
      if (!stage.task) {
        stage.error = "";
        stage.task = prepareBackground(null, false, stage).then(() => {
          if (firstBackground !== stage) return;
          firstBackground = null;
          if (!closed && id === stage.id && !composing && revision !== stage.revision) queue();
        }, error => {
          stage.task = null;
          stage.error = error.message;
          throw error;
        });
      }
      return stage.task;
    }
    // Keep the clean background ready for the next keystroke. Once typing
    // pauses, display the actual composed PDF for vertical CMaps: a browser
    // fallback font cannot reproduce pattern ink or vertical alternates.
    let columnProof = null, columnTimer, columnGeneration = 0;
    function clearColumnProof() {
      clearTimeout(columnTimer);
      columnGeneration++;
      if (!columnProof) return;
      columnProof.remove();
      columnProof.width = columnProof.height = 0;
      columnProof = null;
    }
    function scheduleColumnProof() {
      if (!model?.verticalSource || !model.text || !model.fastLayout ||
          !model.writingMode?.startsWith("vertical")) return;
      const proof = ++columnGeneration, currentId = id, rev = revision;
      const stale = () => closed || !model || id !== currentId || revision !== rev ||
        proof !== columnGeneration || composing || activeFinishes;
      clearTimeout(columnTimer);
      columnTimer = setTimeout(async () => {
        if (stale()) return;
        try {
          const rendered = await draftLayout();
          if (!stale() && rendered.mappingComplete && !rendered.overflow)
            await prepareBackground(rendered,true,null,proof);
        } catch {
          if (!stale()) status("暂时显示快速预览，保存前会重新检查排版",true);
        }
      }, 260);
    }
    async function prepareBackground(rendered = null, quiet = false, stage = null, proof = 0) {
      const target = rendered ? clone(model) : snapshotModel(model),
        targetId = id,
        targetRevision = revision;
      const stale = () =>
        closed || !model || id !== targetId ||
        (proof && (proof !== columnGeneration || composing || activeFinishes)) ||
        (stage ? firstBackground !== stage : revision !== targetRevision);
      if (!quiet) {
        busy = true;
        status("准备原页编辑…");
        input.disabled = !stage;
      }
      try {
        // Removing source text for a display-only backdrop uses its object
        // signatures. The native writer consumes a fragment only for nonempty text.
        const edits = (S.nativeEdits || []).filter((e) => e.id !== targetId);
        const prior = S.nativeEdits?.find(e=>e.id===targetId && e.page===page);
        if (!rendered) edits.push(...rubyBackdrop(prior,result.objects,edits));
        edits.push({
          id: targetId,
          page,
          type: "flow",
          index: null,
          sources: target.sources,
          model: rendered
            ? target
            : { ...target, originalLayout: undefined, text: "", runs: [], softBreaks: [] },
          fragment: rendered?.fragment,
        });
        await arrangedEdits(edits);
        if (stale()) return;
        const r = await call("flow-background", {
          page,
          edits,
          ocr: S.ocrReference ? [] : S.ocr,
          ocrReference: S.ocrReference,
        });
        if (stale()) return;
        const nextBackground = await surface.pdfjs.getDocument({
          ...pdfLoadingOptions,
          data: decodeBase64(r.pdf),
          worker: backgroundWorker ||= new surface.pdfjs.PDFWorker({ name: "Folio edit backgrounds" }),
        }).promise;
        if (stale()) {
          await nextBackground.destroy();
          return;
        }
        if (proof) {
          try {
            const p = await nextBackground.getPage(1);
            if (stale()) return;
            const canvas = document.createElement("canvas");
            const v = backgroundViewport(p);
            canvas.width = Math.max(1,Math.floor(v.width));
            canvas.height = Math.max(1,Math.floor(v.height));
            await p.render({canvasContext:canvas.getContext("2d"),viewport:v}).promise;
            if (stale()) {
              canvas.width = canvas.height = 0;
              return;
            }
            canvas.className = "page-edit-background page-edit-column-proof";
            if (r.preservedColumns?.includes(targetId)) {
              canvas.dataset.preserved = "true";
              bar.querySelector("#pe-fallback").hidden = true;
            }
            columnProof?.remove();
            columnProof = canvas;
            base.after(canvas);
            fastInk.hidden = true;
            selection();
          } finally {
            await nextBackground.destroy();
          }
          return;
        }
        backgroundTask?.cancel();
        await background?.destroy();
        background = nextBackground;
        await paintBackground();
        if (!stale())
          base.hidden = !!stage ||
            (!S.flowDraftDirty && target.originalLayout?.text === target.text);
      } catch (e) {
        if (stale()) return;
        status(e.message, true);
        throw e;
      } finally {
        if (!quiet) {
          busy = false;
          input.disabled = activationRunning && !stage;
        }
      }
    }
    function backgroundViewport(p) {
      const natural = p.getViewport({ scale: 1, rotation: 0 });
      // scale() already includes /UserUnit through the displayed page width.
      // PDF.js applies it inside getViewport as well.
      const z = boundedCanvasScale(
          natural.width,
          natural.height,
          (scale() / (p.userUnit || 1)) * Math.min(devicePixelRatio || 1, 3),
        );
      return p.getViewport({ scale: z, rotation: 0 });
    }
    async function paintBackground() {
      if (!background || closed) return;
      const serial = ++backgroundSerial;
      backgroundTask?.cancel();
      const p = await background.getPage(1);
      if (closed || serial !== backgroundSerial) return;
      const v = backgroundViewport(p);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(v.width));
      canvas.height = Math.max(1, Math.floor(v.height));
      backgroundTask = p.render({
        canvasContext: canvas.getContext("2d"),
        viewport: v,
      });
      try {
        await backgroundTask.promise;
      } catch (e) {
        canvas.width = canvas.height = 0;
        if (e.name === "RenderingCancelledException") return;
        throw e;
      }
      if (closed || serial !== backgroundSerial) {
        canvas.width = canvas.height = 0;
        return;
      }
      base.width = canvas.width;
      base.height = canvas.height;
      base.getContext("2d").drawImage(canvas, 0, 0);
      canvas.width = canvas.height = 0;
    }
    function showCollisions(conflicts) {
      collisionMarks.replaceChildren();
      for (const c of conflicts.slice(0, 40)) {
        const [x, y, r, b] = c.bounds,
          box = document.createElementNS(marks.namespaceURI, "rect");
        for (const [k, v] of Object.entries({
          x,
          y,
          width: Math.max(1, r - x),
          height: Math.max(1, b - y),
        }))
          box.setAttribute(k, v);
        collisionMarks.append(box);
      }
    }
    // originalLayout (per-glyph source geometry, ~99% of a long paragraph's
    // model) is replaced or deleted but never mutated in place, so undo
    // snapshots and the dirty baseline share it by reference instead of
    // deep-cloning/serialising it on every keystroke.
    function snapshotModel(m) {
      const { fastLayout: _f, originalLayout, ...rest } = m,
        copy = clone(rest);
      if (originalLayout !== undefined) copy.originalLayout = originalLayout;
      return copy;
    }
    const lightJSON = (m) =>
      JSON.stringify({ ...m, fastLayout: undefined, originalLayout: undefined });
    let dirtyBase = null;
    function setInitial() {
      initial = JSON.stringify({ ...model, fastLayout: undefined });
      dirtyBase = {
        source: initial,
        light: lightJSON(model),
        original: model.originalLayout,
      };
    }
    // Same result as JSON.stringify({...model, fastLayout: undefined}) !==
    // initial, without serialising originalLayout on every keystroke.
    function draftDirty() {
      if (!model || initial == null) return true;
      if (dirtyBase?.source !== initial) {
        const parsed = JSON.parse(initial);
        dirtyBase = {
          source: initial,
          light: lightJSON(parsed),
          original: parsed.originalLayout,
        };
      }
      if (lightJSON(model) !== dirtyBase.light) return true;
      if (model.originalLayout === dirtyBase.original) return false;
      if (
        JSON.stringify(model.originalLayout) !==
        JSON.stringify(dirtyBase.original)
      )
        return true;
      dirtyBase.original = model.originalLayout;
      return false;
    }
    function inputRange() {
      return {
        start: input.selectionStart,
        end: input.selectionEnd,
        direction: input.selectionDirection,
      };
    }
    function remember(range = inputRange()) {
      if (!model) return;
      history.push({ model: snapshotModel(model), ...range });
      if (history.length > 100) history.shift();
      future = [];
    }
    function queue() {
      clearColumnProof();
      if (model) model.allowOverflow = true;
      revision++;
      validRevision = -1;
      clearTimeout(timer);
      clearTimeout(preciseTimer);
      bar.querySelector("#pe-refine").disabled = true;
      S.flowDraftDirty = draftDirty();
      window.desktop?.setDirty?.(S.dirty || S.flowDraftDirty);
      ctx.scheduleRecovery?.();
      precise = null;
      if (showingPrecise) setPreciseView(false);
      if (firstBackground?.id === id) {
        status(firstBackground.error || "准备原页编辑…", !!firstBackground.error);
        selection();
        return;
      }
      if (
        fastReady &&
        fastFonts.ready(model) &&
        canFast(model) &&
        model.layoutMode !== "reflow"
      ) {
        renderFast();
        schedulePrecise();
      } else {
        fastReady = false;
        if (canFast(model) && model.layoutMode !== "reflow") {
          const active = id,
            rev = revision;
          status("载入所选字体…");
          fastFonts
            .prepare(model)
            .then(() => {
              if (!closed && id === active && revision === rev) {
                fastReady = true;
                renderFast();
                schedulePrecise();
              }
            })
            .catch((e) => {
              if (closed || id !== active || revision !== rev) return;
              fastReady = false;
              status("快速字体不可用，正在尝试原生排版…");
              timer = setTimeout(() => guarded(reflow), 0);
            });
        } else {
          fastInk.hidden = true;
          status("正在精排…");
          timer = setTimeout(() => guarded(reflow), 120);
        }
      }
    }
    // Give the writer a head start during a typing pause. A late font match
    // can move ink without changing text, so compare the entire layout and
    // settings before sharing even an in-flight result with Save.
    let preparedLayout = null;
    function flowEntry(fragment) {
      return {
        id, page, type: "flow", index: null,
        sources: clone(model.sources),
        model: clone(model),
        fragment,
        ink: clone(displayGlyphs(model,preview.glyphs)),
        preflight: editWarnings(model, preview, lastConflicts),
      };
    }
    async function prepareCorrection(res) {
      const active = id, rev = revision;
      const rendered = await draftLayout();
      // Prepare only a small, isolated, same-length correction. This is
      // display data only. No save ticket, filesystem write or edit commit.
      if (closed || !model || active !== id || rev !== revision || res !== preview ||
          activeFinishes || composing || busy || source !== S.bytes || !rendered.fragment ||
          source.length > 16 * 1024 * 1024 || result.objects.length > 400 ||
          rendered.fragment.length > 1024 * 1024 || !model.text ||
          model.sources?.length !== 1 || model.cell || model.frames ||
          model.originalLayout?.text?.length !== model.text.length ||
          S.ocr?.length || S.ocrReference || S.nativeEdits?.some(e => e.id !== id)) return;
      await flowPageRequest(source, page, [flowEntry(rendered.fragment)], [], null, true);
    }
    function draftLayout() {
      if (!model.fastLayout || model.text.length > 2048)
        return window.desktop.flowLayout(clone(model));
      const key = JSON.stringify(model);
      if (preparedLayout?.key === key) return preparedLayout.task;
      const item = { key, task: window.desktop.flowLayout(clone(model)) };
      preparedLayout = item;
      item.task.catch(() => {
        if (preparedLayout === item) preparedLayout = null;
      });
      return item.task;
    }
    function renderFast() {
      if (!model || composing || closed || firstBackground?.id === id) return;
      pinnedScale = null;
      pinnedScale = scale();
      try {
        const t = performance.now(),
          res = fastLayout(model, fastFonts.measure);
        // Scan collisions on idle/export, not on every key event.
        clearTimeout(collisionTimer);
        collisionTimer = setTimeout(() => {
          if (closed || !model || res !== preview) return;
          fastConflicts(res);
          if (S.flowDraftDirty && !activeFinishes && !composing &&
              validRevision === revision && !model.verticalSource &&
              model.text.length <= 2048 && model.fastLayout === res)
            void prepareCorrection(res).catch(() => {}); // Save retries any failed preparation.
        }, 150);
        preview = res;
        model.fastLayout = res;
        validRevision = res.overflow ? -1 : revision;
        const untouched =
          !S.flowDraftDirty && (!!committedInk || model.originalLayout?.text === model.text);
        if (!untouched) fastFonts.paint(
          fastInk,
          res,
          w,
          h,
          paintScale(),
          model.allowOverflow ? null : model.frame,
        );
        fastInk.hidden = untouched;
        if (!untouched) scheduleColumnProof();
        ink.hidden = true;
        base.hidden = untouched;
        selection();
        positionFrame();
        bar.querySelector("#pe-fallback").hidden =
          !res.fallbackCount || !!(untouched && model.verticalSource);
        bar.querySelector("#pe-fallback").textContent =
          `${res.fallbackCount} 字替代 · 查看`;
        updateWarnings(res, lastConflicts);
        status(
          `${res.layoutMode}完成 · ${model.text.length} 字符 · ${(performance.now() - t).toFixed(1)} ms${res.overflow ? " · 内容溢出" : ""}`,
        );
        fastFonts.matchMissing(model);
      } catch (e) {
        validRevision = -1;
        status(e.message, true);
      } finally {
        pinnedScale = null;
      }
    }
    function fastConflicts(res) {
      if (!model || closed || res.glyphs !== preview?.glyphs) return;
      const visibleGlyphs =
        res.overflow && !model.allowOverflow
          ? res.glyphs.filter(
              (g) =>
                g.x + g.w > model.frame.x &&
                g.x < model.frame.x + model.frame.width &&
                g.y + g.h > model.frame.y &&
                g.y < model.frame.y + model.frame.height,
            )
          : res.glyphs;
      const obstacles = tableObstacles(model),
        conflicts = flowConflicts(
          model,
          obstacles.objects,
          obstacles.edits,
          page,
          id,
          displayGlyphs(model,visibleGlyphs),
        );
      lastConflicts = conflicts;
      showCollisions(conflicts);
      if (conflicts.some((c) => c.kind === "source")) {
        validRevision = -1;
        status("同一源对象已有另一项修改，请先完成或撤销该修改", true);
      }
      updateWarnings(res, conflicts);
    }

    let activeFinishes = 0;
    function schedulePrecise() {
      clearTimeout(preciseTimer);
      if (activeFinishes) return;
      const button = bar.querySelector("#pe-refine");
      button.hidden = false;
      button.disabled = true;
      if (
        !model ||
        model.writingMode?.startsWith("vertical") ||
        model.rotation ||
        model.direction === "rtl"
      ) {
        button.textContent = "保留当前方向";
        return;
      }
      button.textContent = "等待后台精排";
      preciseTimer = setTimeout(() => refine(), 800);
    }
    async function refine() {
      if (closed || !model || composing || activeFinishes) return;
      if (preciseRunning) {
        preciseTimer = setTimeout(refine, 300);
        return;
      }
      const rev = revision,
        active = id,
        m = snapshotModel(model);
      m.layoutMode = "reflow";
      preciseRunning = true;
      const button = bar.querySelector("#pe-refine");
      button.textContent = "后台精排中";
      try {
        const result = await window.desktop.flowLayout(m);
        if (closed || id !== active || revision !== rev) return;
        if (!result.mappingComplete || result.overflow) {
          button.textContent = "精排未通过，可继续快速编辑";
          button.disabled = true;
          return;
        }
        precise = { result, model: m, revision: rev };
        button.textContent = "预览精排";
        button.disabled = false;
      } catch (e) {
        if (!closed && id === active && revision === rev) {
          button.textContent = "精排暂不可用";
          button.title = e.message;
        }
      } finally {
        preciseRunning = false;
      }
    }
    function setPreciseView(enabled) {
      showingPrecise = enabled;
      input.disabled = enabled;
      bar.querySelector("#pe-keep-fast").hidden = !enabled;
      bar.querySelector("#pe-use-refined").hidden = !enabled;
      bar.querySelector("#pe-refine").hidden = enabled;
      bar.querySelector("#pe-done span").textContent =
        enabled && S.flowDraftDirty ? "应用精排并完成" : "完成编辑";
    }
    listen(bar.querySelector("#pe-refine"), "click", () =>
      guarded(async () => {
        if (!precise || precise.revision !== revision || activeFinishes || composing) return;
        const requested = precise;
        ink.src = imageURL(precise.result.svg);
        try {
          await ink.decode();
        } catch (error) {
          if (closed || requested !== precise || activeFinishes) return;
          throw error;
        }
        if (closed || requested !== precise || activeFinishes || composing) return;
        setPreciseView(true);
        fastInk.hidden = true;
        ink.hidden = false;
        base.hidden = false;
        caret.hidden = true;
        paintedSelection = null;
        marks.replaceChildren();
        status(S.flowDraftDirty
          ? "精排预览 · 完成编辑或保存将采用当前精排"
          : "精排预览 · 点击应用精排以更改原文排版");
      }),
    );
    listen(bar.querySelector("#pe-keep-fast"), "click", () => {
      setPreciseView(false);
      renderFast();
      input.focus({ preventScroll: true });
    });
    function useRefined() {
      if (!model || !precise || precise.revision !== revision) return;
      remember();

      model.originalLayout = {
        ...(model.originalLayout || {}),
        text: model.text,
        softBreaks: [...(model.softBreaks || [])],
        frame: { ...model.frame },
        settings: Object.fromEntries(
          [
            "size",
            "align",
            "lineHeight",
            "charSpacing",
            "wordSpacing",
            "firstIndent",
            "paragraphBefore",
            "paragraphGap",
          ].map((k) => [k, model[k]]),
        ),
        glyphs: precise.result.glyphs.map((g) => ({
          ...g,
          text: model.text.slice(g.start, g.end),
          originX: g.originX ?? g.x,
          style: {
            ...((model.runs || []).find(
              (r) => r.start <= g.start && r.end > g.start,
            ) || {
              fontKey: model.fontKey,
              size: model.size,
              color: model.color,
            }),
          },
        })),
      };
      preview = precise.result;
      model.baselineOffset =
        (precise.result.glyphs[0]?.baseline ??
          model.frame.y + model.size * 0.85) - model.frame.y;
      model.layoutMode = "preserve";
      setPreciseView(false);
      initial = initial || JSON.stringify(model);
      S.flowDraftDirty = true;
      queue();
      if (!activeFinishes) input.focus({ preventScroll: true });
    }
    listen(bar.querySelector("#pe-use-refined"), "click", useRefined);
    listen(bar.querySelector("#pe-writing-mode"), "change", () => {
      if (!model) return;
      remember();
      const mode = bar.querySelector("#pe-writing-mode").value;
      const rtl = mode === "horizontal-rtl";
      if (rtl && model.align === "left") model.align = "right";
      else if (model.direction === "rtl" && model.align === "right") model.align = "left";
      model.writingMode = rtl ? "horizontal-tb" : mode;
      model.direction = rtl ? "rtl" : "ltr";
      model.directionSupported = true;
      model.rotation = 0;
      delete model.originalLayout;
      delete model.originalBaseline;
      showFields();
      queue();
    });
    // Preserve textarea selection when toolbar buttons take a pointer click.
    listen(bar, "mousedown", (e) => {
      if (e.target.closest("button") && model && !document.activeElement.closest?.(".pe-transform-panel"))
        e.preventDefault();
    });
    async function reflow() {
      const stage = firstBackground;
      if (stage && stage.id === id) {
        await ensureFirstBackground(stage);
        if (closed || id !== stage.id) return;
      }
      if (
        model &&
        fastReady &&
        canFast(model) &&
        model.layoutMode !== "reflow"
      ) {
        renderFast();
        fastConflicts(preview);
        if (validRevision !== revision) return;
        const rev = revision,
          active = id;
        const res = await draftLayout();
        if (closed || id !== active || revision !== rev) return;
        preview = { ...preview, fragment: res.fragment };
        validRevision = rev;
        return;
      }
      return nativeReflow();
    }
    async function nativeReflow() {
      clearTimeout(timer);
      if (!model || closed || composing) return;
      // Native shaping already is the precise layout. Do not leave a stale
      // disabled "running" indicator after this preview has completed.
      bar.querySelector("#pe-refine").hidden = true;
      if (running) {
        await running;
        if (validRevision !== revision) return reflow();
        return;
      }
      delete model.fastLayout;
      const rev = revision,
        m = clone(model);
      validRevision = -1;
      running = (async () => {
        try {
          let res = await window.desktop.flowLayout(m),
            expanded = false,
            tableChanged = false;
          if (closed || rev !== revision) return;
          const direction =
            m.growth && m.growth !== "auto"
              ? m.growth
              : m.growthDirection || "down";
          if (
            (res.frameOverset || res.overflow) &&
            !m.cell &&
            !m.frames &&
            direction !== "fixed"
          ) {
            const growRight =
              direction === "right" && !m.preserveAlignmentWidth;
            const dimension = growRight ? "width" : "height";
            const limit = growRight
              ? horizontalLimit(
                  m,
                  result.objects,
                  S.nativeEdits || [],
                  page,
                  id,
                )
              : growthLimit(m, result.objects, S.nativeEdits || [], page, id);
            const original = m.frame[dimension];
            if (limit > original + 0.5) {
              const trial = await window.desktop.flowLayout({
                ...m,
                allowOverflow: false,
                frame: { ...m.frame, [dimension]: limit },
              });
              if (closed || rev !== revision) return;
              if (!trial.overflow) {
                let lo = original,
                  hi = limit;
                res = trial;
                for (let i = 0; i < 6 && hi - lo > 0.5; i++) {
                  const mid = (lo + hi) / 2,
                    test = await window.desktop.flowLayout({
                      ...m,
                      allowOverflow: false,
                      frame: { ...m.frame, [dimension]: mid },
                    });
                  if (closed || rev !== revision) return;
                  if (test.overflow) lo = mid;
                  else {
                    hi = mid;
                    res = test;
                  }
                }
                m.frame[dimension] = hi;
                expanded = true;
              }
            }
          }
          if (
            (res.frameOverset || res.overflow) &&
            m.cell &&
            direction !== "fixed"
          ) {
            const table = (result.tables || []).find(
              (t) => t.id === m.cell.tableId,
            );
            const old = m.frame.height,
              limit = Math.min(14400, Math.max(old, h - m.frame.y));
            if (table && !table.inferred && limit > old + 0.5) {
              let trial = await window.desktop.flowLayout({
                ...m,
                allowOverflow: false,
                frame: { ...m.frame, height: limit },
              });
              if (closed || rev !== revision) return;
              if (!trial.overflow) {
                let lo = old,
                  hi = limit;
                res = trial;
                for (let i = 0; i < 7 && hi - lo > 0.5; i++) {
                  const mid = (lo + hi) / 2,
                    r = await window.desktop.flowLayout({
                      ...m,
                      allowOverflow: false,
                      frame: { ...m.frame, height: mid },
                    });
                  if (closed || rev !== revision) return;
                  if (r.overflow) lo = mid;
                  else {
                    hi = mid;
                    res = r;
                  }
                }
                const base = m.tableBaseFrame || m.frame,
                  bounds = m.tableBaseCell || m.cell.bounds;
                m.tableBaseFrame = clone(base);
                m.tableBaseCell = clone(bounds);
                m.tableGrowth = {
                  tableId: table.id,
                  bounds: clone(table.bounds),
                  y: bounds[3],
                  delta: hi - base.height,
                };
                m.frame.height = hi;
                expanded = true;
                tableChanged = true;
              }
            }
          }
          if (closed || rev !== revision) return;
          if (expanded) {
            model.frame = { ...m.frame };
            if (tableChanged) {
              model.tableGrowth = m.tableGrowth;
              model.tableBaseFrame = m.tableBaseFrame;
              model.tableBaseCell = m.tableBaseCell;
              await prepareBackground(null, true);
              candidateButtons();
            }
            positionFrame();
            if (!S.flowDraftDirty) setInitial();
          }
          preview = res;
          sizeInk(res);
          ink.src = imageURL(res.svg);
          await ink.decode();
          if (closed || rev !== revision) return;
          const composite =
            model.behindPage ||
            model.layerOrder != null ||
            (S.nativeEdits || []).some(
              (e) =>
                e.page === page &&
                (e.model?.behindPage || e.model?.layerOrder != null),
            );
          if (composite) {
            await prepareBackground(res, true);
            if (closed || rev !== revision) return;
          }
          const untouched =
            !S.flowDraftDirty &&
            model.originalLayout?.text === model.text &&
            res.layoutMode === "原始字位";
          base.hidden = untouched;
          ink.hidden = !!composite || untouched;
          selection();
          const obstacles = tableObstacles(m);
          const visible=displayGlyphs(m,res.glyphs);
          const extent=frameBoundsOnPage(m);
          const conflicts = flowConflicts(
            m,
            obstacles.objects,
            obstacles.edits,
            page,
            id,
            visible,
          );
          if (
            extent.x < 0 ||
            extent.y < 0 ||
            extent.x + extent.width > w ||
            extent.y + extent.height > h ||
            visible.some(
              (g) => g.x < 0 || g.y < 0 || g.x + g.w > w || g.y + g.h > h,
            )
          )
            conflicts.push({
              kind: "page",
              bounds: frameBounds(extent),
              message: "部分文字在页面可见范围外，保存保留文本并按页面裁切",
            });
          if (m.tableGrowth) {
            const g = m.tableGrowth,
              delta = tableRows(m)
                .filter((q) => q.tableId === g.tableId)
                .reduce((v, q) => v + q.delta, 0),
              expanded = [
                g.bounds[0],
                g.bounds[3],
                g.bounds[2],
                g.bounds[3] + delta,
              ];
            if (expanded[3] > h)
              conflicts.push({
                kind: "page",
                bounds: expanded,
                message: "表格后续行超出可见页面，可调整或保留裁切",
              });
            for (const o of result.objects) {
              const b = [
                o.bounds[0],
                h - o.bounds[3],
                o.bounds[2],
                h - o.bounds[1],
              ];
              if (
                ["text", "image", "form"].includes(o.type) &&
                b[1] >= g.bounds[3] &&
                b[0] < expanded[2] &&
                b[2] > expanded[0] &&
                b[1] < expanded[3]
              )
                conflicts.push({
                  kind: "table",
                  bounds: b,
                  message: "表格增高可能覆盖下方内容，可调整或保留",
                });
            }
          }
          lastConflicts = conflicts;
          showCollisions(conflicts);
          drawOverlapSelect();
          updateWarnings(res, conflicts);
          bar.querySelector("#pe-fallback").hidden = !res.fallbackCount;
          bar.querySelector("#pe-fallback").textContent =
            `${res.fallbackCount || 0} 字替代 · 查看`;
          if (res.overflow) {
            status("草稿已保留，请选择如何显示完整内容");
            return;
          }
          if (!res.mappingComplete)
            throw Error("此段包含暂不能可靠定位的复杂字形，草稿已保留");
          if (conflicts.some((c) => c.kind === "source"))
            throw Error("同一源对象已有另一项修改，请先完成或撤销该修改");
          validRevision = rev;
          status(
            `${model.cell ? `表格 · 第 ${model.cell.row + 1} 行，第 ${model.cell.column + 1} 列 · Tab 下一格` : `第 ${page} 页`} · ${m.text.length} 字符 · ${{ down: "向下", right: "向右", fixed: "固定框" }[direction]} · ${expanded ? "已自动扩容 · " : ""}${res.layoutMode || "段落重排"}完成${conflicts.length ? " · 可保留重叠" : ""}${res.spacingLimited ? " · 此字体字距按默认度量" : ""}`,
          );
        } catch (e) {
          if (!closed && rev === revision) status(e.message, true);
        }
      })();
      try {
        await running;
      } finally {
        running = null;
      }
    }
    // The native input inherits the style before a collapsed insertion point.
    // The state shown in the toolbar must also be the one toggled by Ctrl+B/I.
    function activeStyle() {
      const { start, end } = inputRange();
      const at = start === end ? Math.max(0, start - 1) : start;
      return model.runs?.find((r) => r.start <= at && r.end > at) || model;
    }
    let paintedSelection = null;
    function paintSelection(glyphs, a, b) {
      if (showingPrecise) return;
      if (paintedSelection?.glyphs === glyphs &&
          paintedSelection.start === a && paintedSelection.end === b) return;
      if (a === b) {
        if (paintedSelection) marks.replaceChildren();
        paintedSelection = null;
        return;
      }
      // One continuous band per visual line, even when the PDF draws a
      // separate object for each letter. Keep separate columns independent.
      const vertical = model.writingMode?.startsWith("vertical") || glyphs[0]?.vertical;
      const axis = vertical ? "vertical" : "horizontal";
      const boxes = [];
      for (const g of glyphs) {
        if (g.end <= a || g.start >= b) continue;
        if (preview?.overflow && !model.allowOverflow &&
            (g.y < model.frame.y || g.y + g.h > model.frame.y + model.frame.height)) continue;
        const box = g.local || g;
        boxes.push({ x: box.x, y: box.y, width: Math.max(box.w, 1), height: box.h, axis });
      }
      const bands = mergeSelectionRects(boxes);
      while (marks.childElementCount > bands.length) marks.lastElementChild.remove();
      bands.forEach(({ x, y, width, height }, index) => {
        const band = marks.children[index] || document.createElementNS(marks.namespaceURI, "rect");
        if (glyphs[0]?.local) band.setAttribute("transform", "rotate(" + glyphs[0].rotation + ")");
        else band.removeAttribute("transform");
        for (const [key, value] of Object.entries({ x, y, width, height }))
          band.setAttribute(key, value);
        if (!band.parentElement) marks.append(band);
      });
      paintedSelection = { glyphs, start: a, end: b };
    }
    function selection(reveal = true) {
      if (!model || closed) return;
      const glyphs = preview?.glyphs || [],
        a = input.selectionStart,
        b = input.selectionEnd;
      if (document.activeElement === input) {
        const r = activeStyle();
        if (r) {
          const typing = a === b ? model.typingStyle : null;
          const origin = {
            embedded: "嵌入字体",
            standard: "标准字体",
            "system-name": "本机同名字体",
            "metric-substitute": "度量近似字体",
            unresolved: "原字体未解析",
          };
          const badge = bar.querySelector("#pe-font-source");
          const preserved = model.verticalSource && (columnProof?.dataset.preserved ||
            (!S.flowDraftDirty && model.originalLayout?.text === model.text));
          badge.textContent = preserved ? "保留原竖排" : origin[r.fontResolution] || "所选字体";
          badge.title = preserved ? "预览使用原 PDF 的字体资源与竖排字距" :
            r.fontFallback || r.fontOriginalName || r.fontName || "";
          const selected = a === b ? [] : (model.runs || []).filter((r) => r.end > a && r.start < b);
          const names = new Set(selected.map((r) => r.fontName || model.fontName));
          bar.querySelector("#pe-font").textContent =
            names.size > 1
              ? "混合字体"
              : fontLabel(
                  typing?.fontName ||
                    r.fontName ||
                    model.fontName ||
                    "内置替代字体",
                );
          for (const [key, id] of [
            ["size", "size"],
            ["charSpacing", "spacing"],
            ["color", "color"],
          ])
            if ((typing?.[key] ?? r[key]) != null) {
              const v = typing?.[key] ?? r[key];
              bar.querySelector("#pe-" + id).value =
                typeof v === "number" ? +(v*fieldScale(key)).toFixed(2) : v;
            }
          for (const key of ["bold", "italic"]) {
            const enabled = !!(typing?.[key] ?? r[key] ?? model[key]);
            const mixed = selected.some((run) => !!(run[key] ?? model[key]) !== enabled);
            bar.querySelector("#pe-" + key).setAttribute("aria-pressed", mixed ? "mixed" : enabled);
          }
        }
      }
      paintSelection(glyphs, a, b);
      const cursor = input.selectionDirection === "backward" ? a : b;
      const rawCaret =
          preview?.anchors?.[cursor] || caretRect(glyphs, cursor, model),
        z = scale();
      const clipped = false; // Never clip the editing caret to an inferred frame.
      const f = model.frame;
      const outside =
        clipped &&
        (rawCaret.x < f.x ||
          rawCaret.x > f.x + f.width ||
          rawCaret.y + rawCaret.h > f.y + f.height);
      const c = outside
        ? {
            ...rawCaret,
            x: Math.max(f.x, Math.min(f.x + f.width - 1, rawCaret.x)),
            y: Math.max(f.y, Math.min(f.y + f.height - rawCaret.h, rawCaret.y)),
          }
        : rawCaret;
      caret.hidden = a !== b || composing || outside;
      if (!caret.hidden) {
        const dpr = devicePixelRatio || 1;
        caret.style.transformOrigin = "0 0";
        caret.style.transform = c.rotation % 90 ? "rotate(" + c.rotation + "deg)" : "";
        caret.style.left = Math.round(c.x * z * dpr) / dpr + "px";
        caret.style.top = Math.round(c.y * z * dpr) / dpr + "px";
        caret.style.width =
          (c.vertical ? (c.w || model.size) * z : 1 / dpr / (model.frameTransform?.scaleX||1)) + "px";
        caret.style.height =
          (c.vertical
            ? 1 / dpr / (model.frameTransform?.scaleY||1)
            : Math.max(1, Math.round(c.h * z * dpr)) / dpr) + "px";
      }
      input.style.left = c.x * z + "px";
      input.style.top = c.y * z + "px";
      input.style.height = Math.max(12, c.h * z) + "px";
      composition.style.left = c.x * z + "px";
      composition.style.top = c.y * z + "px";
      composition.style.fontSize = model.size * z + "px";
      if (reveal && !caret.hidden && document.activeElement === input) revealCaret();
    }
    // Keep the caret in view. Measured in the next animation frame, so the
    // style writes of a keystroke cost one layout instead of a forced one.
    let revealFrame = 0;
    function revealCaret() {
      if (revealFrame) return;
      revealFrame = requestAnimationFrame(() => {
        revealFrame = 0;
        if (closed || !model || caret.hidden || document.activeElement !== input)
          return;
        const v = surface.host.getBoundingClientRect(),
          r = caret.getBoundingClientRect();
        const dx =
          r.left < v.left + 8
            ? r.left - v.left - 8
            : r.right > v.right - 8
              ? r.right - v.right + 8
              : 0;
        const dy =
          r.top < v.top + 8
            ? r.top - v.top - 8
            : r.bottom > v.bottom - 8
              ? r.bottom - v.bottom + 8
              : 0;
        if (dx) surface.scrollLeft += dx;
        if (dy) surface.scrollTop += dy;
      });
    }
    // Splice soft breaks and style runs for the textarea's new value; shared by
    // input and compositionend.
    function applyTextChange(before) {
      const old = model.text, value = input.value;
      if (old === value) return;
      const change = textChangeRange(old, value, before, input.selectionEnd);
      model.softBreaks = editSoftBreaks(model.softBreaks, old, value, change);
      model.runs = editStyles(model.runs || [], old, value, model, change);
      if (model.typingStyle && change.start < change.newEnd) {
        const draft = { ...model, text: value };
        rangeStyle(draft, change.start, change.newEnd, model.typingStyle);
        model.runs = draft.runs;
      }
      model.text = value;
    }
    listen(input, "beforeinput", () => {
      // A cancelled beforeinput must not clear Redo or create a phantom undo.
      pendingEdit = inputRange();
    });
    listen(input, "input", () => {
      if (!model) return;
      preferredCaretX = null;
      // Chromium may send a final input after compositionend. It must not add
      // an identical undo entry or perform the same style splice twice.
      const before = pendingEdit;
      pendingEdit = null;
      if (input.value === model.text) return;
      if (!composing) remember(before || inputRange());
      applyTextChange(before);
      if (!composing) queue(); // queue() refreshes the dirty flag
      else {
        S.flowDraftDirty = draftDirty();
        window.desktop?.setDirty?.(S.dirty || S.flowDraftDirty);
      }
    });
    listen(input, "select", selection);
    listen(input, "keyup", selection);
    listen(input, "compositionstart", () => {
      pendingEdit = null;
      remember();
      composing = true;
      composition.hidden = false;
      clearTimeout(timer);
    });
    listen(input, "compositionupdate", (e) => {
      composition.textContent = e.data;
      selection();
    });
    listen(input, "compositionend", () => {
      composing = false;
      composition.hidden = true;
      composition.textContent = "";
      applyTextChange(pendingEdit);
      pendingEdit = null;
      queue();
    });
    function restoreDraftHistory(redo) {
      const from = redo ? future : history,
        to = redo ? history : future,
        entry = from.pop();
      if (!entry) return;
      to.push({ model: snapshotModel(model), ...inputRange() });
      model = entry.model;
      input.value = model.text;
      input.setSelectionRange(entry.start, entry.end, entry.direction);
      showFields();
      // Done and Save must see the restored revision immediately. Its visual
      // background may finish after another edit, or after the editor closes.
      queue();
      if (firstBackground?.id !== id) guarded(() => prepareBackground(null, true));
    }
    listen(input, "keydown", (e) => {
      if (e.isComposing || composing || e.keyCode === 229) return;
      if (!["ArrowUp", "ArrowDown"].includes(e.key)) preferredCaretX = null;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancelDraft();
        return;
      }
      const ctrl = e.ctrlKey || e.metaKey;
      if (
        !ctrl &&
        preview?.glyphs?.length &&
        model.writingMode?.startsWith("vertical") &&
        [
          "ArrowLeft",
          "ArrowRight",
          "ArrowUp",
          "ArrowDown",
          "Home",
          "End",
        ].includes(e.key)
      ) {
        e.preventDefault();
        e.stopPropagation();
        delete model.typingStyle;
        const gs = preview?.glyphs || [],
          offset =
            input.selectionDirection === "backward"
              ? input.selectionStart
              : input.selectionEnd;
        const g = gs.find((g) => g.start === offset) || gs.at(-1);
        let n = offset;
        if (g) {
          const line = gs.filter((q) => q.line === g.line);
          if (e.key === "Home") n = line[0].start;
          else if (e.key === "End") n = line.at(-1).end;
          else if (e.key === "ArrowUp")
            n = gs.filter((q) => q.start < offset).at(-1)?.start ?? 0;
          else if (e.key === "ArrowDown")
            n = gs.find((q) => q.end > offset)?.end ?? model.text.length;
          else {
            const delta =
                (e.key === "ArrowLeft" ? 1 : -1) *
                (model.writingMode === "vertical-rl" ? 1 : -1),
              next = gs.filter((q) => q.line === g.line + delta);
            if (next.length)
              n = hitOffset(next, next[0].x + next[0].w / 2, g.y);
          }
        }
        const anchor = e.shiftKey
          ? input.selectionDirection === "backward"
            ? input.selectionEnd
            : input.selectionStart
          : n;
        input.setSelectionRange(
          Math.min(anchor, n),
          Math.max(anchor, n),
          n < anchor ? "backward" : "forward",
        );
        selection();
        return;
      }
      if (
        [
          "ArrowLeft",
          "ArrowRight",
          "ArrowUp",
          "ArrowDown",
          "Home",
          "End",
        ].includes(e.key)
      )
        delete model.typingStyle;
      if (ctrl && ["z", "y"].includes(e.key.toLowerCase())) {
        e.preventDefault();
        e.stopPropagation();
        const redo = e.key.toLowerCase() === "y" || e.shiftKey;
        restoreDraftHistory(redo);
        return;
      }
      if (ctrl && !e.altKey && !e.shiftKey && ["b", "i"].includes(e.key.toLowerCase())) {
        e.preventDefault();
        e.stopPropagation();
        bar.querySelector(e.key.toLowerCase() === "b" ? "#pe-bold" : "#pe-italic")?.click();
        return;
      }
      if (ctrl && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        guarded(() => finish(false));
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        if (model.cell) guarded(() => nextCell(e.shiftKey ? -1 : 1));
        else bar.querySelector("#pe-size").focus();
        return;
      }
      // Let the textarea handle navigation while the first layout is pending.
      if (!ctrl && preview?.glyphs?.length &&
          ["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
        e.preventDefault();
        const moved = visualCaretMove({
          glyphs: preview?.glyphs || [],
          anchors: preview?.anchors || [],
          model,
          start: input.selectionStart,
          end: input.selectionEnd,
          direction: input.selectionDirection,
          key: e.key,
          shift: e.shiftKey,
          preferredX: preferredCaretX,
        });
        preferredCaretX = moved.preferredX;
        input.setSelectionRange(moved.start, moved.end, moved.direction);
        selection();
      }
      // Prevent page navigation / hand scrolling while the text input owns focus.
      if (!(ctrl && ["s", "o", "f"].includes(e.key.toLowerCase())))
        e.stopPropagation();
    });
    async function nextCell(direction = 1) {
      if (!model?.cell) return;
      const cells = candidates
        .filter((c) => c.model.cell?.tableId === model.cell.tableId)
        .sort(
          (a, b) =>
            a.model.cell.row - b.model.cell.row ||
            a.model.cell.column - b.model.cell.column,
        );
      const current = cells.findIndex((c) => c.model.cell.id === model.cell.id),
        next = cells[current + direction];
      if (!next) {
        status("已到表格边缘");
        return;
      }
      const existing = (S.nativeEdits || []).find(
        (e) => e.page === page && e.model?.cell?.id === next.model.cell.id,
      );
      await activate(existing?.model || next.model, existing?.id || null);
    }
    function insideDraft(x, y) {
      const f = model.frame;
      return (x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + f.height) ||
        (preview?.glyphs || []).some((g) =>
          x >= g.x - 2 && x <= g.x + g.w + 2 &&
          y >= g.y - 2 && y <= g.y + g.h + 2,
        );
    }
    function setDragRange(anchor, end, force = false) {
      const start = Math.min(anchor, end), stop = Math.max(anchor, end);
      const direction = end < anchor ? "backward" : "forward";
      if (!force && input.selectionStart === start && input.selectionEnd === stop &&
          input.selectionDirection === direction) return;
      input.setSelectionRange(start, stop, direction);
      selection();
    }
    function selectionHit(x, y) {
      // A font or background task can publish a new preview mid-drag.
      if (!drag.hit || drag.glyphs !== preview?.glyphs || drag.anchors !== preview?.anchors) {
        drag.glyphs = preview?.glyphs;
        drag.anchors = preview?.anchors;
        drag.hit = createHitTester(drag.glyphs || [], drag.anchors);
      }
      return drag.hit(x, y);
    }
    listen(layer, "pointerdown", (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      preferredCaretX = null;
      if (e.target === resize || e.target.closest("button")) return;
      if (newMode && !busy) {
        const p = point(e),
          x = Math.max(0, Math.min(w - 80, p.x)),
          y = Math.max(0, Math.min(h - 40, p.y));
        setAdding(false);
        const nearest = [...candidates]
          .filter((c) => !c.reason)
          .sort(
            (a, b) =>
              Math.hypot(a.original.x - x, a.original.y - y) -
              Math.hypot(b.original.x - x, b.original.y - y),
          )[0]?.model;
        const saved =
          bar.querySelector("#pe-new-style").value === "nearby" && nearest
            ? nearest
            : JSON.parse(localStorage.getItem("folio-new-text-style") || "{}");
        const defaults = Object.fromEntries(
          [
            "fontKey",
            "fontName",
            "size",
            "lineHeight",
            "color",
            "charSpacing",
            "wordSpacing",
            "bold",
            "italic",
            "align",
            "latinFontKey",
            "latinFontName",
            "cjkFontKey",
            "cjkFontName",
          ]
            .filter((k) => saved[k] != null)
            .map((k) => [k, saved[k]]),
        );
        guarded(() =>
          activate(
            {
              pageWidth: w,
              pageHeight: h,
              text: "",
              sources: [],
              frame: {
                x,
                y,
                width: Math.min(280, w - x),
                height: Math.min(100, h - y),
              },
              size: 12,
              lineHeight: 1.4,
              columns: 1,
              gap: 18,
              align: "left",
              color: "#202020",
              font: "sans",
              ...defaults,
            },
            null,
          ),
        );
        return;
      }
      if (!model || input.disabled || (busy && firstBackground?.id !== id) || composing) return;
      const { x, y } = localPoint(model,point(e));
      if (!insideDraft(x, y)) return;
      e.preventDefault();
      e.stopPropagation();
      input.focus({ preventScroll: true });
      drag = { pointerId: e.pointerId };
      const end = selectionHit(x, y);
      delete model.typingStyle;
      drag.anchor = e.shiftKey
        ? input.selectionDirection === "backward" ? input.selectionEnd : input.selectionStart
        : end;
      setDragRange(drag.anchor, end, true);
      layer.setPointerCapture(e.pointerId);
    });
    listen(layer, "pointermove", (e) => {
      if (drag?.pointerId !== e.pointerId || !model) return;
      const p = localPoint(model,point(e));
      setDragRange(drag.anchor, selectionHit(p.x, p.y));
    });
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
      listen(layer, event, (e) => {
        if (drag?.pointerId === e.pointerId) drag = null;
      });
    let words;
    listen(layer, "click", (e) => {
      if (e.detail !== 2 && e.detail !== 3) return;
      if (!model || input.disabled || composing || e.target.closest("button")) return;
      const { x, y } = localPoint(model,point(e));
      if (!insideDraft(x, y)) return;
      const glyph = hitGlyph(preview?.glyphs || [], x, y);
      if (!glyph) return;
      // The trailing half of a word's last glyph places the insertion caret
      // after the word. Word selection belongs to the actual glyph instead.
      if (e.detail === 2) {
        words ||= new Intl.Segmenter("zh", { granularity: "word" });
        const word = words.segment(model.text).containing(glyph.start);
        if (!word) return;
        input.setSelectionRange(word.index, word.index + word.segment.length);
      } else {
        // Triple click selects a logical paragraph, including soft PDF wraps.
        const soft = new Set(model.softBreaks);
        let a = glyph.start, b = glyph.start;
        while (a > 0 && (model.text[a - 1] !== "\n" || soft.has(a - 1))) a--;
        while (b < model.text.length && (model.text[b] !== "\n" || soft.has(b))) b++;
        input.setSelectionRange(a, b);
      }
      selection();
    });
    for (const target of [move,...edges]) listen(target, "pointerdown", (e) => {
      if (e.button!==0 || !model || model.frames || model.cell || busy || composing) return;
      e.preventDefault();
      e.stopPropagation();
      move.focus({ preventScroll: true });
      move.setPointerCapture(e.pointerId);
      frameTools.startMove();
      const startPoint = point(e),
        x = startPoint.x,
        y = startPoint.y,
        f = { ...model.frame };
      let changed=false;
      move.onpointermove = (q) => {
        if (q.pointerId!==e.pointerId || !model) return;
        const p = point(q);
        const delta = frameTools.align(q,constrainedDelta(p.x - x, p.y - y, q.shiftKey));
        if (!changed) {
          if (!delta.x && !delta.y) return;
          remember();
          changed=true;
        }
        model.frame.x = Math.max(-14400, Math.min(14400, f.x + delta.x));
        model.frame.y = Math.max(-14400, Math.min(14400, f.y + delta.y));
        model.growth = "fixed";
        model.editedFrame=true;
        frameTools.report(q,"move");
        positionFrame();
        queue();
      };
      move.onpointerup = move.onpointercancel = move.onlostpointercapture = () => {
        frameTools.done();
        move.onpointermove = move.onpointerup = move.onpointercancel = move.onlostpointercapture = null;
        if (!model) return;
        showFields();
        move.focus({ preventScroll: true });
      };
    });
    listen(move, "keydown", (e) => {
      if (
        model &&
        !busy &&
        (e.ctrlKey || e.metaKey) &&
        ["z", "y"].includes(e.key.toLowerCase())
      ) {
        e.preventDefault();
        e.stopPropagation();
        restoreDraftHistory(e.key.toLowerCase() === "y" || e.shiftKey);
        return;
      }
      if (
        !model ||
        model.cell ||
        busy ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.isComposing
      )
        return;
      const delta = nudgeDelta(e.key, e.shiftKey, surface.rotation(page));
      if (!delta) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) remember();
      model.frame.x = Math.max(
        -14400,
        Math.min(14400, model.frame.x + delta.x),
      );
      model.frame.y = Math.max(
        -14400,
        Math.min(14400, model.frame.y + delta.y),
      );
      model.growth = "fixed";
      model.editedFrame=true;
      positionFrame();
      showFields();
      queue();
    });
    function setCellHeight(height) {
      const table = (result.tables || []).find(
        (t) => t.id === model.cell.tableId,
      );
      if (!table) throw Error("未找到单元格所属表格，草稿已保留");
      if (table.inferred)
        throw Error("此表格按原边界编辑；可显示溢出，暂不自动移动边框");
      const base = model.tableBaseFrame || clone(model.frame),
        bounds = model.tableBaseCell || clone(model.cell.bounds);
      model.tableBaseFrame = base;
      model.tableBaseCell = bounds;
      const own = Math.max(base.height, Math.min(h - model.frame.y, height));
      model.tableGrowth = {
        tableId: table.id,
        bounds: clone(table.bounds),
        y: bounds[3],
        delta: own - base.height,
      };
      model.frame.height = own;
      model.growth = "fixed";
      model.allowOverflow = false;
    }
    for (const grip of handles) listen(grip, "pointerdown", (e) => {
      if (e.button!==0 || !model || busy || composing || model.frames ||
          model.cell?.inferred || (model.cell && grip!==resize)) return;
      e.preventDefault();
      e.stopPropagation();
      grip.setPointerCapture(e.pointerId);
      const startPoint = point(e),
        x = startPoint.x,
        y = startPoint.y,
        start = framePose(model);
      let changed=false;
      grip.onpointermove = (q) => {
        if (q.pointerId!==e.pointerId || !model) return;
        const p = point(q);
        if (!changed) {
          if (p.x===x && p.y===y) return;
          remember();
          changed=true;
        }
        if (model.cell) setCellHeight(start.frame.height + p.y - y);
        else {
          setFramePose(model,resizePose(start,grip.dataset.edge,p.x-x,p.y-y,
            frameTools.linked(),q.ctrlKey||q.shiftKey||frameTools.locked()));
          model.growth="fixed";
          model.editedFrame=true;
          frameTools.report(q,"resize");
        }
        positionFrame();
        queue();
      };
      grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = () => {
        frameTools.done();
        grip.onpointermove = grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = null;
        if (!model) return;
        showFields();
        if (changed && model.cell)
          guarded(async () => {
            await prepareBackground(null, true);
            candidateButtons();
          });
        input.focus({ preventScroll: true });
      };
    });
    for (const [name, key] of [
      ["size", "size"],
      ["leading", "lineHeight"],
      ["spacing", "charSpacing"],
      ["color", "color"],
      ["align", "align"],
      ["columns", "columns"],
      ["indent", "firstIndent"],
      ["before", "paragraphBefore"],
      ["after", "paragraphGap"],
    ])
      listen(bar.querySelector("#pe-" + name), "change", (e) => {
        if (!model) return;
        remember();
        const value = [
          "size",
          "lineHeight",
          "columns",
          "charSpacing",
          "firstIndent",
          "paragraphBefore",
          "paragraphGap",
        ].includes(key)
          ? +e.target.value/fieldScale(key)
          : e.target.value;
        if (["size", "color", "charSpacing"].includes(key))
          rangeStyle(model, input.selectionStart, input.selectionEnd, {
            [key]: value,
          });
        else model[key] = value;
        if (key === "align") model.preserveAlignmentWidth = true;
        queue();
        input.focus({ preventScroll: true });
      });
    for (const k of ["bold", "italic"])
      listen(bar.querySelector("#pe-" + k), "click", () => {
        if (!model) return;
        remember();
        const r = activeStyle();
        const selected = (model.runs || []).filter(
          (r) => r.end > input.selectionStart && r.start < input.selectionEnd,
        );
        const v =
          input.selectionStart !== input.selectionEnd && selected.length
            ? !selected.every((r) => !!(r[k] ?? model[k]))
            : !(model.typingStyle?.[k] ?? r[k] ?? model[k]);
        rangeStyle(model, input.selectionStart, input.selectionEnd, { [k]: v });
        bar.querySelector("#pe-" + k).setAttribute("aria-pressed", v);
        queue();
        input.focus({ preventScroll: true });
      });
    listen(bar.querySelector("#pe-page-layer"), "change", (e) => {
      if (!model) return;
      remember();
      model.behindPage = e.target.value === "below";
      queue();
      input.focus({ preventScroll: true });
    });
    for (const b of bar.querySelectorAll("[data-order]"))
      listen(b, "click", () => {
        if (!model) return;
        remember();
        const values = (S.nativeEdits || [])
          .filter(
            (e) =>
              e.page === page &&
              e.id !== id &&
              !!e.model?.behindPage === !!model.behindPage,
          )
          .map((e) => e.model?.layerOrder || 0);
        const current = model.layerOrder || 0;
        model.layerOrder =
          b.dataset.order === "top"
            ? Math.max(current, ...values) + 1
            : b.dataset.order === "bottom"
              ? Math.min(current, ...values) - 1
              : b.dataset.order === "up"
                ? Math.min(...values.filter((n) => n >= current), current + 1) +
                  0.5
                : Math.max(...values.filter((n) => n <= current), current - 1) -
                  0.5;
        queue();
      });
    for (const e of bar.querySelectorAll("[data-frame]"))
      listen(e, "change", () => {
        if (
          !model ||
          model.frames ||
          model.cell?.inferred ||
          (model.cell && e.dataset.frame !== "height")
        )
          return;
        const n = +e.value;
        if (!Number.isFinite(n)) return;
        if (!model.cell && ["width","height"].includes(e.dataset.frame)) {
          frameTools.measure(e.dataset.frame,n);
          return;
        }
        remember();
        if (model.cell) {
          setCellHeight(n);
          guarded(async () => {
            await prepareBackground(null, true);
            candidateButtons();
          });
        } else if (["x","y"].includes(e.dataset.frame)) {
          model.frame[e.dataset.frame]+=n-frameBox(model)[e.dataset.frame];
          model.editedFrame=true;
        }
        model.growth = "fixed";
        model.allowOverflow = false;
        positionFrame();
        queue();
        input.focus({ preventScroll: true });
      });
    let overlapping = [];
    function drawOverlapSelect() {
      if (!model) return;
      const f = frameBoundsOnPage(model),
        intersects = (b) =>
          b.x < f.x + f.width &&
          b.x + b.width > f.x &&
          b.y < f.y + f.height &&
          b.y + b.height > f.y;
      const used = new Set(
        (S.nativeEdits || [])
          .filter((e) => e.page === page && e.type === "flow")
          .flatMap((e) => e.sources.map((s) => s.index)),
      );
      overlapping = [
        ...(S.nativeEdits || [])
          .filter(
            (e) =>
              e.page === page &&
              e.type === "flow" &&
              e.id !== id &&
              intersects(frameBoundsOnPage(e.model)),
          )
          .map((e) => ({ model: e.model, id: e.id })),
        ...candidates
          .filter(
            (c) =>
              intersects(frameBoundsOnPage(c.model)) &&
              !c.reason &&
              !c.model.sources.some(
                (s) =>
                  used.has(s.index) ||
                  model.sources.some((q) => q.index === s.index),
              ),
          )
          .map((c) => ({ model: c.model, id: null })),
      ];
      const select = bar.querySelector("#pe-overlap-select");
      select.replaceChildren(new Option("选择重叠段落…", ""));
      overlapping.forEach((e, i) => {
        const option = new Option(
          e.model.text.slice(0, 35) || "空文本框",
          String(i),
        );
        if (e.model.text) option.setAttribute("translate", "no");
        select.add(option);
      });
      select.disabled = !overlapping.length;
    }
    listen(bar.querySelector("#pe-overlap-select"), "change", (e) => {
      if (e.target.value === "") return;
      const item = overlapping[+e.target.value];
      guarded(() => activate(item.model, item.id));
    });
    const panels = new Map();
    for (const [triggerId, selector] of [
      ["pe-more", ".pe-properties"],
      ["pe-transform", ".pe-transform-panel"],
      ["pe-font", ".pe-font-panel"],
      ["pe-fallback", "#pe-fallback-panel"],
    ]) {
      const trigger = bar.querySelector("#" + triggerId);
      const panel = bar.querySelector(selector);
      panel.id ||= triggerId + "-panel";
      trigger.setAttribute("aria-controls", panel.id);
      trigger.setAttribute("aria-expanded", "false");
      panels.set(triggerId, { trigger, panel });
    }
    let activePanel = null;
    function closePanel(restoreFocus = false) {
      if (!activePanel) return;
      const { trigger, panel } = activePanel;
      panel.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      activePanel = null;
      if (restoreFocus) trigger.focus({ preventScroll: true });
    }
    function togglePanel(triggerId) {
      const next = panels.get(triggerId);
      const wasOpen = activePanel === next;
      closePanel();
      if (wasOpen) return false;
      fitPanels();
      next.panel.hidden = false;
      next.panel.scrollTop = 0;
      next.trigger.setAttribute("aria-expanded", "true");
      activePanel = next;
      return true;
    }
    const dismissPanel = (event) => {
      if (event.key !== "Escape" || event.isComposing || composing || !activePanel) return;
      event.preventDefault();
      event.stopPropagation();
      closePanel(true);
    };
    // Pointer formatting keeps the caret in the textarea. Intercept Escape
    // before its draft-cancel shortcut while an editor panel is open.
    listen(layer, "keydown", dismissPanel, { capture: true });
    listen(bar, "keydown", dismissPanel, { capture: true });
    listen(document, "pointerdown", (event) => {
      if (activePanel && !bar.contains(event.target)) closePanel();
    });
    listen(bar.querySelector("#pe-more"), "click", () => togglePanel("pe-more"));
    listen(bar.querySelector("#pe-close-properties"), "click", () => closePanel(true));
    listen(bar.querySelector("#pe-close-font"), "click", () => closePanel(true));
    listen(bar.querySelector("#pe-growth"), "change", (e) => {
      if (!model) return;
      remember();
      model.growth = e.target.value;
      delete model.preserveAlignmentWidth;
      model.allowOverflow = false;
      showFields();
      queue();
      input.focus({ preventScroll: true });
    });
    listen(bar.querySelector("#pe-layout-mode"), "change", () => {
      if (!model) return;
      remember();
      model.layoutMode = bar.querySelector("#pe-layout-mode").value;
      queue();
    });
    listen(bar.querySelector("#pe-recommend"), "click", () => {
      if (!model) return;
      remember();
      const q = suggestGrowth(
        model,
        result.objects,
        ai.regions || [],
        S.nativeEdits || [],
        page,
        id,
      );
      model.growth = "auto";
      delete model.preserveAlignmentWidth;
      model.growthDirection = q.direction;
      model.growthReason = q.reason;
      model.allowOverflow = false;
      showFields();
      queue();
    });
    listen(bar.querySelector("#pe-accept"), "click", () => {
      acceptedConflicts = JSON.stringify(
        lastConflicts.map((c) => [c.kind, c.bounds]),
      );
      bar.querySelector(".pe-notice").hidden = true;
      status("已保留重叠效果，可完成编辑或保存");
    });
    listen(bar.querySelector("#pe-warning-only"), "change", (e) => {
      ignoreConflicts = e.target.checked;
      if (ignoreConflicts) noticeOpen = false;
      updateWarnings(preview, lastConflicts);
    });
    listen(fitText, "click", async () => {
      if (!model || composing || closed || fitText.disabled) return;
      const rev = revision, target = model;
      fitText.disabled = true;
      status("正在测量可用字号…");
      try {
        const {fitted} = await window.desktop.flowLayout({...snapshotModel(model), fitFrame:true});
        if (closed || model !== target || rev !== revision || composing || !fitted) return;
        remember();
        model.size = fitted.size;
        model.runs = fitted.runs;
        model.layoutMode = "reflow";
        delete model.fastLayout;
        delete model.typingStyle;
        showFields();
        queue();
        input.focus({preventScroll:true});
      } catch (err) {
        if (!closed && model === target && rev === revision) status(err.message, true);
      } finally {
        fitText.disabled = false;
      }
    });
    listen(bar.querySelector("#pe-overflow"), "click", () => {
      if (!model) return;
      input.focus({ preventScroll: true });
      input.setSelectionRange(model.text.length, model.text.length);
      selection();
      surface.reveal(caret);
    });
    listen(bar.querySelector("#pe-full-diff"), "click", () =>
      guarded(() => ctx.openPageDiff()),
    );
    listen(bar.querySelector("#pe-compare"), "click", () => {
      const on = !layer.classList.contains("compare-original");
      layer.classList.toggle("compare-original", on);
      bar.querySelector("#pe-compare").setAttribute("aria-pressed", on);
      bar.querySelector("#pe-compare").textContent = on
        ? "返回编辑效果"
        : "原文对照";
      input.disabled = on;
    });
    listen(bar.querySelector("#pe-default-style"), "click", () => {
      if (!model) return;
      const r =
        (model.runs || []).find(
          (r) =>
            r.start <= input.selectionStart && r.end > input.selectionStart,
        ) || model;
      localStorage.setItem(
        "folio-new-text-style",
        JSON.stringify({
          ...r,
          start: undefined,
          end: undefined,
          lineHeight: model.lineHeight,
          align: model.align,
        }),
      );
      status("已保存新增文字的默认样式");
    });
    listen(bar.querySelector("#pe-problems"), "click", () => {
      ignoreConflicts = false;
      noticeOpen = true;
      acceptedConflicts = "";
      bar.querySelector("#pe-warning-only").checked = false;
      queue();
    });
    listen(bar.querySelector("#pe-copy-style"), "click", () => {
      if (!model) return;
      const r =
        (model.runs || []).find(
          (r) =>
            r.start <= input.selectionStart && r.end > input.selectionStart,
        ) || model;
      styleClipboard = Object.fromEntries(
        [
          "fontKey",
          "fontName",
          "size",
          "color",
          "charSpacing",
          "wordSpacing",
          "bold",
          "italic",
          "latinFontKey",
          "latinFontName",
          "cjkFontKey",
          "cjkFontName",
        ]
          .filter((k) => r[k] != null)
          .map((k) => [k, r[k]]),
      );
      styleClipboard = {
        character: styleClipboard,
        paragraph: Object.fromEntries(
          [
            "lineHeight",
            "paragraphGap",
            "paragraphBefore",
            "firstIndent",
            "align",
          ].map((k) => [
            k,
            model[k] ?? (k === "lineHeight" ? 1.4 : k === "align" ? "left" : 0),
          ]),
        ),
      };
      bar.querySelector("#pe-paste-style").disabled = false;
      status("样式已吸取，选择目标文字后应用");
    });
    listen(bar.querySelector("#pe-paste-style"), "click", () => {
      if (!model || !styleClipboard) return;
      remember();
      const scope = bar.querySelector("#pe-style-scope").value;
      if (scope !== "paragraph")
        rangeStyle(
          model,
          input.selectionStart,
          input.selectionEnd,
          styleClipboard.character,
        );
      if (scope !== "character") Object.assign(model, styleClipboard.paragraph);
      showFields();
      queue();
      input.focus({ preventScroll: true });
    });
    let fontRecommendations = [];
    const fontScopeHint = document.createElement("p");
    fontScopeHint.id = "pe-font-selection";
    fontScopeHint.setAttribute("role", "status");
    bar.querySelector("#pe-font-search").before(fontScopeHint);
    let fontObserver = null;
    let fontSearchTimer = null;
    signal.signal.addEventListener(
      "abort",
      () => {
        fontObserver?.disconnect();
        clearTimeout(fontSearchTimer);
      },
      { once: true },
    );
    const drawFonts = () => {
      fontObserver?.disconnect();
      const previews = new WeakMap();
      fontObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries)
            if (entry.isIntersecting) {
              fontObserver.unobserve(entry.target);
              const show = previews.get(entry.target);
              fontPreviewQueue = fontPreviewQueue.then(show, show);
            }
        },
        { root: bar.querySelector("#pe-font-list"), rootMargin: "36px" },
      );
      const list = bar.querySelector("#pe-font-list"),
        query = bar.querySelector("#pe-font-search").value.trim().toLowerCase();
      const selected = input.selectionEnd - input.selectionStart;
      fontScopeHint.textContent = selected
        ? selected === input.value.length
          ? "应用范围：当前整段"
          : `应用范围：已选择的 ${selected} 个字符`
        : "应用范围：后续输入；请先选中文字以修改原文";
      list.replaceChildren();
      const documentFonts = Object.values(result.fonts || {}).map((f) => ({
        ...f,
        source: "文档字体",
        name: f.fontName,
      }));
      const recent = JSON.parse(
        localStorage.getItem("folio-recent-fonts") || "[]",
      );
      const all = [
        ...fontRecommendations.map((f) => ({
          ...f,
          source: "字形推荐 · " + f.match + " · " + f.evidence + " 字证据",
        })),
        ...recent.map((f) => ({ ...f, source: "最近使用" })),
        ...documentFonts,
        ...(fontCatalog || []),
      ];
      let group = "";
      const seen = new Set();
      for (const f of all.filter((f) =>
        [
          fontLabel(f.name || f.fontName),
          f.name,
          f.fontName,
          f.family,
          f.postScriptName,
          ...(f.aliases || []),
        ]
          .join(" ")
          .toLowerCase()
          .includes(query),
      )) {
        const identity = f.id || f.fontKey || f.fontName;
        if (seen.has(identity)) continue;
        seen.add(identity);
        if (f.source !== group) {
          const h = document.createElement("h4");
          h.textContent = f.source;
          list.append(h);
          group = f.source;
        }
        const b = document.createElement("button");
        b.textContent = fontLabel(f.name || f.fontName);
        b.title = f.name || f.fontName;
        if (f.family)
          b.style.fontFamily = JSON.stringify(f.family) + ",sans-serif";
        b.dataset.fontFamily = f.family || f.fontName || "";
        // System faces are already installed: use their own family directly.
        // Only embedded faces need a small subset containing the displayed name.
        if (f.fontKey && !f.id) {
          const key = f.fontKey,
            label = b.textContent,
            cacheKey = key + ":" + label;
          const show = async () => {
            if (
              closed ||
              !b.isConnected ||
              bar.querySelector(".pe-font-panel").hidden
            )
              return;
            try {
              if (!previewFontCache.has(cacheKey))
                previewFontCache.set(
                  cacheKey,
                  (async () => {
                    const data = await call("font-data", {
                      fontKey: key,
                      previewText: label,
                    });
                    const family = "FolioPreview_" + key;
                    const face = new FontFace(
                      family,
                      decodeBase64(data.base64),
                    );
                    await face.load();
                    document.fonts.add(face);
                    return { face, family };
                  })(),
                );
              const data = await previewFontCache.get(cacheKey);
              if (!closed && b.isConnected)
                b.style.fontFamily =
                  JSON.stringify(data.family) + ",sans-serif";
              while (previewFontCache.size > 64) {
                const old = previewFontCache.keys().next().value;
                previewFontCache
                  .get(old)
                  .then((v) => document.fonts.delete(v.face))
                  .catch(() => {});
                previewFontCache.delete(old);
              }
            } catch {
              previewFontCache.delete(cacheKey);
              b.title += " · 名称预览使用系统字体";
            }
          };
          previews.set(b, show);
          fontObserver.observe(b);
        }

        b.title =
          b.textContent +
          (f.fontKey
            ? " · 可编辑（字符覆盖按原字体）"
            : f.id
              ? " · 本机字体"
              : " · 原字体不可复用");
        b.disabled = !f.fontKey && !f.id;
        b.onclick = () =>
          guarded(async () => {
            if (!model) return;
            const target = id,
              requestRevision = revision,
              start = input.selectionStart,
              end = input.selectionEnd,
              scope = bar.querySelector("#pe-font-script").value;
            const chosen = f.id
              ? await call("font-select", { fontId: f.id })
              : f;
            if (closed || target !== id || !model) return;
            if (requestRevision !== revision) {
              status("文字已更新，请重新选择字体", true);
              return;
            }
            remember();
            const patch =
              scope === "latin"
                ? {
                    latinFontKey: chosen.fontKey,
                    latinFontName: chosen.fontName,
                  }
                : scope === "cjk"
                  ? { cjkFontKey: chosen.fontKey, cjkFontName: chosen.fontName }
                  : {
                      fontKey: chosen.fontKey,
                      fontName: chosen.fontName,
                      latinFontKey: null,
                      latinFontName: null,
                      cjkFontKey: null,
                      cjkFontName: null,
                    };
            rangeStyle(model, start, end, patch);
            localStorage.setItem(
              "folio-recent-fonts",
              JSON.stringify(
                [
                  { ...f, ...chosen, name: chosen.fontName },
                  ...recent.filter(
                    (r) => (r.fontKey || r.id) !== (chosen.fontKey || f.id),
                  ),
                ].slice(0, 8),
              ),
            );
            closePanel();
            bar.querySelector("#pe-font").textContent = fontLabel(
              chosen.fontName,
            );
            queue();
            input.focus({ preventScroll: true });
          });
        list.append(b);
      }
      if (!seen.size) {
        const empty = document.createElement("p");
        empty.className = "pe-font-empty";
        empty.textContent = fontCatalog
          ? "未找到匹配字体，请尝试其他名称或清空搜索"
          : "正在读取本机字体…";
        list.append(empty);
      }
    };
    listen(bar.querySelector("#pe-font"), "click", () =>
      guarded(async () => {
        if (activationRunning) return;
        if (!togglePanel("pe-font")) return;
        drawFonts();
        bar.querySelector("#pe-font-search").focus();
        if (!fontCatalog) {
          status("正在读取本机字体…");
          const r = await readFontCatalog();
          if (closed) return;
          fontCatalog = r.fonts;
          drawFonts();
          status("选择字体，可在原页预览排版");
        }
      }),
    );
    listen(bar.querySelector("#pe-font-match"), "click", () =>
      guarded(async () => {
        if (!model?.fontKey) {
          status("此段原字体不可提取，暂无法比较字形", true);
          return;
        }
        const target = id,
          key = model.fontKey,
          requestRevision = revision,
          requestText = model.text,
          button = bar.querySelector("#pe-font-match");
        button.disabled = true;
        bar.querySelector("#pe-font-evidence").textContent =
          "正在比较实际轮廓和字宽…";
        try {
          const r = await call("font-recommend", {
            fontKey: key,
            sample: model.text,
            missing: model.text,
          });
          if (
            closed ||
            target !== id ||
            key !== model?.fontKey ||
            requestRevision !== revision ||
            requestText !== model.text
          ) {
            if (!closed)
              bar.querySelector("#pe-font-evidence").textContent =
                "文字已更新，旧推荐已忽略；可重新推荐。";
            return;
          }
          fontRecommendations = r.fonts;
          drawFonts();
          bar.querySelector("#pe-font-evidence").textContent = r.fonts.length
            ? "按轮廓与字宽排序；样本一致不代表整套字体已被证明相同。"
            : "本机没有覆盖全文且具有足够字形证据的候选。";
        } finally {
          if (!closed) button.disabled = false;
        }
      }),
    );
    listen(bar.querySelector("#pe-font-search"), "input", () => {
      clearTimeout(fontSearchTimer);
      fontSearchTimer = setTimeout(drawFonts, 100);
    });
    listen(bar.querySelector("#pe-fallback"), "click", () => {
      if (!togglePanel("pe-fallback")) return;
      const p = bar.querySelector("#pe-fallback-panel");
      p.replaceChildren();
      const close = document.createElement("button");
      close.textContent = "关闭替代详情";
      close.onclick = () => closePanel(true);
      p.append(close);
      for (const f of preview?.fallbackDetails || []) {
        const b = document.createElement("button");
        b.setAttribute("translate", "no");
        b.textContent = `${f.text}：${f.original} → ${f.actual}${f.match ? ` · ${f.match}（${f.confidence}置信）` : ""}`;
        b.onclick = () => {
          closePanel();
          input.setSelectionRange(f.start, f.end);
          input.focus({ preventScroll: true });
          selection();
        };
        p.append(b);
      }
    });
    listen(bar.querySelector("#pe-link"), "click", () => {
      if (!model) {
        status("先点击需要接续的第一段");
        return;
      }
      linkMode = linkMode === "chain" ? false : "chain";
      bar.querySelector("#pe-link").setAttribute("aria-pressed", linkMode);
      hits.style.pointerEvents = linkMode ? "auto" : "";
      status("点击下一个文本框：保留各框边界，按连接顺序续排");
    });
    function setAdding(enabled) {
      newMode=enabled;
      bar.querySelector("#pe-new").setAttribute("aria-pressed",String(enabled));
      layer.classList.toggle("placing-text",enabled);
      hits.inert=enabled;
      bar.querySelector("#pe-cancel").disabled=!enabled && !model;
      if (enabled) status("点击页面放置文字，按 Esc 取消");
      else if (!model) status(candidates.length
        ? t("第 {0} 页 · 已识别版面，可点击文字开始编辑",[page])
        : t("第 {0} 页 · 点击“添加文字”创建文本框",[page]));
    }
    listen(document,"keydown",e=>{
      if (!newMode || e.key!=="Escape" || e.isComposing || document.querySelector("#modal[open]"))return;
      e.preventDefault();
      e.stopPropagation();
      setAdding(false);
      bar.querySelector("#pe-new").focus({preventScroll:true});
    },{capture:true});
    listen(bar.querySelector("#pe-new"), "click", () =>
      guarded(async () => {
        closePanel();
        if(newMode)return setAdding(false);
        await finish(false);
        if (!closed) setAdding(true);
      }),
    );
    listen(bar.querySelector("#pe-cancel"), "click", () => {
      closePanel();
      if (newMode) return setAdding(false);
      cancelDraft();
    });
    listen(bar.querySelector("#pe-tables"), "click", () => {
      const show = layer.classList.toggle("show-table-cells");
      if (result.tables?.some(t=>t.rows>=20 && t.columns>=20)) {
        candidates = pageCandidates(result.objects,w,h,ai.regions || [],result.tables,{includeGrids:show});
        candidateButtons();
      }
      const found = new Set(candidates.filter(c=>c.model.cell).map(c=>c.model.cell.tableId));
      bar
        .querySelector("#pe-tables")
        .setAttribute(
          "aria-pressed",
          layer.classList.contains("show-table-cells"),
        );
      status(
        !show ? "已隐藏单元格边框" : found.size
          ? `已识别 ${found.size} 个表格，点击单元格直接编辑，Tab / Shift+Tab 切换`
          : "当前页未检测到可编辑的有线表格",
      );
    });
    listen(bar.querySelector("#pe-done"), "click", () =>
      guarded(() => finish(true)),
    );
    function cancelDraft(redraw = true, applied = false) {
      clearColumnProof();
      preparedLayout = null;
      drag = null;
      pendingEdit = null;
      paintedSelection = null;
      firstBackground = null;
      committedInk = null;
      revision++;
      clearTimeout(timer);
      clearTimeout(preciseTimer);
      precise = null;
      fastReady = false;
      fastInk.hidden = true;
      if (showingPrecise) setPreciseView(false);
      model = null;
      frameTools.begin(null);
      content.style.transform="";
      tools.hidden = true;
      bar.querySelector("#pe-font-source").textContent = "";
      bar.querySelector("#pe-resolve-font").hidden = true;
      bar.querySelector("#pe-cancel").disabled = true;
      layer.querySelector(".page-edit-overflow-hit")?.remove();
      warningSummary.hidden = true;
      noticeOpen = false;
      preview = null;
      initial = null;
      id = null;
      S.flowDraftDirty = false;
      showCollisions([]);
      bar.querySelector("strong").textContent = "页面编辑";
      bar.querySelector(".pe-notice").hidden = true;
      bar.querySelector("#pe-fallback").hidden = true;
      readParagraph.hidden=true;
      layer.classList.remove("compare-original");
      input.disabled = false;
      bar.querySelector("#pe-compare").textContent = "原文对照";
      bar.querySelector("#pe-compare").setAttribute("aria-pressed", "false");
      ink.hidden = base.hidden = frame.hidden = true;
      marks.replaceChildren();
      caret.hidden = true;
      input.blur();
      composition.hidden = true;
      window.desktop?.setDirty?.(S.dirty);
      if (redraw) candidateButtons();
      ctx.scheduleRecovery?.(true);
      status(applied ? "已应用本段。点击段落继续编辑。" : "已取消本段，原 PDF 未改变。点击段落继续编辑。");
    }
    async function finish(exit = false, redraw = true, switching = false, saving = false) {
      // A click on Done / Save during OCR, font loading or background
      // preparation belongs to the pending draft. Do not discard that click.
      // The switch itself must only finish the previous draft, never await
      // its own activation. Concurrent saves share the same commit.
      if (!switching && activationTask) await activationTask;
      if (closed) return;
      if (finishTask) {
        await finishTask;
        if (!closed && exit) destroy();
        return;
      }
      // An idle comparison layout cannot provide the PDF fragment for Apply.
      clearTimeout(preciseTimer);
      activeFinishes++;
      const task = finishDraft(exit, redraw, saving);
      finishTask = task;
      try {
        return await task;
      } finally {
        if (finishTask === task) finishTask = null;
        activeFinishes--;
        if (!activeFinishes && !closed && model && !composing && !showingPrecise && fastReady)
          schedulePrecise();
      }
    }
    async function finishDraft(exit, redraw, saving) {
      if (composing) {
        // Chromium can dispatch the IME's final input just after the pointer
        // click. Let it complete before checking the revision or dirty flag.
        const current = id;
        await new Promise((resolve) => {
          const ready = () => {
            clearTimeout(timeout);
            input.removeEventListener("compositionend", ready);
            setTimeout(resolve, 0);
          };
          const timeout = setTimeout(ready, 1200);
          input.addEventListener("compositionend", ready);
          input.blur();
        });
        if (closed || current !== id) return;
        if (composing) {
          input.focus({ preventScroll: true });
          throw Error("请先完成当前输入法组词");
        }
      }
      const stage = firstBackground;
      if (stage && stage.id === id) {
        if (S.flowDraftDirty && canFast(model) && model.layoutMode !== "reflow") {
          // The background depends on source ink only. Start missing-glyph lookup
          // against the active draft while the source is being removed.
          const target = model;
          void fastFonts.prepare(target).then(() => {
            if (!closed && id === stage.id && model === target && !composing)
              fastFonts.matchMissing(target);
          }).catch(() => {}); // The commit loop retries or uses native layout.
        }
        await ensureFirstBackground(stage);
        if (closed || id !== stage.id) return;
      }
      if (busy) throw Error("正在准备页面，请稍候");
      if (composing) throw Error("请先完成当前输入法组词");
      if (!model) {
        if (exit) destroy();
        return;
      }
      // A visible, explicitly selected comparison is what the user sees
      // when saving. A background result or a clean preview is never applied.
      if (showingPrecise && S.flowDraftDirty) useRefined();
      const applying = !!model && S.flowDraftDirty;
      if (applying) {
        const activeId = id;
        // Font matching and keystrokes can replace a fast preview while the
        // native writer is rendering. Only the same revision's PDF can commit.
        for (;;) {
          const rev = revision;
          if (canFast(model) && model.layoutMode !== "reflow") {
            try {
              if (!fastReady || !fastFonts.ready(model)) await fastFonts.prepare(model);
              if (closed || id !== activeId) return;
              if (rev !== revision) continue;
              fastReady = true;
            } catch {
              if (closed || id !== activeId) return;
              if (rev !== revision) continue;
              fastReady = false;
            }
            if (fastReady) await fastFonts.settle(model);
          }
          if (closed || id !== activeId) return;
          if (rev !== revision) continue;
          await reflow();
          if (closed || id !== activeId) return;
          if (rev !== revision) continue;
          if (validRevision !== rev || !preview?.fragment)
            throw Error(bar.querySelector("#pe-status").textContent);
          break;
        }
        busy = true;
        input.disabled = true;
        try {
          let edits = (S.nativeEdits || []).filter((e) => e.id !== id);
          const entry = flowEntry(preview.fragment);
          const at = (S.nativeEdits || []).findIndex((e) => e.id === id);
          if (at < 0) edits.push(entry);
          else edits.splice(at, 0, entry);
          const commitSource = S.bytes;
          await arrangedEdits(edits);
          const sameDraft=()=>!closed && id===activeId && S.bytes===commitSource;
          let fitted=false, layerAccepted=false, rubyAccepted=false;
          while(sameDraft()) {
            try {
              await refreshNative(edits, S.ocr || [], S.ocrReference, saving);
              break;
            } catch (error) {
              if (!sameDraft())return;
              const item=edits.find(e=>e.id===activeId);
              if (!fitted && item && error.message.includes("新文字超出原 PDF 裁剪边界")) {
                const replacement=await fitClippedEdit(item,result,nativeRequest,ctx.confirmDialog,sameDraft);
                if(!sameDraft())return;
                if(!replacement)throw error;
                fitted=true;
                edits=edits.map(e=>e===item?{...replacement,ruby:undefined}:e);
                continue;
              }
              if (!rubyAccepted && item && error.message.includes("上方有独立注音")) {
                const ruby=rubyResolution(item,result.objects,candidates,edits,S.nativeEdits?.[at]);
                if (!ruby) throw error;
                const keep=ruby.labels.filter(a=>a.action==="keep");
                if (keep.length) {
                  if (!ctx.confirmDialog) throw error;
                  const bases=[...new Set(keep.map(a=>a.base))].join("、");
                  const allow=await ctx.confirmDialog(
                    "确认注音位置",
                    t("“{0}”的注音是独立文字，无法确定新位置。可先保留注音原位，再单独编辑注音，也可以取消并调整正文。",[bases]),
                    "保留注音原位",
                  );
                  if (!sameDraft()) return;
                  if (!allow) throw Error("已保留草稿，可调整文字位置后再保存");
                  rubyAccepted=keep.length===ruby.labels.length;
                }
                const preflight=keep.length ? item.preflight :
                  editWarnings(item.model,preview,lastConflicts.filter(c=>c.kind!=="annotation"));
                edits=edits.map(e=>e===item?{...e,ruby,preflight}:e);
                continue;
              }
              if (layerAccepted || !error.message.includes("原文与其他绘制对象交错重叠") || !ctx.confirmDialog)
                throw error;
              const allow = await ctx.confirmDialog(
                "确认文字层次",
                "原来的文字和图形交错绘制。按当前排版应用后，部分文字可能盖住图形。可以撤销这次调整。",
                "保留当前排版",
              );
              if (!sameDraft())return;
              if (!allow) throw Error("已保留草稿，可调整文字位置后再保存");
              layerAccepted=true;
              edits = edits.map(e => e.id !== activeId ? e : {
                ...e, model: { ...e.model, acceptPaintOrder: true },
              });
            }
          }
          if(!sameDraft())return;
          commit(clone(S.nodes), { nativeEdits: edits });
        } finally {
          busy = false;
          input.disabled = false;
        }
      }
      cancelDraft(redraw && !exit, applying);
      if (exit) destroy();
      else mount();
    }
    function destroy() {
      clearColumnProof();
      firstBackground = null;
      closed = true;
      fastFonts.dispose();
      clearTimeout(activationTimer);
      pendingActivation?.resolve(false);
      pendingActivation = null;
      revision++;
      clearTimeout(timer);
      clearTimeout(backgroundTimer);
      clearTimeout(preciseTimer);
      clearTimeout(collisionTimer);
      backgroundSerial++;
      backgroundTask?.cancel();
      background?.destroy();
      base.width = base.height = 0;
      signal.abort();
      observer.disconnect();
      resizeObserver.disconnect();
      layer.remove();
      bar.remove();
      document.body.classList.remove("page-edit-mode");
      document
        .querySelector('[data-action="flow-edit"]')
        ?.setAttribute("aria-pressed", "false");
      S.flowDraftDirty = false;
      S.flowEdit = null;
      session = null;
    }
    for (const [id, iconName, label] of [
      ["pe-link", "link", "连接文本框"],
      ["pe-new", "text", "添加文字"],
      ["pe-cancel", "close", "取消"],
      ["pe-done", "check", "完成编辑"],
      ["pe-close-properties", "close", ""],
      ["pe-close-font", "close", ""],
    ])
      bar.querySelector("#" + id).innerHTML =
        `<i data-icon="${iconName}"></i>${id === "pe-done" || id === "pe-new" ? "<span>" + label + "</span>" : label}`;
    icons(bar);
    candidateButtons();
    status(
      candidates.length
        ? `第 ${page} 页 · 点击原页文字开始编辑 · 版式分析在后台进行`
        : `第 ${page} 页 · ${result.editSummary?.message || "点击“添加文字”创建文本框"}`,
    );
    return {
      page,
      mount,
      finish,
      updateAI: (r) => {
        if (closed) return;
        ai = r;
        // Background analysis may finish after Apply or Cancel. Keep the
        // latest edit confirmation even after the active draft is cleared.
        if (!model && !newMode && revision === 0) {
          status(
            ai.error
              ? "版式分析暂不可用，当前使用几何布局"
              : candidates.length ? `第 ${page} 页 · 已识别版面，可点击文字开始编辑`
              : t("第 {0} 页 · 点击“添加文字”创建文本框",[page]),
          );
          bar.querySelector("#pe-status").title = ai.error || "";
        }
        if (model) return; // Do not replace hit regions while a user is editing.
        // Freeze hit regions for this editing session. AI remains a growth
        // hint; its arrival time must not change the user's click ownership.
        if (S.structures?.some(c => c.page === page && c.locked)) candidateButtons();
      },
      draft: () =>
        model && S.flowDraftDirty
          ? {
              page,
              id,
              model: snapshotModel(model),
              initial,
              ...inputRange(),
            }
          : null,
      restoreDraft: async (d) => {
        await activate(d.model, d.id);
        initial = d.initial;
        input.setSelectionRange(d.start, d.end, d.direction);
        queue();
      },
      flush: (options) => finish(false, true, false, options?.saving),
      destroy,
      get editing() {
        return !!model;
      },
    };
  }
  return start;
}
