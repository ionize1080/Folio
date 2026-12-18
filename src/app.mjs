import {filterRecord} from "./bookmark-filter.mjs";
import {filterAttributes,filterFeedback,installAttributeFilter} from "./bookmark-filter-ui.mjs";
import {bookmarkRowLayout} from "./bookmark-row-layout.mjs";
import {draggedSections, pagePositions, capturePageView, restorePageSelection, verifyMovedOutline} from "./bookmark-move.mjs";
import {bookmarkPanel} from "./bookmark-panel.mjs";
import {textOutlines} from "./text-outlines-ui.mjs";
import {defaultBookmark, sectionRanges} from "./bookmark-navigation.mjs";
import {formatPreset} from "./bookmark-presets.mjs";
import {installBookmarkPresets} from "./bookmark-presets-ui.mjs";
import {archiveProfile} from "./archive-profile.mjs";
import { annotationRect } from "./annotation-style.mjs";
import { replyNote, removeComment } from "./review-model.mjs";
import { annotationDialog, beginDrawing, paintAnnotation } from "./annotation-ui.mjs";
import {applyAppearance, paletteControls, frameWeightControls, palettes} from "./appearance.mjs";
import {installColorPicker} from "./color-picker.mjs";
import {enhanceChoices} from "./choice-chips.mjs";
import {installTargetThumb} from "./target-thumb.mjs";
import { pdfLoadingOptions } from './pdf-loading.mjs';
import { exchangeDialog as openExchange } from "./bookmark-exchange-ui.mjs";
import { resolvePageInput } from "./page-labels.mjs";
import { buildExportSnapshot, rememberPageContent } from "./export-snapshot.mjs";
import {
  installLocalization,
  languagePicker,
  t,
  getLanguage,
  setLanguage,
} from "./i18n.mjs";
import { installWorkspace } from "./workspace.mjs";
import { installCommandPalette } from "./command-palette.mjs";
import { installThumbnailSidebar } from "./thumbnail-sidebar.mjs";
import { installCommentSidebar } from "./comment-sidebar.mjs";
import { showContextMenu, installTextContextMenu } from "./context-menu.mjs";
import { findPattern, findRanges, regexPages } from "./find-matches.mjs";
import { FIND_LIMIT, FindPageCache, scanPages } from "./find-index.mjs";
import { drawFindMarks } from "./find-highlights.mjs";
import { installFindResults } from "./find-results.mjs";
import { selectedPageBands } from "./selection-rects.mjs";
import { installObjectSelection } from "./object-selection-ui.mjs";
import { installPageImages } from "./image-page-ui.mjs";
import { updateDialog } from "./update-ui.mjs";
import { pagePreview, restoredPreview, disposePreview, changedPreviewPages } from "./page-preview.mjs";
import { openLargeWorkspace } from "./large-workspace.mjs";
import DOMPurify from "./vendor/purify.es.mjs";
import { nativeRequest, releaseSource, flowPageRequest } from "./native-source.mjs";
import { DocumentSession, readSettings, safeJSON } from "./session-state.mjs";
import { editIdentity, immutableEdits } from "./edit-assets.mjs";
import { preparePDFOpen, decryptForOpen } from "./encrypted-open.mjs";
import { decryptDialog } from "./decrypt-ui.mjs";
import { RuleMemory, captureFields, restoreFields } from "./rule-memory.mjs";
import { tableDialog } from "./table-ui.mjs";
import { pageDiff } from "./page-diff.mjs";
import { splitDialog } from "./bookmark-split-ui.mjs";
import { installDropOpen } from "./drop-open.mjs";
import { bindUnit, preferredUnit, fromPoints, toPoints } from "./units.mjs";
import { encodeProject, decodeProject } from "./project.mjs";
import { copyRegionDialog } from "./copy-region-ui.mjs";
import { installPagePicker, compactPages } from "./page-picker.mjs";
import { extractLines } from "./text-lines.mjs";
import { usesHeadingStyle } from "./heading-rules.mjs";
import { sourceFields, formatFields, viewFields, syncStyleFields, pickHeadingStyle, stylePatch, sampledStyle, positionFields } from "./heading-controls.mjs";
import { ruleLevels, enabledHeadingRules, headingFromSelection, sampleInset } from "./heading-position.mjs";
import { patchStyles, duplicatePlan } from "./bookmark-tools.mjs";
import {installBookmarkQC} from "./bookmark-qc-ui.mjs";
import { installBookmarkUI } from "./bookmark-ui.mjs";
import { smartTocDialog } from "./smart-toc-ui.mjs";
import { installNativeUI } from "./native-ui.mjs";
import { describeChanges } from "./changes.mjs";
import { PageSurface } from "./viewer.mjs";
import {installReadingLinks} from "./reading-links.mjs";
import {
  pageRange,
  defaultRules,
  industryRules,
  insertGenerated,
} from "./generation.mjs";
import { recoveryStore, recoveryRead, recoveryList } from "./recovery.mjs";
import { installShortcuts, shortcutDialog } from "./shortcuts.mjs";
import * as pdfjs from "./vendor/pdf.mjs";
import {
  MODES,
  uid,
  clone,
  makeNode,
  validate,
  descendants,
  depths,
  childrenMap,
  move,
  sortTree,
  deduplicate,
  parseTOC,
  History,
  shareOCR,
} from "./model.mjs";
import { icons, icon } from "./icons.mjs";
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "./vendor/pdf.worker.mjs",
  import.meta.url,
).href;
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)],
  esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const settings = readSettings(
  {
    whitespaceUnit: "mm",
    saveSummary: false,
    protect: true,
    restoreView: true,
    ignoreZoom: false,
    layout: "continuous",
    leftMode: "full",
    rightMode: "narrow",
    inspectorWidth: 280,
    wrap: false,
    bookmarkSize: 12,
    bookmarkZoom: "inherit",
    bookmarkStyle: false,
    bookmarkColor: "#263449",
    bookmarkBold: false,
    bookmarkItalic: false,
    bookmarkHide: false,
    bookmarkCurrent: true,
    bookmarkLabels: false,
    bookmarkMovePages: false,
    gaps: true,
    cover: true,
    shortcuts: {},
    theme: "system",
    cornerRadius: 8,
    editFramePixels: 1,
    palette:"cobalt", customAccent:"#165DDB", selectionColor:"#5370f5", selectionBorder:false, targetThumb:true, showTargetMarker:true, targetMarkerColor:"#db8c36",
    sidebar: 250,
    row: 34,
    quality: 2,
    undo: 40,
    showBookmarks: true,
    saveMode: "auto",
    wheelLines: 3,
  },
  localStorage.getItem("folio-settings"),
);
installLocalization();
installColorPicker();
const documentSession = new DocumentSession();
const S = {
  sessionId: documentSession.id,
  pdf: null,
  bytes: null,
  name: "",
  nodes: [],
  selected: new Set(),
  collapsed: new Set(),
  page: 1,
  zoom: "width",
  handle: null,
  working: false,
  baseline: null,
  scale: 1,
  rotation: {},
  annotations: [],
  nativeEdits: [],
  structures: [],
  ocr: [],
  metadata: null,
  info: null,
  dirty: false,
  busy: false,
  visible: [],
  index: new Map(),
  depth: new Map(),
  children: new Map(),
  view: null,
  history: new History(settings.undo),
  filter: "",
  hits: [],
  hitIndex: -1,
};
let worker = null,
  sequence = 0,
  pending = new Map(),
  renderToken = 0,
  renderTask,
  textTask,
  filterTimer,
  toastTimer,
  findToken = 0,
  modalCleanup = null;
function launchWorker() {
  worker?.terminate();
  pending.forEach((p) => p.reject(Error("文档已切换")));
  pending.clear();
  worker = new Worker(new URL("./pdf-worker.mjs", import.meta.url), {
    type: "module",
  });
  worker.onmessage = (e) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    if(e.data.progress){showSaveProgress(e.data.progress);return;}
    pending.delete(e.data.id);
    e.data.error ? p.reject(Error(e.data.error)) : p.resolve(e.data.result);
  };
  worker.onerror = (e) => {
    for (const p of pending.values())
      p.reject(Error(e.message || "PDF 引擎异常"));
    pending.clear();
  };
}
function rpc(method, args, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, method, args }, transfer);
  });
}
function toast(text) {
  $("#toast").textContent = text;
  $("#toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("#toast").classList.remove("show"), 4200);
}
toast.pending = function (text) {
  // A cached page may open in a single frame. Do not flash a notice, or
  // dismiss a newer warning if the current request finishes afterwards.
  const previous = toastTimer;
  let shown;
  const delay = setTimeout(() => {
    if (toastTimer !== previous) return;
    toast(text);
    shown = toastTimer;
  }, 180);
  return () => {
    clearTimeout(delay);
    if (shown && toastTimer === shown) {
      clearTimeout(shown);
      $("#toast").classList.remove("show");
    }
  };
};
function status(text) {
  $("#status").textContent = text;
}
function recoveryNotice(info) {
  if(info?.reviewKind==="geometry")
    return t("已在副本中修正第 {0} 页的异常页面参数，显示范围未变。请核对后另存。",[info.geometryList]);
  if(info?.reviewKind==="geometry-original")
    return t("第 {0} 页的页面参数异常，已保留原始数据。请核对这些页的显示和编辑结果。",[info.geometryList]);
  if (info?.reviewKind === "objects")
    return t("部分对象无法解码。副本保留了可显示的页面，原有书签、字体或表单可能不完整。请对照原件核查。");
  if (info?.reviewKind === "content")
    return t("部分页面内容无法解码，可能显示为空白。副本保留了原始数据，可以新增书签和批注。");
  return "";
}
function updatePreflight() {
  const recovery = recoveryNotice(S.info);
  const notices = (S.nativeEdits || []).filter(
    (e) => e.preflight?.messages?.length,
  );
  let button = $("#document-preflight");
  if (!button) {
    button = document.createElement("button");
    button.id = "document-preflight";
    button.className = "document-preflight";
    button.setAttribute("aria-label", "查看编辑提示");
    $("#status").after(button);
    button.onclick = () => {
      const items = (S.nativeEdits || []).filter(
        (e) => e.preflight?.messages?.length,
      );
      toast([recoveryNotice(S.info), ...items.map(e => `第 ${e.page} 页：${e.preflight.messages.join("；")}`)]
        .filter(Boolean).join("\n"));
    };
  }
  button.hidden = !notices.length && !recovery;
  button.textContent = S.info?.reviewKind==="geometry" ? t("已修正页面参数") :
    S.info?.reviewKind==="geometry-original" ? t("检查页面参数") :
    recovery ? "部分恢复" : `${notices.length} 项编辑提示`;
  button.title = [recovery, ...notices.map(e => `第 ${e.page} 页：${e.preflight.messages.join("；")}`)]
    .filter(Boolean).join("\n");
}
function setDirty(value = true) {
  updatePreflight();
  S.dirty = value;
  if (S.name) window.desktop?.tabMeta?.({name:S.name, handle:S.handle});
  $("#dirty-dot").classList.toggle("changed", value);
  window.desktop?.setDirty(value);
  scheduleRecovery();
}
function setBusy(value, label = "处理中…") {
  if (S.busy !== value) window.desktop?.tabMeta?.({ busy: !!value });
  S.busy = value;
  const overlay = $("#busy");
  if (overlay.hidden !== !value) overlay.hidden = !value;
  const message = $("#busy-text");
  if (message.textContent !== label) message.textContent = label;
  for (const button of $$("[data-doc]")) {
    const disabled = (value && !button.hasAttribute("data-cancel")) || !S.pdf;
    if (button.disabled !== disabled) button.disabled = disabled;
  }
}
const ocrIdentities = new WeakMap();
const openedStates = new WeakMap();
function stateKey(v = snapshot()) {
  const blocks = v.ocr || [];
  if (!ocrIdentities.has(blocks))
    ocrIdentities.set(blocks, crypto.randomUUID());
  return JSON.stringify({
    ...v,
    nativeEdits: editIdentity(v.nativeEdits || []),
    ocr: ocrIdentities.get(blocks),
  });
}
function snapshot() {
  return {
    nodes: S.nodes,
    rotation: S.rotation,
    annotations: S.annotations,
    nativeEdits: S.nativeEdits,
    structures: S.structures || [],
    ocr: S.ocr,
    ocrReference: S.ocrReference || null,
    metadata: S.metadata,
  };
}
function commit(nodes, extra = {}) {
  if (S.busy) throw Error("正在处理文档，请稍候");
  validate(nodes, S.info.pageCount);
  S.history.push(snapshot());
  S.nodes = nodes;
  if (extra.ocr) extra.ocr = shareOCR(extra.ocr);
  if (extra.nativeEdits) extra.nativeEdits = immutableEdits(extra.nativeEdits);
  documentSession.change();
  Object.assign(S, extra);
  setDirty(stateKey() !== S.baseline);
  rebuild();
}
async function restore(v) {
  if (!v) return;
  if (
    v.nativeEdits !== S.nativeEdits ||
    (v.ocr || []).length !== S.ocr.length ||
    v.ocr !== S.ocr
  )
    await refreshNative(v.nativeEdits || [], v.ocr || [], v.ocrReference);
  const rotationChanged = v.rotation !== S.rotation;
  Object.assign(S, v);
  documentSession.change();
  setDirty(stateKey() !== S.baseline);
  if (rotationChanged) thumbnailSidebar?.invalidate();
  rebuild();
  renderPage();
}
async function restoreHistory(direction) {
  if (S.busy) return;
  await S.imageEdit?.finish(true);
  const past = [...S.history.past],
    future = [...S.history.future],
    assets = new Map(S.history.assets.values);
  try {
    const crossing=(direction==="undo"?past:future).at(-1)?.pageRevision;
    if(!crossing)return await restore(S.history[direction](snapshot()));
    setBusy(true,"正在恢复页序…");
    try {
      const composed=S.nativeEdits.length||S.ocr.length
        ? new Uint8Array(await S.pdf.getData()) : null;
      const {pageRevision,...state}=S.history[direction](pageSnapshot(composed));
      const opened=await loadPDF(pageRevision.bytes,S.name,S.handle,state,
        pageRevision.composed,undefined,{view:pageRevision.view});
      if(!opened)throw Error("文档已变化，本次结果未应用");
    } finally { setBusy(false); }
  } catch (e) {
    S.history.past = past;
    S.history.future = future;
    S.history.assets.values = assets;
    throw e;
  }
}
function error(err) {
  console.error(err);
  const message = err.message || String(err);
  const banner = $("#modal-error");
  if ($("#modal").open && banner) {
    banner.hidden = false;
    banner.textContent = message;
    banner.scrollIntoView({ block: "nearest" });
  } else toast(message);
  status("操作未完成");
}
async function guarded(fn) {
  try {
    await fn();
  } catch (err) {
    error(err);
  }
}
function fitPanels() {
  let left = settings.sidebar,
    right = settings.inspectorWidth;
  const visibleWidth = (mode, full) =>
    mode === "full" ? full : mode === "narrow" ? 48 : 0;
  const available = Math.max(0, innerWidth - 320);
  let excess = Math.max(
    0,
    visibleWidth(settings.leftMode, left) +
      visibleWidth(settings.rightMode, right) -
      available,
  );
  for (const side of ["right", "left"]) {
    if (settings[side + "Mode"] !== "full") continue;
    const width = side === "left" ? left : right,
      reduction = Math.min(excess, Math.max(0, width - 220));
    if (side === "left") left -= reduction;
    else right -= reduction;
    excess -= reduction;
  }
  document.documentElement.style.setProperty("--sidebar", left + "px");
  document.documentElement.style.setProperty("--inspector-width", right + "px");
}
window.addEventListener("resize", fitPanels);
let thumbnailSidebar = null, commentSidebar = null;
function applyPanelLayout(refreshViewer = true) {
  if (document.body.classList.contains("focus-reading")) actions["focus-reading"]();
  document.documentElement.style.setProperty("--sidebar", settings.sidebar + "px");
  document.documentElement.style.setProperty("--inspector-width", settings.inspectorWidth + "px");
  document.body.dataset.left = settings.leftMode;
  document.body.dataset.right = settings.rightMode;
  fitPanels();
  try {
    localStorage.setItem("folio-settings", JSON.stringify(settings));
  } catch {}
  thumbnailSidebar?.onVisibilityChange();
  if (refreshViewer && S.pdf) renderPage();
}
function applySettings(redraw = true, rebuildTree = true) {
  applyAppearance(settings);
  document.documentElement.style.setProperty("--text-selection", settings.selectionColor);
  document.documentElement.dataset.selectionBorder=String(settings.selectionBorder);
  document.documentElement.style.setProperty(
    "--sidebar",
    settings.sidebar + "px",
  );
  document.documentElement.style.setProperty("--row", settings.row + "px");
  document.documentElement.style.setProperty("--bookmark-size", settings.bookmarkSize + "px");
  S.history.limit = settings.undo;
  document.body.dataset.left = settings.leftMode;
  document.body.dataset.right = settings.rightMode;
  document.documentElement.style.setProperty(
    "--inspector-width",
    settings.inspectorWidth + "px",
  );
  fitPanels();
  document.body.classList.toggle("wrap-titles", settings.wrap);
  localStorage.setItem("folio-settings", JSON.stringify(settings));
  thumbnailSidebar?.onVisibilityChange();
  if (S.pdf) {
    if (rebuildTree) rebuild();
    if (redraw) renderPage();
  }
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change",()=>applyAppearance(settings));
window.addEventListener("storage", e => {
  if (e.key !== "folio-settings") return;
  Object.assign(settings, readSettings(settings,e.newValue));
  applyAppearance(settings);
  document.documentElement.style.setProperty("--text-selection", settings.selectionColor);
  document.documentElement.dataset.selectionBorder=String(settings.selectionBorder);
});
// Per-dialog chrome: glyph chip, context kicker, and a width class so short forms don't sprawl.
const MODAL_META = [
  ["多级规则", "rules", "书签 · 自动生成", "wide"], ["智能目录识别", "contents", "书签 · 目录识别", "wide"],
  ["书签统计与质量", "shield", "书签 · 质量检查", "form-lg"], ["按标题校准", "target", "书签 · 目标校准", "form-lg"],
  ["调整书签跳转留白", "spacing", "书签 · 跳转留白", "form"], ["批量规则", "sliders", "书签", "wide"],
  ["每 N 页生成", "bookmark-plus", "书签 · 按页生成", "form"], ["导入 / 导出", "exchange", "书签 · 交换", "form"],
  ["书签导入预览", "exchange", "书签 · 交换", "form"],
  ["按文件名批量导入书签", "folder", "书签 · 交换", "form-lg"],
  ["偏好设置", "settings", "偏好", "form-lg"], ["查找重复", "dedupe", "书签 · 去重", "form-lg"],
  ["更改书签缩放", "zoom", "书签 · 缩放", "form"], ["切换标题大小写", "case", "书签 · 标题", "form"],
  ["离线 OCR", "scan", "文字识别", "auto"],
  ["核对段落文字", "scan", "页面编辑 · 文字识别", "form"],
  ["确认文字层次", "layers", "页面编辑", "form"],
];
function applyModalChrome(title) {
  const m = MODAL_META.find(([k]) => title.includes(k)), box = $("#modal");
  if (m) box.dataset.size = m[3]; else delete box.dataset.size;
  $("#modal-kicker").textContent = m ? m[2] : "";
  $("#modal-glyph").innerHTML = m ? icon(m[1]) : "";
  $("#modal-glyph").hidden = !m;
}
function modal(title, body, buttons = []) {
  closeModal();
  $("#modal-title").textContent = title;
  applyModalChrome(title);
  $("#modal-body").innerHTML =
    `<div id="modal-error" class="callout error" role="alert" hidden></div>` +
    DOMPurify.sanitize(body, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: [
        "style",
        "link",
        "meta",
        "base",
        "iframe",
        "object",
        "embed",
      ],
      FORBID_ATTR: ["srcdoc", "formaction"],
    });
  $("#modal-footer").replaceChildren();
  for (const b of buttons) {
    const el = document.createElement("button");
    el.textContent = b.text;
    el.className = b.primary ? "primary" : "";
    if (b.id) el.id = b.id;
    el.onclick = () => guarded(b.run);
    $("#modal-footer").append(el);
  }
  icons($("#modal"));
  enhanceChoices($("#modal-body"));
  $("#modal").showModal();
  window.desktop?.tabMeta?.({attention:true}).catch(() => {});
}
function closeModal() {
  modalCleanup?.();
  modalCleanup = null;
  $("#modal").close();
}
async function confirmDialog(title, text, yes = "继续") {
  return new Promise((resolve) => {
    const finish = (value) => {
      modalCleanup = null;
      closeModal();
      resolve(value);
    };
    modal(title, `<p>${esc(text)}</p>`, [
      { text: "取消", run: () => finish(false) },
      { text: yes, primary: true, run: () => finish(true) },
    ]);
    modalCleanup = () => resolve(false);
  });
}
async function confirmDiscard(closing = false) {
  try {
    await S.flowEdit?.finish(true);
    await S.imageEdit?.finish(true);
  } catch (e) {
    if(!closing){error(e);return false;}
    const discard=await confirmDialog("结束当前编辑", "当前编辑无法应用。放弃本次调整并继续关闭？已应用的修改仍可在下一步保存。", "放弃本次调整");
    if(!discard)return false;
    S.flowEdit?.destroy();await S.imageEdit?.finish(false);
  }
  if (!S.dirty) return true;
  return new Promise((resolve) => {
    const done = (v) => {
      modalCleanup = null;
      closeModal();
      resolve(v);
    };
    modal("当前文档有未保存更改", "<p>是否保存当前文档后继续？</p>", [
      { text: "取消", run: () => done(false) },
      { text: "放弃并继续", run: () => done(true) },
      {
        text: "保存并继续",
        primary: true,
        run: async () => {
          const result = await savePDF(false, true);
          if (result?.status === "saved" && !S.dirty) done(true);
          else if (result?.status === "cancelled" || result?.status === "canceled") done(false);
        },
      },
    ]);
    modalCleanup = () => resolve(false);
  });
}
async function choose(kind) {
  if (window.desktop) return window.desktop.open(kind);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept =
      kind === "pdf" || kind === "outline-pdf" ? ".pdf" : kind === "json" ? ".json" :
      kind === "xml" ? ".xml" : kind === "csv" ? ".csv,.tsv" : kind === "xcbkm" ? ".xcbkm" : ".txt,.tsv";
    input.onchange = async () =>
      resolve(
        input.files[0]
          ? {
              name: input.files[0].name,
              bytes: new Uint8Array(await input.files[0].arrayBuffer()),
            }
          : null,
      );
    input.oncancel = () => resolve(null);
    input.click();
  });
}
async function writeFile(name, bytes, kind) {
  if (bytes instanceof Blob && window.desktop?.beginSaveStream) {
    const ticket = await window.desktop.prepareSave({ name, kind });
    if (!ticket) return null;
    const id = await window.desktop.beginSaveStream({
      ticket,
      kind,
      total: bytes.size,
    });
    try {
      for (let offset = 0; offset < bytes.size; offset += 2 * 1024 ** 2)
        await window.desktop.appendSaveStream({
          id,
          offset,
          bytes: new Uint8Array(
            await bytes.slice(offset, offset + 2 * 1024 ** 2).arrayBuffer(),
          ),
        });
      return await window.desktop.finishSaveStream(id);
    } catch (e) {
      await window.desktop.abortSaveStream(id);
      throw e;
    }
  }
  if (bytes instanceof Blob && window.desktop)
    bytes = new Uint8Array(await bytes.arrayBuffer());
  if (window.desktop) return window.desktop.save({ name, bytes, kind });
  const u = URL.createObjectURL(
    new Blob([bytes], {
      type: kind === "pdf" ? "application/pdf" : "application/octet-stream",
    }),
  );
  const a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 30000);
  return true;
}
async function openFile() {
  if (window.desktop?.openDocuments) return window.desktop.openDocuments();
  if (S.busy) return;
  const f = await choose("pdf");
  if (f) await openIncoming(f);
}
let largeWorkspace = null;
let loadEpoch = 0;
async function loadPDF(
  bytes,
  name,
  handle = null,
  restoredState = null,
  composedBytes = null,
  requestEpoch = ++loadEpoch,
  transition = null,
) {
  if (/\.folio$/i.test(name)) {
    setBusy(true, "正在校验工作工程…");
    let project;
    try {
      project = await decodeProject(bytes);
      let composed = null;
      if (project.state.nativeEdits.length || project.state.ocr.length) {
        if (!window.desktop?.native)
          throw Error("此工程含内容编辑，需要完整桌面运行包");
        composed = new Uint8Array(
          (
            await nativeRequest({
              command: "apply",
              bytes: project.bytes,
              edits: project.state.nativeEdits,
              ocr: project.state.ocr,
            })
          ).bytes,
        );
      }
      const opened = await loadPDF(
        project.bytes,
        project.name,
        null,
        project.state,
        composed,
        requestEpoch,
      );
      if (opened) toast("工程已恢复；保存 PDF 时请选择输出位置");
      return opened;
    } finally {
      if (project && S.bytes !== project.bytes)
        void releaseSource(project.bytes);
      if (requestEpoch === loadEpoch) setBusy(false);
    }
  }
  saveView();
  setBusy(true, "正在解析 PDF 与书签…");
  try {
    if (bytes.length > 768 * 1024 * 1024)
      throw Error("当前版本单文件上限为 768 MB");
    const prepared = await preparePDFOpen(bytes, {
      checkGeometry:!restoredState&&!transition&&!composedBytes,
      parse: async (data) => {
        const temp = new Worker(new URL("./pdf-worker.mjs", import.meta.url), {
          type: "module",
        });
        const candidate = await new Promise((resolve, reject) => {
          temp.onmessage = (e) => {
            if (e.data.error) {
              temp.terminate();
              reject(Object.assign(Error(e.data.error), { code: e.data.code }));
            } else resolve({ temp, info: e.data.result });
          };
          temp.onerror = (e) => {
            temp.terminate();
            reject(Error(e.message));
          };
          const copy = new Uint8Array(data);
          temp.postMessage({ id: 0, method: "open", args: copy }, [
            copy.buffer,
          ]);
        });
        // The structural reader may recover the outline even when PDF.js
        // cannot resolve the final root. Admit the document only after both
        // have accepted the same candidate. A recoverable display failure
        // must go through the existing confirmed, copy-only repair path.
        setBusy(true, "正在加载页面与书签…");
        try {
          const pdf=await pdfjs.getDocument({
            ...pdfLoadingOptions,
            data:new Uint8Array(composedBytes || data),
          }).promise;
          if(composedBytes) {
            let original;
            try {
              original=await pdfjs.getDocument({...pdfLoadingOptions,data:new Uint8Array(data)}).promise;
              const keys=previewKeys(restoredState.nativeEdits||[],restoredState.ocr||[]);
              return {...candidate,pdf:restoredPreview(original,pdf,keys)};
            } catch(e) {
              await Promise.allSettled([original?.destroy(),pdf.destroy()]);
              throw e;
            }
          }
          return {...candidate,pdf};
        } catch (error) {
          temp.terminate();
          if (!composedBytes && (error.name === "InvalidPDFException" ||
              /Invalid Root reference|Invalid PDF structure|Invalid XRef/i.test(error.message)))
            throw Object.assign(Error(error.message), { code:"PDF_INVALID_OBJECT" });
          throw error;
        }
      },
      repair: !restoredState && !transition && window.desktop?.qpdf ? async (data) => {
        if (requestEpoch !== loadEpoch) return null;
        setBusy(false);
        if (!(await confirmDialog(
          "尝试修复 PDF？",
          "文件中有无法解析的对象。可以在本机生成一份副本，原件会保留。若只能恢复可读部分，页面、书签或表单可能不完整，请在另存前核对。",
          "修复并打开副本",
        )) || requestEpoch !== loadEpoch) return null;
        setBusy(true, "正在修复并检查页面…");
        return window.desktop.qpdf({command: "qpdf-repair", bytes: data, allowReview: true});
      } : undefined,
      unlock: (data) =>
        decryptForOpen({
          bytes: data,
          name,
          modal,
          closeModal,
          setBusy,
          setCleanup: (fn) => (modalCleanup = fn),
        }),
    });
    if (!prepared) return false;
    const { temp, info, openedEncrypted, pdf } = prepared;
    const invalid=prepared.geometryCopy||info.invalidPageGeometry;
    if(invalid?.length&&!prepared.reviewKind){
      info.reviewKind=prepared.geometryCopy?"geometry":"geometry-original";
      info.geometryList=invalid.slice(0,8).join(", ")+(invalid.length>8?"…":"");
      if(prepared.geometryCopy)info.repaired=true;
    }
    if (prepared.repaired) {
      info.repaired = true;
      if (prepared.reviewKind) info.reviewKind = prepared.reviewKind;
      handle = null;
      name = name.replace(/\.pdf$/i, "") + "-recovered.pdf";
    }
    bytes = prepared.bytes;
    if (restoredState || transition?.expected) {
      try {
        if(restoredState)validate(restoredState.nodes, info.pageCount);
        if(transition?.expected)
          verifyMovedOutline(transition.expected,info,transition.positions);
      } catch (e) {
        temp.terminate();
        await pdf.destroy();
        throw e;
      }
    }
    if (requestEpoch !== loadEpoch) {
      temp.terminate();
      await pdf.destroy();
      return false;
    }
    const restoreView = settings.restoreView;
    const labels = pdf.getPageLabels().catch(() => null);
    const archive = pdf.getMetadata?.().then(({metadata}) => archiveProfile(metadata)).catch(() => null);
    // The initial layout and destination matter only when following the PDF's view.
    const initialLayout = restoreView ? null : pdf.getPageLayout().catch(() => null);
    const initialMode = restoreView ? null : pdf.getPageMode().catch(() => null);
    const initialPrefs = pdf.getViewerPreferences().catch(() => null);
    const initialAction = restoreView ? null : pdf.getOpenAction().catch(() => null);
    void releaseSource(S.bytes);
    cancelDrawing?.();
    documentSession.replace();
    if(!transition)S.sessionId = documentSession.id;
    else {
      if(transition.signed||S.info?.signatureCopy)info.signatureCopy=true;
      if(S.info?.repaired)info.repaired=true;
      if(S.info?.misplacedIndex)info.misplacedIndex=true;
      if(S.info?.reviewKind)info.reviewKind=S.info.reviewKind;
      if(S.info?.geometryList)info.geometryList=S.info.geometryList;
    }
    S.flowEdit?.destroy();
    S.imageEdit?.destroy();
    S.objectSelection?.destroy();
    cancelFind(true);
    renderToken++;
    renderTask?.cancel();
    textTask?.cancel();
    surface.cancel();
    await S.pdf?.destroy();
    worker?.terminate();
    worker = temp;
    pending.forEach((p) => p.reject(Error("文档已切换")));
    pending.clear();
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      if(e.data.progress){showSaveProgress(e.data.progress);return;}
      pending.delete(e.data.id);
      e.data.error ? p.reject(Error(e.data.error)) : p.resolve(e.data.result);
    };
    worker.onerror = (e) => {
      pending.forEach((p) => p.reject(Error(e.message)));
      pending.clear();
    };
    Object.assign(S, {
      pdf,
      bytes,
      name,
      handle,
      working: transition ? S.working : false,
      openedEncrypted: transition ? S.openedEncrypted : openedEncrypted,
      nodes: info.nodes,
      selected: new Set(),
      collapsed: new Set(info.nodes.filter((n) => !n.open).map((n) => n.id)),
      page: 1,
      zoom: "width",
      rotation: {},
      annotations: [],
      nativeEdits: [],
      structures: [],
      ocr: [],
      ocrReference: null,
      selectedPages: new Set(),
      rangeStart: null,
      rangeEnd: null,
      metadata: info.metadata,
      info,
      hits: [],
      hitIndex: -1,
      filter: "",
    });
    if(!transition)S.history.clear();
    else if(transition.before)S.history.push(transition.before);
    clipboardNodes = null;
    clipboardCut = null;
    $("#filter").value = "";
    $("#filter-page").value = S.filterPage = "";
    S.filterAttrs=filterAttributes(true);
    S.activeId = S.anchor = null;
    clearTimeout(filterTimer);
    $("#zoom").value = "width";
    $("#doc-name").dataset.file = "true";
    $("#doc-name").textContent = name;
    $("#doc-name").title = name;
    const archiveButton = $("#archive-profile");
    info.archiveProfile = await archive;
    archiveButton.hidden = !info.archiveProfile;
    if (info.archiveProfile) {
      archiveButton.textContent = "PDF/A-" + info.archiveProfile;
      archiveButton.title = "源文件声明了归档标准。修改可能影响合规性，点击验证当前文档。";
      archiveButton.disabled = !aiUI?.openUtility;
      archiveButton.onclick = aiUI?.openUtility
        ? () => guarded(() => aiUI.openUtility("validate-pdfa")) : null;
    }
    $("#page-total").textContent = "/ " + info.pageCount;
    $("#page-number").max = info.pageCount;
    $("#welcome").hidden = true;
    S.labels = await labels;
    S.viewerPreferences = await initialPrefs;
    if (S.viewerPreferences?.DisplayDocTitle && info.metadata?.title) {
      $("#doc-name").title = `${info.metadata.title} (${name})`;
    }
    S.fingerprint = pdf.fingerprints[0];
    const fresh=stateKey();
    if(!transition)S.baseline=fresh;
    if(!openedStates.has(S.bytes))openedStates.set(S.bytes,fresh);
    if(transition?.overlays)Object.assign(S,transition.overlays);
    if (restoredState)
      Object.assign(S, restoredState, {
        nativeEdits: immutableEdits(restoredState.nativeEdits),
        ocr: shareOCR(restoredState.ocr),
      });
    document.body.classList.add("has-document");
    surface.reset();
    surface.layout = settings.layout;
    surface.cover = settings.cover;
    surface.gaps = settings.gaps;
    if(transition?.view)restorePageSelection(S,surface,transition.view);
    setDirty(transition?stateKey()!==S.baseline:!!restoredState);
    rebuild();
    thumbnailSidebar?.syncDocument({ resetScroll: true });
    const remembered = transition?.view?.anchor || (restoreView
      ? safeJSON(localStorage.getItem("folio-view-" + S.fingerprint))
      : null);
    if (remembered) {
      S.page = Math.min(info.pageCount, remembered.page);
      S.zoom = remembered.zoom;
      surface.layout = remembered.layout;
      surface.viewRotation = remembered.viewRotation || 0;
      await surface.refresh(remembered);
    } else if (restoreView) {
      await renderPage();
    } else {
      const initial = await initialLayout;
      if (initial)
        surface.layout =
          {
            SinglePage: "single",
            OneColumn: "continuous",
            TwoColumnLeft: "two-continuous",
            TwoColumnRight: "two-continuous",
            TwoPageLeft: "two",
            TwoPageRight: "two",
          }[initial] || surface.layout;
      const mode = await initialMode;
      if (mode === "UseThumbs") thumbnailSidebar?.setMode("thumbnails");
      else if (mode === "UseOutlines") thumbnailSidebar?.setMode("bookmarks");
      await renderPage();
      const open = await initialAction;
      if (open?.dest) {
        try {
          const d =
            typeof open.dest === "string"
              ? await pdf.getDestination(open.dest)
              : open.dest;
          if (Array.isArray(d) && d.length) {
            const ref = d[0],
              page =
                typeof ref === "number"
                  ? ref + 1
                  : ref && typeof ref === "object"
                    ? await pdf.getPageIndex(ref).then((i) => i + 1)
                    : null;
            if (Number.isInteger(page) && page >= 1 && page <= S.info.pageCount)
              await jump({ target: { page, mode: d[1]?.name, args: d.slice(2) } });
          }
        } catch {}
      }
    }
    syncZoom();
    syncLayout();
    // The first visible page is already rendered. Discovery is file-backed,
    // cancellable and preempted by editing in the main-process coordinator.
    if (window.desktop?.registerSource && bytes.byteLength <= 96 * 1024 ** 2) {
      // Source registration copies the whole file across IPC. Let the first
      // frame reach the user first. Large PDFs register on first native use.
      const sessionId = S.sessionId;
      setTimeout(() => {
        if (S.sessionId === sessionId && S.bytes===bytes && !document.body.classList.contains("inactive-document-view"))
          void nativeRequest({ command: 'font-warm-document', bytes: S.bytes, page: S.page }).catch(() => {});
      }, 650);
    }
    status(
      `${info.pageCount} 页 · ${info.nodes.length.toLocaleString()} 个书签`,
    );
    if (openedEncrypted)
      toast(
        "已解密打开，首次保存将另存为无密码副本" +
          (prepared.signed ? "；重写后的文档需重新签署" : ""),
      );
    else if (info.reviewKind) {
      updatePreflight();
      toast(recoveryNotice(info));
    } else if (info.repaired) toast("已打开修复副本。请检查内容并另存为新文件。");
    else if (info.misplacedIndex) toast("文件索引位置异常。可以继续编辑，首次保存将另存为副本。");
    else if (info.warnings.length) toast(info.warnings.join("；"));
    return true;
  } finally {
    if (requestEpoch === loadEpoch) setBusy(false);
  }
}
function showSaveProgress(p){
  const el=document.querySelector("#busy-progress");if(el){el.hidden=false;el.max=p.total||1;el.value=p.completed||0;}
  document.querySelector("#busy-text").textContent=`${p.stage} · ${p.completed} / ${p.total}`;
}
window.desktop?.onSaveProgress?.(showSaveProgress);
async function savePDF(forceAs = false, skipSummary = false) {
  await S.flowEdit?.flush({ saving: skipSummary || !settings.saveSummary });
  await S.imageEdit?.flush();
  if (!S.pdf || S.busy) return { status: "cancelled" };
  const saveSession = documentSession.capture();
  if (!forceAs && S.working && !S.dirty) {
    toast("文档已保存，没有新的修改");
    return { status: "saved" };
  }
  if (settings.saveSummary && !skipSummary) {
    const old = JSON.parse(S.baseline || "{}"),
      ids = new Map((old.nodes || []).map((n) => [n.id, n])),
      current = new Set(S.nodes.map((n) => n.id)),
      added = S.nodes.filter((n) => !ids.has(n.id)).length,
      changed = S.nodes.filter(
        (n) =>
          ids.has(n.id) && JSON.stringify(n) !== JSON.stringify(ids.get(n.id)),
      ).length,
      removed = (old.nodes || []).filter((n) => !current.has(n.id)).length;
    if (
      !(await confirmDialog(
        "保存修改摘要",
        `书签新增 ${added} 项、修改 ${changed} 项、删除 ${removed} 项；当前含 ${S.annotations.length} 个新增批注、${Object.keys(S.rotation).length} 页旋转设置、${S.nativeEdits.length} 个内容编辑、${S.ocr.length} 条 OCR 文字。`,
        "保存",
      ))
    )
      return;
  }
  const protect = settings.protect || !!S.openedEncrypted || !!S.info?.archiveProfile ||
    !!S.info?.repaired || !!S.info?.reviewKind || !!S.info?.misplacedIndex || !!S.info?.signatureCopy;
  const name =
    !S.working && (protect || forceAs)
      ? S.name.replace(/\.pdf$/i, "").replace(/-edited$/i, "") + "-edited.pdf"
      : S.name;
  setBusy(true, "选择保存位置…");
  const started = performance.now(),
    timings = {};
  let timer, pendingWorker;
  try {
    const ticket = window.desktop?.prepareSave
      ? await window.desktop.prepareSave({
          name,
          kind: "pdf",
          handle: S.handle,
          working: S.working,
          protect,
          forceAs,
        })
      : null;
    if (window.desktop?.prepareSave && !ticket) return { status: "cancelled" };
    documentSession.assert(saveSession);
    const state = stateKey();
    let stage = "整理书签与文档属性";
    const exporting = S.pdf;
    const exportSnapshot = await buildExportSnapshot(
      S,
      settings,
      documentSession,
      !!window.desktop && settings.saveMode !== "compact",
    );
    const { contentBytes } = exportSnapshot;
    if (contentBytes) stage = "复用已应用内容，整理书签与文档属性";
    showSaveProgress({stage,completed:0,total:1});
    const serialStart = performance.now(), serialWorker=worker;
    const saveOptions = {incrementalResult:!!window.desktop,baseHash:ticket?.baseHash,compact:settings.saveMode==="compact"};
    let saved = await rpc("save", {...exportSnapshot,...saveOptions});
    if (saved.needsContent) {
      documentSession.assert(saveSession);
      if (S.pdf !== exporting || stateKey() !== state)
        throw Error("文档已变化，本次结果未应用");
      saved = await rpc("save", {...await buildExportSnapshot(S, settings, documentSession), ...saveOptions});
    }
    if (window.desktop) pendingWorker=serialWorker;
    let bytes=window.desktop?saved.bytes:saved;
    documentSession.assert(saveSession);
    timings.serializeMs = performance.now() - serialStart;
    stage = "正在完成写入";
    const writeStart = performance.now();
    let result;
    if (window.desktop) {
      result = await window.desktop.save({
        name,
        ticket,
        ...saved,
        offerCopy: true,
        bytes,
        kind: "pdf",
        handle: S.handle,
        working: S.working,
        protect,
        forceAs,
      });
      let deltaOnly=saved.append;
      while (result?.offerCopy) {
        documentSession.assert(saveSession);
        const copyTitle = t(result.offerCopy === "original"
          ? "请为副本选择不同的文件名或位置"
          : result.offerCopy === "changed"
          ? "文件已被其他程序更改，请另存副本"
          : result.offerCopy === "full"
            ? "磁盘空间不足，请将副本保存到其他磁盘"
            : "无法写入原位置，请另存副本");
        const copyName = name.replace(/(?:-copy)?\.pdf$/i, "").slice(0,240) + "-copy.pdf";
        setBusy(true, copyTitle);
        const copy = await window.desktop.prepareSave({
          name: copyName, kind: "pdf", handle: S.handle, forceAs: true,
          copyOnly: true, retryCopy:true, copyTitle,
        });
        documentSession.assert(saveSession);
        if (!copy) {
          toast("未写入文件，当前修改仍保留在文档中");
          return { status: "cancelled" };
        }
        if (copy.offerCopy) { result=copy; continue; }
        // Reuse the serialized document, including after another unavailable
        // destination. A delta alone is not a valid copy.
        if (deltaOnly) {
          bytes = await rpc("pendingCopy", {});
          deltaOnly=false;
        }
        documentSession.assert(saveSession);
        setBusy(true, "正在保存副本…");
        result = await window.desktop.save({
          name: copyName, ticket: copy, kind: "pdf", bytes, append: false, offerCopy:true,
        });
        timings.savedCopy = true;
      }
    } else {
      await writeFile(name, bytes, "pdf");
      result = { name, working: true };
    }
    if (result) {
      documentSession.assert(saveSession);
      if(window.desktop)await rpc("commitSave",{sha256:result.sha256});
      pendingWorker=null;
      S.name = result.name;
      S.handle = result.handle || null;
      S.working = true;
      S.baseline = state;
      setDirty(stateKey() !== state);
      timings.writeMs = performance.now() - writeStart;
      timings.totalMs = performance.now() - started;
      S.lastSaveMetrics = {
        ...timings,
        contentReused: !!contentBytes,
        bytes: bytes.length,
        mode:saved.mode||"full",deltaBytes:saved.deltaBytes,totalBytes:saved.totalBytes,
      };
      console.info("Folio save", S.lastSaveMetrics);
      $("#doc-name").textContent = S.name;
      $("#doc-name").title = S.name;
      toast("已保存：" + S.name);
      status("已保存 · " + S.name);
      await recoveryStore(null, S.sessionId).catch((e) =>
        toast("文件已保存；草稿清理失败：" + e.message),
      );
      return { status: "saved" };
    }
    return { status: "cancelled" };
  } catch (e) {
    error(e);
    return { status: "failed", error: e.message };
  } finally {
    if (pendingWorker && pendingWorker===worker)
      void rpc("discardSave",{}).catch(()=>{});
    clearInterval(timer);
    const progress=document.querySelector("#busy-progress");if(progress)progress.hidden=true;
    setBusy(false);
  }
}
let filterCache = null,
  filterJob = null,
  filterEpoch = 0;
