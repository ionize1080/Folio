import { icon } from "./icons.mjs";
import { t } from "./i18n.mjs";

// A bounded projection keeps even a six-figure outline out of the DOM.
// All labels, including bookmark titles, are inserted as text below.
export function navigationMatches(query, nodes, pageCount, limit = 60, labels = null) {
  const input = query.trim();
  if (/^[0-9]+$/.test(input)) {
    const page = Number(input);
    return page >= 1 && page <= pageCount ? [{ page }] : [];
  }
  if (input.startsWith(":")) {
    const needle = input.slice(1).trim().toLowerCase();
    if (!needle || !Array.isArray(labels) || !labels.length) return [];
    const hits = [];
    for (let i = 0; i < Math.min(labels.length, pageCount); i++) {
      const lbl = String(labels[i] || "");
      if (lbl && lbl.toLowerCase() === needle) hits.push({ page: i + 1, label: lbl });
      if (hits.length >= limit) break;
    }
    return hits;
  }
  if (!input.startsWith("#")) return null;
  const words = input.slice(1).toLowerCase().split(/\s+/).filter(Boolean);
  const matches = [];
  for (const node of nodes) {
    if (!node.target?.page) continue;
    const label = node.title.toLowerCase();
    if (!words.every(word => label.includes(word))) continue;
    matches.push({ page: node.target.page, node });
    if (matches.length >= limit) break;
  }
  return matches;
}