const attributeFilterActive = () => !!(S.filterPage || Object.keys(S.filterAttrs||{}).length);
const filterActive = () => !!(S.filter || attributeFilterActive());
const filterKey = () =>
  JSON.stringify([
    S.filter,
    !!S.filterRegex,
    !!S.filterCase,
    S.filterPage || "",
    S.filterAttrs,
  ]);
const filterReady = () =>
  filterActive() &&
  filterCache?.nodes === S.nodes &&
  filterCache?.key === filterKey() &&
  !filterCache.error &&
  !filterJob;
function requestFilter() {
  const key = filterKey(),
    nodes = S.nodes;
  if (filterCache?.key === key && filterCache.nodes === nodes) {
    filterFeedback(filterCache.matches?.length,filterCache.error);
    return;
  }
  if (filterJob?.key === key && filterJob.nodes === nodes) return;
  filterJob?.worker.terminate();
  if (filterJob) clearTimeout(filterJob.timer);
  const epoch = ++filterEpoch,
    w = new Worker(new URL("./filter-worker.mjs", import.meta.url), {
      type: "module",
    });
  const finish = (data) => {
    w.terminate();
    clearTimeout(job.timer);
    if (epoch !== filterEpoch || key !== filterKey() || nodes !== S.nodes)
      return;
    filterJob = null;
    filterCache = {
      ...data,
      key,
      nodes,
      matchSet: new Set(data.matches || []),
    };
    $("#filter-status").textContent =
      data.error || `${data.matches.length} 项匹配 · 祖先仅作路径显示`;
    $("#filter-status").classList.toggle("error", !!data.error);
    filterFeedback(data.matches?.length,data.error);
    $("#filter").setAttribute("aria-invalid", !!data.error);
    rebuild();
  };
  const job = (filterJob = {
    key,
    nodes,
    worker: w,
    timer: setTimeout(
      () => finish({ error: "筛选超过 2 秒，请简化正则表达式" }),
      2000,
    ),
  });
  $("#filter-status").textContent = "正在筛选…";
  filterFeedback(null,"",true);
  $("#filter-select").disabled = true;
  $("#filter-batch").disabled = true;
  w.onmessage = (e) => finish(e.data);
  w.onerror = (e) => finish({ error: e.message });
  const options={regex:!!S.filterRegex,caseSensitive:!!S.filterCase,page:S.filterPage||"",...S.filterAttrs};
  w.postMessage({nodes:nodes.map(n=>filterRecord(n,options)),query:S.filter,options});
}
// Commits and undo replace the node array. Collapsing or filtering only
// changes its projection, so reuse the index until the document changes.
let indexedNodes, visiblePositions = new Map();
function rebuild() {
  commentSidebar?.sync();
  if (indexedNodes !== S.nodes) {
    const index = new Map(), positions = new Map();
    for (const node of S.nodes) index.set(node.id, node);
    const children = childrenMap(S.nodes);
    for (const list of children.values()) list.forEach((n, i) => positions.set(n.id, i));
    S.index = index;
    S.depth = depths(S.nodes);
    S.children = children;
    S.position = positions;
    indexedNodes = S.nodes;
  }
  S.selected = new Set([...S.selected].filter((id) => S.index.has(id)));
  const hidden = new Set(),
    q = filterActive();
  $(".filter-actions").hidden = !q;
  $("#clear-filter").hidden = !q;
  $("#bookmark-filter-settings").dataset.active = String(!!(attributeFilterActive() || S.filterRegex || S.filterCase));
  let allowed;
  if (q) {
    requestFilter();
    allowed = new Set(
      filterReady()
        ? filterCache.visible
        : (S.visible || []).filter((n) => S.index.has(n.id)).map((n) => n.id),
    );
  } else {
    filterJob?.worker.terminate();
    if (filterJob) clearTimeout(filterJob.timer);
    filterEpoch++;
    filterJob = null;
    filterCache = null;
    $("#filter-status").textContent = "";
    filterFeedback(null);
    $("#filter").setAttribute("aria-invalid", "false");
  }
  $("#filter-select").disabled = !filterReady();
  $("#filter-batch").disabled = !filterReady();
  // Reuse the complete list when every row is visible, including flat outlines.
  const flat = S.children.size <= 1;
  const visible = !q && (flat || !S.collapsed.size) ? S.nodes : [];
  if (visible !== S.nodes) for (const n of S.nodes) {
    if (!q && (hidden.has(n.parent) || S.collapsed.has(n.parent))) {
      hidden.add(n.id);
      continue;
    }
    if (q && !allowed.has(n.id)) continue;
    visible.push(n);
  }
  if (S.visible !== visible) {
    visiblePositions = new Map();
    visible.forEach((node, i) => visiblePositions.set(node.id, i));
    S.visible = visible;
  }
  updateTreeLayout();
  $("#tree-empty").hidden = !!visible.length;
  $("#tree-empty .tree-empty-actions").hidden = q || !S.pdf || !!S.nodes.length;
  $("#tree-clear-filter").hidden = !q || !filterReady();
  $("#tree-empty p").textContent = q ? "没有匹配的书签" : S.pdf ? "此文档还没有书签" : "书签";
  $("#tree-empty small").textContent = q ? "试试其他关键词或清空筛选"
    : S.pdf ? "保存当前位置，或从文档标题生成书签" : "打开 PDF 后，创建或生成书签";
  $("#node-count").textContent = S.nodes.length.toLocaleString();
  $("#selection-count").textContent = S.selected.size
    ? `已选 ${S.selected.size.toLocaleString()} 项`
    : "未选择书签";
  renderTree();
  fillProperties();
  if (S.info)
    status(
      `${S.info.pageCount} 页 · ${S.nodes.length.toLocaleString()} 个书签`,
    );
}
let treeFrame = 0,
  rowCache = new Map();
let treeLayout=null,treeLayoutNodes=null,treeLayoutKey='',treeTitleWidths=new Map(),treeFontFamily='';
const treeMeasure=document.createElement('canvas').getContext('2d');
function treePage(n) {
  const page=n.target.page;
  if(!page)return n.target.kind==="none" ? "" : "↗";
  return settings.bookmarkLabels ? (S.labels?.[page-1]||String(page)) : String(page);
}
function updateTreeLayout(){
  const tree=$("#tree"),width=tree.clientWidth;
  const fontFamily = settings.wrap ? (treeFontFamily ||= getComputedStyle(tree).fontFamily) : '';
  const key=[width,settings.wrap,settings.row,settings.bookmarkSize,settings.bookmarkLabels,fontFamily].join(':');
  if(treeLayout&&treeLayoutNodes===S.visible&&treeLayoutKey===key)return treeLayout;
  treeLayoutNodes=S.visible;treeLayoutKey=key;
  const measure=(text,font)=>{const key=font+'\0'+text;let value=treeTitleWidths.get(key);if(value===undefined){treeMeasure.font=font;value=treeMeasure.measureText(text).width;if(treeTitleWidths.size>50000)treeTitleWidths.clear();treeTitleWidths.set(key,value);}return value;};
  treeLayout=bookmarkRowLayout(S.visible.length,i=>{
    if(!settings.wrap)return settings.row;
    const n=S.visible[i],depth=Math.min(S.depth.get(n.id)||0,24),font=`${n.italic?'italic':'normal'} ${n.bold?700:400} ${settings.bookmarkSize}px ${fontFamily}`;
    const pageWidth=Math.min(74,Math.max(28,16+measure(treePage(n),`11px ${fontFamily}`)));
    const available=Math.max(20,width-81-depth*16-pageWidth);
    return measure(n.title.replace(/\s+/g,' '),font)>available+.25?Math.max(48,settings.row):settings.row;
  });
  $("#tree-spacer").style.height=treeLayout.total+'px';return treeLayout;
}
function renderTree() {
  if (document.activeElement?.classList.contains("inline-name")) return;
  const tree = $("#tree"),layout=updateTreeLayout(),
    start = Math.max(0, layout.indexAt(tree.scrollTop) - 5),
    end = Math.min(S.visible.length,layout.indexAt(tree.scrollTop+tree.clientHeight)+7);
  const rows = $("#tree-rows");
  let cursor = rows.firstElementChild;
  const nextCache = new Map(),
    matching = filterReady() ? filterCache.matchSet : null;
  for (let i = start; i < end; i++) {
    const n = S.visible[i],height=layout.height(i),
      d = S.depth.get(n.id) || 0,
      siblings = S.children.get(n.parent) || [],
      kids = S.children.has(n.id),
      selected = S.selected.has(n.id),
      // Everything the row paints; unchanged rows keep their DOM while scrolling.
      position = S.position?.get(n.id) ?? siblings.indexOf(n),
      sig = [n.title, n.color, n.bold, n.italic, n.target.page, treePage(n), d, position, siblings.length, kids, kids && S.collapsed.has(n.id), selected, !!matching?.has(n.id), height].join("");
    let cached = rowCache.get(n.id), row;
    if (cached && cached.sig === sig) {
      row = cached.row;
      row.classList.remove("keyboard-current", "drop-before", "drop-after", "drop-inside");
    } else {
      row = document.createElement("div");
      row.className = "tree-row" + (selected ? " selected" : "") + (matching?.has(n.id) ? " filter-match" : "");
      row.dataset.id = n.id;
      row.style.height = height + "px";
      row.style.paddingLeft = Math.min(d, 24) * 16 + 8 + "px";
      row.style.setProperty("--d", Math.min(d, 24));
      row.draggable = true;
      row.role = "treeitem";
      row.id = "tree-node-" + n.id;
      row.setAttribute("aria-posinset", position + 1);
      row.setAttribute("aria-setsize", siblings.length);
      row.setAttribute("aria-level", d + 1);
      row.setAttribute("aria-selected", selected);
      if (kids) row.setAttribute("aria-expanded", !S.collapsed.has(n.id));
      row.title = n.title;
      const collapsed = S.collapsed.has(n.id);
      const disclosure = kids
        ? `<button class="toggle" tabindex="-1" aria-label="${collapsed ? "展开" : "折叠"}" aria-expanded="${!collapsed}">${icon(collapsed ? "disclose" : "chevron")}</button>`
        : '<span class="toggle" aria-hidden="true"></span>';
      row.innerHTML = `${disclosure}<span class="bm">${icon("bookmark")}</span><span class="title"></span><span class="page"></span>`;
      const pageTag=row.querySelector(".page");
      pageTag.translate=false;
      pageTag.textContent=treePage(n);
      if(n.target.page)pageTag.title=pageTag.textContent===String(n.target.page)?pageTag.textContent:pageTag.textContent+" ("+n.target.page+")";
      const title = row.querySelector(".title");
      title.textContent = n.title;
      title.style.color = n.color;
      title.style.fontWeight = n.bold ? "700" : "400";
      title.style.fontStyle = n.italic ? "italic" : "normal";
    }
    const top = layout.top(i) + "px";
    if (row.style.top !== top) row.style.top = top;
    nextCache.set(n.id, { sig, row });
    if (row === cursor) cursor = cursor.nextElementSibling;
    else if (row.isConnected && rows.moveBefore) rows.moveBefore(row, cursor);
    else rows.insertBefore(row, cursor);
  }
  for (const row of [...rows.children])
    if (nextCache.get(row.dataset.id)?.row !== row) row.remove();
  rowCache = nextCache;
  markReadingPage();
  const active = document.getElementById(
    "tree-node-" + (S.activeId || S.selected.values().next().value),
  );
  if (active) {
    active.classList.add("keyboard-current");
    $("#tree").setAttribute("aria-activedescendant", active.id);
  }
  else $("#tree").removeAttribute("aria-activedescendant");
}
function activeReadingBookmarkId() {
  if (!S.pdf || !S.page) return null;
  const pageNodes = [];
  for (const [id] of rowCache) {
    const n = S.index.get(id);
    if (n?.target?.page === S.page) pageNodes.push(n);
  }
  if (!pageNodes.length) return null;
  if (pageNodes.length === 1) return pageNodes[0].id;
  const chosen = selectedNode();
  if (chosen && chosen.target?.page === S.page && surface.pinnedNav?.page === S.page)
    return chosen.id;
  const entry = surface.entries.get(S.page);
  if (entry?.viewport) {
    const hostTop = surface.host.getBoundingClientRect().top;
    const shellTop = entry.shell.getBoundingClientRect().top;
    const viewY = Math.max(0, hostTop - shellTop) + 28;
    const vp = entry.viewport;
    let bestId = null, bestY = -Infinity;
    for (const n of pageNodes) {
      const t = n.target, a = t.args || [];
      let y = null;
      if (t.mode === "XYZ" && Number.isFinite(a[1]))
        y = vp.convertToViewportPoint(Number.isFinite(a[0]) ? a[0] : vp.viewBox[0], a[1])[1];
      else if (["FitH", "FitBH"].includes(t.mode) && Number.isFinite(a[0]))
        y = vp.convertToViewportPoint(vp.viewBox[0], a[0])[1];
      else if (t.mode === "FitR" && a.length >= 4 && a.slice(0, 4).every(Number.isFinite)) {
        const r = vp.convertToViewportRectangle(a);
        y = Math.min(r[1], r[3]);
      }
      if (y !== null && y <= viewY && y >= bestY) {
        bestY = y;
        bestId = n.id;
      }
    }
    if (bestId) return bestId;
  }
  if (chosen && chosen.target?.page === S.page) return chosen.id;
  return pageNodes[0].id;
}
function markReadingPage() {
  const currentId = settings.bookmarkCurrent ? activeReadingBookmarkId() : null;
  for (const [id, { row }] of rowCache) {
    const current = id === currentId;
    if (current === row.hasAttribute("aria-current")) continue;
    if (current) row.setAttribute("aria-current", "page");
    else row.removeAttribute("aria-current");
  }
}
function selectNode(id, event = {}) {
  S.activeId = id;
  if (event.shiftKey && S.anchor) {
    const a = visiblePositions.get(S.anchor) ?? -1,
      b = visiblePositions.get(id) ?? -1;
    if (a >= 0 && b >= 0) {
      if (!event.ctrlKey) S.selected.clear();
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++)
        S.selected.add(S.visible[i].id);
    }
  } else if (event.ctrlKey || event.metaKey) {
    S.selected.has(id) ? S.selected.delete(id) : S.selected.add(id);
    S.anchor = id;
  } else {
    S.selected = new Set([id]);
    S.anchor = id;
  }
  renderTree();
  fillProperties();
  $("#selection-count").textContent = `已选 ${S.selected.size} 项`;
}
function selectedNode() {
  return S.index.get(
    S.selected.has(S.activeId) ? S.activeId : S.selected.values().next().value,
  );
}
const coordNames = {
  XYZ: ["Left / X", "Top / Y", "Zoom（1 = 100%）"],
  FitH: ["Top / Y"],
  FitV: ["Left / X"],
  FitR: ["Left", "Bottom", "Right", "Top"],
  FitBH: ["Top / Y"],
  FitBV: ["Left / X"],
  Fit: [],
  FitB: [],
};
function coordinates(mode, args = []) {
  $("#coord-fields").innerHTML =
    `<div class="coord-grid">${(coordNames[mode] || []).map((s, i) => `<label>${s}<input class="coord" type="number" step="any" placeholder="null" value="${Number.isFinite(args[i]) ? args[i] : ""}"></label>`).join("")}</div>`;
}
const targetThumb = installTargetThumb({
  S,
  host: $("#target-thumb-host"),
  read() {
    const n = selectedNode(), preserved = $("#prop-mode").value === "preserve";
    return {
      page: preserved ? n?.target.page : Number($("#prop-page").value),
      mode: preserved ? n?.target.mode : $("#prop-mode").value,
      args: preserved ? n?.target.args || [] : $$(".coord").map((e) => (e.value === "" ? null : Number(e.value))),
    };
  },
});
$("#prop-page").addEventListener("input", () => targetThumb.refresh());
$("#coord-fields").addEventListener("input", () => targetThumb.refresh());
$("#prop-mode").addEventListener("change", () => targetThumb.refresh());
let styleDirty = new Set();
for (const key of ["bold", "italic", "color"])
  $("#prop-" + key).addEventListener("input", () => styleDirty.add(key));
function fillProperties() {
  styleDirty.clear();
  const n = selectedNode();
  $("#properties").hidden = !n;
  $("#inspector-empty").hidden = !!n;
  if (!n) { targetThumb.show(false); return; }
  $("#prop-title").value = n.title;
  $("#prop-bold").checked = n.bold;
  $("#prop-italic").checked = n.italic;
  $("#prop-color").value = n.color;
  const multi = S.selected.size > 1,
    selected = S.nodes.filter((n) => S.selected.has(n.id));
  for (const key of ["bold", "italic"])
    $("#prop-" + key).indeterminate =
      multi && selected.some((v) => v[key] !== n[key]);
  $("#prop-color").title =
    multi && selected.some((v) => v.color !== n.color)
      ? "混合颜色；选择颜色统一设置"
      : n.color;
  $("#prop-title").disabled =
    $("#prop-open").disabled =
    $("#prop-mode").disabled =
      multi;
  $("#multi-style-info").textContent = multi
    ? `已选 ${selected.length} 项 · ${[
        ["bold", "粗体"],
        ["italic", "斜体"],
        ["color", "颜色"],
      ]
        .filter(([k]) => selected.some((v) => v[k] !== n[k]))
        .map(([, label]) => label + "混合")
        .join(" / ")} · 仅应用改动的样式`
    : "";
  $("#prop-open").checked = n.open;
  $("#prop-page").value = n.target.page || "";
  $("#prop-mode").value =
    n.target.kind === "dest" ? n.target.mode : n.target.kind==="external"?"preserve":n.target.kind;
  $("#target-badge").textContent =
    n.target.kind === "none" ? "无动作" : n.target.named ? "命名目标" : n.target.external ? "外部链接" : n.target.kind === "preserve" ? "原始对象" : "自定义目标";
  $("#target-note").textContent =
    S.selected.size > 1
      ? "统一修改所选书签的样式；标题和目标请使用批量规则。"
      : n.target.kind==="none" ? "仅作为分组标题" : n.target.named || n.target.remote?.file || n.target.uri || n.target.label || "修改目标后会替换原目标及动作链。";
  coordinates($("#prop-mode").value, n.target.args);
  $("#prop-page").disabled = multi || n.target.kind !== "dest";
  $$(".coord").forEach((el) => (el.disabled = multi));
  targetThumb.show(!multi && !!S.pdf && settings.targetThumb !== false);
  if (!multi) targetThumb.refresh(true);
}
function applyProperty(event) {
  event?.preventDefault();
  const n = selectedNode();
  if (!n) return;
  if (S.selected.size > 1) {
    const patch = {};
    for (const key of styleDirty)
      patch[key] =
        key === "color" ? $("#prop-color").value : $("#prop-" + key).checked;
    if (!Object.keys(patch).length) return;
    const ids = $("#prop-descendants").checked
      ? descendants(S.nodes, S.selected)
      : S.selected;
    commit(patchStyles(S.nodes, ids, patch));
    toast(`已更新 ${ids.size} 项样式，可整批撤销`);
    return;
  }
  const nodes = clone(S.nodes),
    edited = nodes.find((v) => v.id === n.id);
  Object.assign(edited, {
    title: $("#prop-title").value,
    bold: $("#prop-bold").checked,
    italic: $("#prop-italic").checked,
    color: $("#prop-color").value,
    open: $("#prop-open").checked,
  });
  const mode = $("#prop-mode").value;
  if(mode==="none")edited.target={kind:"none"};
  else if (mode !== "preserve") {
    const target = {
      kind: "dest",
      page: Number($("#prop-page").value),
      mode,
      args: $$(".coord").map((e) => (e.value === "" ? null : Number(e.value))),
    };
    if (n.target.kind!=="dest" || target.page!==n.target.page || mode!==n.target.mode ||
        target.args.some((v,i)=>v!==n.target.args[i])) edited.target=target;
  }
  commit(nodes);
  toast("书签属性已更新");
}
function addNode(child = false) {
  if (!S.pdf) return;
  const ref = selectedNode(),
    n = makeNode(
      "新书签",
      S.page,
      child && ref ? ref.id : (ref?.parent ?? null),
    );
  let out = clone(S.nodes),
    at = ref ? out.findIndex((x) => x.id === ref.id) + 1 : out.length;
  if (ref) {
    const sub = descendants(out, new Set([ref.id]));
    while (at < out.length && sub.has(out[at].id)) at++;
  }
  out.splice(at, 0, n);
  S.selected = new Set([n.id]);
  if (n.parent) S.collapsed.delete(n.parent);
  commit(out);
  reveal(n.id);
  $("#prop-title").focus();
  $("#prop-title").select();
}
function reveal(id) {
  let n = S.index.get(id), changed = false;
  while (n?.parent) {
    if (S.collapsed.delete(n.parent)) changed = true;
    n = S.index.get(n.parent);
  }
  if (changed) rebuild();
  const at = visiblePositions.get(id) ?? -1;
  if (at >= 0) $("#tree").scrollTop = updateTreeLayout().top(at);
}
async function deleteNodes() {
  if (!S.selected.size) return;
  const ids = descendants(S.nodes, S.selected);
  if (
    ids.size > 1 &&
    !(await confirmDialog(
      "删除书签",
      `将删除 ${ids.size} 个书签（含子项），可通过撤销恢复。`,
      "删除",
    ))
  )
    return;
  commit(S.nodes.filter((n) => !ids.has(n.id)));
}
function changeLevel(indent) {
  const chosen = descendants(S.nodes, S.selected),
    roots = S.nodes.filter(
      (n) => S.selected.has(n.id) && !chosen.has(n.parent),
    );
  let out = clone(S.nodes);
  for (const original of indent ? roots : [...roots].reverse()) {
    const n = out.find((v) => v.id === original.id),
      siblings = childrenMap(out).get(n.parent),
      i = siblings.findIndex((v) => v.id === n.id);
    if (indent) {
      let j = i - 1;
      while (j >= 0 && chosen.has(siblings[j].id)) j--;
      if (j >= 0) {
        out = move(out, new Set([n.id]), siblings[j].id, "inside");
        S.collapsed.delete(siblings[j].id);
      }
    } else if (n.parent) out = move(out, new Set([n.id]), n.parent, "after");
  }
  if (JSON.stringify(out) !== JSON.stringify(S.nodes)) commit(out);
}
function duplicate() {
  if (!S.selected.size) return;
  const subset = descendants(S.nodes, S.selected),
    mapping = new Map(),
    copied = S.nodes
      .filter((n) => subset.has(n.id))
      .map((n) => {
        const c = clone(n);
        mapping.set(n.id, uid());
        return c;
      });
  for (const n of copied) {
    n.id = mapping.get(n.id);
    n.parent = mapping.get(n.parent) || null;
  }
  commit([...S.nodes, ...copied]);
  toast(`已复制 ${copied.length} 个书签到根层级末尾`);
}
async function renderPage(target = null) {
  if (target) return surface.go(S.page, target, false);
  return surface.refresh();
}
async function goPage(page) {
  let target = page;
  if (typeof page === "string") {
    target = resolvePageInput(page, S.labels);
    if (target === null || target < 1 || target > S.info.pageCount) {
      $("#page-number").value = S.page;
      if (page.trim()) toast("未找到匹配的页码或页标签");
      return;
    }
  }
  return surface.go(target);
}
function visiblePdfPoint() {
  return surface.point();
}
async function jump(n) {
  if (n?.target.kind==="none")return;
  if(n?.target.actionType==="URI" && (n.target.web||n.target.kind==="external") &&
      !n.target.hasNext && !n.target.page && /^https?:/i.test(n.target.uri) && window.desktop?.followWeb){
    return window.desktop.followWeb(n.target.uri);
  }
  if(n?.target.remote && !n.target.page && window.desktop?.followPdf) {
    return window.desktop.followPdf({handle:S.handle,remote:n.target.remote});
  }
  if (!n?.target.page) {
    toast("此书签包含外部或特殊动作，本软件仅保留、不执行该动作");
    return;
  }
  const t = clone(n.target);
  const nav = ++surface.navigation;
  await surface.finishPageEdit(t.page);
  if (nav !== surface.navigation) return;
  surface.remember();
  if (settings.bookmarkHide && n.id && S.index.has(n.id) && settings.leftMode==="full" &&
      thumbnailSidebar?.mode()==="bookmarks") {
    settings.leftMode="hidden";
    applyPanelLayout(false);
  }
  const inheritedZoom = S.zoom;
  if (["Fit", "FitB"].includes(t.mode)) S.zoom = "fit";
  else if (["FitH", "FitBH"].includes(t.mode)) {
    S.zoom = "width";
  } else if (t.mode === "XYZ") {
    if (Number.isFinite(t.args?.[2]) && t.args[2] > 0)
      S.zoom = String(t.args[2]);
  } else if (t.mode === "FitR" || ["FitV", "FitBV"].includes(t.mode)) {
    const page = await S.pdf.getPage(t.page),
      view = page.getViewport({
        scale: 1,
        rotation: surface.rotation(t.page),
      });
    if (nav !== surface.navigation) return;
    if (t.mode === "FitR" && t.args?.length >= 4 && t.args.slice(0, 4).every(Number.isFinite)) {
      const r = view.convertToViewportRectangle(t.args),
        w = Math.abs(r[2] - r[0]),
        h = Math.abs(r[3] - r[1]);
      if (w && h)
        S.zoom = String(
          Math.min(
            ($("#canvas-host").clientWidth - 56) / w,
            ($("#canvas-host").clientHeight - 56) / h,
          ),
        );
    } else if (["FitV", "FitBV"].includes(t.mode)) {
      S.zoom = String(($("#canvas-host").clientHeight - 56) / view.height);
    }
  }
  if (settings.ignoreZoom) S.zoom = inheritedZoom;
  syncZoom();
  await surface.go(t.page, t, false);
}
function syncZoom() {
  const select = $("#zoom");
  const target = String(S.zoom);
  if (select.value === target) return;
  const preset = [...select.options].find(
    (o) => !o.dataset.custom && o.value === target,
  );
  let custom = select.querySelector("option[data-custom]");
  if (preset) {
    custom?.remove();
    select.value = target;
    return;
  }
  if (!custom) {
    custom = document.createElement("option");
    custom.dataset.custom = "true";
    select.append(custom);
  }
  custom.value = target;
  custom.textContent = Math.round(Number(S.zoom) * 100) + "%";
  select.value = target;
}
function capture() {
  if (!S.view || !selectedNode()) return;
  const point = visiblePdfPoint();
  $("#prop-mode").value = "XYZ";
  $("#prop-page").disabled = false;
  $("#prop-page").value = S.page;
  coordinates("XYZ", [
    Number(point[0].toFixed(2)),
    Number(point[1].toFixed(2)),
    Number(S.scale.toFixed(4)),
  ]);
  toast("已填入当前视图，点击「应用更改」保存到书签");
}
function batchCompute(nodes, ids, rule) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./batch-worker.mjs", import.meta.url), {
        type: "module",
      }),
      t = setTimeout(() => {
        w.terminate();
        reject(Error("规则处理超过 3 秒，已取消；请缩小范围或简化正则"));
      }, 3000);
    w.onmessage = (e) => {
      clearTimeout(t);
      w.terminate();
      e.data.error ? reject(Error(e.data.error)) : resolve(e.data.nodes);
    };
    w.onerror = (e) => {
      clearTimeout(t);
      w.terminate();
      reject(Error(e.message));
    };
    w.postMessage({ nodes, ids: [...ids], rule, pageCount: S.info.pageCount });
  });
}
function batchDialog(operation = null, requestedScope = null) {
  const memory = new RuleMemory(localStorage, S.fingerprint || S.name);
  const sourceNodes = S.nodes,
    sourceBytes = S.bytes;
  let activeOperation = operation || memory.lastOperation(),
    previewContext = null,
    composing = false;
  const context = () =>
    JSON.stringify([
      S.selected ? [...S.selected] : [],
      S.filter,
      S.filterRegex,
      S.filterCase,
      S.filterPage,
      S.filterAttrs,
    ]);
  const remember = () => {
    if ($("#batch-fields"))
      memory.remember(activeOperation, captureFields($("#batch-fields")));
  };

  let preview = null,
    report = null,
    revision = 0,
    requestedFields = null,
    timer;
  modal(
    "批量规则",
    `<div class="batch-grid">
      <label class="batch-selector">操作<select id="batch-op"><option value="replace">正则查找替换</option><option value="prefix">添加前缀 / 后缀</option><option value="number">模板编号</option><option value="trim">清理空格</option><option value="case">切换标题大小写</option><option value="zoom">更改书签缩放</option><option value="offset">统一页码偏移</option><option value="coordinates">设置跳转目标</option><option value="parameters">调整跳转参数</option><option value="style">统一颜色和字形</option><option value="open">默认展开 / 折叠</option></select></label>
      <section class="batch-work">
        <label>处理范围<select id="batch-scope"><option value="selected">所选书签</option><option value="descendants">所选书签及子项</option><option value="all">全部书签</option><option value="filtered">当前筛选匹配项</option></select></label>
        <div class="rule-memory-toolbar"><select id="batch-history" aria-label="最近规则与收藏"></select><input id="batch-name" aria-label="收藏名称（可选）" placeholder="收藏名称（可选）" maxlength="80"><button id="batch-favorite">收藏当前规则</button><button id="batch-clear-history">清空历史</button></div>
        <div id="batch-fields"></div>
        <div role="status" aria-live="polite" id="batch-summary" class="callout">修改参数后自动刷新预览</div>
        <div id="batch-preview" class="preview-list"></div>
        <p class="hint">先核对预览，再应用到书签。页码超出文档范围时，请先调整规则。应用后可撤销。</p>
      </section>
    </div>`,
    [
      { text: "取消", run: closeModal },
      {
        text: "导出完整修改报告",
        id: "batch-export-report",
        run: () => {
          if (!preview || !report) throw Error("请先生成有效预览");
          return writeFile(
            "Folio-batch-report.json",
            new TextEncoder().encode(JSON.stringify(report, null, 2)),
            "json",
          );
        },
      },
      {
        text: "应用更改",
        primary: true,
        id: "batch-apply",
        run: () => {
          if (
            !preview ||
            S.nodes !== sourceNodes ||
            S.bytes !== sourceBytes ||
            previewContext !== context()
          )
            throw Error("文档或处理范围已变化，请重新预览");
          memory.record(activeOperation, captureFields($("#batch-fields")));
          commit(preview);
          closeModal();
          toast("批量规则已应用，可撤销");
        },
      },
    ],
  );
  $("#batch-scope").value =
    requestedScope ||
    (S.selected.size
      ? "selected"
      : filterActive() && filterReady()
        ? "filtered"
        : "all");
  if (![...$("#batch-op").options].some((o) => o.value === activeOperation))
    activeOperation = "replace";
  $("#batch-op").value = activeOperation;
  const drawHistory = () => {
    $("#batch-history").innerHTML =
      '<option value="">最近规则与收藏…</option>' +
      memory.data.history
        .map(
          (h, i) =>
            `<option translate="no" value="${i}">${esc(h.name || h.values["b-find"] || h.operation)}</option>`,
        )
        .join("");
  };
  drawHistory();
  const syncFields = () => {
    for (const mode of $$("#batch-fields [data-parameter]")) {
      const value = mode.parentElement.querySelector("[data-param-value]");
      value.disabled = mode.value === "keep" || mode.value === "null";
      value.setAttribute("aria-label", mode.parentElement.querySelector("label").textContent + " · " + mode.selectedOptions[0].textContent);
    }
    if ($("#b-zoom-percent-label"))
      $("#b-zoom-percent-label").hidden = $("#b-zoom-mode").value !== "fixed";
  };
  const fields = () => {
    const op = $("#batch-op").value;
    $("#batch-fields").innerHTML = {
      replace: `<div class="form-grid"><label>正则表达式<input id="b-find" value="^" placeholder="例如：^第(\\d+)章"></label><label>替换为<input id="b-replacement" placeholder="$1 表示捕获组"></label></div><label class="check"><input id="b-case" type="checkbox">区分大小写</label>`,
      prefix: `<div class="form-grid"><label>前缀<input id="b-prefix"></label><label>后缀<input id="b-suffix"></label></div>`,
      number: `<div class="form-grid"><label>编号模板<input id="b-template" value="{n}. {title}"></label><label>起始编号<input id="b-start" type="number" value="1"></label></div><p class="hint">可用变量：{n}、{title}、{page}、{level}</p>`,
      trim: "<p>移除首尾空白，将连续空白压缩成一个空格。</p>",
      case: '<label>转换方式<select id="b-case-mode"><option value="upper">全部大写</option><option value="lower">全部小写</option><option value="title">每词首字母大写</option><option value="sentence">首字母大写</option></select></label><label>保留的拼写<input id="b-exceptions" placeholder="PDF, iOS, and" spellcheck="false"></label>',
      zoom: '<label>跳转缩放<select id="b-zoom-mode"><option value="inherit">继承当前缩放</option><option value="fixed">固定比例</option><option value="Fit">适合页面</option><option value="FitH">适合宽度</option><option value="FitV">适合高度</option><option value="FitB">适合可见内容</option><option value="FitBH">适合可见宽度</option><option value="FitBV">适合可见高度</option></select></label><label id="b-zoom-percent-label" hidden>比例（%）<input id="b-zoom-percent" type="number" min="8.33" max="6400" value="100" step="any"></label><label class="check"><input id="b-convert" type="checkbox">允许将原始本地动作 / 命名目标转换为直接目标</label><p>保留页码与可复用的位置参数；外部动作跳过。转换原始目标会替换其动作链。</p>',
      offset:
        '<label>偏移量（可为负数）<input id="b-amount" type="number" value="0"></label><p class="hint">仅修改已转换为自定义目标的书签。原始动作不会被隐式替换。</p>',
      coordinates: `<label>模式<select id="b-mode">${Object.keys(MODES)
        .map((m) => `<option>${m}</option>`)
        .join(
          "",
        )}</select></label><label>参数（JSON 数组）<input id="b-args" value="[null, null, null]"></label><p class="hint">只作用于自定义目标；XYZ 顺序为 [x, y, zoom]，FitR 为 [left, bottom, right, top]。</p>`,
      parameters: `<p class="hint">保留每个书签的跳转模式。XYZ 依次为水平位置、垂直位置和缩放，FitH 为垂直位置，FitR 依次为左、下、右、上边界。空参数不能相对偏移。</p><label class="check"><input id="b-convert" type="checkbox">允许将原始本地动作 / 命名目标转换为直接目标</label>${["page", 0, 1, 2, 3].map((k) => `<div class="batch-parameter"><label for="batch-mode-${k}">${k === "page" ? "物理页码" : "参数 " + (k + 1)}</label><select id="batch-mode-${k}" data-parameter="${k}"><option value="keep">保持不变</option><option value="absolute">绝对值</option><option value="relative">相对偏移</option>${k === "page" ? "" : '<option value="null">清除参数</option>'}</select><input aria-label="调整值" data-param-value="${k}" type="number" step="any" value="0"></div>`).join("")}`,
      style:
        '<div class="property-row"><label><input id="b-bold" type="checkbox">粗体</label><label><input id="b-italic" type="checkbox">斜体</label><input id="b-color" type="color" value="#5267db"></div>',
      open: '<label class="check"><input id="b-open" type="checkbox" checked>在 PDF 阅读器中展开</label>',
    }[op];
    restoreFields($("#batch-fields"), memory.get(op));
    if (op === "zoom" || op === "parameters") syncFields();
    $("#b-mode")?.addEventListener("change", () => {
      $("#b-args").value = JSON.stringify(
        $("#b-mode").value === "FitR"
          ? [0, 0, 300, 500]
          : Array(MODES[$("#b-mode").value]).fill(null),
      );
    });
  };
  const fieldContext = () =>
    JSON.stringify([
      $("#batch-op").value,
      $("#batch-scope").value,
      captureFields($("#batch-fields")),
    ]);
  const update = async () => {
    if (composing) return;
    requestedFields = fieldContext();
    const rev = ++revision;
    const scopeContext = context();
    preview = null;
    $("#batch-apply").disabled = true;
    $("#batch-export-report").disabled = true;
    const op = $("#batch-op").value,
      scope = $("#batch-scope").value,
      ids =
        scope === "filtered"
          ? new Set(filterReady() ? filterCache.matches : [])
          : scope === "all"
            ? new Set(S.nodes.map((n) => n.id))
            : scope === "descendants"
              ? descendants(S.nodes, S.selected)
              : S.selected;
    const val = (id) => $("#" + id)?.value,
      checked = (id) => !!$("#" + id)?.checked;
    try {
      if (S.nodes !== sourceNodes || S.bytes !== sourceBytes)
        throw Error("文档已变化，请关闭后重新打开规则");
      if (scope === "filtered" && !filterReady())
        throw Error("请先完成有效筛选");
      const rule = {
        op,
        convert: checked("b-convert"),
        edits: Object.fromEntries(
          $$("[data-parameter]").map((e) => [
            e.dataset.parameter,
            {
              op: e.value,
              value: document.querySelector(
                '[data-param-value="' + e.dataset.parameter + '"]',
              ).value,
            },
          ]),
        ),
        find: val("b-find"),
        replacement: val("b-replacement"),
        caseSensitive: checked("b-case"),
        caseMode: val("b-case-mode"),
        exceptions: val("b-exceptions"),
        zoomMode: val("b-zoom-mode"),
        zoomPercent: val("b-zoom-percent"),
        prefix: val("b-prefix"),
        suffix: val("b-suffix"),
        template: val("b-template"),
        start: val("b-start"),
        amount: val("b-amount"),
        mode: val("b-mode"),
        args: op === "coordinates" ? JSON.parse(val("b-args")) : null,
        bold: checked("b-bold"),
        italic: checked("b-italic"),
        color: val("b-color"),
        open: checked("b-open"),
      };
      const out = await batchCompute(S.nodes, ids, rule);
      if (
        rev !== revision ||
        !$("#batch-preview") ||
        S.nodes !== sourceNodes ||
        S.bytes !== sourceBytes ||
        context() !== scopeContext
      )
        return;
      const changed = out.filter(
        (n, i) => JSON.stringify(n) !== JSON.stringify(S.nodes[i]),
      );
      report = { rule, changes: describeChanges(S.nodes, out, rule) };
      preview = out;
      previewContext = scopeContext;
      $("#batch-apply").disabled = !changed.length;
      $("#batch-export-report").disabled = false;
      $("#batch-summary").textContent =
        `范围 ${ids.size} 项 · 将修改 ${changed.length} 项 · 预览前 80 项`;
      if (op === "zoom") {
        const skipped = S.nodes.filter(
          (n) => ids.has(n.id) && (!n.target.page || n.target.external),
        ).length;
        if (skipped)
          $("#batch-summary").textContent +=
            ` · 跳过 ${skipped} 项外部或未解析目标`;
      }
      $("#batch-summary").classList.remove("error");
      $("#batch-preview").innerHTML =
        `<details><summary>完整规则参数</summary><pre translate="no">${esc(JSON.stringify(rule, null, 2))}</pre></details>` +
        nativeUI.diffTable(report.changes.slice(0, 80));
    } catch (e) {
      if (rev === revision && $("#batch-summary")) {
        $("#batch-summary").textContent = e.message;
        $("#batch-summary").classList.add("error");
      }
    }
  };
  const schedule = (event) => {
    const currentFields = fieldContext();
    // Blurring a text input fires change after its input preview is ready.
    // Do not disable the Apply button during the very click that applies it.
    if (
      event?.type === "change" &&
      requestedFields === currentFields &&
      !composing
    )
      return;
    requestedFields = currentFields;
    remember();
    preview = null;
    $("#batch-apply").disabled = true;
    $("#batch-export-report").disabled = true;
    $("#batch-preview").replaceChildren();
    $("#batch-summary").textContent = composing
      ? "输入完成后刷新预览"
      : "正在更新预览…";
    $("#batch-summary").classList.remove("error");
    revision++;
    clearTimeout(timer);
    if (!composing) timer = setTimeout(update, 220);
  };
  $("#batch-op").onchange = () => {
    remember();
    activeOperation = $("#batch-op").value;
    fields();
    $(".batch-work").scrollTop = 0;
    schedule();
  };
  $("#batch-fields").addEventListener("input", schedule);
  $("#batch-fields").addEventListener("change", (event) => {
    syncFields();
    schedule(event);
  });
  $("#batch-fields").addEventListener("compositionstart", () => {
    composing = true;
    schedule();
  });
  $("#batch-fields").addEventListener("compositionend", () => {
    composing = false;
    schedule();
  });
  $("#batch-scope").onchange = schedule;
  $("#batch-history").onchange = () => {
    const item = memory.data.history[+$("#batch-history").value];
    if (!item || $("#batch-history").value === "") return;
    remember();
    activeOperation = item.operation;
    $("#batch-op").value = activeOperation;
    fields();
    restoreFields($("#batch-fields"), item.values);
    syncFields();
    schedule();
  };
  $("#batch-favorite").onclick = () => {
    memory.record(
      activeOperation,
      captureFields($("#batch-fields")),
      $("#batch-name").value.trim(),
    );
    drawHistory();
  };
  $("#batch-clear-history").onclick = () => {
    memory.clearHistory();
    drawHistory();
  };

  modalCleanup = () => {
    remember();
    revision++;
    clearTimeout(timer);
  };
  fields();
  update();
}
async function collectLines(from, to, onProgress, cancelled) {
  const out = [];
  for (let page = from; page <= to; page++) {
    if (cancelled?.()) throw Error("已取消生成");
    onProgress?.(page);
    const lines = await extractLines(S.pdf, page, surface.rotation(page), {
      ocr: S.ocr,
    });
    out.push(
      ...lines.map((l) => ({
        ...l,
        size: Math.max(1, ...(l.segments || []).map((s) => s.size || s.bottom - s.top)),
      })),
    );
    if (out.length > 500000) throw Error("文本行过多，请缩小扫描范围");
    await new Promise((r) => setTimeout(r, 0));
  }
  return out;
}
function generateDialog() {
  let generated = null,
    cancelled = false,
    genWorker = null;
  modal(
    "自动生成书签",
    `<p>从正文标题、目录文本或固定页间隔建立目录。扫描件可先使用工具栏 OCR，再生成书签。</p><label>生成方式<select id="gen-mode"><option value="font">按标题字号识别</option><option value="regex">按正文正则匹配</option><option value="toc">粘贴目录文本</option><option value="interval">每隔 N 页生成</option></select></label><label>处理页面<input id="gen-range" value="1-${Math.min(S.info.pageCount, 50)}"></label><div class="form-grid three"><label hidden>起始页<input id="gen-from" type="number" min="1" value="1"></label><label hidden>结束页<input id="gen-to" type="number" min="1" value="${Math.min(S.info.pageCount, 50)}"></label><label>最大层级<input id="gen-levels" type="number" min="1" max="8" value="4"></label></div><div id="gen-fields"></div><label>合并方式<select id="gen-merge"><option value="append">追加到现有书签末尾</option><option value="replace">替换全部现有书签（可撤销）</option></select></label><div id="gen-summary" class="callout">设置参数后点击「生成预览」。默认扫描前 50 页，可修改范围。</div><div id="gen-preview" class="preview-list"></div>`,
    [
      { text: "取消", run: closeModal },
      {
        text: "生成预览",
        id: "gen-run",
        run: async () => {
          generated = null;
          $("#gen-apply").disabled = true;
          $("#gen-calibrate").disabled = true;
          $("#gen-run").disabled = true;
          $$(
            "#modal-body input,#modal-body select,#modal-body textarea",
          ).forEach((e) => (e.disabled = true));
          try {
            const mode = $("#gen-mode").value,
              selectedPages = pageRange(
                $("#gen-range").value,
                S.info.pageCount,
              ),
              from = selectedPages[0],
              to = selectedPages.at(-1),
              levels = Number($("#gen-levels").value);
            if (
              !Number.isInteger(from) ||
              !Number.isInteger(to) ||
              from < 1 ||
              to > S.info.pageCount ||
              from > to
            )
              throw Error("扫描页码范围无效");
            if (!Number.isInteger(levels) || levels < 1 || levels > 8)
              throw Error("最大层级应为 1–8");
            let nodes,
              bad = 0;
            if (mode === "toc") {
              const r = parseTOC(
                $("#gen-toc").value,
                S.info.pageCount,
                Number($("#gen-offset").value),
              );
              nodes = r.nodes;
              bad = r.bad;
            } else if (mode === "interval") {
              const interval = Number($("#gen-interval").value);
              if (!Number.isInteger(interval) || interval < 1)
                throw Error("页间隔必须为正整数");
              nodes = [];
              for (const p of selectedPages.filter(
                (_, i) => i % interval === 0,
              ))
                nodes.push(
                  makeNode(
                    $("#gen-template")
                      .value.replaceAll("{page}", String(p))
                      .replaceAll("{n}", String(nodes.length + 1)),
                    p,
                  ),
                );
            } else {
              const minSize = Number($("#gen-size")?.value || 0),
                pattern = $("#gen-pattern")?.value || "";
              const lines = (
                await collectLines(
                  from,
                  to,
                  (p) => {
                    if ($("#gen-summary"))
                      $("#gen-summary").textContent =
                        `正在扫描第 ${p} / ${to} 页…`;
                  },
                  () => cancelled,
                )
              ).filter((l) => selectedPages.includes(l.page));
              if (cancelled) return;
              nodes = await new Promise((resolve, reject) => {
                genWorker = new Worker(
                  new URL("./generate-worker.mjs", import.meta.url),
                  { type: "module" },
                );
                const timeout = setTimeout(() => {
                  genWorker.terminate();
                  reject(Error("匹配超时，请简化正则或减少扫描页数"));
                }, 5000);
                genWorker.onmessage = (e) => {
                  clearTimeout(timeout);
                  genWorker.terminate();
                  e.data.error
                    ? reject(Error(e.data.error))
                    : resolve(e.data.nodes);
                };
                genWorker.onerror = (e) => {
                  clearTimeout(timeout);
                  reject(Error(e.message));
                };
                genWorker.postMessage({
                  lines,
                  mode,
                  minSize,
                  pattern,
                  maxLevels: levels,
                  pageCount: S.info.pageCount,
                });
              });
            }
            if (cancelled) return;
            generated = nodes;
            const d = depths(nodes);
            $("#gen-summary").textContent =
              `生成 ${nodes.length} 项${bad ? ` · ${bad} 行不符合目录格式，已跳过` : ""} · 显示前 150 项`;
            $("#gen-preview").innerHTML = nodes
              .slice(0, 150)
              .map(
                (n) =>
                  `<div class="preview-item" style="padding-left:${12 + (d.get(n.id) || 0) * 18}px"><span translate="no">${esc(n.title)}</span><small>第 ${n.target.page} 页</small></div>`,
              )
              .join("");
            $("#gen-apply").disabled = !nodes.length;
            $("#gen-calibrate").disabled = !nodes.length;
          } catch (e) {
            if (!cancelled) {
              $("#gen-summary").textContent = e.message;
            }
          } finally {
            if (!cancelled) {
              $("#gen-run").disabled = false;
              $$(
                "#modal-body input,#modal-body select,#modal-body textarea",
              ).forEach((e) => (e.disabled = false));
            }
          }
        },
      },
      {
        text: "逐条校准目录页码",
        id: "gen-calibrate",
        run: () => {
          if (!generated?.length) throw Error("请先生成有效预览");
          const nodes = generated,
            replace = $("#gen-merge").value === "replace";
          bookmarkUI.pageCalibrationDialog({
            nodes,
            onApply: (calibrated) =>
              commit(replace ? calibrated : [...S.nodes, ...calibrated]),
          });
        },
      },
      {
        text: "应用书签",
        primary: true,
        id: "gen-apply",
        run: () => {
          if (!generated?.length) throw Error("请先生成有效预览");
          commit(
            $("#gen-merge").value === "replace"
              ? generated
              : [...S.nodes, ...generated],
          );
          closeModal();
          toast("自动生成的书签已应用");
        },
      },
    ],
  );
  const disposeGenPicker = installPagePicker($("#gen-range"), {
    S,
    surface,
    onChange: () => {
      try {
        const p = pageRange($("#gen-range").value, S.info.pageCount);
        $("#gen-from").value = p[0];
        $("#gen-to").value = p.at(-1);
      } catch {}
    },
  });
  $("#gen-apply").disabled = true;
  $("#gen-calibrate").disabled = true;
  const fields = () => {
    $("#gen-fields").innerHTML = {
      font: '<label>最小标题字号（pt）<input id="gen-size" type="number" min="1" step="0.5" value="15"></label><p class="hint">字号从大到小对应由浅到深的层级。建议先扫描少量页面调整阈值。</p>',
      regex:
        '<label>标题正则表达式<input id="gen-pattern" value="^(第[一二三四五六七八九十百0-9]+[章节篇部]|[0-9]+(\\.[0-9]+)*[ 、.])"></label><p class="hint">数字标题 1、1.1、1.1.1 会对应不同层级。</p>',
      toc: '<label>目录文本<textarea id="gen-toc" rows="8" placeholder="第一章 绪论\t1&#10;  1.1 研究背景\t3&#10;第二章 主要内容 …… 8"></textarea></label><div class="form-grid"><label>页码偏移（印刷页码 + 偏移 = 物理页码）<input id="gen-offset" type="number" value="0"></label><button id="gen-extract" type="button">提取扫描范围正文到文本框</button></div><p class="hint">标题与页码用 Tab、至少两个空格或点线分隔；每两个前导空格表示一级缩进。</p>',
      interval:
        '<div class="form-grid"><label>页间隔<input id="gen-interval" type="number" min="1" value="10"></label><label>标题模板<input id="gen-template" value="第 {page} 页"></label></div>',
    }[$("#gen-mode").value];
    $("#gen-extract")?.addEventListener("click", () =>
      guarded(async () => {
        const f = Number($("#gen-from").value),
          t = Number($("#gen-to").value);
        if (
          !Number.isInteger(f) ||
          !Number.isInteger(t) ||
          f < 1 ||
          t > S.info.pageCount ||
          t < f
        )
          throw Error("页码范围无效");
        const lines = await collectLines(f, t, null, () => cancelled);
        if (!cancelled)
          $("#gen-toc").value = lines.map((l) => l.text).join("\n");
      }),
    );
    generated = null;
    $("#gen-apply").disabled = true;
    $("#gen-calibrate").disabled = true;
  };
  $("#gen-mode").onchange = fields;
  fields();
  const invalidate = () => {
    generated = null;
    $("#gen-apply").disabled = true;
    $("#gen-calibrate").disabled = true;
  };
  $("#modal-body").addEventListener("input", invalidate);
  modalCleanup = () => {
    disposeGenPicker();
    cancelled = true;
    genWorker?.terminate();
    $("#modal-body").removeEventListener("input", invalidate);
  };
}
function saveProject(){
  return guarded(async () => {
      if (!S.pdf) return;
      await S.flowEdit?.flush();
      await S.imageEdit?.flush();
      await S.prepareStudiosForProject?.();
      await writeFile(
        S.name.replace(/\.pdf$/i, "") + ".folio",
        await encodeProject(S.bytes, S.name, snapshot(), { blob: true }),
        "folio",
      );
    });
}
function exchangeDialog() {
  openExchange({
    S, session:documentSession, modal, closeModal, guarded, choose, writeFile,
    commit, saveProject, toast, cleanup:fn=>{modalCleanup=fn;},
    destinations:()=>rpc("destinations",{forTransfer:true}),
  });
}
function treeMenu() {
  modal(
    "整理书签",
    `<div class="menu-grid"><button data-action="split-bookmark">正则拆分书签…</button><button data-action="bookmark-zoom">更改书签缩放…</button><button data-action="bookmark-case">切换标题大小写…</button><button id="sort-page">按页码排序（保留层级）</button><button id="sort-title">按标题自然排序</button><button id="dedupe">查找重复书签…</button><button id="calibrate">按标题校准目标…</button><button id="convert-dest">原始本地目标 → 可编辑目标</button><button id="select-all">全选书签</button><button id="validate-tree">校验跳转目标</button></div><p class="hint">转换目标会替换所选书签的原始动作链或命名目标，保留其解析出的页码和视图参数。外部动作保持原样；未选择时作用于全部。</p>`,
    [{ text: "完成", run: closeModal }],
  );
  $("#sort-page").onclick = () => {
    commit(sortTree(S.nodes, "page"));
    closeModal();
  };
  $("#sort-title").onclick = () => {
    commit(sortTree(S.nodes, "title"));
    closeModal();
  };
  $("#dedupe").onclick = () => bookmarkUI.dedupeDialog();
  $("#calibrate").onclick = () => bookmarkUI.calibrateDialog();
  $("#convert-dest").onclick = () =>
    guarded(async () => {
      if (
        !(await confirmDialog(
          "转换为可编辑目标",
          "此操作将用解析出的本地跳转替换原始动作链或命名目标。之后可批量修改页码、坐标和模式。",
          "转换",
        ))
      )
        return;
      const out = clone(S.nodes);
      let count = 0;
      for (const n of out)
        if (
          (!S.selected.size || S.selected.has(n.id)) &&
          n.target.kind === "preserve" &&
          n.target.page
        ) {
          n.target = {
            kind: "dest",
            page: n.target.page,
            mode: n.target.mode,
            args: n.target.args,
          };
          count++;
        }
      commit(out);
      closeModal();
      toast(`已转换 ${count} 个本地目标`);
    });
  $("#select-all").onclick = () => {
    S.selected = new Set(S.nodes.map((n) => n.id));
    rebuild();
    closeModal();
  };
  $("#validate-tree").onclick = () =>
    guarded(() => {
      validate(S.nodes, S.info.pageCount);
      const unknown = S.nodes.filter((n) => !n.target.page);
      toast(
        `结构与自定义目标有效；${unknown.length} 个特殊动作仅保留，未执行验证`,
      );
    });
}
function parseRange(text) {
  return pageRange(text, S.info.pageCount).map((p) => p - 1);
}
function pagesDialog() {
  modal(
    "页面操作",
    `<label>页码范围<input id="pages-range" value="${S.page}" placeholder="1-5,8,10-12"></label><p class="hint">页码使用物理页码。提取、合并与拆分包含当前编辑，并保留可重新定位的书签。结果另存为新文件。</p><div class="menu-grid"><button id="pages-rotate">所选页旋转 90°</button><button id="pages-extract">提取为新 PDF</button><button id="pages-merge">合并 / 拆分 PDF…</button><button id="page-png">导出当前页 PNG</button></div>`,
    [{ text: "完成", run: closeModal }],
  );
  modalCleanup = installPagePicker($("#pages-range"), { S, surface });
  $("#pages-rotate").onclick = () =>
    guarded(() => {
      const indices = parseRange($("#pages-range").value),
        r = { ...S.rotation };
      for (const i of indices)
        r[i + 1] = ((r[i + 1] ?? S.info.pages[i].rotation) + 90) % 360;
      commit(S.nodes, { rotation: r });
      closeModal();
      thumbnailSidebar?.invalidate();
      renderPage();
    });
  $("#pages-extract").onclick = () =>
    guarded(async () => {
      const indices = parseRange($("#pages-range").value);
      setBusy(true, "正在提取页面…");
      try {
        const current = await rpc('save', await buildExportSnapshot(S, settings, documentSession));
        let result;try { result=await nativeRequest({command:'document-assemble',bytes:current,parts:[{current:true,pages:indices.map(i=>i+1)}],bookmarks:true}); } finally { await releaseSource(current); }
        const bytes=Uint8Array.from(atob(result.bytes),c=>c.charCodeAt(0));
        await writeFile("extracted.pdf", bytes, "pdf");
      } finally {
        setBusy(false);
      }
    });
  $("#pages-merge").onclick = () => {closeModal();document.querySelector('#document-assembly').click();};
  $("#page-png").onclick = () =>
    guarded(async () => {
      if (S.annotations.some((a) => a.page === S.page))
        toast("PNG 仅导出页面画布，未保存批注请先另存并重新打开");
      const page = await S.pdf.getPage(S.page),
        base = page.getViewport({
          scale: 1,
          rotation: surface.rotation(S.page),
        }),
        scale = Math.min(2, Math.sqrt(24000000 / (base.width * base.height))),
        viewport = page.getViewport({
          scale,
          rotation: surface.rotation(S.page),
        }),
        c = document.createElement("canvas");
      c.width = Math.ceil(viewport.width);
      c.height = Math.ceil(viewport.height);
      await page.render({
        canvasContext: c.getContext("2d"),
        viewport,
        background: "white",
      }).promise;
      const blob = await new Promise((r) => c.toBlob(r, "image/png"));
      c.width = 0;
      c.height = 0;
      await writeFile(
        `page-${S.page}.png`,
        new Uint8Array(await blob.arrayBuffer()),
        "png",
      );
    });
}
function metadataDialog() {
  modal(
    "文档属性",
    `<div class="form-grid"><label>标题<input id="meta-title" value="${esc(S.metadata.title)}"></label><label>作者<input id="meta-author" value="${esc(S.metadata.author)}"></label></div><label>主题<input id="meta-subject" value="${esc(S.metadata.subject)}"></label><label>关键词（逗号分隔）<input id="meta-keywords" value="${esc(S.metadata.keywords)}"></label><p>${S.info.pageCount} 页 · ${(S.bytes.length / 1048576).toFixed(2)} MB · ${S.nodes.length.toLocaleString()} 个书签</p><div class="callout">符合条件时使用增量保存；如需编辑自定义元数据或加密属性，可在「文档工具」中进一步管理。重写含数字签名的 PDF 可能影响原签名有效性。</div>`,
    [
      { text: "取消", run: closeModal },
      {
        text: "应用属性",
        primary: true,
        run: () => {
          commit(S.nodes, {
            metadata: {
              title: $("#meta-title").value,
              author: $("#meta-author").value,
              subject: $("#meta-subject").value,
              keywords: $("#meta-keywords").value,
            },
          });
          closeModal();
        },
      },
    ],
  );
}
function renderMarksOnPage(page, layer, view) {
  if (!layer || !view) return;
  const hasAnnotations = S.annotations.length > 0;
  const hasHits = hitsByPage.has(page);
  if (!hasAnnotations && !hasHits) {
    if (layer.childElementCount) layer.replaceChildren();
    return;
  }
  if (layer.childElementCount) layer.replaceChildren();
  for (const a of S.annotations.filter((a) => a.page === page)) {
    const el = paintAnnotation(a, view);
    el.title = a.text ? a.text + "（双击编辑）" : "双击编辑批注";
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    el.setAttribute("aria-label", a.text || "编辑批注");
    const edit = () => annotateDialog(a);
    const removeAnnotation = () => {
      commit(S.nodes, {
        annotations: removeComment(S.annotations,a.id),
      });
      renderMarks();
    };
    el.ondblclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      edit();
    };
    el.onkeydown = (e) => {
      if (!["Enter", " ", "Delete"].includes(e.key)) return;
      e.stopPropagation();
      e.preventDefault();
      if (e.key === "Delete") removeAnnotation();
      else edit();
    };
    el.oncontextmenu = (e) => {
      e.stopPropagation();
      contextMenu(e, [
        ["编辑批注", edit],
        ["复制批注文字", () => copyPageText(a.text), !a.text],
        null,
        ["删除批注", removeAnnotation],
      ]);
    };
    layer.append(el);
  }
  if (hasHits) drawFindMarks(hitsByPage.get(page), S.hits[S.hitIndex],
    surface.entries.get(page)?.textTask, layer, view);
}
function renderMarks() {
  if (surface?.entries?.size) {
    for (const [page, entry] of surface.entries) {
      if (entry.marks && entry.viewport && !entry.cancelled)
        renderMarksOnPage(page, entry.marks, entry.viewport);
    }
    return;
  }
  renderMarksOnPage(S.page, $("#mark-layer"), S.view);
}
let cancelDrawing;
function replyToComment(row) {
  const session = S.sessionId;
  modal("回复批注",
    '<blockquote id="reply-source" translate="no" dir="auto"></blockquote>' +
    '<label>回复内容<textarea id="reply-text" rows="4" maxlength="16000" required></textarea></label>', [
      {text:"取消",run:closeModal},
      {text:"添加回复",primary:true,run() {
        if (session !== S.sessionId) return closeModal();
        const text = $("#reply-text").value.trim();
        if (!text) throw Error("请输入回复内容");
        const box = S.info.pages[row.page-1].box;
        const note = replyNote(row,box,text);
        commit(S.nodes,{annotations:[...S.annotations,note]});
        closeModal();
        renderMarks();
      }},
    ]);
  $("#reply-source").textContent = [row.author,row.text || row.subject || row.label].filter(Boolean).join(" · ");
  $("#reply-text").focus();
}
function annotateDialog(existing) {
  cancelDrawing?.();
  const session = S.sessionId;
  annotationDialog({
    modal, closeModal,
    done(style) {
      if (session !== S.sessionId) return;
      if (existing) {
        const next = {...existing, ...style};
        next.rect = annotationRect(next);
        commit(S.nodes, {annotations: S.annotations.map(a => a.id === existing.id ? next : a)});
        renderMarks();
        return;
      }
      cancelDrawing = beginDrawing({
        host: $("#canvas-host"), entries: surface.entries, style,
        onFinish(mark) {
          cancelDrawing = null;
          status("就绪");
          if (!mark || session !== S.sessionId) return;
          commit(S.nodes, {annotations: [...S.annotations, {id: uid(), ...mark}]});
          renderMarks();
          toast("批注已添加，双击可编辑");
        },
      });
      status("在页面上拖动添加批注 · Esc 退出");
    },
  }, existing);
}
const searchTextCache = new WeakMap();
const findResults = installFindResults($("#find-results"), $("#find-list-toggle"),
  index => guarded(() => jumpToHit(index)));