export function installCommandPalette({ S, actions, guarded, goPage, goBookmark, settings, openUtility }) {
  let dialog = null;

  function collectCommands() {
    const items = [];
    const seen = new Set();
    const add = (id, label, group, run, { shortcut = "", doc = false, symbol = "sliders", keywords = "" } = {}) => {
      if (seen.has(id)) return;
      seen.add(id);
      const localLabel = t(label);
      const localGroup = t(group);
      items.push({
        id,
        label,
        group,
        run,
        shortcut: settings.shortcuts[id] ?? shortcut,
        doc,
        symbol,
        search: `${label} ${localLabel} ${group} ${localGroup} ${id} ${keywords}`.toLowerCase(),
      });
    };

    const clickEl = (sel) => () => {
      const el = document.querySelector(sel);
      if (!el || el.disabled) throw Error("当前状态下不可用");
      el.click();
    };

    add("open", "打开 PDF 或工作工程", "文件", () => actions.open?.(), { shortcut: "Ctrl+O", symbol: "folder", keywords: "open file pdf folio" });
    add("save", "保存当前文档", "文件", () => actions.save?.(), { shortcut: "Ctrl+S", doc: true, symbol: "save", keywords: "save" });
    add("save-as", "另存为新 PDF", "文件", () => actions["save-as"]?.(), { shortcut: "Ctrl+Shift+S", doc: true, symbol: "save-as", keywords: "save as export copy" });
    add("save-project", "保存 .folio 工作工程", "文件", clickEl("#save-project, [data-action=save-project]"), { doc: true, symbol: "save", keywords: "project folio" });
    add("print", "打印 / 小册子 / 多页讲义", "文件", clickEl("#print-document"), { shortcut: "Ctrl+P", doc: true, symbol: "print", keywords: "print booklet nup" });
    add("find", "全文搜索", "阅读", () => actions.find?.(), { shortcut: "Ctrl+F", doc: true, symbol: "search", keywords: "find search text" });
    add("goto", "跳转到指定页", "阅读", () => actions.goto?.(), { shortcut: "Ctrl+Shift+N", doc: true, symbol: "page-target", keywords: "goto page jump" });
    add("view-back", "返回上一视图", "阅读", () => actions.back?.(), { shortcut: "Alt+Left", doc: true, symbol: "back", keywords: "back history previous view" });
    add("view-forward", "前进下一视图", "阅读", () => actions.forward?.(), { shortcut: "Alt+Right", doc: true, symbol: "chevron-right", keywords: "forward history next view" });
    add("toggle-thumbnails", "页面缩略图", "阅读", () => actions["toggle-thumbnails"]?.(), { shortcut: "Ctrl+T", symbol: "thumbs", keywords: "thumbnails sidebar pages preview" });
    add("toggle-bookmarks", "切换书签侧栏", "阅读", () => actions["toggle-bookmarks"]?.(), { shortcut: "Ctrl+B", symbol: "bookmark", keywords: "sidebar outline" });
    add("toggle-inspector", "切换属性侧栏", "阅读", () => actions["toggle-inspector"]?.(), { shortcut: "Ctrl+`", symbol: "sidebar-right", keywords: "inspector properties" });
    add("focus-reading", "专注阅读", "阅读", () => actions["focus-reading"](), { shortcut: "F8", doc: true, symbol: "expand", keywords: "focus reading" });
    add("recover", "恢复草稿", "文件", () => actions.recover(), { symbol: "history", keywords: "restore recover drafts" });
    add("office-import", "文件转 PDF", "文件", clickEl("#office-import"), { symbol: "file", keywords: "office convert word" });
    add("web-pdf", "网页转 PDF", "文件", clickEl("#web-pdf"), { symbol: "globe", keywords: "web html" });
    add("theme", "切换明暗外观", "视图", () => actions.theme?.(), { symbol: "sun", keywords: "dark light theme mode" });
    add("tone-default", "页面色调：原色纸张", "视图", () => actions["page-tone"]?.("default"), { symbol: "book", keywords: "tone white paper" });
    add("tone-warm", "页面色调：暖色护眼纸", "视图", () => actions["page-tone"]?.("warm"), { symbol: "book", keywords: "tone warm sepia eye care" });
    add("tone-dark", "页面色调：智能暗色反色", "视图", () => actions["page-tone"]?.("dark"), { symbol: "book", keywords: "tone dark night invert" });

    add("flow-edit", "页面文字与段落编辑", "编辑", () => actions["flow-edit"]?.(), { doc: true, symbol: "text", keywords: "edit text paragraph" });
    add("edit-image", "原位编辑图片（色阶 / 曲线 / 裁剪）", "编辑", () => actions["edit-image"]?.(), { doc: true, symbol: "image-edit", keywords: "image adjust crop curve" });
    add("edit-content", "编辑页面对象", "编辑", () => actions["edit-content"]?.(), { doc: true, symbol: "cursor", keywords: "objects select" });
    add("annotate", "添加页面批注", "编辑", () => actions.annotate?.(), { doc: true, symbol: "pen", keywords: "annotate highlight note ink" });
    add("table-structure", "表格结构与导出 CSV / XLSX", "编辑", () => actions["table-structure"]?.(), { doc: true, symbol: "table", keywords: "table excel csv" });
    add("font-tools", "字体工作台", "编辑", clickEl("#font-tools"), { symbol: "text-lines", keywords: "font glyph unicode" });
    add("text-outlines", "文本转曲", "编辑", () => actions["text-outlines"]?.(), {doc:true, symbol:"text-outline",keywords:"outlines convert text paths curves 文字转曲 字体 轮廓 路径"});
    add("ocr", "离线 OCR 识别与校对", "OCR", () => actions.ocr?.(), { doc: true, symbol: "scan", keywords: "ocr scan searchable" });
    add("ocr-preview", "切换 OCR 文字层预览", "OCR", () => actions["ocr-preview"]?.(), { doc: true, symbol: "text-lines", keywords: "ocr preview" });

    add("generate", "多级规则 · 自动生成书签", "书签", () => actions.generate?.(), { doc: true, symbol: "auto-bookmark", keywords: "auto bookmark regex rules" });
    add("smart-toc", "智能目录识别", "书签", () => actions["smart-toc"]?.(), { doc: true, symbol: "contents", keywords: "toc smart table of contents" });
    add("bookmark-qc", "书签统计与质量检查", "书签", clickEl("#bookmark-qc"), { doc: true, symbol: "bookmark-qc", keywords: "qc audit repair links" });
    add("bookmark-sort", "排序书签", "书签", clickEl("#bookmark-sort"), { doc: true, symbol: "bookmark-sort", keywords: "sort bookmarks" });
    add("bookmark-every", "每 N 页生成书签", "书签", clickEl("#bookmark-every"), { doc: true, symbol: "bookmark-interval", keywords: "every interval bookmark" });
    for (const [key,name,keywords] of [
      ["tools","从标记生成","bookmark from highlights comments links 书签工具 高亮 批注 标题 检索词"],
      ["toc","创建目录页","contents bookmark table of contents"],
      ["chapters","封面与页边标题","chapter cover pages title insert bookmark 章节封面 扉页"],
      ["page-titles","在正文页印书签标题","print bookmark titles header footer 页眉 页脚 页边标题"],
      ["master","跨文件总目录","master table of contents bookmark portfolio 多文档"],
      ["binding","跨文件导航","bind link PDF collection common bookmarks 共同书签 批量 关联 文件夹"],
      ["plain","转为普通书签","normalize bookmark icons double Acrobat structure element SE 图标 结构书签 双书签 统一"],
      ["targets","转换跳转目标","named destinations 命名目标"],
      ["number","分级编号","bookmark number"],
      ["bates","提取贝茨编号","Bates number stamp footer header bookmark title 页眉 页脚 编号 证据"],
      ["auto","正文标题识别","detect automatic headings chapters from text OCR bookmark layout 自动生成书签 正文 大纲 章节 层级"],
      ["proof","校对标题","bookmark spelling check proofread title punctuation 拼写检查 书签标题 标点 校对"],
      ["organize","整理层级","bookmark reverse index invert swap levels sort merge adjacent append child titles flatten 反向索引 层级互换 同级排序 合并同名 追加子标题 展平层级 扁平化"],
      ["match","书签关联文件","link bookmarks to files match names folder 关联文件 外部文件 指定文件"],
      ["presets","常用书签标题","quick bookmark page templates favorites 书签模板 常用标题"],
      ["presets-edit","管理常用书签标题","edit save bookmark presets titles 管理模板 常用标题"],
      ["from-files","从文件和文件夹新建书签","create bookmarks files folders directory 生成书签 文件夹目录 子文件夹"],
      ["web-links","文件链接转网址","bookmark convert external file links launch remote URI URL 网页 替换路径 跨文件"],
      ["links","标题转链接","bookmark links"],
      ["order-pages","按书签排页","sort pages reorder chapters drag 移动章节"],
      ["pages","提取与删除页面","extract pages by bookmark highlight comment annotation 从书签 批注 高亮 提取页"],
      ["remove-pages","删除书签及对应页","delete bookmarked pages remove chapters 删除章节"],
      ["print","打印章节","print section chapter bookmark"],
      ["print-list","打印书签清单","print bookmarks outline list hierarchy export PDF 缩进列表 书签目录"],
      ["reading","书签偏好","bookmark style size zoom"],
    ])add("bookmark-"+key,name,"书签",()=>actions["bookmark-"+key]?.(),{doc:true,symbol:"bookmark",keywords});
    add("calibrate", "按标题校准书签目标", "书签", () => actions.calibrate?.(), { doc: true, symbol: "crosshair", keywords: "calibrate target" });
    add("calibrate-pages", "逐条校准目录页码", "书签", () => actions["calibrate-pages"]?.(), { doc: true, symbol: "page-target", keywords: "calibrate pages" });
    add("whitespace", "批量调整跳转留白", "书签", () => actions.whitespace?.(), { doc: true, symbol: "spacing", keywords: "whitespace margin offset" });
    add("batch", "书签批量规则（查找替换 / 样式）", "书签", () => actions.batch?.(), { doc: true, symbol: "rules", keywords: "batch replace" });
    add("exchange", "书签导入 / 导出（PDF、XML、TXT 等）", "书签", () => actions.exchange?.(), { doc: true, symbol: "exchange", keywords: "import export xcbkm pdf-xchange autobookmark xml csv excel json txt html" });

    add("page-organizer", "组织页面（排序 / 旋转 / 插入 / 裁剪）", "组织", clickEl("#page-organizer"), { doc: true, symbol: "page-grid", keywords: "organize reorder rotate crop" });
    add("insert-blank-page", "插入空白页", "组织", clickEl("#insert-blank-page"), { doc: true, symbol: "new-page", keywords: "blank page" });
    add("document-assembly", "多格式合并 / 拆分 PDF", "组织", clickEl("#document-assembly"), { symbol: "merge-pages", keywords: "merge split combine" });
    add("export-word", "导出 Word (DOCX)", "导出", clickEl("#export-word"), { doc: true, symbol: "word", keywords: "word docx convert" });
    add("export-excel", "导出 Excel (XLSX)", "导出", clickEl("#export-excel"), { doc: true, symbol: "excel", keywords: "excel xlsx table" });
    add("document-utilities", "文档工具（压缩 / 加密 / PDF/A / 表单）", "工具", clickEl("#document-utilities"), { doc: true, symbol: "file", keywords: "compress encrypt pdfa pdfx form" });
    if (openUtility) {
      add("redact", "密文涂黑与脱敏", "保护", () => openUtility("redact"), { doc: true, symbol: "redact", keywords: "redact sanitize pii mask privacy" });
      add("attachments", "PDF 附件与关联文件管理", "文档", () => openUtility("attachments"), { doc: true, symbol: "paperclip", keywords: "attachments embedded files af" });
      add("page-labels", "编排逻辑页码标签", "文档", () => openUtility("page-labels"), { doc: true, symbol: "tag", keywords: "page labels roman numbering" });
      add("viewer-preferences", "设置文档初始视图", "文档", () => openUtility("viewer-preferences"), { doc: true, symbol: "layout", keywords: "viewer preferences initial view layout direction r2l" });
      add("annotations-report", "批注汇总与导出", "阅读", () => openUtility("annotations-report"), { doc: true, symbol: "chat", keywords: "annotations comments summary export markdown csv" });
      add("signatures", "检查数字签名与 ByteRange", "保护", () => openUtility("signatures"), { doc: true, symbol: "signature", keywords: "digital signature verify byterange" });
      add("flatten", "拼合表单与批注", "工具", () => openUtility("flatten"), { doc: true, symbol: "flatten", keywords: "flatten bake forms annotations" });
    }
    add("decrypt", "导出无密码副本", "工具", () => actions.decrypt?.(), { symbol: "unlock", keywords: "decrypt password unlock" });
    add("photo-studio", "图像创作工作室", "创作", clickEl("#photo-studio"), { symbol: "brush", keywords: "photo studio image layer" });
    add("vector-studio", "矢量创作工作室", "创作", clickEl("#vector-studio"), { symbol: "nodes", keywords: "vector svg studio" });
    add("ai", "打开 AI 助手 · Chatbox", "工具", clickEl(".folio-ai-open"), { symbol: "spark", keywords: "ai chatbox assistant" });
    add("settings", "偏好设置", "设置", () => actions.settings?.(), { shortcut: "Ctrl+K", symbol: "settings", keywords: "settings preferences" });
    add("shortcuts", "自定义快捷键", "设置", () => actions.shortcuts?.(), { symbol: "sliders", keywords: "shortcuts keybindings" });

    const desktopOnly = new Set(["print", "office-import", "web-pdf", "font-tools", "ai", "document-assembly", "photo-studio", "vector-studio", "save-project", "export-word", "export-excel", "document-utilities", "page-organizer", "insert-blank-page", "redact", "attachments", "page-labels", "viewer-preferences", "annotations-report", "signatures", "flatten"]);
    return items.filter(item => (!item.doc || S.pdf) && (!desktopOnly.has(item.id) || window.desktop?.aiOpen)
      && (!["bookmark-binding","bookmark-master","bookmark-match","bookmark-from-files"].includes(item.id) || window.desktop?.contentsBundle)
      && (item.id !== "focus-reading" || !document.querySelector('[data-action="focus-reading"]').hidden));
  }

  function openPalette() {
    if (dialog) { closePalette(); return; }
    if (document.querySelector("dialog[open]")) return;
    const all = collectCommands();
    dialog = document.createElement("dialog");
    dialog.className = "command-palette-dialog";
    dialog.setAttribute("aria-label", "命令面板");
    dialog.innerHTML = `<div class="cmd-search">${icon("search")}<input type="search" id="cmd-input" role="combobox"
      aria-autocomplete="list" aria-controls="cmd-list" aria-expanded="true" autocomplete="off" aria-label="搜索命令"><kbd>Esc</kbd></div>
      <div id="cmd-list" class="cmd-list" role="listbox" aria-label="匹配命令"></div>
      <div class="cmd-foot"><span>↑ ↓ 选择</span><span>Enter 执行</span><span role="status"></span></div>`;
    document.body.append(dialog);
    const input = dialog.querySelector("#cmd-input");
    const list = dialog.querySelector(".cmd-list");
    const status = dialog.querySelector('[role="status"]');
    input.placeholder = S.pdf ? "查找命令，输入页码或 #书签标题" : "输入命令名称、功能或关键词…";
    let matches = [], active = -1;
    function select(index, scroll = true) {
      if (!matches.length || active === index) return;
      list.children[active]?.setAttribute("aria-selected", "false");
      active = (index + matches.length) % matches.length;
      const option = list.children[active];
      option.setAttribute("aria-selected", "true");
      input.setAttribute("aria-activedescendant", option.id);
      if (scroll) option.scrollIntoView({ block: "nearest" });
    }
    function render() {
      const query = input.value.trim().toLowerCase();
      const navigation = S.pdf ? navigationMatches(query, S.nodes, S.info.pageCount, 61, S.labels) : null;
      if (navigation) {
        matches = navigation.slice(0, 60).map(({ page, node, label }) => ({
          symbol: node ? "bookmark" : "page-target",
          label: node ? node.title : label ? `${t("转到第 {0} 页", [page])} (${label})` : t("转到第 {0} 页", [page]),
          group: node ? "p. " + page : t("阅读"),
          run: () => node ? goBookmark(node) : goPage(page),
        }));
      } else {
        const terms = query.split(/\s+/);
        matches = all.filter(item => terms.every(term => item.search.includes(term)));
      }
      active = -1;
      input.removeAttribute("aria-activedescendant");
      status.textContent = !matches.length ? "没有匹配项" : navigation?.length > 60
        ? "输入更具体的书签标题可缩小范围"
        : S.pdf ? "输入页码或 # 查找书签" : "Ctrl+Shift+P 打开命令面板";
      const frag = document.createDocumentFragment();
      matches.forEach((item, idx) => {
        const option = document.createElement("div");
        option.id = "cmd-result-" + idx;
        option.className = "cmd-item";
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        option.translate = false;
        option.dataset.idx = idx;
        option.innerHTML = icon(item.symbol) + '<span class="cmd-label"></span><span class="cmd-group"></span>';
        option.querySelector(".cmd-label").textContent = navigation ? item.label : t(item.label);
        option.querySelector(".cmd-group").textContent = navigation ? item.group : t(item.group);
        if (item.shortcut) {
          const shortcut = document.createElement("kbd");
          shortcut.textContent = item.shortcut;
          option.append(shortcut);
        }
        frag.append(option);
      });
      list.replaceChildren(frag);
      list.scrollTop = 0;
      select(0, false);
    }
    function execute(idx) {
      const item = matches[idx];
      if (!item || S.busy) return;
      closePalette();
      guarded(item.run);
    }
    list.onmousemove = e => {
      const option = e.target.closest("[data-idx]");
      if (option && (e.movementX || e.movementY)) select(+option.dataset.idx, false);
    };
    list.onclick = e => {
      const option = e.target.closest("[data-idx]");
      if (option) execute(+option.dataset.idx);
    };
    input.oninput = e => { if (!e.isComposing) render(); };
    input.oncompositionend = render;
    dialog.addEventListener("keydown", e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (!["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "ArrowDown") select(active + 1);
      if (e.key === "ArrowUp") select(active - 1);
      if (e.key === "Enter") execute(active);
      if (e.key === "Escape") closePalette();
    });
    dialog.addEventListener("click", e => { if (e.target === dialog) closePalette(); });
    dialog.oncancel = e => { e.preventDefault(); closePalette(); };
    dialog.showModal();
    render();
    input.focus();
  }

  function closePalette() {
    if (!dialog) return;
    const d = dialog;
    dialog = null;
    d.close();
    d.remove();
  }

  document.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "p") {
      e.preventDefault();
      e.stopPropagation();
      openPalette();
    }
  });

  for (const trigger of document.querySelectorAll("[data-command-palette]")) {
    trigger.addEventListener("click", openPalette);
  }
  return { open: openPalette, close: closePalette };
}