let hitsByPage = new Map(), lastFindKey = "", findTimer = 0, findController;
function cancelFind(close = false) {
  clearTimeout(findTimer);
  findToken++;
  findController?.abort();
  findController = null;
  lastFindKey = "";
  $("#findbar").removeAttribute("aria-busy");
  $("#find-text").removeAttribute("aria-invalid");
  $("#find-count").textContent = "";
  if (close) {
    $("#findbar").hidden = true;
    $("#find-text").value = "";
  }
  const hasHits = S.hits.length > 0;
  S.hits = [];
  S.hitIndex = -1;
  hitsByPage.clear();
  findResults.reset(S.hits, close);
  if (hasHits) renderMarks();
}
function currentFindKey() {
  const p = (id) => $("#" + id)?.getAttribute("aria-pressed") === "true";
  return [$("#find-text").value.trim(), p("find-case"), p("find-regex"), p("find-word")].join("\0");
}
async function searchText() {
  cancelFind();
  const input = $("#find-text"), rawQuery = input.value.trim();
  if (!rawQuery || !S.pdf) return;
  const pressed = id => $("#" + id).getAttribute("aria-pressed") === "true";
  const useRegex = pressed("find-regex");
  const key = currentFindKey(), token = findToken;
  let pattern;
  try {
    pattern = findPattern(rawQuery, { useRegex, caseSensitive: pressed("find-case"), wholeWord: pressed("find-word") });
  } catch (error) {
    input.setAttribute("aria-invalid", "true");
    $("#find-count").textContent = "正则语法错误：" + error.message.replace(/^Invalid regular expression:\s*/, "").slice(0, 80);
    return;
  }
  const controller = new AbortController();
  findController = controller;
  $("#findbar").setAttribute("aria-busy", "true");
  try {
    const getRanges = useRegex ? regexPages(pattern, controller.signal) : text => findRanges(text, pattern, true);
    if (!searchTextCache.has(S.pdf)) searchTextCache.set(S.pdf, new FindPageCache(S.pdf));
    const pageCount = S.info.pageCount;
    const results = await scanPages(searchTextCache.get(S.pdf), pageCount, getRanges, controller.signal,
      page => { $("#find-count").textContent = `扫描 ${page}/${pageCount}`; });
    if (token !== findToken) return;
    // Publish atomically. F3 and the context menu must not see a partial or stale scan.
    S.hits = results.hits;
    hitsByPage = results.byPage;
    lastFindKey = key;
    findResults.reset(S.hits);
    if (S.hits.length) await jumpToHit(0);
    else $("#find-count").textContent = "无匹配";
  } catch (error) {
    if (controller.signal.aborted) return;
    cancelFind();
    $("#find-count").textContent = error.message;
  } finally {
    controller.abort();
    if (findController === controller) {
      findController = null;
      $("#findbar").removeAttribute("aria-busy");
    }
  }
}
async function jumpToHit(index) {
  if (!S.hits.length) return;
  S.hitIndex = ((index % S.hits.length) + S.hits.length) % S.hits.length;
  const h = S.hits[S.hitIndex], token = findToken;
  findResults.select(S.hitIndex);
  await surface.go(h.page, { mode: "XYZ", args: [h.x, h.y, null] });
  if (token !== findToken || S.hits[S.hitIndex] !== h) return;
  const position = `${S.hitIndex + 1}/${S.hits.length}`;
  $("#find-count").textContent = S.hits.length >= FIND_LIMIT
    ? `${position} 处匹配（已达上限）` : `${position} 处匹配`;
  renderMarks();
}
async function nextHit(dir) {
  if (S.hits.length) await jumpToHit(S.hitIndex + dir);
  else if (!findController && $("#find-text").value.trim()) await searchText();
}
async function cacheDialog() {
  if (!window.desktop?.ocrJob) throw Error("任务缓存管理需要桌面运行包");
  const tasks = await window.desktop.ocrJob({ action: "history" });
  const bytes = tasks.reduce((n, t) => n + (t.bytes || 0), 0);
  modal(
    "OCR 任务记录与缓存",
    `<p class="callout">任务缓存合计 ${(bytes / 1048576).toFixed(1)} MB。当前任务受到保护；已应用结果和工作工程不依赖这里的任务缓存。</p><div class="preview-list">${tasks.map((t) => `<div class="preview-item"><span translate="no">${esc(t.name || t.id.slice(0, 12))} · ${t.completed} 页 · ${((t.bytes || 0) / 1048576).toFixed(1)} MB · ${new Date(t.created).toLocaleDateString()}</span><button data-cache-remove="${t.id}" ${t.active ? "disabled" : ""}>${t.active ? "当前任务" : "清理"}</button></div>`).join("") || "暂无任务缓存"}</div>`,
    [{ text: "关闭", run: closeModal }],
  );
  $("#modal-body").onclick = (e) => {
    const b = e.target.closest("[data-cache-remove]");
    if (b)
      guarded(async () => {
        b.disabled = true;
        try {
          await window.desktop.ocrJob({
            action: "remove",
            id: b.dataset.cacheRemove,
          });
          await cacheDialog();
        } catch (err) {
          b.disabled = false;
          throw err;
        }
      });
  };
  modalCleanup = () => {
    $("#modal-body").onclick = null;
  };
}
async function settingsDialog() {
  const ai = aiUI?.getSettings();
  const [diskBudget, software, updateInfo] = await Promise.all([
    window.desktop?.storageBudget?.(), window.desktop?.graphics?.(), window.desktop?.updateInfo?.(),
  ]);
  const network = updateInfo?.settings;
  let applying = false, committedSettings = false;
  let initialLangPref = "system";
  try { initialLangPref = localStorage.getItem("folio-language") || "system"; } catch {}
  modal(
    "偏好设置",
    `<div class="prefs"><nav class="prefs-nav" aria-label="偏好设置分类"><input type="search" id="prefs-search" class="prefs-search" placeholder="搜索设置…" aria-label="搜索偏好设置" autocomplete="off"><button type="button" data-pref-nav="general" aria-current="true">${icon("settings")}<span>通用</span></button><button type="button" data-pref-nav="reading" aria-current="false">${icon("book")}<span>阅读与滚动</span></button><button type="button" data-pref-nav="bookmarks" aria-current="false">${icon("bookmark")}<span>书签</span></button><button type="button" data-pref-nav="saving" aria-current="false">${icon("save")}<span>保存与文件</span></button><button type="button" data-pref-nav="performance" aria-current="false">${icon("sliders")}<span>性能与缓存</span></button>${ai ? `<button type="button" data-pref-nav="ai" aria-current="false">${icon("spark")}<span>AI 文档辅助</span></button>` : ""}<button type="button" data-pref-nav="advanced" aria-current="false">${icon("globe")}<span>网络与快捷键</span></button></nav><div class="prefs-scroll"><section class="pref-section" data-pref-section="general"><h3>通用</h3><div class="pref-row"><div class="pref-label"><b>界面语言</b><small>实时预览，点击「应用设置」保存；取消将恢复原语言。</small></div><div class="pref-control">${languagePicker("settings-language")}</div></div><div class="pref-row"><div class="pref-label"><b>外观主题</b></div><div class="pref-control"><select id="set-theme"><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></div></div><div class="pref-row"><label class="pref-label" for="set-corner-radius"><b>界面圆角大小</b></label><div class="pref-control corner-control"><input id="set-corner-radius" type="range" min="0" max="16" step="1" value="${settings.cornerRadius}"><output for="set-corner-radius" id="corner-radius-value" translate="no">${settings.cornerRadius} px</output></div></div>${frameWeightControls()}${paletteControls()}<div class="pref-color-row"><div><b>文字选取颜色</b><small>划选 PDF 文字时的高亮色</small></div><div class="selection-presets">${["#5370f5","#0a84ff","#30b0a0","#34c759","#ffb020","#ff6b57","#bf5af2"].map(c=>`<button type="button" class="cp-swatch" data-sel="${c}" style="--c:${c}" aria-label="${c}"></button>`).join("")}<input id="set-selection-color" type="color" aria-label="自定义文字选取颜色" value="${settings.selectionColor}"></div></div><div class="pref-row"><div class="pref-label"><b>默认留白单位</b></div><div class="pref-control"><select id="set-whitespace-unit"><option value="mm">毫米 mm</option><option value="pt">点 pt</option></select></div></div></section><section class="pref-section" data-pref-section="reading"><h3>阅读与滚动</h3><label class="check"><input id="set-selection-border" type="checkbox" ${settings.selectionBorder?"checked":""}>显示文本选区边框</label><p class="hint">在选区底色外显示深色轮廓，不影响复制内容。</p><div class="pref-row"><div class="pref-label"><b>滚轮滚动量</b></div><div class="pref-control"><select id="set-wheel-preset"><option value="1">精细 · 1 行</option><option value="3">标准 · 3 行（推荐）</option><option value="6">快速 · 6 行</option><option value="custom">自定义</option></select></div></div><div class="pref-row"><div class="pref-label"><b>每次滚动行数</b></div><div class="pref-control"><input id="set-wheel-lines" type="number" min="1" max="30" value="${settings.wheelLines||3}"></div></div><div class="pref-row"><div class="pref-label"><b>渲染像素倍率上限</b></div><div class="pref-control"><select id="set-quality"><option value="1">1× · 节省内存</option><option value="2">2× · 推荐</option><option value="3">3× · 高清</option></select></div></div><label class="check"><input id="set-restore" type="checkbox" ${settings.restoreView?"checked":""} >记住每本文档的阅读位置、缩放和布局（关闭后尊重文档初始视图）</label></section><section class="pref-section" data-pref-section="bookmarks"><h3>书签</h3><div class="pref-row"><div class="pref-label"><b>书签侧栏宽度（px）</b></div><div class="pref-control"><input id="set-sidebar" type="number" min="220" max="520" value="${settings.sidebar}"></div></div><div class="pref-row"><div class="pref-label"><b>书签行高</b></div><div class="pref-control"><select id="set-row"><option value="28">紧凑 · 28 px</option><option value="34">标准 · 34 px</option><option value="40">宽松 · 40 px</option></select></div></div><label class="check"><input id="set-wrap" type="checkbox" ${settings.wrap?"checked":""} >长书签标题显示两行</label><label class="check"><input id="set-ignore-zoom" type="checkbox" ${settings.ignoreZoom?"checked":""} >忽略书签的缩放要求（不修改 PDF 目标）</label><label class="check"><input id="set-outline" type="checkbox" ${settings.showBookmarks?"checked":""} >保存后建议阅读器显示书签面板</label><label class="check"><input id="set-target-thumb" type="checkbox" ${settings.targetThumb!==false?"checked":""} >在属性栏显示跳转目标页缩略图（实时预览落点）</label><label class="check"><input id="set-target-marker" type="checkbox" ${settings.showTargetMarker!==false?"checked":""} >跳转后在页面上显示定位线</label><div class="pref-row"><div class="pref-label"><b>定位线颜色</b></div><div class="pref-control"><input id="set-target-color" type="color" value="${/^#[0-9a-f]{6}$/i.test(settings.targetMarkerColor||"")?settings.targetMarkerColor:"#db8c36"}"></div></div></section><section class="pref-section" data-pref-section="saving"><h3>保存与文件</h3><div class="pref-row"><div class="pref-label"><b>保存方式</b></div><div class="pref-control"><select id="set-save-mode"><option value="auto">快速增量保存</option><option value="compact">完整重写（兼容模式）</option></select></div></div><label class="check"><input id="set-protect" type="checkbox" ${settings.protect?"checked":""} >原文件保护：首次保存为副本，之后更新副本</label><label class="check"><input id="set-summary" type="checkbox" ${settings.saveSummary?"checked":""} >保存前显示修改摘要</label></section><section class="pref-section" data-pref-section="performance"><h3>性能与缓存</h3><div class="pref-row"><div class="pref-label"><b>磁盘缓存上限（MB，默认2048）</b></div><div class="pref-control"><input id="set-disk-budget" type="number" min="64" max="262144" value="${diskBudget?.limitMB||2048}"></div></div><div class="pref-row"><div class="pref-label"><b>撤销步数上限</b></div><div class="pref-control"><input id="set-undo" type="number" min="5" max="100" value="${settings.undo}"></div></div><label class="check"><input id="set-gpu" type="checkbox" ${software?"checked":""} ${window.desktop?.graphics ? "" : "disabled"}>显卡兼容：关闭硬件加速（重新启动后生效）</label><button id="ocr-cache-open">OCR 任务记录与缓存…</button><p class="hint">撤销快照受 32 MB 预算限制；画布按可见范围加载，高清画布与分块按约 128 MB 预算回收，当前可见区域优先，缩放期间保留已完成画面。恢复快照在编辑停止 0.7 秒后保存在本机。缓存超限按最近使用时间轮替；大文件处理中临时扩容，当前文档、原子保存及未保存草稿受保护。</p></section>${ai ? `<section class="pref-section" data-pref-section="ai"><h3>AI 文档辅助</h3><div class="pref-block"><p class="hint">API、服务商和模型在 Chatbox 原生设置中配置；以下选项管理 Folio 文档操作。</p><div class="form-grid"><label>操作审批<select id="set-ai-approval"><option value="manual">手动审批</option><option value="auto">自动审批</option></select></label><label>Chatbox 显示方式<select id="set-ai-display"><option value="sidebar">侧栏</option><option value="window">独立窗口</option></select></label><label>OCR 低置信度复核阈值（%）<input id="set-ai-threshold" type="number" min="0" max="100" step="1" value="${ai.threshold}"></label></div><p class="hint">优先本地 Paddle；低于阈值的结果可按需交给所选模型复核。默认 95%。自动审批仅在本次会话生效，启用需二次确认，顶部 AI 按钮将显示醒目标识。</p></div></section>` : ""}<section class="pref-section" data-pref-section="advanced"><h3>网络与快捷键</h3><div class="pref-row"><div class="pref-label"><b>HTTP 代理（更新共用）</b></div><div class="pref-control"><input id="set-http-proxy" placeholder="留空使用系统代理"></div></div><button data-action="shortcuts">自定义快捷键…</button></section></div></div>`,
    [
      { text: "取消", run: closeModal },
      {
        text: "应用设置",
        primary: true,
        run: async () => {
          if (applying) return;
          // Validate the whole draft before any preference or native setting is written.
          const invalid = [...$$(".prefs input[type=number]")].find(input => !input.checkValidity());
          if (invalid) {
            invalid.scrollIntoView({ block: "center", behavior: "instant" });
            invalid.reportValidity();
            return;
          }
          const sidebar = Number($("#set-sidebar").value),
            undo = Number($("#set-undo").value);
          if (sidebar < 220 || sidebar > 520 || undo < 5 || undo > 100)
            throw Error("设置数值超出范围");
          if (ai && !aiUI.applySettings({ threshold: Number($("#set-ai-threshold").value), auto: $("#set-ai-approval").value === "auto", display: $("#set-ai-display").value })) return;
          applying = true;
          const applyButton = $("#modal-footer .primary");
          const controls = [...prefsDialog.querySelectorAll("button,input,select,textarea")].map(control => [control, control.disabled]);
          for (const [control] of controls) control.disabled = true;
          prefsDialog.setAttribute("aria-busy", "true");
          applyButton.setAttribute("aria-busy", "true");
          $("#modal-error").hidden = true;
          try {
          const budget=Number($("#set-disk-budget").value);
          if(window.desktop?.storageBudget && budget !== diskBudget?.limitMB) await window.desktop.storageBudget(budget);
          localStorage.setItem("folio-storage-budget-mb",String(budget));
          if (window.desktop?.graphics && $("#set-gpu").checked !== !!software)
            await window.desktop.graphics($("#set-gpu").checked);
          if (network && $("#set-http-proxy").value !== (network.proxy || ""))
            await window.desktop.updateConfigure({
              ...network,
              proxy: $("#set-http-proxy").value,
            });
          const redraw = sidebar !== settings.sidebar || Number($("#set-quality").value) !== settings.quality;
          const rebuildTree = redraw || Number($("#set-row").value) !== settings.row || $("#set-wrap").checked !== settings.wrap;
          const refreshProperties = $("#set-target-thumb").checked !== settings.targetThumb;
          const refreshMarker = $("#set-target-marker").checked !== (settings.showTargetMarker !== false) || $("#set-target-color").value !== settings.targetMarkerColor;
          Object.assign(settings, {
            whitespaceUnit: $("#set-whitespace-unit").value,
            editFramePixels: Number($('input[name="editFramePixels"]:checked').value),
            saveSummary: $("#set-summary").checked,selectionBorder:$("#set-selection-border").checked,showTargetMarker:$("#set-target-marker").checked,targetMarkerColor:$("#set-target-color").value,selectionColor:$("#set-selection-color").value,targetThumb:$("#set-target-thumb").checked,saveMode:$("#set-save-mode").value,
            protect: $("#set-protect").checked,
            restoreView: $("#set-restore").checked,
            ignoreZoom: $("#set-ignore-zoom").checked,
            wrap: $("#set-wrap").checked,
            cornerRadius: $("#set-corner-radius").valueAsNumber,
            theme: $("#set-theme").value,wheelLines:Math.max(1,Math.min(30,Number($("#set-wheel-lines").value)||3)),
            palette: $('input[name="palette"]:checked').value,
            customAccent: $("#custom-accent").value,
            sidebar,
            row: Number($("#set-row").value),
            quality: Number($("#set-quality").value),
            undo,
            showBookmarks: $("#set-outline").checked,
          });
          committedSettings = true;
          applySettings(redraw, rebuildTree);
          if (refreshProperties) fillProperties();
          if (refreshMarker) showTargetMarker();
          closeModal();
          } finally {
            applying = false;
            for (const [control, disabled] of controls) control.disabled = disabled;
            prefsDialog.removeAttribute("aria-busy");
            applyButton.removeAttribute("aria-busy");
          }
        },
      },
    ],
  );
  const prefsDialog = $("#modal");
  prefsDialog.classList.add("prefs-dialog");
  const blockApplyingCancel = event => {
    if (!applying) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  prefsDialog.addEventListener("cancel", blockApplyingCancel, true);
  for (const input of $$(".prefs input[type=number]")) input.required = true;
  for (const row of $$(".prefs .pref-row")) {
    const control = row.querySelector("input,select"), title = row.querySelector(".pref-label");
    if (!control?.id || !title) continue;
    const label = document.createElement("label");
    label.className = "pref-label";
    label.htmlFor = control.id;
    label.append(...title.childNodes);
    title.replaceWith(label);
  }
  // Sanitization intentionally removes inline SVG. Add trusted icons afterward.
  const prefsPane = $(".prefs-scroll"), prefsNav = [...$$("[data-pref-nav]")];
  const sections = [...$$("[data-pref-section]")];
  const prefIcons = { general: "settings", reading: "book", bookmarks: "bookmark", saving: "save", performance: "sliders", ai: "spark", advanced: "globe" };
  for (const button of prefsNav) {
    if (!button.querySelector("svg")) button.insertAdjacentHTML("afterbegin", icon(prefIcons[button.dataset.prefNav]));
  }
  const noSettings = document.createElement("p");
  noSettings.className = "pref-empty";
  noSettings.setAttribute("role", "status");
  noSettings.textContent = "找不到相关设置";
  noSettings.hidden = true;
  prefsPane.append(noSettings);
  const mark = (id) => prefsNav.forEach((b) => b.setAttribute("aria-current", String(b.dataset.prefNav === id)));
  let spyFrame = 0, jumping = false, jumpTimer = 0;
  const spy = () => {
    spyFrame = 0;
    if (jumping) return;
    const top = prefsPane.getBoundingClientRect().top + 24;
    const visible = sections.filter(s => !s.hidden);
    let current = visible[0];
    if (!current) return;
    for (const s of visible) if (s.getBoundingClientRect().top <= top) current = s;
    if (prefsPane.scrollTop + prefsPane.clientHeight >= prefsPane.scrollHeight - 2) current = visible.at(-1);
    mark(current.dataset.prefSection);
  };
  prefsPane.addEventListener("scroll", () => { spyFrame ||= requestAnimationFrame(spy); }, { passive: true });
  $(".prefs-nav").onclick = (e) => {
    const b = e.target.closest("[data-pref-nav]");
    if (!b) return;
    const target = sections.find((s) => s.dataset.prefSection === b.dataset.prefNav);
    mark(b.dataset.prefNav);
    jumping = true;
    prefsPane.scrollTo({ top: target.offsetTop - prefsPane.offsetTop - 4, behavior: "instant" });
    clearTimeout(jumpTimer);
    jumpTimer = setTimeout(() => { jumping = false; }, 500);
  };
  if (ai) {
    $("#set-ai-approval").value = ai.auto ? "auto" : "manual";
    $("#set-ai-display").value = ai.display;
  }
  $("#set-http-proxy").value = network?.proxy || "";
  $("#ocr-cache-open").onclick = () => guarded(cacheDialog);
  $("#set-whitespace-unit").value = preferredUnit();
  const palette = Object.hasOwn(palettes, settings.palette) ? settings.palette : "custom";
  $('input[name="palette"][value="'+palette+'"]').checked = true;
  $("#custom-accent").value = settings.customAccent;
  $("#set-theme").value = settings.theme;$("#set-save-mode").value=settings.saveMode||"auto";
  $('input[name="editFramePixels"][value="'+settings.editFramePixels+'"]').checked = true;
  const radiusInput = $("#set-corner-radius");
  radiusInput.oninput = () => {
    $("#corner-radius-value").value = radiusInput.value + " px";
    document.documentElement.style.setProperty("--corner-radius", radiusInput.value + "px");
  };
  const preview = () => applyAppearance({...settings, cornerRadius:radiusInput.valueAsNumber, theme:$("#set-theme").value,
    editFramePixels:Number($('input[name="editFramePixels"]:checked').value),
    palette:$('input[name="palette"]:checked').value, customAccent:$("#custom-accent").value});
  const selInput=$("#set-selection-color"),livesel=()=>document.documentElement.style.setProperty("--text-selection",selInput.value);
  selInput.oninput=livesel;
  $("#set-selection-border").onchange=e=>document.documentElement.dataset.selectionBorder=String(e.target.checked);
  $(".pref-color-row").onclick=e=>{const b=e.target.closest("[data-sel]");if(b){selInput.value=b.dataset.sel;livesel();}};
  $("#custom-accent").oninput = () => { $('input[value="custom"][name="palette"]').checked = true; preview(); };
  $(".palette-options").onchange = preview;
  $(".frame-weights").onchange = preview;
  $("#set-theme").onchange = preview;
  $("#set-wheel-preset").value=[1,3,6].includes(settings.wheelLines||3)?String(settings.wheelLines||3):"custom";
  $("#set-wheel-preset").onchange=e=>{if(e.target.value!=="custom")$("#set-wheel-lines").value=e.target.value;};
  $("#set-wheel-lines").oninput=()=>$("#set-wheel-preset").value="custom";
  $("#prefs-search").oninput = (e) => {
    const terms = e.target.value.trim().toLowerCase().split(/\s+/);
    for (const section of sections) {
      const label = section.querySelector("h3")?.textContent || "";
      let matches = 0;
      for (const row of section.children) {
        if (row.tagName === "H3") continue;
        const text = (label + " " + row.textContent).toLowerCase();
        row.hidden = !terms.every(term => text.includes(term));
        if (!row.hidden) matches++;
      }
      section.hidden = !matches;
    }
    const first = sections.find(section => !section.hidden);
    noSettings.hidden = !!first;
    prefsPane.scrollTop = 0;
    mark(first?.dataset.prefSection);
    for (const b of prefsNav) {
      const target = sections.find((s) => s.dataset.prefSection === b.dataset.prefNav);
      b.hidden = !!target?.hidden;
    }
  };
  modalCleanup = () => {cancelAnimationFrame(spyFrame);clearTimeout(jumpTimer);prefsDialog.removeEventListener("cancel",blockApplyingCancel,true);prefsDialog.classList.remove("prefs-dialog");if(!committedSettings){setLanguage(initialLangPref);}applyAppearance(settings);document.documentElement.style.setProperty("--text-selection",settings.selectionColor);document.documentElement.dataset.selectionBorder=String(settings.selectionBorder);};
  $("#set-row").value = settings.row;
  $("#set-quality").value = settings.quality;
}
function helpDialog() {
  modal(
    document.title,
    `<p>面向 Windows 11 x64 的离线书签工作台。建议先用副本验证实际工作文档。</p><h3>快捷操作</h3><p>Ctrl+O 打开 · Ctrl+S 保存 · Ctrl+Shift+S 另存 · Ctrl+B 书签面板 · Ctrl+Shift+B 新建<br>Ctrl+Z 撤销 · Ctrl+Y 重做 · Ctrl+F 搜索正文 · Ctrl+滚轮缩放 · Alt+左右返回视图<br>Ctrl / Shift 多选 · Delete 删除 · F2 改名<br>书签树中 Ctrl+A 全选 · Alt+左右箭头 升降级 · Tab 移动焦点<br>拖动行：上部插在前面，中部成为子项，下部插在后面；左侧退级区域移至根层。悬停展开，Esc 取消</p><h3>精确目标</h3><p>PDF 坐标以 pt 为单位，使用原生页面坐标系。XYZ = [左, 顶, 缩放]；留空为 null。FitR = [左, 底, 右, 顶]。XYZ 的 zoom=0 由阅读器解释为保持缩放。原始动作默认保持；使用「整理 → 原始本地目标 → 可编辑目标」后可统一偏移。</p><h3>当前边界</h3><p>已实现书签、批注、旋转、页面提取与追加、文档属性编辑。已加入文字/路径对象编辑、离线 OCR、段落流式编辑和同页分栏续排；工作工程可续编。加密文件可通过更多工具导出无密码副本后编辑。尚未实现跨页文章重排、公式结构编辑、表单编辑、安全涂黑、数字签名，以及 PDF-XChange 专有书签导入导出。不是 PDF-XChange 全功能替代品。</p><h3>技术与许可</h3><p>Electron 44.11.3 · PDF.js 5.6.205（Apache-2.0）· pdf-lib 1.17.1（MIT）。源码及依赖许可随包附带。图像调整离线运行；更新访问 GitHub，AI 按需通过 Chatbox 联系所选模型。</p>`,
    [
      {
        text: "检查更新",
        run: () =>
          updateDialog({
            modal,
            closeModal,
            setCleanup: (fn) => (modalCleanup = fn),
          }),
      },
      { text: "开始使用", primary: true, run: closeModal },
    ],
  );
}
let recoveryPending = new Map(),
  recoveryTimer,
  viewTimer,
  recoveryReady = false,
  recoveryChain = Promise.resolve(),
  clipboardNodes = null,
  clipboardCut = null;
function scheduleRecovery(immediate = false) {
  if (!recoveryReady) return;
  clearTimeout(recoveryTimer);
  recoveryTimer = setTimeout(
    () => {
      const value =
        S.dirty || S.flowDraftDirty
          ? {
              sessionId: S.sessionId,
              name: S.name,
              bytes: S.bytes,
              state: {
                ...clone({ ...snapshot(), ocr: [], nativeEdits: [] }),
                ocr: S.ocr,
                nativeEdits: immutableEdits(S.nativeEdits),
              },
              baseline: S.baseline,
              view: surface.capture(),
              flowDraft: S.flowEdit?.draft?.() || null,
              savedAt: Date.now(),
            }
          : null;
      recoveryPending.set(S.sessionId, value);
      recoveryChain = recoveryChain
        .then(async () => {
          for (const [id, latest] of recoveryPending) {
            recoveryPending.delete(id);
            await recoveryStore(latest, id);
          }
        })
        .catch((e) => toast("恢复快照未写入：" + e.message));
    },
    immediate ? 0 : 700,
  );
}
function saveView() {
  if (S.pdf && S.fingerprint && settings.restoreView) {
    const v = surface.capture();
    if (v)
      localStorage.setItem("folio-view-" + S.fingerprint, JSON.stringify(v));
  }
}
function syncLayout() {
  if ($("#layout")) $("#layout").value = surface.layout;
  $("#cover").checked = surface.cover;
  $("#gaps").checked = surface.gaps;
}
const surface = new PageSurface(
  pdfjs,
  $("#canvas-host"),
  S,
  settings,
  (entry) => {
    // A page can finish painting while the next label is being typed.
    // Replacing a partially entered destination also cancels its change event.
    const pageNumber = $("#page-number");
    if (document.activeElement !== pageNumber || !pageNumber.dataset.editing)
      pageNumber.value = S.page;
    const logical = S.labels?.[S.page - 1] || "";
    const pageLabel = $("#current-page-label");
    pageLabel.textContent = pageLabel.title = logical === String(S.page) ? "" : logical;
    pageLabel.hidden = !pageLabel.textContent;
    $("#page-label").textContent =
      `第 ${S.page} 页${S.labels?.[S.page - 1] ? " · 页标签 " + S.labels[S.page - 1] : ""} · ${Math.round(entry.page.view[2] - entry.page.view[0])} × ${Math.round(entry.page.view[3] - entry.page.view[1])} pt`;
    $("#render-info").textContent = `${Math.round(S.scale * 100)}%`;
    markReadingPage();
    workspace.syncPage();
    $("#performance").textContent = "本地处理";
    $("#performance").title =
      `诊断：画布 ${(surface.canvasBytes() / 1048576).toFixed(1)} MB · ${surface.entries.size} 页缓存`;
    syncZoom();
    syncLayout();
    renderMarks();
    showTargetMarker();
    nativeUI?.overlay();
    S.imageEdit?.overlay();
    S.objectSelection?.overlay();
    thumbnailSidebar?.syncActivePage(S.page);
    clearTimeout(viewTimer);
    viewTimer = setTimeout(saveView, 350);
  },
  error,
);
surface.onScroll = () => markReadingPage();
installReadingLinks(surface,{read:page=>rpc("pageLinks",{page,includeWeb:!!window.desktop?.followWeb}),
  navigate:target=>guarded(()=>jump({target}))});
function showTargetMarker() {
  const m = surface.marker,
    e = surface.entries.get(S.page);
  if (!e) return;
  e.shell.querySelector(".target-marker")?.remove();
  if (settings.showTargetMarker===false || !m || m.page !== S.page || !selectedNode()) return;
  if (m.native) m.point = e.viewport.convertToViewportPoint(...m.native);
  const line = document.createElement("div");
  line.className = "target-marker";
  const color=/^#[0-9a-f]{6}$/i.test(settings.targetMarkerColor||"")?settings.targetMarkerColor:"#db8c36";line.style.borderColor=color;line.style.color=color;
  line.style.top = m.point[1] + "px";
  line.title = "跳转目标 · 拖动微调所选书签";
  line.textContent = "目标";
  e.shell.append(line);
  line.onpointerdown = (ev) => {
    const n = selectedNode();
    if (!n || n.target.page !== S.page) return;
    ev.preventDefault();
    ev.stopPropagation();
    line.setPointerCapture(ev.pointerId);
  };
  line.onpointermove = (ev) => {
    if (!line.hasPointerCapture(ev.pointerId)) return;
    line.style.top =
      Math.max(
        0,
        Math.min(
          e.viewport.height,
          ev.clientY - e.shell.getBoundingClientRect().top,
        ),
      ) + "px";
  };
  line.onpointerup = (ev) => {
    if (!line.hasPointerCapture(ev.pointerId)) return;
    line.releasePointerCapture(ev.pointerId);
    const n = selectedNode();
    if (!n) return;
    const y = parseFloat(line.style.top),
      point = e.viewport.convertToPdfPoint(m.point[0], y),
      out = clone(S.nodes),
      edited = out.find((x) => x.id === n.id);
    edited.target = {
      kind: "dest",
      page: S.page,
      mode: "XYZ",
      args: [point[0], point[1], null],
    };
    guarded(() => commit(out));
    surface.marker.point = [m.point[0], y];
    surface.marker.native = point;
    toast("目标已微调，可撤销");
  };
}
function createBookmark(where = "after", selection = null, preset = null) {
  if (!S.pdf) return;
  const ref = selectedNode(),
    n = makeNode(selection?.text || "新书签", selection?.page || S.page),
    point = selection?.point || visiblePdfPoint();
  const prefs=preset&&preset.zoom!=="default"?{...settings,bookmarkZoom:preset.zoom}:settings;
  defaultBookmark(n,prefs,point,selection?.scale??S.scale);
  if(preset)formatPreset(n,preset);
  const out = insertGenerated(S.nodes, [n], where, ref?.id);
  S.selected = new Set([n.id]);
  if (ref) S.collapsed.delete(ref.id);
  commit(out);
  reveal(n.id);
  if(!preset)renameInline();
}
function renameInline() {
  const n = selectedNode();
  if (!n) return;
  reveal(n.id);
  const row = $('.tree-row[data-id="' + n.id + '"]');
  if (!row) return;
  const title = row.querySelector(".title"),
    input = document.createElement("input");
  input.className = "inline-name";
  input.value = n.title;
  title.replaceChildren(input);
  rowCache.delete(n.id); // this row no longer matches its cached markup
  row.draggable = false;
  input.focus();
  input.select();
  let done = false;
  const finish = (apply) => {
    if (done) return;
    done = true;
    input.remove();
    if (apply && input.value !== n.title)
      guarded(() => {
        const out = clone(S.nodes);
        out.find((x) => x.id === n.id).title = input.value;
        commit(out);
      });
    else renderTree();
    $("#tree").focus({ preventScroll: true });
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    }
    if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    }
  };
  input.onblur = () => finish(true);
}
function removeSpecial(mode) {
  const selected = new Set(S.selected),
    all = descendants(S.nodes, selected),
    removed =
      mode === "children"
        ? new Set([...all].filter((id) => !selected.has(id)))
        : selected,
    out = [];
  for (const original of S.nodes) {
    if (removed.has(original.id)) continue;
    const n = clone(original);
    while (removed.has(n.parent)) n.parent = S.index.get(n.parent).parent;
    out.push(n);
  }
  commit(out);
}
function copyTree(cut = false) {
  if (!S.selected.size) return;
  const ids = descendants(S.nodes, S.selected);
  clipboardNodes = clone(S.nodes.filter((n) => ids.has(n.id)));
  clipboardCut = cut ? new Set(S.selected) : null;
  toast(`${cut ? "剪切" : "复制"} ${clipboardNodes.length} 个书签`);
}
function pasteTree(where = "child") {
  if (!clipboardNodes?.length) return;
  const ref = selectedNode();
  if (clipboardCut) {
    const ids = new Set(clipboardCut);
    if ([...ids].some((id) => !S.index.has(id)))
      throw Error("剪切的书签已被删除，请撤销删除或重新复制");
    commit(
      move(S.nodes, ids, ref?.id || null, where === "child" ? "inside" : where),
    );
    S.selected = ids;
    clipboardCut = null;
    if (ref) S.collapsed.delete(ref.id);
    rebuild();
    reveal([...ids][0]);
    return;
  }
  const map = new Map(clipboardNodes.map((n) => [n.id, uid()])),
    chunk = clone(clipboardNodes);
  for (const n of chunk) {
    n.id = map.get(n.id);
    n.parent = map.get(n.parent) || null;
  }
  const nodes = insertGenerated(S.nodes, chunk, where, ref?.id);
  S.selected = new Set(chunk.filter((n) => !n.parent).map((n) => n.id));
  if (ref) S.collapsed.delete(ref.id);
  commit(nodes);
  reveal([...S.selected][0]);
}
function expandSubtree(open) {
  for (const id of descendants(S.nodes, S.selected))
    open ? S.collapsed.delete(id) : S.collapsed.add(id);
  rebuild();
}
function pageSnapshot(composed = null) {
  return {...snapshot(),pageRevision:{
    bytes:S.bytes,composed,view:capturePageView(S,surface),
  }};
}
async function applyBookmarkOrder(nodes,pages,remove=false) {
  if(S.busy)throw Error("正在处理文档，请稍候");
  await S.flowEdit?.flush();
  await S.imageEdit?.flush();
  validate(nodes,S.info.pageCount);
  const positions=pagePositions(pages,remove?S.info.pageCount:pages.length);
  const token=documentSession.capture();
  setBusy(true,remove?"正在移除页面与书签…":"正在按书签调整页序…");
  try {
    const input=await buildExportSnapshot(S,settings,documentSession);
    const before=pageSnapshot(input.contentBytes);
    const view=capturePageView(S,surface,nodes,pages);
    // Keep overlays live. Including them in this intermediate PDF as well
    // would duplicate annotations on the next save.
    const source=await rpc("save",{...input,nodes,annotations:[],rotations:{}});
    let result;
    try {
      result=await nativeRequest({command:"document-utilities",action:"bookmark-tools",
        options:{operation:remove?"subset":"reorder",order:pages},applyOrder:true,bytes:source});
    } finally { await releaseSource(source); }
    documentSession.assert(token);
    if(!result?.bytes?.length)throw Error("当前范围没有可写入的结果");
    const remap=items=>items.filter(a=>positions[a.page]).map(a=>({...a,page:positions[a.page]}));
    const overlays={
      annotations:remap(S.annotations),structures:remap(S.structures||[]),
      rotation:Object.fromEntries(Object.entries(S.rotation).filter(([p])=>positions[p]).map(([p,r])=>[positions[p],r])),
    };
    const opened=await loadPDF(result.bytes,S.name,S.handle,null,null,undefined,
      {view,before,expected:nodes,positions,overlays,signed:result.signed});
    if(!opened)throw Error("文档已变化，本次结果未应用");
    toast(result.signed?"已调整页序。检测到签名，副本需重新签署。":remove?"已移除页面与书签，可撤销":"已调整页序，可撤销");
    return true;
  } finally { setBusy(false); }
}
async function moveBookmarks(ids,targetId,where) {
  if(S.busy)return;
  await S.flowEdit?.flush();
  await S.imageEdit?.flush();
  const next=move(S.nodes,ids,targetId,where);
  if(next.every((n,i)=>n.id===S.nodes[i].id&&n.parent===S.nodes[i].parent))return;
  const sync=settings.bookmarkMovePages && window.desktop?.native;
  const plan=sync && draggedSections(S.nodes,ids,targetId,where,S.info.pageCount);
  if(plan?.moved)return applyBookmarkOrder(next,plan.pages);
  if(targetId&&where==="inside")S.collapsed.delete(targetId);
  commit(next);
  toast(sync&&!plan?"已移动书签。章节范围不明确，页序未变。":"书签已移动，可撤销");
}
function moveSibling(dir) {
  const n = selectedNode();
  if (!n) return;
  const siblings = S.children.get(n.parent),
    i = siblings.findIndex((x) => x.id === n.id),
    target = siblings[i + dir];
  if (target)
    return moveBookmarks(S.selected, target.id, dir < 0 ? "before" : "after");
}
function treeNavigate(e) {
  const n = selectedNode();
  if (["Enter", " "].includes(e.key)) {
    if (n) guarded(() => jump(n));
    return;
  }
  if (e.key === "ArrowRight") {
    if (!n) return;
    if (S.collapsed.has(n.id)) {
      S.collapsed.delete(n.id);
      rebuild();
    } else {
      const child = S.children.get(n.id)?.[0];
      if (child) selectNode(child.id);
    }
    return;
  }
  if (e.key === "ArrowLeft") {
    if (!n) return;
    if (S.children.has(n.id) && !S.collapsed.has(n.id)) {
      S.collapsed.add(n.id);
      rebuild();
    } else if (n.parent) selectNode(n.parent);
    return;
  }
  const i = visiblePositions.get(n?.id) ?? -1,
    next =
      S.visible[
        Math.max(
          0,
          Math.min(S.visible.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)),
        )
      ];
  if (next) {
    selectNode(next.id, e);
    const at=visiblePositions.get(next.id),layout=updateTreeLayout(),height=layout.height(at),pos=layout.top(at),
      tree = $("#tree");
    if (pos < tree.scrollTop) tree.scrollTop = pos;
    else if (pos + height > tree.scrollTop + tree.clientHeight)
      tree.scrollTop = pos + height - tree.clientHeight;
  }
}
// Accepts (event, items) or (x, y, items); the latter is used by the thumbnail sidebar.
function contextMenu(a, b, c) {
  const point = typeof a === "number" ? { clientX: a, clientY: b, preventDefault() {} } : a;
  return showContextMenu(point, typeof a === "number" ? c : b, { guard: guarded });
}
function setCurrentTarget(selection = null) {
  const n = selectedNode();
  if (!n) return;
  const out = clone(S.nodes),
    point = selection?.point || visiblePdfPoint();
  out.find((v) => v.id === n.id).target = {
    kind: "dest",
    page: selection?.page || S.page,
    mode: "XYZ",
    args: [...point, selection ? null : S.scale],
  };
  commit(out);
  toast("已设置跳转目标");
}
function gotoDialog() {
  modal(
    "转到页面",
    `<label>物理页码或页标签<input id="goto-value" value="${S.page}"></label><p class="hint">输入页码或页标签。跳转到纯数字标签时，前面加 =</p>`,
    [
      {
        text: "转到",
        primary: true,
        run: () => {
          const v = $("#goto-value").value.trim();
          const p = resolvePageInput(v, S.labels);
          if (p < 1 || p > S.info.pageCount) throw Error("页码 / 标签不存在");
          closeModal();
          return goPage(p);
        },
      },
    ],
  );
  $("#goto-value").select();
  $("#goto-value").onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") $("#modal-footer button").click();
  };
}
function panelMode(side) {
  if (side === "right" && document.body.classList.contains("ai-sidebar-open")) {
    window.desktop.aiOpen();
    settings.rightMode = "full";
    applyPanelLayout();
    return;
  }
  const key = side === "left" ? "leftMode" : "rightMode";
  settings[key] =
    settings[key] === "full"
      ? "narrow"
      : settings[key] === "narrow"
        ? "hidden"
        : "full";
  applyPanelLayout();
}
async function fullscreen() {
  if (window.desktop) S.fullscreen = await window.desktop.fullscreen();
  else if (document.fullscreenElement) {
    await document.exitFullscreen();
    S.fullscreen = false;
  } else {
    await document.documentElement.requestFullscreen();
    S.fullscreen = true;
  }
}
async function thumbnailDialog() {
  modal(
    "选择页面",
    `<label>页面范围<input id="thumb-range" value="${S.page}"></label><p class="hint">选好页面后可直接识别或生成书签；双击导航请使用「转到首个所选页」。</p>`,
    [
      { text: "关闭", run: closeModal },
      {
        text: "转到首个所选页",
        run: () => {
          const pages = pageRange($("#thumb-range").value, S.info.pageCount);
          if (!pages.length) return;
          closeModal();
          return goPage(pages[0]);
        },
      },
      {
        text: "OCR 所选页",
        run: async () => {
          const range = $("#thumb-range").value;
          pageRange(range, S.info.pageCount);
          S.selectedPages = new Set(pageRange(range, S.info.pageCount));
          closeModal();
          await nativeUI.ocrDialog();
          $("#ocr-range").value = range;
          $("#ocr-range").dispatchEvent(new Event("input", { bubbles: true }));
        },
      },
      {
        text: "生成书签",
        primary: true,
        run: () => {
          const range = $("#thumb-range").value;
          pageRange(range, S.info.pageCount);
          S.selectedPages = new Set(pageRange(range, S.info.pageCount));
          closeModal();
          multiGenerateDialog();
          $("#multi-range").value = range;
          $("#multi-range").dispatchEvent(
            new Event("input", { bubbles: true }),
          );
        },
      },
    ],
  );
  modalCleanup = installPagePicker($("#thumb-range"), { S, surface });
  $("#modal .range-visual").open = true;
}
// One-click starting points for the most common heading numbering styles.
const PATTERN_CHIPS = [
  ["第 N 章", "^第[一二三四五六七八九十百零〇0-9]+章.*"], ["第 N 节", "^第[一二三四五六七八九十百零〇0-9]+节.*"],
  ["一、二、", "^[一二三四五六七八九十]+、.*"], ["（一）", "^[（(][一二三四五六七八九十]+[）)].*"],
  ["1.1 编号", "^\\d+(\\.\\d+)+\\s+.+"], ["1. 数字", "^\\d+[.、]\\s*.+"],
  ["Chapter N", "^(Chapter|CHAPTER)\\s+\\d+.*"], ["附录", "^附录.*"],
];
const EN_HEADING_PATTERNS = [
  ["Chapter", "^(?:Chapter|CHAPTER|chapter)\\s+(?:[0-9]+|[IVXLCDM]+)\\b.*"],
  ["Section", "^(?:Section|SECTION)\\s+\\d+.*"], ["Part", "^(?:Part|PART)\\s+\\S+.*"],
  ["1.1", "^\\d+(?:\\.\\d+)+\\s+.+"], ["1.", "^\\d+[.)]\\s*.+"], ["(a)", "^\\([A-Za-z]\\)\\s*.+"],
  ["Appendix", "^(?:Appendix|APPENDIX)\\b.*"],
];
let pickedHeadingRevision=0;
async function generateFromSelection(selection) {
  if(!selection?.text?.trim()||!S.pdf)throw Error("请先选中页面文字");
  const id=++pickedHeadingRevision,{page,point,text}=selection;
  const bytes=S.bytes,pdf=S.pdf,rotation=surface.rotation(page);
  const current=()=>id===pickedHeadingRevision && S.bytes===bytes && pdf===S.pdf &&
    !$("#modal").open && rotation===surface.rotation(page);
  const [result,p]=await Promise.all([
    nativeRequest({command:"heading-styles",bytes,pages:[page]}),
    pdf.getPage(page),
  ]);
  if(!current())return;
  const runs=result.pages?.[page];
  if(!Array.isArray(runs))throw Error("无法读取标题样式");
  const lines=await extractLines(pdf,page,rotation,{styledRuns:runs,source:"pdf"});
  if(!current())return;
  const view=p.getViewport({scale:1,rotation});
  const seed=headingFromSelection(lines,text,view.convertToViewportPoint(...point));
  if(!seed)throw Error("未能定位文字样式，请选择同一行内的标题文字");
  multiGenerateDialog({headingSample:seed,styledPage:result});
}

function multiGenerateDialog(options) {
  const seed=options?.headingSample;
  const english = getLanguage() === "en";
  const chips = english ? EN_HEADING_PATTERNS : PATTERN_CHIPS;
  const draftKey = "folio-rule-draft-" + (S.fingerprint || S.name);
  let storedDraft = null;
  try {
    storedDraft = JSON.parse(localStorage.getItem(draftKey) || "null");
  } catch {}
  const ruleHistory = [],
    ruleFuture = [];
  let restoringDraft = true,
    generatedScope = null,
    unitControl = null;
  const sourceDocument = S.bytes;
  let rules = clone(defaultRules).map((r) => ({
      ...r,
      name: t(r.name),
      ...(english ? { pattern: "^(?:Chapter|CHAPTER|Part|PART)\\s+\\S+.*" } : {}),
      offset: fromPoints(r.offset, preferredUnit()),
    })),
    generated = null,
    result = null,
    cancelled = false,
    running = false,
    w = null,
    revision = 0,
    activeRule = 0,
    composingRule = false,
    pendingPreview = false,
    taskCancelled = false,
    cancelWorker = null;
  const presetList = () =>
    JSON.parse(localStorage.getItem("folio-rule-presets") || "{}");
  modal(
    "多级规则 · 自动生成书签",
    `<div class="generation-scope-bar rg-scope"><label class="page-range-label">扫描范围<input id="multi-range" value="${S.page}"></label><select id="multi-parity" hidden><option value="all">全部</option><option value="odd">奇数页</option><option value="even">偶数页</option></select></div>
<div class="rules-workspace">
<nav class="rules-nav" aria-label="书签层级">
<div class="rg-pane-head"><h3>层级</h3><button type="button" id="rule-add" title="在末尾添加下一层级"><i data-icon="plus"></i><span>添加层级</span></button></div>
<div id="rule-levels" class="rg-levels"></div>
<div class="rg-nav-foot"><button type="button" id="rule-undo" title="撤销规则列表修改" aria-label="撤销规则"><i data-icon="undo"></i></button><button type="button" id="rule-redo" title="重做规则列表修改" aria-label="重做规则"><i data-icon="redo"></i></button>
<details class="rg-menu"><summary>预设与导入</summary><div class="rg-menu-list"><button type="button" id="rule-default">载入通用层级示例</button><button type="button" id="rule-save">将当前规则存为预设</button><label>加载预设<select id="rule-presets"><option value="">选择预设…</option>${Object.keys(presetList()).map((n) => `<option translate="no">${esc(n)}</option>`).join("")}</select></label><hr><button type="button" id="rule-import">导入规则文件…</button><button type="button" id="rule-export">导出规则文件…</button><hr><button type="button" id="gen-other">按字号、目录或页间隔生成…</button></div></details></div>
</nav>
<section class="rules-editor" aria-label="层级规则">
<div id="rule-list"></div>
<details class="rules-settings"><summary>扫描与匹配设置</summary><div class="rg-settings">
<div class="form-grid"><label>文字来源<select id="multi-source"><option value="auto">自动（已校对 OCR 优先）</option><option value="pdf">PDF 文字层</option><option value="ocr">已应用的 OCR 结果</option></select></label><label>留白单位<select id="multi-unit"><option value="pt">pt</option><option value="mm">mm</option></select></label></div>
<div class="form-grid"><label>多条规则同时命中<select id="multi-conflict"><option value="first">采用排在前面的层级</option><option value="skip">跳过并列入诊断</option></select></label><label>找不到上一级<select id="multi-orphan"><option value="skip">跳过并列入诊断</option><option value="promote">提升到最近的有效层级</option></select></label></div>
<label class="check"><input id="multi-join" type="checkbox">合并相邻的跨行标题（最多 3 行）</label>
<label class="check"><input id="multi-consecutive" type="checkbox">跨页跳过连续重复的同级标题</label>
<label>排除的标题<textarea id="multi-omit" rows="2" placeholder="每行一个完整标题，忽略大小写和空白"></textarea></label>
<details class="generation-advanced"><summary>文字区域与分行</summary>
<div class="form-grid three"><label>排除页眉高度（pt）<input id="multi-header" type="number" min="0" value="0"></label><label>排除页脚高度（pt）<input id="multi-footer" type="number" min="0" value="0"></label><label>左边界（pt）<input id="multi-left" type="number" placeholder="不限"></label></div>
<div class="form-grid three"><label>右边界（pt）<input id="multi-right" type="number" placeholder="全宽"></label><label>大间隔阈值（字高倍数）<input id="multi-gap" type="number" min="0.5" max="20" step="0.5" value="2"></label><label class="check"><input id="multi-columns" type="checkbox">按阅读栏分开</label></div>
<div class="form-grid"><label>同行判断<select id="multi-line-mode"><option value="auto">自动 · 参考局部字高和行距</option><option value="strict">严格</option><option value="relaxed">宽松</option><option value="manual">手动容差</option></select></label><label>手动基线容差（字高倍数）<input id="multi-line-tolerance" type="number" min="0.05" max="1" step="0.05" value="0.4"></label></div>
</details>
<p class="hint">层级按列表顺序编号，停用的层级不参与生成。若范围从子级开始，请把父级所在页也纳入扫描。</p>
</div></details>
</section>
<section class="rules-results" aria-label="匹配预览">
<div class="rg-pane-head"><h3>预览</h3><div class="rg-segment" role="group" aria-label="预览范围"></div></div>
<div id="multi-summary" role="status">正在准备预览…</div>
<div id="multi-target-wrap" class="rg-target-wrap" hidden><div class="rg-target-head"><span id="multi-target-label"></span><button type="button" id="multi-target-close" aria-label="关闭落点预览"><i data-icon="close"></i></button></div><canvas id="multi-target-preview" hidden></canvas></div>
<div id="multi-results-nav" class="rg-results-nav" hidden><input id="multi-search-results" type="search" placeholder="筛选生成的标题…" aria-label="筛选生成的标题"><button type="button" id="multi-prev-results" aria-label="上一组">${icon("chevron-left")}</button><span id="multi-results-page"></span><button type="button" id="multi-next-results" aria-label="下一组">${icon("disclose")}</button></div>
<div id="multi-preview" class="preview-list" role="list"></div>
<details class="rg-diagnostics"><summary>未生成的行与原因 <span id="multi-diag-count" class="rg-diag-count"></span></summary><div id="multi-diagnostics" class="preview-list"></div></details>
</section>
</div>`,
    [
      { text: "关闭", run: closeModal },
      {
        text: "取消任务",
        id: "multi-cancel-task",
        run: () => {
          taskCancelled = true;
          revision++;
          generated = null;
          $("#multi-apply").disabled = true;
          cancelWorker?.();
          $("#multi-summary").textContent = "任务已取消，可继续修改规则";
        },
      },
      { text: "当前页", id: "multi-current", run: () => run(true) },
      { text: "所选范围", id: "multi-run", run: () => run(false) },
      {
        text: "应用书签",
        id: "multi-apply",
        primary: true,
        run: () => {
          const wanted = pageRange(
            $("#multi-range").value,
            S.info.pageCount,
            $("#multi-parity").value,
          ).join(",");
          if (sourceDocument !== S.bytes || generatedScope !== wanted)
            throw Error("请先预览当前所选范围");
          if (!generated?.length) throw Error("请生成有效预览");
          let merged = insertGenerated(
            S.nodes,
            generated,
            $("#multi-merge").value,
            selectedNode()?.id,
          );
          if ($("#multi-dedupe").checked)
            merged = duplicatePlan(merged, {
              mode: "page",
              scope: "siblings",
              protectedIds:
                $("#multi-merge").value === "replace"
                  ? null
                  : new Set(S.nodes.map((n) => n.id)),
            }).nodes;
          commit(merged);
          closeModal();
          toast(`已应用 ${generated.length} 个书签`);
        },
      },
    ],
  );
  const disposePicker = installPagePicker($("#multi-range"), { S, surface });
  $("#modal").classList.add("rules-workspace-dialog", "rules-v2");
  // Range presets stay visible; the end-page and visual range pickers fold away.
  const picker = $(".rg-scope .page-picker");
  if (picker) {
    const rangeMore = document.createElement("details");
    rangeMore.className = "range-more";
    rangeMore.innerHTML = "<summary>更多范围选择</summary>";
    for (const el of [picker.querySelector(".page-ends"), picker.querySelector(".range-visual")]) if (el) rangeMore.append(el);
    picker.append(rangeMore);
  }
  // Preview scope buttons live in the preview header; insertion options lead the footer.
  $(".rules-results .rg-segment").append($("#multi-current"), $("#multi-run"));
  $("#multi-current").title = "只在当前页测试规则";
  $("#multi-run").title = "预览整个扫描范围";
  const footerOptions = document.createElement("div");
  footerOptions.className = "rg-footer-options";
  footerOptions.innerHTML = `<label>插入到<select id="multi-merge"><option value="append">现有书签之后</option><option value="prepend">现有书签之前</option><option value="replace">替换所有书签</option><option value="before">所选书签之前</option><option value="after">所选书签之后</option><option value="child">所选书签内（首个子项）</option></select></label><label class="check" title="同一父级下、标题和页码都相同的匹配只保留一个（含现有书签）"><input id="multi-dedupe" type="checkbox" checked>跳过重复</label>`;
  $("#modal-footer").prepend(footerOptions);
  $("#multi-cancel-task").hidden = true;
  $("#multi-target-close").onclick = () => {
    targetRenderSeq++;
    targetRenderTask?.cancel();
    $("#multi-target-wrap").hidden = true;
    $("#multi-target-preview").hidden = true;
    $("#multi-origin-detail")?.remove();
    $("#multi-preview .preview-item.active")?.classList.remove("active");
  };
  const syncRuleHistoryButtons = () => {
    $("#rule-undo").disabled = !ruleHistory.length;
    $("#rule-redo").disabled = !ruleFuture.length;
  };
  const nav = $("#rule-levels");
  const updateLiveSample = () => {
    const card = $("#rule-list").querySelector(`[data-rule="${activeRule}"]`);
    const box = card?.querySelector(".rg-live-sample");
    if (!box) return;
    const r = rules[activeRule];
    if (!r?.enabled) { box.hidden = true; return; }
    const hit = generated?.find((n) => n.origin?.ruleIndex === activeRule);
    if (!hit) { box.hidden = true; return; }
    box.hidden = false;
    const groups = (hit.origin?.groups || []).slice(0, 4);
    box.innerHTML = `<span class="rg-sample-badge">命中示例 · p.${hit.target.page}</span><span class="rg-sample-title" translate="no">${esc(hit.title)}</span>${groups.length ? `<span class="rg-sample-groups" translate="no">${groups.map((g, idx) => `<code>$${idx + 1}=${esc(String(g ?? "").slice(0, 24))}</code>`).join("")}</span>` : ""}`;
  };
  const drawNav = () => {
    nav.replaceChildren();
    const hits = new Map();
    for (const n of generated || []) {
      const index = n.origin?.ruleIndex;
      hits.set(index, (hits.get(index) || 0) + 1);
    }
    rules.forEach((r, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "rule-nav-item";
      b.dataset.ruleIndex = i;
      b.dataset.level = Math.min(r.level, 6);
      b.dataset.enabled = String(!!r.enabled);
      b.setAttribute("aria-current", String(i === activeRule));
      const count = generated ? hits.get(i) || 0 : null;
      b.innerHTML = `<span class="rg-dot" aria-hidden="true"></span><span class="rg-name" translate="no"></span><span class="rg-count"></span><code class="rg-pattern" translate="no"></code>`;
      b.querySelector(".rg-name").textContent = r.name || t("未命名规则");
      b.querySelector(".rg-count").textContent = !r.enabled ? "已停用" : count == null ? "" : String(count);
      b.querySelector(".rg-pattern").textContent = r.pattern || "（未设置匹配）";
      b.title = t("第 {0} 层",[r.level]);
      nav.append(b);
    });
    $("#rule-list")
      .querySelectorAll("[data-rule]")
      .forEach((c) => (c.hidden = +c.dataset.rule !== activeRule));
    syncRuleHistoryButtons();
    updateLiveSample();
  };
  nav.onclick = (e) => {
    const b = e.target.closest("[data-rule-index]");
    if (b) {
      activeRule = +b.dataset.ruleIndex;
      drawNav();
    }
  };
  nav.onkeydown = (e) => {
    if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    activeRule = Math.max(0, Math.min(rules.length - 1, activeRule + (e.key === "ArrowDown" ? 1 : -1)));
    drawNav();
    nav.querySelector(`[data-rule-index="${activeRule}"]`)?.focus();
  };
  const unitLabel = () => $("#multi-unit").value;


  const invalidate = () => {
    revision++;
    generatedScope = null;
    try {
      if (!restoringDraft)
        localStorage.setItem(
          draftKey,
          JSON.stringify({
            config: config(),
            range: $("#multi-range").value,
            merge: $("#multi-merge").value,
            dedupe: $("#multi-dedupe").checked,
            activeRule,
          }),
        );
    } catch {}
    generated = null;
    $("#multi-apply").disabled = true;
    $("#multi-summary").textContent = "预览待更新 · 正在编辑规则";
    if (!$("#multi-target-wrap").hidden) $("#multi-target-close").click();
    $("#multi-preview").classList.add("stale-preview");
  };
  const assignLevels=()=>{
    if(rules[0]?.sameLevel)rules[0].sameLevel=false;
    const levels=ruleLevels(rules);
    let alternative=0;
    rules.forEach((r,i)=>{
      r.level=levels[i];
      if(!r.sameLevel)alternative=0;
      else alternative++;
      if(r.autoName)r.name=t("第 {0} 层",[r.level])+(alternative?" · "+(alternative+1):"");
    });
  };
  const render = () => {
    assignLevels();
    invalidate();
    $("#rule-list").innerHTML = rules
      .map(
        (r, i) =>
          `<div class="rule-card" data-rule="${i}" data-level="${Math.min(r.level, 6)}"><div class="rule-toolbar"><input class="rg-level" data-field="level" type="number" min="1" value="${r.level}" readonly aria-label="层级" tabindex="-1"><input data-field="name" value="${esc(r.name)}" aria-label="层级名称"><label class="check rg-switch"><input data-field="enabled" type="checkbox" ${r.enabled ? "checked" : ""}>启用</label><span class="rule-actions"><button type="button" data-duplicate title="复制此层级" aria-label="复制此层级">${icon("copy")}</button><button type="button" data-move="-1" title="上移一级" aria-label="上移">${icon("up")}</button><button type="button" data-move="1" title="下移一级" aria-label="下移">${icon("down")}</button><button type="button" data-delete class="danger" title="删除此层级" aria-label="删除此层级">${icon("trash")}</button></span></div>
<section class="rg-section"><h4>匹配哪些行</h4><input data-field="pattern" value="${esc(r.pattern)}" spellcheck="false" autocomplete="off" aria-label="正则表达式" placeholder="正则表达式，例如 ^第.+章"><small class="rule-pattern-error" role="status"></small><div class="pattern-chips" role="group" aria-label="常用模式">${chips.map(([label, pattern]) => `<button type="button" translate="no" data-pattern="${esc(pattern)}" title="${esc(pattern)}">${label}</button>`).join("")}</div>${sourceFields(r, esc)}${positionFields(r,esc,seed,i)}<div class="rg-live-sample" hidden></div></section>
<section class="rg-section"><h4>书签标题</h4><div class="form-grid"><label>标题取自<select data-field="titleMode"><option value="template" ${!r.titleMode || r.titleMode === "template" ? "selected" : ""}>模板</option><option value="line" ${r.titleMode === "line" ? "selected" : ""}>整行文字</option><option value="match" ${r.titleMode === "match" ? "selected" : ""}>匹配部分</option></select></label><label>模板<input data-field="template" value="${esc(r.template)}" spellcheck="false" title="$0 整个匹配，$1 / $2 捕获组，{page} 页码"></label></div><div class="rg-token-chips" role="group" aria-label="插入模板变量">${[["$0", "完整匹配"], ["$1", "第 1 组"], ["$2", "第 2 组"], ["{page}", "页码"]].map(([tok, tip]) => `<button type="button" data-token="${tok}" title="插入 ${tip}">${tok}</button>`).join("")}</div><label class="check"><input data-field="requireGroups" type="checkbox" ${r.requireGroups !== false ? "checked" : ""}>模板用到的捕获组为空时跳过</label>${formatFields(r, esc)}</section>
<section class="rg-section"><h4>跳转位置</h4><div class="form-grid"><label>标题上方留白<span class="rg-input-unit"><input data-field="offset" type="number" step="any" value="${Number((Number.isFinite(Number(r.offset)) ? Number(r.offset) : 16).toFixed(unitLabel() === "mm" ? 2 : 3))}"><span class="rg-unit">${unitLabel()}</span></span></label><label>定位到捕获组<input data-field="targetGroup" type="number" min="0" value="${Math.max(0, Math.floor(Number(r.targetGroup) || 0))}" title="0 表示匹配开头"></label></div>${viewFields(r)}</section>
<section class="rg-section"><h4>书签样式</h4><div class="property-row rg-style"><label class="rg-toggle" title="粗体"><input data-field="bold" type="checkbox" ${r.bold ? "checked" : ""}><b>B</b></label><label class="rg-toggle" title="斜体"><input data-field="italic" type="checkbox" ${r.italic ? "checked" : ""}><i>I</i></label><label class="rg-color" title="颜色"><input data-field="color" type="color" value="${/^#[0-9a-f]{6}$/i.test(r.color || "") ? r.color : "#263449"}"></label></div></section></div>`,
      )
      .join("");
    $("#rule-list").querySelectorAll("[data-rule]").forEach((card, i) => syncStyleFields(card, rules[i]));
    activeRule = Math.max(0, Math.min(activeRule, rules.length - 1));
    drawNav();
    if (!restoringDraft) schedulePreview();
  };
  $("#rule-list").oninput = (e) => {
    const card = e.target.closest("[data-rule]"),
      f = e.target.dataset.field;
    if (!card || !f) return;
    if(f==="sameLevel")rememberRules();
    rules[+card.dataset.rule][f] =
      e.target.type === "checkbox"
        ? e.target.checked
        : e.target.type === "number"
          ? ((f==="insetMin"||f==="insetMax")&&e.target.value==="" ? "" : Number(e.target.value))
          : e.target.value;
    const current = rules[+card.dataset.rule];
    if(f==="name")delete current.autoName;
    if(f==="sameLevel"){
      assignLevels();
      $("#rule-list").querySelectorAll("[data-rule]").forEach((c,i)=>{
        c.dataset.level=Math.min(rules[i].level,6);
        c.querySelector('[data-field="level"]').value=rules[i].level;
        c.querySelector('[data-field="name"]').value=rules[i].name;
      });
      drawNav();
    }
    if (f === "matchColor") {
      current.matchInk = true;
      card.querySelector('[data-field="matchInk"]').checked = true;
    }
    if (f === "joinHyphens" && current.joinHyphens) $("#multi-join").checked = true;
    syncStyleFields(card, current);
    if (!composingRule) {
      const note = card.querySelector(".rule-pattern-error");
      try {
        new RegExp(current.pattern, current.ignoreCase ? "iu" : "u");
        note.textContent = "";
      } catch (err) {
        note.textContent = "正则尚未完整：" + err.message;
      }
      if (["name", "enabled", "pattern"].includes(f)) drawNav();
    }
    invalidate();
  };
  const rememberRules = () => {
    ruleHistory.push(clone(rules));
    if (ruleHistory.length > 50) ruleHistory.shift();
    ruleFuture.length = 0;
  };
  for (const [id, from, to] of [
    ["rule-undo", ruleHistory, ruleFuture],
    ["rule-redo", ruleFuture, ruleHistory],
  ])
    $("#" + id).onclick = () => {
      if (!from.length) return;
      to.push(clone(rules));
      rules = from.pop();
      render();
    };
  $("#rule-list").onclick = (e) => {
    const card = e.target.closest("[data-rule]");
    if (!card) return;
    const i = +card.dataset.rule;
    const picked=e.target.closest("[data-picked-style]");
    const locate=e.target.closest("[data-picked-inset]");
    if (picked || locate || e.target.closest("[data-clear-inset]")){
      const patch=picked?sampledStyle(seed):locate?sampleInset(seed,rules[i]):{insetMin:"",insetMax:""};
      rememberRules();
      Object.assign(rules[i],patch);
      render();
      const current=$("#rule-list").querySelector(`[data-rule="${i}"]`);
      const detail=current.querySelector(picked?".rg-match-style":".rg-match-position");
      detail.open=true;
      detail.querySelector("summary").focus({preventScroll:true});
      detail.scrollIntoView({block:"nearest"});
      return;
    }
    if (e.target.closest("[data-get-styles]")) {
      void pickHeadingStyle(card, async () => {
        const [runs, page] = await Promise.all([stylePages([S.page]), S.pdf.getPage(S.page)]);
        return { runs, scale: page.userUnit || 1 };
      }, esc);
      return;
    }
    if (e.target.closest("[data-hide-styles]")) {
      card.querySelector(".rg-sample-picker").hidden = true;
      card.querySelector("[data-get-styles]").focus();
      return;
    }
    const sample = e.target.closest("[data-sample]");
    if (sample || e.target.closest("[data-clear-styles]")) {
      rememberRules();
      Object.assign(rules[i], stylePatch(card, sample));
      render();
      const current = $("#rule-list").querySelector(`[data-rule="${i}"]`);
      current.querySelector(".rg-match-style").open = !!sample;
      current.querySelector(".rg-match-style summary").focus({preventScroll:true});
      current.querySelector(".rg-match-style").scrollIntoView({block:"nearest"});
      return;
    }
    const chip = e.target.closest("[data-pattern]"),
      tok = e.target.closest("[data-token]"),
      move = e.target.closest("[data-move]");
    if (chip) {
      const input = card.querySelector('[data-field="pattern"]');
      input.value = chip.dataset.pattern;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
    } else if (tok) {
      const input = card.querySelector('[data-field="template"]');
      const s = input.selectionStart ?? input.value.length,
        end = input.selectionEnd ?? s;
      input.value = input.value.slice(0, s) + tok.dataset.token + input.value.slice(end);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      input.setSelectionRange(s + tok.dataset.token.length, s + tok.dataset.token.length);
    } else if (e.target.closest("[data-duplicate]")) {
      rememberRules();
      const copy = clone(rules[i]);
      delete copy.autoName;
      copy.name = (copy.name || t("第 {0} 层", [i + 1])) + " " + t("副本");
      rules.splice(i + 1, 0, copy);
      activeRule = i + 1;
      render();
    } else if (e.target.closest("[data-delete]")) {
      rememberRules();
      rules.splice(i, 1);
      render();
    } else if (move) {
      const j = i + Number(move.dataset.move);
      if (j >= 0 && j < rules.length) {
        rememberRules();
        [rules[i], rules[j]] = [rules[j], rules[i]];
        activeRule = j;
        render();
      }
    }
  };
  $("#rule-add").onclick = () => {
    rememberRules();
    rules.push({
      ...clone(defaultRules[0]),
      offset: fromPoints(defaultRules[0].offset, $("#multi-unit").value),
      name: t("第 {0} 层", [rules.length + 1]),
      autoName:true,
      level: rules.length + 1,
      pattern: english ? "^Heading" : "^标题",
      template: "$0",
    });
    activeRule = rules.length - 1;
    render();
  };
  $("#rule-default").onclick = () => {
    rememberRules();
    rules = [
      {
        ...clone(defaultRules[0]),
        name: t("章"),
        level: 1,
        pattern: english ? EN_HEADING_PATTERNS[0][1] : "^第[一二三四五六七八九十百0-9]+章.+",
        template: "$0",
        offset: fromPoints(16, $("#multi-unit").value),
        enabled: true,
      },
      {
        ...clone(defaultRules[0]),
        name: t("节"),
        level: 2,
        pattern: english ? EN_HEADING_PATTERNS[1][1] : "^第[一二三四五六七八九十百0-9]+节.+",
        template: "$0",
        offset: fromPoints(16, $("#multi-unit").value),
        enabled: true,
      },
    ];
    render();
  };
  const config = () => ({
    format: "folio-rules/2",
    conflict: $("#multi-conflict").value,
    orphan: $("#multi-orphan").value,
    source: $("#multi-source").value,
    joinLines: $("#multi-join").checked,
    skipConsecutive: $("#multi-consecutive").checked,
    ignoreTitles: $("#multi-omit").value,
    visualRows: !$("#multi-columns").checked,
    gapFactor: +$("#multi-gap").value,
    lineMode: $("#multi-line-mode").value,
    lineTolerance: +$("#multi-line-tolerance").value,
    left: $("#multi-left").value,
    rules,
    header: +$("#multi-header").value,
    footer: +$("#multi-footer").value,
    right: $("#multi-right").value,
    unit: $("#multi-unit").value,
  });
  const load = (v) => {
    if (
      v.format !== "folio-rules/2" ||
      !Array.isArray(v.rules) ||
      v.rules.length > 10000
    )
      throw Error("预设格式无效");
    rememberRules();
    rules = v.rules.map((r,i)=>({...r,sameLevel:i>0&&
      (r.sameLevel===true||(r.sameLevel==null&&r.level!=null&&r.level===v.rules[i-1].level))}));
    $("#multi-conflict").value = v.conflict || "first";
    $("#multi-orphan").value = v.orphan || "skip";
    $("#multi-source").value = v.source || "auto";
    $("#multi-join").checked = !!v.joinLines;
    $("#multi-consecutive").checked = !!v.skipConsecutive;
    $("#multi-omit").value = v.ignoreTitles || "";
    $("#multi-columns").checked = v.visualRows === false;
    $("#multi-gap").value = v.gapFactor || 2;
    $("#multi-line-mode").value = v.lineMode || "auto";
    $("#multi-line-tolerance").value = v.lineTolerance || 0.4;
    $("#multi-left").value = v.left ?? "";
    $("#multi-header").value = v.header ?? 35;
    $("#multi-footer").value = v.footer ?? 35;
    $("#multi-right").value = v.right ?? "";
    const sourceUnit = v.unit || "pt",
      targetUnit = $("#multi-unit").value || preferredUnit();
    rules = rules.map((r) => ({
      ...r,
      offset: fromPoints(toPoints(r.offset, sourceUnit), targetUnit),
    }));
    unitControl?.sync(targetUnit);
    render();
  };
  $("#rule-save").onclick = () => {
    const name = rules.map((r) => r.name).join(" / "),
      p = presetList();
    p[name] = config();
    localStorage.setItem("folio-rule-presets", JSON.stringify(p));
    const o = document.createElement("option");
    o.textContent = name;
    $("#rule-presets").append(o);
    toast("预设已保存：" + name);
  };
  $("#rule-presets").onchange = () =>
    guarded(() => load(presetList()[$("#rule-presets").value]));
  $("#rule-export").onclick = () =>
    guarded(() =>
      writeFile(
        "Folio-rules.json",
        new TextEncoder().encode(JSON.stringify(config(), null, 2)),
        "json",
      ),
    );
  $("#rule-import").onclick = () =>
    guarded(async () => {
      const f = await choose("json");
      if (f) load(JSON.parse(new TextDecoder().decode(f.bytes)));
    });
  $("#gen-other").onclick = () => generateDialog();
  let autoTimer;
  // Text lines depend only on the page and extraction options, never on the rules, so
  // editing a pattern re-runs matching without re-reading page text.
  const lineCache = new Map();
  const runCache = new Map();
  if(seed&&options.styledPage)runCache.set(seed.page,Promise.resolve(options.styledPage));
  async function stylePages(pages) {
    const first = pages[0];
    if (!runCache.has(first)) {
      const missing = pages.filter(p => !runCache.has(p));
      const task = nativeRequest({ command: "heading-styles", bytes: sourceDocument, pages: missing });
      for (const page of missing) runCache.set(page, task);
      task.catch(() => {
        for (const page of missing) if (runCache.get(page) === task) runCache.delete(page);
      });
      while (runCache.size > 64) runCache.delete(runCache.keys().next().value);
    }
    const result = await runCache.get(first);
    if (!Array.isArray(result.pages?.[first])) throw Error("无法读取标题样式");
    return result.pages[first];
  }
  const needsStyles = c => c.source !== "ocr" && c.rules.some(r => r.enabled && usesHeadingStyle(r));
  let lineCacheOCR = S.ocr;
  const extractionKey = (c) =>
    JSON.stringify([c.source, c.right, c.left, c.visualRows, c.gapFactor, c.lineMode, c.lineTolerance, c.joinLines, needsStyles(c)]);
  const cachedPages = (pages, key) =>
    S.ocr === lineCacheOCR && pages.every((p) => lineCache.has(p + "|" + surface.rotation(p) + "|" + key));
  // Preview the whole chosen range automatically when that is cheap; otherwise the current page.
  const autoPreview = () => {
    let pages = [];
    try {
      pages = pageRange($("#multi-range").value, S.info.pageCount, $("#multi-parity").value);
    } catch {}
    const whole = pages.length > 0 && (pages.length <= 150 || cachedPages(pages, extractionKey(config())));
    return run(!whole);
  };
  const schedulePreview = () => {
    clearTimeout(autoTimer);
    pendingPreview = true;
    if (!composingRule)
      autoTimer = setTimeout(() => {
        if (!cancelled && !running) {
          pendingPreview = false;
          guarded(autoPreview);
        }
      }, 350);
  };
  const inputListener = (e) => {
    if (
      !e.target.closest("#multi-preview,#multi-results-nav,.rg-sample-picker") &&
      e.target.id !== "multi-merge"
    ) {
      invalidate();
      schedulePreview();
    }
  };
  const compositionStart = () => {
    composingRule = true;
    clearTimeout(autoTimer);
  };
  const compositionEnd = (e) => {
    composingRule = false;
    inputListener(e);
  };
  $("#modal-body").addEventListener("compositionstart", compositionStart);
  $("#modal-body").addEventListener("compositionend", compositionEnd);
  $("#modal-body").addEventListener("input", inputListener);
  // This control lives in the footer, outside the editor's input listener.
  $("#multi-dedupe").addEventListener("input", inputListener);
  let previewNodes = [], previewDepths = new Map(), previewPage = 0;
  const drawResults = () => {
    const query = ($("#multi-search-results")?.value || "").toLowerCase();
    const matches = previewNodes
      .map((n, i) => ({ n, i }))
      .filter(({ n }) => n.title.toLowerCase().includes(query));
    const total = Math.max(1, Math.ceil(matches.length / 100));
    previewPage = Math.min(previewPage, total - 1);
    $("#multi-results-page").textContent =
      total > 1 ? `${previewPage + 1} / ${total}` : `${matches.length} 项`;
    $("#multi-prev-results").hidden = $("#multi-next-results").hidden = total <= 1;
    $("#multi-prev-results").disabled = !previewPage;
    $("#multi-next-results").disabled = previewPage >= total - 1;
    if (!matches.length) {
      $("#multi-preview").innerHTML = query
        ? '<div class="rg-empty">没有符合筛选条件的书签</div>'
        : '<div class="rg-empty"><p>选择一个标题样例，按字体、字号和颜色查找相似标题。</p><button type="button" data-empty-sample>从当前页取样</button></div>';
      return;
    }
    $("#multi-preview").innerHTML = matches
      .slice(previewPage * 100, (previewPage + 1) * 100)
      .map(({ n, i }) => {
        const depth = previewDepths.get(n.id) || 0;
        return `<button type="button" role="listitem" title="${esc(n.origin?.text || n.title)}" class="preview-item" data-preview="${i}" data-level="${Math.min(depth + 1, 6)}" style="--depth:${depth}"><span class="rg-dot" aria-hidden="true"></span><strong translate="no">${esc(n.title)}</strong><small>${n.target.page}</small></button>`;
      })
      .join("");
  };
  $("#multi-search-results").oninput = () => {
    previewPage = 0;
    drawResults();
  };
  $("#multi-prev-results").onclick = () => {
    previewPage--;
    drawResults();
  };
  $("#multi-next-results").onclick = () => {
    previewPage++;
    drawResults();
  };
  let targetRenderTask = null, targetRenderSeq = 0;
  $("#multi-preview").onclick = (e) => {
    if (e.target.closest("[data-empty-sample]")) {
      $("#rule-list .rule-card:not([hidden]) [data-get-styles]")?.click();
      return;
    }
    const el = e.target.closest("[data-preview]");
    if (!el) return;
    $("#multi-preview .preview-item.active")?.classList.remove("active");
    el.classList.add("active");
    const seq = ++targetRenderSeq;
    targetRenderTask?.cancel();
    guarded(async () => {
      const n = previewNodes[+el.dataset.preview];
      if (!n) return;
      const p = await S.pdf.getPage(n.target.page);
      if (cancelled || seq !== targetRenderSeq) return;
      const vp = p.getViewport({
          scale: 1.2,
          rotation: surface.rotation(n.target.page),
        }),
        point = vp.convertToViewportPoint(...(n.origin?.anchor || n.target.args)),
        canvas = $("#multi-target-preview");
      if (!canvas) return;
      $("#multi-target-wrap").hidden = false;
      $("#multi-target-label").textContent = `落点预览 · 第 ${n.target.page} 页`;
      canvas.hidden = false;
      canvas.width = Math.min(850, vp.width);
      canvas.height = 170;
      const x = Math.max(0, point[0] - 30),
        y = Math.max(0, point[1] - 24);
      targetRenderTask = p.render({
        canvasContext: canvas.getContext("2d"),
        viewport: vp,
        transform: [1, 0, 0, 1, -x, -y],
      });
      try {
        await targetRenderTask.promise;
      } catch (err) {
        if (err?.name === "RenderingCancelledException") return;
        throw err;
      }
      if (cancelled || seq !== targetRenderSeq) return;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "rgba(86,100,217,.16)";
      for (const s of n.origin?.titleSegments || [])
        ctx.fillRect(
          s.left * vp.scale - x,
          s.top * vp.scale - y,
          (s.right - s.left) * vp.scale,
          (s.bottom - s.top) * vp.scale,
        );
      $("#multi-origin-detail")?.remove();
      canvas.insertAdjacentHTML(
        "afterend",
        `<div id="multi-origin-detail" class="callout"><strong translate="no">${esc(n.title)}</strong><p>输入：${esc(n.origin?.text || "")}</p><small>捕获组：${esc(JSON.stringify(n.origin?.groups || []))}</small></div>`,
      );
      ctx.strokeStyle = "#db8c36";
      ctx.beginPath();
      ctx.moveTo(0, point[1] - y);
      ctx.lineTo(canvas.width, point[1] - y);
      ctx.stroke();
    });
  };
  const runWorker = (payload) =>
    new Promise((resolve, reject) => {
      if (!w) w = new Worker(new URL("./generate-worker.mjs", import.meta.url), { type: "module" });
      const timeout = setTimeout(() => {
        w?.terminate();
        w = null;
        reject(Error("规则运行超过 5 秒，已终止；请简化正则"));
      }, 5000);
      cancelWorker = () => {
        clearTimeout(timeout);
        w?.terminate();
        w = null;
        reject(Error("任务已取消"));
      };
      w.onmessage = (e) => {
        clearTimeout(timeout);
        e.data.error ? reject(Error(e.data.error)) : resolve(e.data);
      };
      w.onerror = (e) => {
        clearTimeout(timeout);
        w?.terminate();
        w = null;
        reject(Error(e.message));
      };
      w.postMessage(payload);
    });
  const run = async (current) => {
    if (running || composingRule) return;
    clearTimeout(autoTimer);
    pendingPreview = false;
    taskCancelled = false;
    $("#multi-current").setAttribute("aria-pressed", String(!!current));
    $("#multi-run").setAttribute("aria-pressed", String(!current));
    const pages = current
      ? [S.page]
      : pageRange(
          $("#multi-range").value,
          S.info.pageCount,
          $("#multi-parity").value,
        );
    const c = config(),
      dedupe = $("#multi-dedupe").checked;
    c.rules = enabledHeadingRules(c.rules);
    if (
      !Number.isFinite(c.header) ||
      !Number.isFinite(c.footer) ||
      c.header < 0 ||
      c.footer < 0
    )
      throw Error("页眉页脚排除高度无效");
    invalidate();
    const rev = revision;
    running = true;
    $("#multi-cancel-task").hidden = false;
    $("#multi-run").disabled = $("#multi-current").disabled = true;
    try {
      const lines = [],
        key = extractionKey(c),
        styled = needsStyles(c);
      if (S.ocr !== lineCacheOCR) {
        lineCache.clear();
        lineCacheOCR = S.ocr;
      }
      let yielded = performance.now();
      for (const [pos, page] of pages.entries()) {
        if (cancelled || taskCancelled || rev !== revision) return;
        const cacheKey = page + "|" + surface.rotation(page) + "|" + key;
        let pageLines = lineCache.get(cacheKey);
        if (!pageLines) {
          $("#multi-summary").textContent =
            `正在读取第 ${page} 页文字 · 已得 ${lines.length} 行`;
          pageLines = await extractLines(S.pdf, page, surface.rotation(page), {
            ocr: S.ocr,
            styledRuns: styled ? await stylePages(pages.slice(pos, pos + 8)) : null,
            source: c.source,
            right: c.right,
            left: c.left,
            visualRows: c.visualRows,
            gapFactor: c.gapFactor,
            lineMode: c.lineMode,
            lineTolerance: c.lineTolerance,
            joinLines: c.joinLines,
          });
          if (lineCache.size > 4000) lineCache.delete(lineCache.keys().next().value);
          lineCache.set(cacheKey, pageLines);
        }
        for (const line of pageLines) {
          line.label = S.labels?.[page - 1] || String(page);
          lines.push(line);
        }
        if (lines.length > 500000) throw Error("文字行过多，请缩小范围");
        // Yield to input every ~30 ms instead of after every page.
        if (performance.now() - yielded > 30) {
          await new Promise((r) => setTimeout(r, 0));
          yielded = performance.now();
        }
      }
      if (cancelled || taskCancelled || rev !== revision) return;
      result = await runWorker({
        mode: "multi",
        lines,
        ...c,
        dedupe,
        pageCount: S.info.pageCount,
      });
      if (cancelled || rev !== revision) return;
      $("#multi-preview").classList.remove("stale-preview");
      generated = result.nodes;
      generatedScope = pages.join(",");
      drawNav();
      previewNodes = generated;
      previewDepths = depths(previewNodes);
      // Lead with the outcome; problems appear only when there are any.
      const issues = [
        result.conflicts ? `${result.conflicts} 个冲突` : "",
        result.orphans ? `${result.orphans} 个缺少上一级` : "",
      ].filter(Boolean);
      $("#multi-summary").dataset.state = generated.length ? (issues.length ? "warn" : "ok") : "empty";
      $("#multi-summary").innerHTML =
        `<strong>${generated.length ? `${generated.length} 个书签` : "没有匹配的行"}</strong><span>${esc(current ? `当前页 ${pages[0]}` : `${compactPages(pages)} · ${pages.length} 页`)}</span>` +
        (issues.length ? `<span class="rg-issues">${esc(issues.join(" · "))}</span>` : "") +
        (!generated.length && result.ignored ? `<span>${esc(`${result.ignored} 行未匹配，展开下方“未生成的行与原因”查看`)}</span>` : "");
      $("#multi-results-nav").hidden = !generated.length;
      drawResults();
      const omitted = result.diagnostics.filter(d => !d.title);
      const diagCount = omitted.length;
      $("#multi-diag-count").textContent = diagCount ? `${diagCount}` : "";
      $("#multi-diagnostics").innerHTML = omitted
        .slice(0, 3000)
        .map(
          (d) =>
            `<div class="preview-item"><span>p.${d.page} · ${esc(d.text)}</span><small>${esc(d.reason)}${d.groups ? " · " + esc(JSON.stringify(d.groups)) : ""}</small></div>`,
        )
        .join("");
      const wanted = pageRange(
        $("#multi-range").value,
        S.info.pageCount,
        $("#multi-parity").value,
      ).join(",");
      $("#multi-apply").disabled =
        !generated.length ||
        generatedScope !== wanted ||
        sourceDocument !== S.bytes;
      $("#multi-apply").textContent = `应用 ${generated.length} 项书签`;
    } catch (e) {
      if (!cancelled && rev === revision)
        $("#multi-summary").textContent = e.message;
    } finally {
      running = false;
      if (!cancelled) {
        cancelWorker = null;
        $("#multi-cancel-task").hidden = true;
        $("#multi-run").disabled = $("#multi-current").disabled = false;
        if (pendingPreview && !composingRule) {
          clearTimeout(autoTimer);
          autoTimer = setTimeout(() => {
            pendingPreview = false;
            if (!cancelled) guarded(autoPreview);
          }, 220);
        }
      }
    }
  };
  modalCleanup = () => {
    disposePicker();
    cancelled = true;
    targetRenderSeq++;
    targetRenderTask?.cancel();
    clearTimeout(autoTimer);
    cancelWorker?.();
    w?.terminate();
    $("#modal").classList.remove("rules-workspace-dialog", "rules-v2");
    $("#modal-body").removeEventListener("compositionstart", compositionStart);
    $("#modal-body").removeEventListener("compositionend", compositionEnd);
    $("#modal-body").removeEventListener("input", inputListener);
  };
  $("#multi-unit").value = preferredUnit();
  render();
  if (storedDraft?.config) {
    try {
      load(storedDraft.config);
      activeRule = storedDraft.activeRule || 0;
      try {
        pageRange(storedDraft.range, S.info.pageCount);
        $("#multi-range").value = storedDraft.range;
      } catch {}
      $("#multi-range").dispatchEvent(new Event("input"));
      $("#multi-merge").value = storedDraft.merge || "append";
      $("#multi-dedupe").checked = storedDraft.dedupe !== false;
      drawNav();
      $("#multi-summary").textContent = "已恢复规则草稿，请重新测试预览";
    } catch {}
  }
  if(seed&&!storedDraft?.config){
    rememberRules();
    Object.assign(rules[0],sampledStyle(seed));
    render();
  }
  restoringDraft = false;
  unitControl = bindUnit(
    $("#multi-unit"),
    () => [...document.querySelectorAll('[data-field="offset"]')],
    $("#multi-unit").value,
    $("#multi-unit").value,
  );
  let previousUnit = unitLabel();
  $("#multi-unit").addEventListener("change", () => {
    document
      .querySelectorAll('[data-field="offset"]')
      .forEach((e, i) => {
        rules[i].offset = fromPoints(toPoints(rules[i].offset, previousUnit), unitLabel());
        e.value = Number(rules[i].offset.toFixed(unitLabel() === "mm" ? 2 : 3));
      });
    previousUnit = unitLabel();
    for (const el of document.querySelectorAll("#rule-list .rg-unit")) el.textContent = unitLabel();
    invalidate();
  });
  clearTimeout(autoTimer);
  // Show matches right away instead of an empty "preview pending" pane.
  autoTimer = setTimeout(() => {
    if (!cancelled && !running) guarded(autoPreview);
  }, 0);
}

const actions = {
  "split-bookmark": () =>
    splitDialog({
      S,
      modal,
      closeModal,
      esc,
      commit,
      toast,
      writeFile,
      setCleanup: (fn) => (modalCleanup = fn),
    }),
  open: openFile,
  save: () => savePDF(false),
  "save-as": () => savePDF(true),
  recover: () => recoveryDialog(),
  "recover-drafts": () => recoveryDialog(),
  undo: () => restoreHistory("undo"),
  redo: () => restoreHistory("redo"),
  add: () => addNode(false),
  "add-child": () => addNode(true),
  delete: deleteNodes,
  indent: () => changeLevel(true),
  outdent: () => changeLevel(false),
  duplicate,
  capture,
  batch: batchDialog,
  generate: multiGenerateDialog,
  "generate-classic": generateDialog,
  exchange: exchangeDialog,
  "tree-menu": treeMenu,
  "bookmark-zoom": () => batchDialog("zoom"),
  "bookmark-case": () => batchDialog("case"),
  expand: () => {
    S.collapsed.clear();
    rebuild();
  },
  collapse: () => {
    S.collapsed = new Set(S.children.keys());
    S.collapsed.delete(null);
    rebuild();
  },
  prev: () => goPage(S.page - 1),
  next: () => goPage(S.page + 1),
  "zoom-in": () =>
    surface.zoom(String(Math.min(12, S.scale * 1.2))).then(syncZoom),
  "zoom-out": () =>
    surface.zoom(String(Math.max(0.1, S.scale / 1.2))).then(syncZoom),
  rotate: () => {
    surface.viewRotation = (surface.viewRotation + 90) % 360;
    thumbnailSidebar?.invalidate();
    return surface.refresh();
  },
  pages: pagesDialog,
  metadata: metadataDialog,
  annotate: annotateDialog,
  comments: () => {
    settings.leftMode = "full";
    applyPanelLayout();
    thumbnailSidebar?.setMode("comments", { focus: true });
  },
  find: () => {
    const input = $("#find-text"), picked = S.pdf ? surface.selection()?.text : "";
    $("#findbar").hidden = false;
    // Ctrl+F with page text selected searches for it, as in browsers and readers.
    if (picked && picked.length <= 120 && !/\n/.test(picked)) {
      input.value = picked;
      guarded(searchText);
    }
    input.focus();
    input.select();
  },
  "find-run": searchText,
  "find-next": () => nextHit(1),
  "find-prev": () => nextHit(-1),
  "find-close": () => {
    const restoreFocus = $("#findbar").contains(document.activeElement);
    cancelFind(true);
    if (restoreFocus) $('[data-action="find"]')?.focus();
  },
  "page-tone": (tone) => applyPageTone(tone),
  raw: () => {
    const n = selectedNode();
    if (n)
      modal(
        "底层 PDF 字典",
        `<p>原始字典只读，属于打开时的文档快照；保存会重建对象编号。当前编辑内容与源快照分别显示。</p><h3>当前编辑内容（解码文本）</h3><pre translate="no">${esc(JSON.stringify({ title: n.title, bold: n.bold, italic: n.italic, color: n.color, target: n.target }, null, 2))}</pre><h3>打开时的源对象 ${esc(n.sourceRef || "新建")}（字节串以十六进制显示）</h3><pre translate="no">${esc(n.raw || "此书签为新建，无原始对象。")}</pre>`,
        [{ text: "关闭", run: closeModal }],
      );
  },
  theme: () => {
    settings.theme = document.body.classList.contains("dark") ? "light" : "dark";
    applySettings(false);
  },
  decrypt: () =>
    decryptDialog({
      S,
      modal,
      closeModal,
      choose,
      writeFile,
      rpc,
      settings,
      toast,
      setCleanup: (fn) => (modalCleanup = fn),
    }),
  settings: settingsDialog,
  help: helpDialog,
};
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn || btn.disabled) return;
  const a = btn.dataset.action;
  if (S.busy && !["help", "theme"].includes(a)) return;
  guarded(actions[a] || (() => {}));
});
$("#modal-close").onclick = closeModal;
$("#modal").addEventListener("cancel", (e) => {
  e.preventDefault();
  closeModal();
});
$("#properties").onsubmit = (e) => guarded(() => applyProperty(e));
$("#prop-mode").onchange = () => {
  const mode = $("#prop-mode").value;
  $("#prop-page").disabled = mode === "preserve" || mode === "none";
  if(mode==="none")$("#prop-page").value="";
  else if(mode!=="preserve" && !$("#prop-page").value)$("#prop-page").value=selectedNode()?.target.page||S.page;
  coordinates(
    mode,
    mode === "FitR"
      ? [
          0,
          0,
          S.info.pages[
            (+$("#prop-page").value || selectedNode()?.target.page || S.page) -
              1
          ]?.width || 0,
          S.info.pages[
            (+$("#prop-page").value || selectedNode()?.target.page || S.page) -
              1
          ]?.height || 0,
        ]
      : Array(MODES[mode] || 0).fill(null),
  );
};
$("#page-number").oninput = (event) => { event.currentTarget.dataset.editing = "true"; };
$("#page-number").onchange = (event) => {
  const input = event.currentTarget;
  delete input.dataset.editing;
  guarded(() => goPage(input.value));
};
$("#page-number").onblur = (event) => { delete event.currentTarget.dataset.editing; };
$("#page-number").onkeydown = (event) => {
  if (event.isComposing || event.key !== "Escape") return;
  event.stopPropagation();
  delete event.currentTarget.dataset.editing;
  event.currentTarget.value = S.page;
  event.currentTarget.blur();
};
$("#zoom").onchange = () => {
  guarded(() => surface.zoom($("#zoom").value));
};
$("#find-text").onkeydown = (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === "ArrowDown" && S.hits.length && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
    e.preventDefault();
    if ($("#find-results").hidden) $("#find-list-toggle").click();
    $("#find-results").focus({ preventScroll: true });
    return;
  }
  if (e.key !== "Enter") return;
  e.preventDefault();
  clearTimeout(findTimer);
  // Enter repeats a completed query. Do not restart an in-flight scan.
  if (S.hits.length && lastFindKey === currentFindKey()) guarded(() => nextHit(e.shiftKey ? -1 : 1));
  else if (!findController) guarded(searchText);
};
function scheduleFind(event) {
  cancelFind();
  if (event.isComposing || !$("#find-text").value.trim()) return;
  findTimer = setTimeout(() => guarded(searchText), 350);
}
$("#find-text").addEventListener("input", scheduleFind);
$("#find-text").addEventListener("compositionend", scheduleFind);
let filterComposing = false;
const updateFilter = () => {
  clearTimeout(filterTimer);
  if (filterComposing) return;
  // Invalidate an in-flight match immediately, before the debounce expires.
  filterEpoch++;
  filterJob?.worker.terminate();
  if (filterJob) clearTimeout(filterJob.timer);
  filterJob = null;
  S.filter = $("#filter").value;
  S.filterPage = $("#filter-page").value;
  S.filterAttrs = filterAttributes();
  filterFeedback(null,"",true);
  filterTimer = setTimeout(() => {
    $("#tree").scrollTop = 0;
    rebuild();
  }, 120);
  $("#filter-select").disabled = true;
  $("#filter-batch").disabled = true;
};
$("#filter").oninput = updateFilter;
$("#filter").oncompositionstart = () => {
  filterComposing = true;
};
$("#filter").oncompositionend = () => {
  filterComposing = false;
  updateFilter();
};
$("#filter-page").oninput = updateFilter;
$("#findbar").addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  actions["find-close"]();
});
const bookmarkFilterSettings = $("#bookmark-filter-settings");
installAttributeFilter({state:S,settings:bookmarkFilterSettings,refresh:updateFilter,modal,closeModal,commit,
  matched:()=>filterReady()?filterCache.matches:null});
document.addEventListener("pointerdown", event => {
  if (!bookmarkFilterSettings.contains(event.target)) bookmarkFilterSettings.open = false;
});
document.addEventListener("focusin", event => {
  if (!bookmarkFilterSettings.contains(event.target)) bookmarkFilterSettings.open = false;
});
bookmarkFilterSettings.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.preventDefault(); event.stopPropagation();
    bookmarkFilterSettings.open = false;
    bookmarkFilterSettings.querySelector("summary").focus();
  }
});
for (const [id, field] of [
  ["filter-regex", "filterRegex"],
  ["filter-case", "filterCase"],
])
  $("#" + id).onclick = () => {
    S[field] = !S[field];
    $("#" + id).setAttribute("aria-pressed", String(S[field]));
    updateFilter();
  };
$("#clear-filter").onclick = () => {
  $("#filter").value = "";
  $("#filter-page").value = "";
  filterAttributes(true);
  updateFilter();
};
$("#tree-clear-filter").onclick = () => {
  $("#clear-filter").click();
  $("#filter").focus();
};
$("#filter-select").onclick = () => {
  if (!filterReady()) return;
  S.selected = new Set(filterCache.matches);
  rebuild();
};
$("#filter-batch").onclick = () => {
  if (filterReady()) batchDialog(null, "filtered");
};
$("#tree").addEventListener("scroll", () => {
  if (treeFrame) return;
  treeFrame = requestAnimationFrame(() => {
    treeFrame = 0;
    renderTree();
  });
});
$("#tree").addEventListener("click", (e) => {
  if (S.busy) return;
  const row = e.target.closest(".tree-row");
  if (!row) return;
  const id = row.dataset.id;
  if (e.target.closest("button.toggle")) {
    S.collapsed.has(id) ? S.collapsed.delete(id) : S.collapsed.add(id);
    rebuild();
    return;
  }
  // The first click re-renders the rows, so the browser never reports a native dblclick
  // (the two clicks land on different elements). Detect the second click ourselves.
  const now = performance.now(), plain = !e.ctrlKey && !e.shiftKey && !e.metaKey;
  const second = plain && lastRowClick.id === id && now - lastRowClick.at < 450 && !!e.target.closest(".title");
  lastRowClick = second ? { id: null, at: 0 } : { id, at: now };
  if (second) {
    selectNode(id, e);
    renameInline();
    return;
  }
  selectNode(id, e);
  if (plain) guarded(() => jump(S.index.get(id)));
});
let lastRowClick = { id: null, at: 0 };
let dragIds = null,
  dragChosen = null,
  dropState = null,
  dragRow = null,
  dragLabel = null,
  dragFrame = 0,
  dragPointer = null,
  hoverTimer = null,
  hoverId = null;
function clearDrag() {
  dragIds = null;
  dragChosen = null;
  dropState = null;
  dragPointer = null;
  clearTimeout(hoverTimer);
  hoverId = null;
  cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  dragRow?.classList.remove("drop-before", "drop-after", "drop-inside");
  dragRow = null;
  dragLabel?.remove();
  dragLabel = null;
  $("#tree").classList.remove("root-drop");
}
$("#tree").addEventListener("dragstart", (e) => {
  const row = e.target.closest(".tree-row");
  if (!row) return;
  if (!S.selected.has(row.dataset.id)) selectNode(row.dataset.id);
  dragIds = new Set(S.selected);
  dragChosen = descendants(S.nodes, dragIds);
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", row.dataset.id);
  dragLabel = document.createElement("div");
  dragLabel.id = "drag-label";
  dragLabel.textContent = `移动 ${dragChosen.size} 个书签`;
  dragLabel.style.visibility = "hidden"; // shown only once the pointer position is known
  document.body.append(dragLabel);
});
function dragTick() {
  dragFrame = 0;
  if (!dragPointer || !dragIds) return;
  const { x, y } = dragPointer,
    tree = $("#tree"),
    rect = tree.getBoundingClientRect();
  if (y < rect.top || y > rect.bottom || x < rect.left || x > rect.right) {
    dropState = null;
    return;
  }
  const el = document.elementFromPoint(x, y),
    row = el?.closest(".tree-row");
  dragRow?.classList.remove("drop-before", "drop-after", "drop-inside");
  tree.classList.remove("root-drop");
  let root = x < rect.left + 24 || !row;
  if (root) {
    dropState = { id: null, where: "inside" };
    tree.classList.add("root-drop");
    dragLabel.textContent = `${dragChosen.size} 项 → 根层末尾`;
  } else if (dragChosen.has(row.dataset.id)) {
    dropState = null;
    dragLabel.textContent = "不能移入自身或后代";
  } else {
    const r = row.getBoundingClientRect(),
      relative = (y - r.top) / r.height,
      where = relative < 0.3 ? "before" : relative > 0.7 ? "after" : "inside";
    dropState = { id: row.dataset.id, where };
    row.classList.add("drop-" + where);
    dragRow = row;
    dragLabel.textContent = `${dragChosen.size} 项 → ${where === "inside" ? "成为子项" : where === "before" ? "插到前面" : "插到后面"}`;
    if (where === "inside" && hoverId !== row.dataset.id) {
      clearTimeout(hoverTimer);
      hoverId = row.dataset.id;
      hoverTimer = setTimeout(() => {
        if (dragIds && hoverId === row.dataset.id) {
          S.collapsed.delete(row.dataset.id);
          rebuild();
        }
      }, 600);
    } else if (where !== "inside") {
      clearTimeout(hoverTimer);
      hoverId = null;
    }
  }
  if (root) {
    clearTimeout(hoverTimer);
    hoverId = null;
  }
  const speed =
    y < rect.top + 45
      ? -Math.ceil((rect.top + 45 - y) / 3)
      : y > rect.bottom - 45
        ? Math.ceil((y - rect.bottom + 45) / 3)
        : 0;
  if (speed) {
    tree.scrollTop += speed;
    dragFrame = requestAnimationFrame(dragTick);
  }
}
$("#tree").addEventListener("dragover", (e) => {
  if (!dragIds) return;
  e.preventDefault();
  dragPointer = { x: e.clientX, y: e.clientY };
  dragLabel.style.left = e.clientX + 16 + "px";
  dragLabel.style.top = e.clientY + 12 + "px";
  dragLabel.style.visibility = "";
  if (!dragFrame) dragFrame = requestAnimationFrame(dragTick);
});
$("#tree").addEventListener("drop", (e) => {
  e.preventDefault();
  if (!dragIds) return;
  dragPointer = { x: e.clientX, y: e.clientY };
  dragTick();
  const ids = dragIds,
    target = dropState;
  clearDrag();
  if (target)guarded(()=>moveBookmarks(ids,target.id,target.where));
});
$("#tree").addEventListener("dragend", clearDrag);
// The dragged row can be re-rendered mid-drag (auto-expand, scroll), which swallows its own
// dragend; these listeners guarantee the floating label never gets stranded.
document.addEventListener("dragend", clearDrag, true);
document.addEventListener("drop", () => setTimeout(() => dragLabel && clearDrag(), 0), true);
document.addEventListener("mousemove", (e) => { if (dragLabel && e.buttons === 0) clearDrag(); }, true);
window.addEventListener("blur", () => dragLabel && clearDrag());
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && dragIds) clearDrag();
});
let resizeTimer;
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (S.pdf && !S.busy) guarded(() => renderPage());
    renderTree();
  }, 180);
}).observe($("#canvas-host"));
window.desktop?.onClose(async () => {
  if (largeWorkspace) {
    await guarded(() => largeWorkspace.close());
    return;
  }
  if (S.busy) {
    toast("正在处理文档，请完成后关闭");
    return;
  }
  if (await confirmDiscard(true)) window.desktop.close();
});
window.addEventListener("beforeunload", (e) => {
  if ((S.dirty || S.flowDraftDirty) && !window.desktop) {
    e.preventDefault();
    e.returnValue = "";
  }
});
icons();
applySettings();
setBusy(false);
// Browser test harness uses the same file input flow; no network or document upload is involved.
$("#file-input").onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (file && !S.busy)
    await guarded(async () =>
      openIncoming({
        bytes: new Uint8Array(await file.arrayBuffer()),
        name: file.name,
      }),
    );
};

function previewKeys(edits,ocr) {
  const keys=new Map();
  for(const list of [edits,ocr])for(const entry of list){
    const key=editIdentity(entry);
    keys.set(entry.page,(keys.get(entry.page)||"")+":"+key);
  }
  return keys;
}
let previewWorker;
async function refreshNative(
  edits = S.nativeEdits,
  ocr = S.ocr,
  reference = ocr === S.ocr ? S.ocrReference : null,
  saving = false,
) {
  if (!window.desktop?.native) throw Error("内容编辑和 OCR 需要完整桌面运行包");
  const anchor = surface.capture(),
    token = documentSession.capture();
  setBusy(true, "正在生成内容预览…");
  try {
    const source = S.bytes,
      versionEdits = immutableEdits(edits),
      versionOCR = ocr;
    const keys=previewKeys(versionEdits,versionOCR);
    // Share a PDF.js worker across single-page previews. Each PDF document
    // still owns and releases its own fonts, images and render resources.
    previewWorker ||= new pdfjs.PDFWorker({ name: "Folio page previews" });
    let prepared = false;
    const canPatch = versionEdits.length === 1 && versionEdits[0].type === "flow" &&
      !versionOCR.length && !reference && settings.saveMode !== "compact";
    const pdf = pagePreview(
      S.pdf,
      keys,
      async (number) => {
        const result = await flowPageRequest(source, number, versionEdits, versionOCR, reference, canPatch);
        if (canPatch) prepared = rememberPageContent(pdf, versionEdits, result.contentPatch);
        return pdfjs.getDocument({
          ...pdfLoadingOptions,
          data: Uint8Array.from(atob(result.pdf), (c) => c.charCodeAt(0)),
          worker: previewWorker,
        }).promise;
      },
      async () =>
        versionEdits.length || versionOCR.length
          ? (
              await nativeRequest({
                command: "apply",
                bytes: source,
                edits: versionEdits,
                ocr: reference ? [] : versionOCR,
                ocrReference: reference,
              })
            ).bytes
          : new Uint8Array(source),
    );
    try {
      await pdf.getPage(S.page);
      documentSession.assert(token);
    } catch (e) {
      await pdf.destroy();
      throw e;
    }
    const old = S.pdf;
    cancelFind(); // A preview replacement may change the searchable text.
    // The page has passed native validation. During an explicit save the
    // original and this edit revision are immutable, so the full writer can
    // run alongside the view refresh. The export still awaits the same data.
    if (saving && !prepared && source.length <= 16 * 1024 * 1024 && keys.size === 1 &&
        !reference && !versionOCR.length && versionEdits.length <= 50)
      pdf.prepareExport();
    surface.cancel(true, changedPreviewPages(old, keys));
    S.pdf = pdf;
    try {
      // A verified stream already supplies both the display page and the
      // writer. Restore the anchor synchronously and let the viewer finish
      // its canvas and text layer in parallel with serializing the revision.
      const paintDuringSave = saving && prepared;
      await surface.refresh(anchor, !paintDuringSave);
      if (paintDuringSave) void surface.update().catch(surface.onError);
    } catch (e) {
      surface.cancel(true);
      S.pdf = old;
      await pdf.destroy();
      surface.signature = "";
      await surface.refresh(anchor).catch(() => {});
      throw e;
    }
    await disposePreview(old);
    thumbnailSidebar?.invalidate();
  } finally {
    setBusy(false);
  }
}
installBookmarkQC({S,surface,modal,closeModal,esc,commit,toast,proof:()=>openBookmarkTools("proof")});
const bookmarkUI = installBookmarkUI({
  S,
  surface,
  modal,
  closeModal,
  esc,
  commit,
  guarded,
  toast,
  setCleanup: (fn) => (modalCleanup = fn),
});
async function openPageDiff() {
  if (!S.pdf) return;
  await S.flowEdit?.flush?.();
  await S.imageEdit?.flush();
  const output = await rpc(
    "save",
    await buildExportSnapshot(S, settings, documentSession),
  );
  return pageDiff({
    S,
    source: S.bytes,
    output,
    pdfjs,
    modal,
    closeModal,
    setCleanup: (fn) => (modalCleanup = fn),
    guarded,
    surface,
    esc,
  });
}
const pageImages = installPageImages({
  S,
  contextMenu,
  surface,
  guarded,
  toast,
  commit,
  refreshNative,
  clone,
});
const objectSelection = installObjectSelection({
  S,
  surface,
  guarded,
  toast,
  commit,
  refreshNative,
  clone,
  editImages: (options) => pageImages.start(options),
});
const nativeUI = installNativeUI({
  openPageDiff,
  confirmDialog,
  S,
  surface,
  modal,
  closeModal,
  esc,
  commit,
  refreshNative,
  guarded,
  toast,
  pageRange,
  clone,
  descendants,
  writeFile,
  scheduleRecovery,
  setCleanup: (fn) => {
    modalCleanup = fn;
  },
});
async function toolInput() {
  // Ordinary Save advances S.baseline while S.bytes remains the opened
  // source. Compare the actual document state, including unsaved changes,
  // against that original revision before reusing a registered source.
  if (S.bytes && openedStates.get(S.bytes)===stateKey()) return S.bytes;
  return rpc("save",await buildExportSnapshot(S,settings,documentSession));
}
async function openBookmarkTools(tool) {
  if(!S.pdf || S.busy)return;
  await S.flowEdit?.flush();
  await S.imageEdit?.flush();
  bookmarkPanel({S,surface,settings,writeFile,session:documentSession,rpc,
    exportPDF:toolInput,
    exportOutline:async nodes=>rpc("save",{...await buildExportSnapshot(S,settings,documentSession),nodes}),
    selectedNode,commit,reveal,toast,applySettings,printRange,applyBookmarkOrder},tool);
}
function printBookmarks(whole) {
  const range=sectionRanges(S.nodes,S.selected,S.info.pageCount,whole);
  if(range)printRange(range);
  else toast("当前范围没有可用的本地跳转书签");
}
Object.assign(actions, {
  "text-outlines":async()=>{
    await S.flowEdit?.flush();await S.imageEdit?.flush();
    textOutlines({S,session:documentSession,writeFile,toast,
      exportPDF:toolInput});
  },
  "bookmark-tools":()=>openBookmarkTools("collect"),
  "bookmark-toc":()=>openBookmarkTools("toc"),
  "bookmark-chapters":()=>openBookmarkTools("chapters"),
  "bookmark-page-titles":()=>openBookmarkTools("page-titles"),
  "bookmark-master":()=>openBookmarkTools("master"),
  "bookmark-binding":()=>openBookmarkTools("binding"),
  "bookmark-auto":()=>openBookmarkTools("auto"),
  "bookmark-proof":()=>openBookmarkTools("proof"),
  "bookmark-targets":()=>openBookmarkTools("targets"),
  "bookmark-plain":()=>openBookmarkTools("plain"),
  "bookmark-number":()=>openBookmarkTools("number"),
  "bookmark-bates":()=>openBookmarkTools("bates"),
  "bookmark-organize":()=>openBookmarkTools("organize"),
  "bookmark-links":()=>openBookmarkTools("links"),
  "bookmark-match":()=>openBookmarkTools("match"),
  "bookmark-from-files":()=>openBookmarkTools("from-files"),
  "bookmark-web-links":()=>openBookmarkTools("web-links"),
  "bookmark-order-pages":()=>openBookmarkTools("sort"),
  "bookmark-pages":()=>openBookmarkTools("pages"),
  "bookmark-remove-pages":()=>openBookmarkTools("remove-pages"),
  "bookmark-print":()=>openBookmarkTools("print"),
  "bookmark-print-list":()=>openBookmarkTools("print-list"),
  "bookmark-reading":()=>openBookmarkTools("reading"),
  "table-structure": () =>
    tableDialog({
      writeFile,
      S,
      modal,
      closeModal,
      commit,
      refreshNative,
      esc,
      guarded,
      toast,
      setCleanup: (fn) => (modalCleanup = fn),
    }),
  "page-diff": openPageDiff,
  whitespace: nativeUI.whitespaceDialog,
  calibrate: bookmarkUI.calibrateDialog,
  "calibrate-pages": () => bookmarkUI.pageCalibrationDialog(),
  "smart-toc": () =>
    smartTocDialog({
      S,
      surface,
      modal,
      closeModal,
      esc,
      commit,
      toast,
      setCleanup: (fn) => (modalCleanup = fn),
    }),
  dedupe: bookmarkUI.dedupeDialog,
  "range-start": () => {
    S.rangeStart = S.page;
    toast(`范围起点：第 ${S.page} 页`);
  },
  "range-end": () => {
    S.rangeEnd = S.page;
    toast(`范围终点：第 ${S.page} 页`);
  },
  "edit-content": () => {
    objectSelection.stop();
    return nativeUI.objectDialog();
  },
  "edit-image": () => {
    objectSelection.stop();
    return pageImages.start();
  },
  updates: () =>
    updateDialog({
      modal,
      closeModal,
      setCleanup: (fn) => (modalCleanup = fn),
    }),
  "flow-edit": () => {
    objectSelection.stop();
    return nativeUI.flowDialog();
  },
  "copy-page": () => copyPageText(surface.selection()?.text || ""),
  ocr: nativeUI.ocrDialog,
  "ocr-preview": nativeUI.toggleOCR,
  "left-expand": () => {
    settings.leftMode = "full";
    thumbnailSidebar?.setMode("bookmarks");
    applyPanelLayout();
  },
  "right-expand": () => {
    settings.rightMode = "full";
    applyPanelLayout();
  },
  "toggle-bookmarks": () => {
    settings.leftMode = settings.leftMode === "hidden" ? "full" : "hidden";
    applyPanelLayout();
  },
  "toggle-inspector": () => {
    settings.rightMode = settings.rightMode === "hidden" ? "full" : "hidden";
    applyPanelLayout();
  },
  "left-mode": () => panelMode("left"),
  "right-mode": () => panelMode("right"),
  "select-page-range": thumbnailDialog,
  "toggle-thumbnails": () => {
    if (settings.leftMode !== "full" || thumbnailSidebar?.mode() !== "thumbnails") {
      settings.leftMode = "full";
      thumbnailSidebar?.setMode("thumbnails");
      applyPanelLayout();
    } else {
      thumbnailSidebar?.setMode("bookmarks");
    }
  },
  shortcuts: () =>
    shortcutDialog({
      settings,
      modal,
      closeModal,
      esc,
      choose,
      writeFile,
      applySettings: redraw => { applySettings(redraw); workspace.labels(); },
    }),
  add: () => createBookmark("after"),
  "add-child": () => createBookmark("child"),
  "add-before": () => createBookmark("before"),
  "add-first-child": () => createBookmark("child"),
  "add-selection": () => createBookmark("after", surface.selection()),
  rename: renameInline,
  "copy-tree": () => copyTree(),
  "cut-tree": () => copyTree(true),
  "paste-tree": pasteTree,
  "move-up": () => moveSibling(-1),
  "move-down": () => moveSibling(1),
  "select-all": () => {
    S.selected = new Set(S.visible.map((n) => n.id));
    rebuild();
  },
  first: () => goPage(1),
  last: () => goPage(S.info.pageCount),
  goto: gotoDialog,
  back: () => surface.history(-1),
  forward: () => surface.history(1),
  fit: () => surface.zoom("fit"),
  actual: () => surface.zoom("1"),
  width: () => surface.zoom("width"),
  "screen-next": () => surface.screen(1),
  "screen-prev": () => surface.screen(-1),
  fullscreen,
  "apply-properties": applyProperty,
  "stop-draw": () => cancelDrawing?.(),
});
installShortcuts({
  settings,
  actions,
  surface,
  S,
  guarded,
  treeNavigate,
  isModal: () => !!document.querySelector("dialog[open]"),
});
$("#tree").addEventListener("contextmenu", (e) => {
  const row = e.target.closest(".tree-row");
  if (row && !S.selected.has(row.dataset.id)) selectNode(row.dataset.id);
  $("#tree").focus({ preventScroll: true });
  const empty = !S.selected.size,
    noClipboard = !clipboardNodes?.length,
    invalidCut =
      clipboardCut &&
      (descendants(S.nodes, clipboardCut).has(selectedNode()?.id) ||
        [...clipboardCut].some((id) => !S.index.has(id))),
    cannotPaste = noClipboard || !!invalidCut;
  contextMenu(e, [
    ["编辑标题 · F2", renameInline, empty],
    ["复制标题", () => copyPageText(selectedNode().title), empty],
    ["新增同级书签", () => createBookmark()],
    ["新增子书签", () => createBookmark("child"), empty],
    ["书签工具…", actions["bookmark-tools"]],
    ["打印所在页…", ()=>printBookmarks(false), empty],
    ["打印整节…", ()=>printBookmarks(true), empty],
    ["打印书签清单…", ()=>openBookmarkTools("print-list"), !S.nodes.length],
    null,
    ["剪切", () => copyTree(true), empty],
    ["复制", () => copyTree(), empty],
    ["粘贴为子书签", pasteTree, cannotPaste],
    ["粘贴到前面", () => pasteTree("before"), cannotPaste || empty],
    ["粘贴到后面", () => pasteTree("after"), cannotPaste || empty],
    null,
    ["更改书签缩放…", actions["bookmark-zoom"], empty],
    ["切换标题大小写…", actions["bookmark-case"], empty],
    ["设置当前视图为目标", () => setCurrentTarget(), empty],
    ["沿用所选书签外观", () => {
      const n=selectedNode();
      Object.assign(settings,{bookmarkStyle:true,bookmarkColor:n.color,bookmarkBold:n.bold,bookmarkItalic:n.italic});
      applySettings(false,false);toast("书签偏好已更新");
    }, S.selected.size!==1],
    ["展开所选子树", () => expandSubtree(true), empty],
    ["折叠所选子树", () => expandSubtree(false), empty],
    null,
    ["删除书签及对应页…", actions["bookmark-remove-pages"], empty],
    ["删除所选与子项", deleteNodes, empty],
    ["仅删除所选，保留子项", () => removeSpecial("retain"), empty],
    ["仅删除子书签", () => removeSpecial("children"), empty],
    null,
    ["调整跳转留白…", nativeUI.whitespaceDialog, empty],
    ["按标题校准目标…", bookmarkUI.calibrateDialog, empty],
    ["查找重复书签…", bookmarkUI.dedupeDialog],
    ["正则拆分书签…", actions["split-bookmark"], empty],
    [
      "属性",
      () => {
        settings.rightMode = "full";
        applySettings(false);
        $("#prop-title").focus();
      },
      empty,
    ],
    ["底层字典", actions.raw, empty],
  ]);
});
$("#tree").addEventListener("dblclick", (e) => {
  if (e.target.closest(".title") && !e.target.closest("input") && !$(".inline-name")) renameInline();
});
async function copyPageText(text) {
  if (window.desktop?.copyText) await window.desktop.copyText(text);
  else await navigator.clipboard.writeText(text);
  toast("已复制文字");
}
$("#canvas-host").addEventListener("contextmenu", (e) => {
  if (e.target.closest(".page-edit-layer")) return;
  const selection = surface.selection();
  const domSelection = window.getSelection();
  const savedRange = selection && domSelection?.rangeCount ? domSelection.getRangeAt(0).cloneRange() : null;
  const annotateSelection = type => {
    if (!savedRange || !savedRange.startContainer.isConnected) return;
    domSelection.removeAllRanges();
    domSelection.addRange(savedRange);
    document.querySelector(`#selection-quickbar [data-sq="${type}"]`)?.click();
  };
  contextMenu(e, [
    ...(selection
      ? [
          ["复制 Ctrl+C", () => copyPageText(selection.text)],
          [
            "复制为单行",
            () => copyPageText(selection.text.replace(/\s+/gu, " ").trim()),
          ],
          null,
          ["用选中文字的样式生成书签", () => generateFromSelection(selection)],
          ["高亮选中文字", () => annotateSelection("highlight")],
          ["下划线", () => annotateSelection("underline")],
          ["删除线", () => annotateSelection("strikeout")],
          null,
        ]
      : []),
    [
      "从选中文字创建书签",
      () => {
        if (!selection) throw Error("请先选中页面文字");
        createBookmark("after", selection);
      },
    ],
    [
      "用选中文字位置设置目标",
      () => {
        if (!selection) throw Error("请先选中页面文字");
        setCurrentTarget(selection);
      },
    ],
    [
      "框选文字并复制…",
      () =>
        copyRegionDialog({
          S,
          surface,
          modal,
          closeModal,
          guarded,
          copy: copyPageText,
          setCleanup: (fn) => (modalCleanup = fn),
        }),
    ],
    ["当前视图设置为目标", () => setCurrentTarget()],
    null,
    ["上一页", () => document.querySelector('[data-action="prev"]').click(), S.page <= 1],
    ["下一页", () => document.querySelector('[data-action="next"]').click(), S.page >= (S.info?.pageCount || 1)],
    ["转到页面…", gotoDialog],
    ["适合宽度", actions.width],
    ["适合页面", actions.fit],
    ["旋转视图", actions.rotate],
    ["页面缩略图", actions["toggle-thumbnails"]],
  ]);
});
$("#layout").onchange = () =>
  guarded(async () => {
    const anchor = surface.capture();
    surface.layout = $("#layout").value;
    settings.layout = surface.layout;
    localStorage.setItem("folio-settings", JSON.stringify(settings));
    await surface.refresh(anchor);
  });
for (const [id, key] of [
  ["cover", "cover"],
  ["gaps", "gaps"],
])
  $("#" + id).onchange = () =>
    guarded(async () => {
      surface[key] = $("#" + id).checked;
      settings[key] = surface[key];
      localStorage.setItem("folio-settings", JSON.stringify(settings));
      await surface.refresh();
    });
for (const side of ["left", "right"]) {
  const handle = document.createElement("div");
  handle.className = "panel-resizer " + side;
  handle.title = "拖动调整侧栏宽度";
  handle.tabIndex = 0;
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-label", "拖动调整侧栏宽度");
  handle.setAttribute("aria-valuemin", "220");
  handle.setAttribute("aria-valuemax", "520");
  const widthKey = side === "left" ? "sidebar" : "inspectorWidth";
  handle.setAttribute("aria-valuenow", settings[widthKey]);
  handle.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const delta =
      (e.key === "ArrowRight" ? 1 : -1) *
      (side === "left" ? 1 : -1) *
      (e.shiftKey ? 50 : 10);
    settings[widthKey] =
      e.key === "Home"
        ? 220
        : e.key === "End"
          ? 520
          : Math.max(220, Math.min(520, settings[widthKey] + delta));
    handle.setAttribute("aria-valuenow", settings[widthKey]);
    applySettings(false);
  };
  document
    .querySelector(side === "left" ? ".outline-panel" : ".inspector")
    .append(handle);
  handle.onpointerdown = (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    handle.classList.add("drag");
  };
  let moveFrame = 0;
  handle.onpointermove = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    const value = side === "left" ? e.clientX : innerWidth - e.clientX;
    settings[widthKey] = Math.max(220, Math.min(520, value));
    document.documentElement.style.setProperty(
      side === "left" ? "--sidebar" : "--inspector-width",
      settings[widthKey] + "px",
    );
    if (moveFrame) return;
    moveFrame = requestAnimationFrame(() => {
      moveFrame = 0;
      fitPanels();
      handle.setAttribute("aria-valuenow", settings[widthKey]);
    });
  };
  const endResize = (e) => {
    const dragging = handle.classList.contains("drag");
    handle.classList.remove("drag");
    if (e && handle.hasPointerCapture(e.pointerId)) {
      handle.releasePointerCapture(e.pointerId);
    }
    if (dragging) applyPanelLayout();
  };
  handle.onpointerup = endResize;
  handle.onpointercancel = endResize;
}
window.addEventListener("pagehide", saveView);
async function recoveryDialog() {
  const records = await recoveryList();
  if (!records.length) {
    toast("没有未保存的恢复草稿");
    return;
  }
  modal(
    "恢复未保存的编辑",
    `<label>选择草稿<select id="recovery-session">${records.map((r) => `<option translate="no" value="${esc(r.sessionId)}">${esc(r.name || "未命名")} · ${esc(new Date(r.savedAt).toLocaleString())}</option>`).join("")}</select></label><p>恢复前会校验原文和编辑资源；首次保存需选择输出位置。</p>`,
    [
      { text: "稍后", run: closeModal },
      {
        text: "删除所选草稿",
        run: async () => {
          await recoveryStore(null, $("#recovery-session").value);
          closeModal();
          if ((await recoveryList()).length) await recoveryDialog();
        },
      },
      {
        text: "恢复编辑",
        primary: true,
        run: async () => {
          const saved = await recoveryRead($("#recovery-session").value);
          if (!saved) throw Error("草稿已不存在");
          closeModal();
          if (S.pdf && !(await confirmDiscard())) return;
          recoveryReady = false;
          try {
            let composed = null;
            if (saved.state.nativeEdits?.length || saved.state.ocr?.length)
              composed = new Uint8Array(
                (
                  await nativeRequest({
                    command: "apply",
                    bytes: saved.bytes,
                    edits: saved.state.nativeEdits || [],
                    ocr: saved.state.ocr || [],
                  })
                ).bytes,
              );
            const opened = await loadPDF(
              saved.bytes,
              saved.name,
              null,
              saved.state,
              composed,
            );
            if (!opened) return;
            S.sessionId = saved.sessionId || S.sessionId;
            setDirty(true);
            rebuild();
            if (saved.view) await surface.refresh(saved.view);
            if (saved.flowDraft) {
              S.pendingFlowDraft = saved.flowDraft;
              await surface.go(saved.flowDraft.page);
              S.page = saved.flowDraft.page;
              await nativeUI.flowDialog();
            }
          } finally {
            recoveryReady = true;
            if (S.bytes !== saved.bytes) void releaseSource(saved.bytes);
            scheduleRecovery();
          }
        },
      },
    ],
  );
}
guarded(async () => {
  try {
    if ((!window.desktop?.offerRecovery || await window.desktop.offerRecovery()) && (await recoveryList()).length) await recoveryDialog();
  } finally {
    recoveryReady = true;
  }
});
// Local regression harness exports. No IPC or network access is added.
export { S, surface, commit };

// Resolve an on-page draft before document mutations launched from a toolbar.
document.addEventListener(
  "click",
  (e) => {
    const b = e.target.closest("[data-action]");
    if (!b || !S.flowEdit?.editing || b.disabled) return;
    const a = b.dataset.action;
    if (
      [
        "flow-edit",
        "fit",
        "actual",
        "width",
        "zoom-in",
        "zoom-out",
        "theme",
        "fullscreen",
        "focus-reading",
        "toggle-bookmarks",
        "toggle-inspector",
      ].includes(a)
    )
      return;
    e.preventDefault();
    e.stopImmediatePropagation();
    guarded(async () => {
      await S.flowEdit?.flush();
      await S.imageEdit?.flush();
      await (actions[a] || (() => {}))();
    });
  },
  true,
);

// Overflow menu & view-options popover support outside-click close and keyboard traversal.
document.addEventListener("click", (e) => {
  const menu = document.querySelector(".more-tools");
  if (menu?.open && (!menu.contains(e.target) || e.target.closest(".more-tools-menu button")))
    menu.open = false;
  const viewOpts = document.querySelector(".view-options");
  if (viewOpts?.open && !viewOpts.contains(e.target))
    viewOpts.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  const menu = document.querySelector(".more-tools");
  if (menu?.contains(e.target) && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
    if(e.target.matches('input') && ['Home','End'].includes(e.key))return;
    e.preventDefault();
    e.stopPropagation();
    menu.open = true;
    const buttons = [...menu.querySelectorAll("button:not(:disabled):not([hidden])")];
    const at = buttons.indexOf(document.activeElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1
      : at < 0 ? (e.key === "ArrowUp" ? buttons.length - 1 : 0)
      : (at + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
  if (e.key === "Escape") {
    if (menu?.open) {
      menu.open = false;
      menu.querySelector("summary").focus();
    }
    const viewOpts = document.querySelector(".view-options");
    if (viewOpts?.open) {
      viewOpts.open = false;
      viewOpts.querySelector("summary")?.focus();
    }
  }
});

async function openIncoming(f) {
  if (S.busy) {
    if (f.large) await window.desktop.largeRelease(f.handle);
    return;
  }
  if (f.large) {
    if (largeWorkspace) {
      await window.desktop.largeRelease(f.handle);
      throw Error("请先关闭大文件工作区");
    }
    await openLargeWorkspace(f, {
      originalDirty: !!(S.dirty || S.flowDraftDirty),
      confirmDiscard: (text) => confirmDialog("关闭大文件", text, "丢弃并关闭"),
      onReady: (workspace) => {
        largeWorkspace = workspace;
      },
      onClose: () => {
        largeWorkspace = null;
      },
    });
    return true;
  }
  if (f.handle && f.handle === S.handle) {
    toast("此文档已打开");
    return;
  }
  if (await confirmDiscard()) return loadPDF(f.bytes, f.name, f.handle);
  return false;
}
installDropOpen({
  open: openIncoming,
  openMany: window.desktop?.dropDocuments,
  toast,
  isBusy: () => S.busy || !!document.querySelector("dialog[open]"),
});
import {installDocumentTabs} from "./document-tabs.mjs";
installDocumentTabs({
  open: openIncoming, toast,
  destination:async request=>{
    if(S.busy||!S.pdf||largeWorkspace){
      toast("文档已打开，当前无法自动跳转");return false;
    }
    const pdf=S.pdf;
    const target=await rpc("remoteDestination",request);
    if(S.pdf!==pdf)return false;
    if(!target){toast("关联文件中找不到该跳转目标");return false;}
    await jump({target});return true;
  },
  confirmClose: async () => {
    if (S.busy || largeWorkspace?.isBusy()) { toast("正在处理文档，请完成后关闭"); return false; }
    if (largeWorkspace && !await largeWorkspace.close()) return false;
    if (!await confirmDiscard(true)) return false;
    saveView();
    clearTimeout(recoveryTimer);
    recoveryPending.delete(S.sessionId);
    await recoveryChain;
    await recoveryStore(null,S.sessionId);
    return true;
  },
});
// Acknowledgement follows complete renderer initialization, not process spawn.
// A background or occluded window may not receive an animation frame. Confirm
// initialization independently of painting so successful updates do not time out.
window.desktop?.updateStarted?.().catch(() => {});

import {installAI} from './ai-ui.mjs';
import {installPrinting} from './printing.mjs';
const printRange=installPrinting({S,pdfjs,session:documentSession,exportPDF:async()=>{await S.flowEdit?.flush();await S.imageEdit?.flush();return rpc('save',await buildExportSnapshot(S,settings,documentSession));}});
const aiUI=installAI({
  S,surface,commit,writeFile,saveProject,session:documentSession,
  readComments:cursor=>rpc("comments",cursor),paintComments:renderMarks,
  getViewContext:()=>surface.context(),getLargeDocument:()=>largeWorkspace,
  replaceDocument:async bytes=>{
    const ok=await loadPDF(bytes,S.name);
    if(ok){setDirty(true);toast('页面整理已应用到当前文档；保存时写入文件');}
    return ok;
  },
  applyContent:async(edits,ocr)=>{
    await refreshNative(edits,ocr);
    commit(clone(S.nodes),{nativeEdits:edits,ocr});
  },
  exportPDF:async()=>rpc('save',await buildExportSnapshot(S,settings,documentSession)),
  undo:()=>restoreHistory('undo'),redo:()=>restoreHistory('redo'),
});
import {installWindowChrome} from './window-chrome.mjs';
installWindowChrome().catch(console.error);

// ── Page reading tone (view-only; never modifies PDF bytes) ──
function applyPageTone(tone) {
  const valid = ["default", "warm", "soft", "dark"].includes(tone) ? tone : "default";
  document.documentElement.dataset.pageTone = valid;
  try { localStorage.setItem("folio-page-tone", valid); } catch {}
  for (const b of document.querySelectorAll("[data-page-tone]"))
    b.setAttribute("aria-pressed", String(b.dataset.pageTone === valid));
}
{
  let savedTone = "default";
  try { savedTone = localStorage.getItem("folio-page-tone") || "default"; } catch {}
  applyPageTone(savedTone);
  document.querySelector(".view-tone-seg")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-page-tone]");
    if (b) applyPageTone(b.dataset.pageTone);
  });
}

// ── Enhanced findbar toggles & clickable snippet results ──
for (const id of ["find-case", "find-regex", "find-word"]) {
  const btn = $("#" + id);
  if (btn) btn.onclick = () => {
    btn.setAttribute("aria-pressed", String(btn.getAttribute("aria-pressed") !== "true"));
    if ($("#find-text").value.trim()) guarded(searchText);
  };
}
$("#find-results").addEventListener("contextmenu", (e) => {
  const item = e.target.closest("[data-hit-index]") ||
    (e.target === e.currentTarget && !e.button && e.currentTarget.querySelector('[aria-selected="true"]'));
  if (!item) return;
  const index = +item.dataset.hitIndex, h = S.hits[index];
  if (!h) return;
  const line = (x) => `p.${x.page}\t${(x.snippet || "").replace(/\s+/g, " ")}`;
  contextMenu(e, [
    ["转到此处", () => jumpToHit(index)],
    null,
    ["复制匹配文字", () => copyPageText(h.match || "")],
    ["复制所在片段", () => copyPageText((h.snippet || "").replace(/^…|…$/g, ""))],
    ["复制全部结果", () => copyPageText(S.hits.map(line).join("\n"))],
    null,
    ["从匹配创建书签", () => createBookmark("after", { page: h.page, text: (h.match || "").replace(/\s+/g, " ").trim().slice(0, 120), point: [h.x, h.y] })],
  ]);
});
// ── Floating text-selection quick annotation bar ──
{
  const qb = $("#selection-quickbar");
  const hideQuickbar = () => { if (qb) qb.hidden = true; };
  const addSelectionAnnotations = (type, color, opacity = 0.35) => {
    const sel = window.getSelection();
    if (!sel?.rangeCount || sel.isCollapsed || !S.pdf) return;
    const range = sel.getRangeAt(0);
    const added = [];
    for (const [page, entry] of [...surface.entries].sort(([a], [b]) => a - b)) {
      if (!entry.viewport || !range.intersectsNode(entry.text)) continue;
      const bounds = entry.shell.getBoundingClientRect();
      const { text, bands } = selectedPageBands(range, entry.text, bounds);
      for (const band of bands) {
        const a = entry.viewport.convertToPdfPoint(band.left - bounds.left, band.top - bounds.top);
        const b = entry.viewport.convertToPdfPoint(band.right - bounds.left, band.bottom - bounds.top);
        added.push({
          id: uid(), page, type, text, color, opacity,
          rect: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])],
          width: type === "highlight" ? 2 : 1.5, dash: "solid",
        });
      }
    }
    if (!added.length) return;
    commit(S.nodes, { annotations: [...S.annotations, ...added] });
    sel.removeAllRanges();
    hideQuickbar();
    renderMarks();
    toast(type === "highlight" ? "已添加高亮批注（可撤销）" : type === "underline" ? "已添加下划线批注（可撤销）" : "已添加删除线批注（可撤销）");
  };
  qb?.addEventListener("pointerdown", (e) => e.preventDefault());
  qb?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-sq]");
    if (!btn) return;
    const act = btn.dataset.sq;
    if (act === "highlight") addSelectionAnnotations("highlight", btn.dataset.color || "#f4d03f", 0.36);
    else if (act === "underline") addSelectionAnnotations("underline", "#165ddb", 0.95);
    else if (act === "strikeout") addSelectionAnnotations("strikeout", "#c9372c", 0.95);
    else if (act === "bookmark") {
      const sel = surface.selection();
      hideQuickbar();
      if (sel) createBookmark("after", sel);
    } else if (act === "heading") {
      const sel=surface.selection();
      hideQuickbar();
      if(sel)guarded(()=>generateFromSelection(sel));
    } else if (act === "copy") {
      const sel = surface.selection();
      hideQuickbar();
      if (sel) guarded(() => copyPageText(sel.text));
    }
  });
  $("#canvas-host")?.addEventListener("pointerup", (e) => {
    if (
      !qb ||
      !S.pdf ||
      S.busy ||
      surface.hand ||
      document.body.classList.contains("page-edit-mode") ||
      document.body.classList.contains("image-edit-mode") ||
      document.body.classList.contains("object-select-mode") ||
      e.button !== 0
    ) {
      hideQuickbar();
      return;
    }
    requestAnimationFrame(() => {
      const sel = window.getSelection();
      if (!sel?.rangeCount || sel.isCollapsed || !sel.toString().trim()) {
        hideQuickbar();
        return;
      }
      const range = sel.getRangeAt(0);
      const pageEl = (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement)?.closest(".pdf-page");
      if (!pageEl) { hideQuickbar(); return; }
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) { hideQuickbar(); return; }
      qb.hidden = false;
      const w = qb.offsetWidth || 300, h = qb.offsetHeight || 36;
      const left = Math.max(12, Math.min(window.innerWidth - w - 12, rect.left + rect.width / 2 - w / 2));
      const top = rect.top - h - 10 > 64 ? rect.top - h - 10 : Math.min(window.innerHeight - h - 48, rect.bottom + 10);
      qb.style.left = left + "px";
      qb.style.top = top + "px";
    });
  });
  $("#canvas-host")?.addEventListener("scroll", hideQuickbar, { passive: true });
  document.addEventListener("pointerdown", (e) => {
    if (qb && !qb.hidden && !qb.contains(e.target)) hideQuickbar();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideQuickbar(); });
}

// ── Welcome screen Recent Documents ──
async function renderWelcomeRecents() {
  const host = $("#welcome-recents"), listEl = $("#welcome-recents-list");
  if (!host || !listEl || !window.desktop?.recentFiles) return;
  try {
    const items = await window.desktop.recentFiles();
    host.hidden = !items?.length;
    if (!items?.length) { listEl.replaceChildren(); return; }
    const fmtSize = (bytes) => !bytes ? "" : bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";
    const frag = document.createDocumentFragment();
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "recent-row";
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "recent-open";
      openBtn.title = item.path;
      openBtn.innerHTML = `${icon("file")}<span class="recent-info"><strong translate="no"></strong><small translate="no"></small></span><span class="recent-size"></span>`;
      openBtn.querySelector("strong").textContent = item.name;
      openBtn.querySelector("small").textContent = item.dir || "";
      openBtn.querySelector(".recent-size").textContent = fmtSize(item.size);
      openBtn.onclick = () => guarded(async () => {
        if (window.desktop?.openDocumentPaths) await window.desktop.openDocumentPaths([item.path]);
      });
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "recent-remove";
      delBtn.title = t("从最近记录移除");
      delBtn.setAttribute("aria-label", delBtn.title + " · " + item.name);
      delBtn.innerHTML = icon("close");
      delBtn.onclick = (e) => {
        e.stopPropagation();
        window.desktop?.removeRecentFile?.(item.path).then(renderWelcomeRecents).catch(() => {});
      };
      row.oncontextmenu = (e) =>
        contextMenu(e, [
          ["打开", () => window.desktop?.openDocumentPaths?.([item.path])],
          ["复制文件路径", () => copyPageText(item.path)],
          null,
          ["从最近记录移除", () => window.desktop?.removeRecentFile?.(item.path).then(renderWelcomeRecents)],
        ]);
      row.append(openBtn, delBtn);
      frag.append(row);
    }
    listEl.replaceChildren(frag);
    workspace.filterRecents();
  } catch {
    host.hidden = true;
  }
}
$("#welcome-recents-clear")?.addEventListener("click", () => {
  window.desktop?.removeRecentFile?.("*").then(renderWelcomeRecents).catch(() => {});
});
const workspace = installWorkspace({ S, settings, actions, goPage, guarded, getSidebar: () => thumbnailSidebar });
installBookmarkPresets({S,session:documentSession,surface,actions,add:createBookmark,guarded,modal,closeModal,choose,writeFile,toast});
void renderWelcomeRecents();
installTextContextMenu({ guard: guarded });

// ── Left Sidebar Page Thumbnail Mode ──
commentSidebar = installCommentSidebar({
  S, rpc, guarded, edit:annotateDialog, reply:replyToComment, copy:copyPageText,
  navigate: row => surface.go(row.page, {
    mode:"XYZ", args:[Math.min(row.rect[0],row.rect[2])-24,Math.max(row.rect[1],row.rect[3])+48,null],
  }),
});
thumbnailSidebar = installThumbnailSidebar({
  S,
  surface,
  onModeChange: () => commentSidebar.sync(true),
  goPage,
  contextMenu,
  actions,
  guarded,
  createBookmark,
  setRangeMark: (which, page) => {
    if (which === "start") {
      S.rangeStart = page;
      toast(`范围起点：第 ${page} 页`);
    } else {
      S.rangeEnd = page;
      toast(`范围终点：第 ${page} 页`);
    }
  },
});

commentSidebar.sync(true);

// ── Global Command Palette (Ctrl+Shift+P) ──
installCommandPalette({
  S, actions, guarded, settings, goPage, openUtility: aiUI?.openUtility,
  async goBookmark(node) {
    if (!node.target.page) return jump(node);
    selectNode(node.id);
    reveal(node.id);
    await jump(node);
  },
});
