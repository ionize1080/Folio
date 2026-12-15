// ISO 32000-2:2020 commercial tools UI for Document Tools dialog.
// All document-derived values are written via textContent/DOM APIs, never HTML interpolation.
import { pageLabelPreview } from "./page-labels.mjs";
import { t } from "./i18n.mjs";
import { fromBase64 } from "./portable-state.mjs";
import { pageRange } from "./generation.mjs";

const READ_ACTIONS = new Set([
  "page-labels",
  "viewer-preferences",
  "attachments",
  "annotations-report",
  "signatures",
]);

export function isStandardsReadAction(action) {
  return READ_ACTIONS.has(action);
}

function encodeBase64(bytes) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(raw);
}

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(2)} MB`;
}

export function standardsFields(action, container, { pageCount = 1 } = {}) {
  if (action === "redact") {
    container.innerHTML =
      '<label>脱敏关键词（每行一条）<textarea data-key="redact-queries" rows="3" placeholder="输入需永久擦除的敏感词或编号，每行一条"></textarea></label>' +
      '<div class="form-grid">' +
      '<label>自定义正则（可选）<input data-key="redact-regex" placeholder="例如：CONFIDENTIAL-\\d+"></label>' +
      '<label>页码范围（可选）<input data-key="redact-pages" placeholder="全部，或 1-3,5"></label>' +
      '<label>遮盖文字（可选）<input data-key="redact-overlay" maxlength="40" placeholder="例如：已脱敏 / REDACTED"></label>' +
      '<label>遮盖颜色<input data-key="redact-color" type="color" value="#000000"></label>' +
      '</div>' +
      '<div class="dt-check-group">' +
      '<label class="dt-check"><input type="checkbox" data-key="preset-email"><span>自动识别电子邮箱</span></label>' +
      '<label class="dt-check"><input type="checkbox" data-key="preset-phone"><span>自动识别手机号</span></label>' +
      '<label class="dt-check"><input type="checkbox" data-key="preset-idcard"><span>自动识别身份证号</span></label>' +
      '<label class="dt-check"><input type="checkbox" data-key="preset-bankcard"><span>自动识别银行卡号</span></label>' +
      '<label class="dt-check"><input type="checkbox" data-key="redact-case"><span>区分大小写</span></label>' +
      '<label class="dt-check"><input type="checkbox" data-key="redact-sanitize"><span>同时清理元数据、XMP、脚本与嵌入缩略图</span></label>' +
      '</div>' +
      '<div class="dt-inline-actions"><button type="button" data-redact-preview>预览命中项</button></div>' +
      '<p class="hint">在副本中移除命中区域的文字、图像像素和矢量内容。保存后会复查匹配项，请在分享前检查副本。</p>';
  }
  if (action === "flatten") {
    container.innerHTML =
      '<div class="dt-check-group">' +
      '<label class="dt-check"><input type="checkbox" data-key="flatten-forms" checked><span>拼合交互表单字段（固化填写内容与外观）</span></label>' +
      '<label class="dt-check"><input type="checkbox" data-key="flatten-annotations" checked><span>拼合批注与标记（转为静态页面内容）</span></label>' +
      '</div>' +
      '<p class="hint">所选表单和批注将变成固定页面内容，无法再交互编辑。原文件不受影响。</p>';
  }
  if (action === "annotations-report") {
    container.innerHTML =
      '<div class="dt-check-group">' +
      '<label class="dt-check"><input type="checkbox" data-key="ann-links"><span>包含页面链接注释</span></label>' +
      '<label class="dt-check"><input type="checkbox" data-key="ann-widgets"><span>包含表单控件注释</span></label>' +
      '</div>';
  }
  if (action === "page-labels") {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = t("文档共 {0} 页。可为前言、正文和附录分别设置页码标签。", [pageCount]);
    container.append(hint);
  }
  if (action === "viewer-preferences") {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = t("设置打开 PDF 时的布局、侧栏、阅读方向和起始页。");
    container.append(hint);
  }
  if (action === "attachments") {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = t("管理嵌入附件和 PDF 2.0 关联文件（/AF）。可提取文件，或在副本中添加、移除文件。");
    container.append(hint);
  }
  if (action === "signatures") {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = t("检查签名字段、证书主体及 ByteRange 范围。此处不验证证书信任或签名真伪。");
    container.append(hint);
  }
}

export function collectRedactOptions(container, pageCount, operation = "apply") {
  const get = (k) => container.querySelector('[data-key="' + k + '"]');
  const queries = (get("redact-queries")?.value || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const presets = ["email", "phone", "idcard", "bankcard"].filter((k) => get("preset-" + k)?.checked);
  const regex = (get("redact-regex")?.value || "").trim();
  const rangeStr = (get("redact-pages")?.value || "").trim();
  const pages = rangeStr ? pageRange(rangeStr, pageCount) : undefined;
  return {
    operation,
    queries,
    presets,
    regex,
    pages,
    overlayText: (get("redact-overlay")?.value || "").trim(),
    fillColor: get("redact-color")?.value || "#000000",
    caseSensitive: !!get("redact-case")?.checked,
    sanitize: !!get("redact-sanitize")?.checked,
  };
}

export async function standardsOptions(action, container, { pageCount = 1 } = {}) {
  const get = (k) => container.querySelector('[data-key="' + k + '"]');
  if (action === "redact") return collectRedactOptions(container, pageCount, "apply");
  if (action === "flatten") {
    return {
      forms: !!get("flatten-forms")?.checked,
      annotations: !!get("flatten-annotations")?.checked,
    };
  }
  if (action === "annotations-report") {
    return {
      operation: "inspect",
      includeLinks: !!get("ann-links")?.checked,
      includeWidgets: !!get("ann-widgets")?.checked,
    };
  }
  if (action === "page-labels") return { operation: "inspect" };
  if (action === "viewer-preferences") return { operation: "inspect" };
  if (action === "attachments") return { operation: "list" };
  if (action === "signatures") return {};
  return null;
}

export function standardsResult(action, result, container, { run, writeFile, goPage, closeDialog, docName = "document.pdf", feedback, currentPage = 1 }) {
  const text = (tag, value, cls = "") => {
    const el = document.createElement(tag);
    el.textContent = value;
    if (cls) el.className = cls;
    return el;
  };
  const opBtn = (label, work, primary = false) => {
    const b = document.createElement("button");
    b.type = "button";
    if (primary) b.className = "primary";
    b.textContent = t(label);
    b.onclick = async () => {
      b.disabled = true;
      b.setAttribute("aria-busy", "true");
      feedback?.(t("正在处理…"));
      const orig = t(label);
      try {
        const r = await work();
        const msg = typeof r === "string" ? r
          : r && "saved" in r ? t(r.saved ? "已保存" : "已取消") : orig;
        if (feedback) feedback(msg);
        else b.textContent = msg;
      } catch (e) {
        if (feedback) feedback(e.message);
        else b.textContent = e.message;
      } finally {
        b.removeAttribute("aria-busy");
        b.disabled = b.dataset.invalid === "true";
      }
    };
    return b;
  };

  if (action === "redact" && ("redactedCount" in result || "totalMatches" in result)) {
    const summary = "redactedCount" in result
      ? [t("已擦除 {0} 处内容，涉及 {1} 页", [result.redactedCount,result.pagesAffected]),
         result.sanitized && t("已清理隐藏元数据"),
         result.verified ? t("未发现匹配残留") : t("发现 {0} 处可能残留", [result.residualMatches])]
         .filter(Boolean).join(" · ")
      : t("预览命中 {0} 处，涉及 {1} 页", [result.totalMatches,result.pagesAffected]);
    container.append(text("p", summary, "conversion-report"));
    if (Array.isArray(result.samples) && result.samples.length) {
      const ul = document.createElement("ul");
      ul.className = "dt-list";
      for (const s of result.samples.slice(0, 60)) {
        const li = document.createElement("li");
        li.textContent = t("第 {0} 页", [s.page]) + ` · [${s.source}] ${s.text}`;
        ul.append(li);
      }
      container.append(ul);
    }
  }

  if (action === "flatten" && "flattenedForms" in result) {
    container.append(
      text(
        "p",
        t("已拼合 {0} 个表单控件、{1} 条批注（共 {2} 页）。", [result.flattenedForms, result.flattenedAnnotations, result.pages]),
        "conversion-report",
      ),
    );
  }

  if (action === "page-labels" && Array.isArray(result.ranges)) {
    const ranges = result.ranges.length
      ? result.ranges.map((r) => ({ ...r }))
      : [{ startPage: 1, style: "D", prefix: "", start: 1 }];
    const list = document.createElement("div");
    list.className = "dt-ranges";
    const preview = text("div", "", "dt-label-preview");
    preview.setAttribute("role", "status");
    preview.setAttribute("aria-label", t("页码标签预览"));
    const hint = text("p", "", "hint dt-label-error");
    const pages = result.pages || 1;
    const addBtn = text("button", t("添加分段"));
    addBtn.type = "button";
    const saveBtn = opBtn("保存页码标签副本…", () => run({
      action: "page-labels", options: { operation: "set", ranges },
    }), true);
    const syncPreview = (active = ranges[0]) => {
      const starts = new Set(ranges.map((r) => r.startPage));
      const badPage = ranges.some((r) => !Number.isSafeInteger(r.startPage) || r.startPage < 1 || r.startPage > pages);
      const badIndex = ranges.some((r) => r.style && (!Number.isSafeInteger(r.start) || r.start < 1 || r.start > 1000000));
      const error = badPage ? "起始页超出文档页数"
        : !starts.has(1) ? "第一段须从第 1 页开始"
        : starts.size < ranges.length ? "分段起始页不能重复"
        : badIndex ? "起始序号应为 1 至 1,000,000 的整数" : "";
      addBtn.disabled = starts.size >= pages || ranges.length >= 500;
      saveBtn.dataset.invalid = String(!!error);
      saveBtn.disabled = !!error || saveBtn.hasAttribute("aria-busy");
      hint.textContent = t(error);
      hint.hidden = !error;
      preview.replaceChildren();
      if (error) return;
      const anchor = Math.max(1, active.startPage - 1);
      for (const { page, label } of pageLabelPreview(ranges, pages, anchor)) {
        const cell = text("div", "");
        if (page === active.startPage) cell.className = "is-start";
        const value = text("bdi", label.slice(0, 160) || "—");
        value.translate = false;
        value.title = label;
        cell.append(text("small", String(page)), value);
        preview.append(cell);
      }
    };
    const renderRanges = (active = ranges[0]) => {
      list.replaceChildren();
      ranges.forEach((r, idx) => {
        const row = document.createElement("div");
        row.className = "structure-row dt-range-row";
        const field = (name, control) => {
          const label = document.createElement("label");
          label.append(text("span", t(name)), control);
          row.append(label);
        };
        const sp = document.createElement("input");
        sp.type = "number";
        sp.min = 1;
        sp.max = result.pages || 100000;
        sp.value = String(r.startPage);
        sp.setAttribute("aria-label", t("起始物理页"));
        sp.oninput = () => { r.startPage = sp.valueAsNumber; syncPreview(r); };

        const st = document.createElement("select");
        st.setAttribute("aria-label", t("编号样式"));
        for (const [val, lbl] of [
          ["D", "阿拉伯数字 (1, 2, 3)"],
          ["r", "小写罗马 (i, ii, iii)"],
          ["R", "大写罗马 (I, II, III)"],
          ["A", "大写字母 (A, B, C)"],
          ["a", "小写字母 (a, b, c)"],
          ["", "仅前缀（无数字）"],
        ]) {
          st.add(new Option(t(lbl), val));
        }
        st.value = r.style ?? "D";
        st.onchange = () => {
          r.style = st.value;
          start.disabled = !r.style;
          if (!r.style && !(Number.isInteger(r.start) && r.start > 0 && r.start <= 1000000)) start.value = String(r.start = 1);
          syncPreview(r);
        };

        const pref = document.createElement("input");
        pref.type = "text";
        pref.value = r.prefix || "";
        pref.placeholder = t("前缀（如 A-）");
        pref.setAttribute("aria-label", t("标签前缀"));
        pref.maxLength = 64;
        pref.oninput = () => { r.prefix = pref.value; syncPreview(r); };

        const start = document.createElement("input");
        start.type = "number";
        start.min = 1;
        start.value = String(r.start || 1);
        start.setAttribute("aria-label", t("起始序号"));
        start.max = 1000000;
        start.disabled = !r.style;
        start.required = true;
        start.oninput = () => { r.start = start.valueAsNumber; syncPreview(r); };

        const del = document.createElement("button");
        del.type = "button";
        del.textContent = t("删除");
        del.disabled = idx === 0;
        row.addEventListener("focusin", () => syncPreview(r));
        del.onclick = () => {
          ranges.splice(idx, 1);
          renderRanges();
        };
        field("起始页", sp);
        field("编号样式", st);
        field("前缀", pref);
        field("起始序号", start);
        row.append(del);
        list.append(row);
      });
      syncPreview(active);
    };
    const bar = document.createElement("div");
    bar.className = "dt-inline-actions";
    addBtn.onclick = () => {
      const used = new Set(ranges.map((r) => r.startPage));
      let next = Math.max(...used) + 1;
      if (next > pages || !Number.isSafeInteger(next)) next = 1;
      while (used.has(next) && next <= pages) next++;
      if (next > pages) return;
      const added = { startPage: next, style: "D", prefix: "", start: 1 };
      ranges.push(added);
      renderRanges(added);
      list.lastElementChild.querySelector("input").select();
    };
    bar.append(
      addBtn, saveBtn,
      opBtn("清除自定义页码标签…", () => run({ action: "page-labels", options: { operation: "set", ranges: [] } })),
    );
    renderRanges();
    container.append(text("p", t("物理页码与标签预览"), "hint"), preview, hint, list, bar);
  }

  if (action === "viewer-preferences" && "direction" in result) {
    const grid = document.createElement("div");
    grid.className = "form-grid";
    const addSelect = (label, key, options, value) => {
      const l = document.createElement("label");
      l.textContent = t(label);
      const sel = document.createElement("select");
      sel.dataset.vpKey = key;
      for (const [v, title] of options) sel.add(new Option(t(title), v));
      sel.value = value || "";
      l.append(sel);
      grid.append(l);
      return sel;
    };
    addSelect("页面布局", "pageLayout", [
      ["", "跟随阅读器默认"],
      ["SinglePage", "单页"],
      ["OneColumn", "连续单页"],
      ["TwoColumnLeft", "双页连续（封面居左）"],
      ["TwoColumnRight", "双页连续（封面居右）"],
      ["TwoPageLeft", "双页对开（封面居左）"],
      ["TwoPageRight", "双页对开（封面居右）"],
    ], result.pageLayout);
    addSelect("打开时侧栏", "pageMode", [
      ["", "跟随阅读器默认"],
      ["UseNone", "仅显示页面"],
      ["UseOutlines", "显示书签大纲"],
      ["UseThumbs", "显示页面缩略图"],
      ["UseOC", "显示图层面板"],
      ["UseAttachments", "显示附件面板"],
      ["FullScreen", "全屏演示"],
    ], result.pageMode);
    addSelect("阅读方向", "direction", [
      ["L2R", "从左到右 (L2R)"],
      ["R2L", "从右到左 / 古籍竖排 (R2L)"],
    ], result.direction || "L2R");
    addSelect("打印缩放", "printScaling", [
      ["", "默认"],
      ["AppDefault", "应用默认"],
      ["None", "原始比例（不缩放）"],
    ], result.printScaling);

    const openLabel = document.createElement("label");
    openLabel.textContent = t("默认打开页码（留空不指定）");
    const openInput = document.createElement("input");
    openInput.type = "number";
    openInput.min = 1;
    openInput.max = result.pages || 100000;
    openInput.dataset.vpKey = "openPage";
    openInput.value = result.openPage ? String(result.openPage) : "";
    openLabel.append(openInput);
    grid.append(openLabel);

    const checks = document.createElement("div");
    checks.className = "dt-check-group";
    for (const [key, label] of [
      ["displayDocTitle", "窗口标题显示文档标题（DisplayDocTitle）"],
      ["fitWindow", "窗口适配首页大小（FitWindow）"],
      ["centerWindow", "窗口居中显示（CenterWindow）"],
      ["hideToolbar", "打开时隐藏工具栏（HideToolbar）"],
      ["hideMenubar", "打开时隐藏菜单栏（HideMenubar）"],
    ]) {
      const l = document.createElement("label");
      l.className = "dt-check";
      const inp = document.createElement("input");
      inp.type = "checkbox";
      inp.dataset.vpKey = key;
      inp.checked = !!result[key];
      const sp = document.createElement("span");
      sp.textContent = t(label);
      l.append(inp, sp);
      checks.append(l);
    }
    const saveBar = document.createElement("div");
    saveBar.className = "dt-inline-actions";
    saveBar.append(
      opBtn("保存初始视图副本…", () => {
        const opts = { operation: "set" };
        for (const el of container.querySelectorAll("[data-vp-key]")) {
          const k = el.dataset.vpKey;
          if (el.type === "checkbox") opts[k] = el.checked;
          else if (k === "openPage") opts[k] = el.value.trim() ? Number(el.value) : null;
          else opts[k] = el.value;
        }
        return run({ action: "viewer-preferences", options: opts });
      }, true),
    );
    container.append(grid, checks, saveBar);
  }

  if (action === "attachments" && Array.isArray(result.attachments)) {
    const items = result.attachments;
    container.append(text("p", items.length ? t("共 {0} 个嵌入 / 关联附件", [items.length]) : t("当前文档没有嵌入附件。"), "hint"));
    if (items.length) {
      const ul = document.createElement("ul");
      ul.className = "dt-list";
      for (const it of items) {
        const li = document.createElement("li");
        li.className = "dt-att-row";
        const labels = {
          af:t("整个文档"), page:t("页面"), "annotation-af":t("批注"),
          xobject:t("图形对象"), content:t("标记内容"), structure:t("结构元素"), dpart:t("文档部件"),
        };
        const links = (it.locations || []).map(link =>
          [labels[link.source], link.page].filter(Boolean).join(" "));
        if (it.source === "annotation") links.push(t("批注") + " · " + it.page);
        const meta = [
          it.size == null ? t("大小未知") : formatBytes(it.size),
          it.mimeType,
          it.relationship || "",
          links.join(", "),
          it.description || "",
        ].filter(Boolean).join(" · ");
        const info = document.createElement("div");
        info.translate = false;
        info.append(text("strong", it.filename), text("small", meta));
        const acts = document.createElement("div");
        acts.className = "dt-inline-actions";
        acts.append(
          opBtn("提取…", async () => {
            const res = await run({ action: "attachments", options: { operation: "extract", id: it.id }, filename: it.filename });
            return res;
          }),
          opBtn("移除并另存…", () => run({ action: "attachments", options: { operation: "remove", id: it.id } })),
        );
        li.append(info, acts);
        ul.append(li);
      }
      container.append(ul);
      if (items.length > 1) {
        container.append(opBtn("全部提取为 ZIP…", () => run({ action: "attachments", options: { operation: "extract", all: true } })));
      }
    }
    const addBox = document.createElement("div");
    addBox.className = "form-grid dt-add-attachment";
    const fileLabel = document.createElement("label");
    fileLabel.textContent = t("添加新附件（≤ 64 MB）");
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileLabel.append(fileInput);

    const relLabel = document.createElement("label");
    relLabel.textContent = t("附件用途");
    const relSel = document.createElement("select");
    for (const [v, lbl] of [
      ["Supplement", "Supplement · 补充材料"],
      ["Source", "Source · 源文件"],
      ["Data", "Data · 数据表"],
      ["Alternative", "Alternative · 替代格式"],
      ["FormData", "FormData · 表单数据"],
      ["Schema", "Schema · 数据架构"],
      ["Unspecified", "Unspecified · 未指定"],
    ]) relSel.add(new Option(t(lbl), v));
    relLabel.append(relSel);

    const location = text("label", t("关联位置"));
    const target = document.createElement("select");
    target.dataset.afTarget = "";
    target.add(new Option(t("整个文档"),"document"));
    target.add(new Option(t("指定页面"),"page"));
    if (!result.associationRequired) target.add(new Option(t("仅作为普通附件"),"none"));
    location.append(target);
    const pageLabel = text("label", t("关联页码"));
    const page = document.createElement("input");
    page.type = "number";
    page.min = 1;
    page.max = result.pages;
    page.value = String(Math.min(result.pages, Math.max(1, currentPage)));
    page.required = true;
    page.disabled = true;
    target.onchange = () => {
      page.disabled = target.value !== "page";
      relSel.disabled = target.value === "none";
      if (!page.disabled) page.select();
    };
    pageLabel.append(page);

    const descLabel = document.createElement("label");
    descLabel.textContent = t("附件说明（可选）");
    const descInput = document.createElement("input");
    descInput.type = "text";
    descInput.placeholder = t("例如：原始 Excel 数据源");
    descLabel.append(descInput);
    addBox.append(fileLabel, relLabel, location, pageLabel, descLabel);
    const embed = opBtn("嵌入附件并另存副本…", async () => {
        const f = fileInput.files?.[0];
        if (!f) throw Error(t("请先选择要嵌入的文件"));
        if (!page.reportValidity()) return;
        if (f.size > 64 * 1024 * 1024) throw Error(t("单个附件最大 64 MB"));
        const selection = { associate:target.value !== "none", page:page.disabled ? undefined : page.valueAsNumber,
          relationship:relSel.value, description:descInput.value.trim() };
        const bytes = new Uint8Array(await f.arrayBuffer());
        return run({
          action: "attachments",
          options: {
            operation: "add",
            filename: f.name,
            mimeType: f.type || undefined,
            ...selection,
            data: encodeBase64(bytes),
          },
        });
      }, true);
    fileInput.onchange = () => {
      embed.dataset.invalid = String(!fileInput.files?.length);
      embed.disabled = !fileInput.files?.length || embed.hasAttribute("aria-busy");
    };
    fileInput.onchange();
    container.append(addBox, embed);
  }

  if (action === "annotations-report" && Array.isArray(result.annotations)) {
    const items = result.annotations;
    const summaryParts = [t("共 {0} 条批注", [result.total])];
    for (const [k, v] of Object.entries(result.byType || {})) summaryParts.push(`${k}: ${v}`);
    container.append(text("p", summaryParts.join(" · "), "conversion-report"));
    const bar = document.createElement("div");
    bar.className = "dt-inline-actions";
    const filterInput = document.createElement("input");
    filterInput.type = "search";
    filterInput.placeholder = t("按作者、类型或内容筛选…");
    filterInput.setAttribute("aria-label", t("筛选批注"));
    const stem = docName.replace(/\.pdf$/i, "");
    bar.append(
      filterInput,
      opBtn("导出 Markdown…", async () => {
        const r = await run({ action: "annotations-report", options: { operation: "export", format: "md" }, filename: `${stem}-comments.md` });
        return r;
      }),
      opBtn("导出 CSV…", async () => {
        const r = await run({ action: "annotations-report", options: { operation: "export", format: "csv" }, filename: `${stem}-comments.csv` });
        return r;
      }),
    );
    const ul = document.createElement("ul");
    ul.className = "dt-list";
    const paint = () => {
      const q = filterInput.value.trim().toLowerCase();
      ul.replaceChildren();
      const filtered = items.filter((it) => !q || `${it.subtype} ${it.author} ${it.contents} ${it.subject} p${it.page}`.toLowerCase().includes(q));
      if (!filtered.length) {
        ul.append(text("li", t("没有匹配的批注。")));
        return;
      }
      for (const it of filtered.slice(0, 200)) {
        const li = document.createElement("li");
        li.className = "dt-annot-item";
        const head = document.createElement("div");
        head.className = "dt-annot-head";
        head.append(text("strong", t("第 {0} 页", [it.page]) + ` · ${it.subtype}${it.author ? " · " + it.author : ""}`));
        if (goPage) {
          const jumpBtn = document.createElement("button");
          jumpBtn.type = "button";
          jumpBtn.textContent = t("跳转");
          jumpBtn.onclick = () => {
            closeDialog?.();
            goPage(it.page);
          };
          head.append(jumpBtn);
        }
        li.append(head);
        if (it.contents || it.subject) {
          li.append(text("p", it.contents || it.subject));
        }
        if (it.modDate || it.state) {
          li.append(text("small", [it.modDate, it.state ? t("状态 {0}", [it.state]) : ""].filter(Boolean).join(" · ")));
        }
        ul.append(li);
      }
    };
    filterInput.oninput = paint;
    paint();
    container.append(bar, ul);
  }

  if (action === "signatures" && Array.isArray(result.signatures)) {
    if (!result.signatures.length) {
      container.append(text("p", t("当前文档不包含数字签名字段。"), "hint"));
    } else {
      const ul = document.createElement("ul");
      ul.className = "dt-list";
      for (const s of result.signatures) {
        const li = document.createElement("li");
        const title = [s.fieldName, s.page && t("第 {0} 页", [s.page]), s.signed ? (s.signer || t("已签名")) : t("未签署占位字段")].filter(Boolean).join(" · ");
        li.append(text("strong", title));
        if (s.signed) {
          const details = [
            s.subFilter ? t("格式 {0}", [s.subFilter]) : "",
            s.signingTime ? t("签署时间 {0}", [s.signingTime]) : "",
            s.reason ? t("原因 {0}", [s.reason]) : "",
            s.location ? t("地点 {0}", [s.location]) : "",
            s.certificateCNs?.length ? t("证书 CN {0}", [s.certificateCNs.join(", ")]) : "",
            s.byteRange
              ? (s.coversWholeFile
                ? (s.byteRangeValid ? t("ByteRange 覆盖全文且结构有效") : t("ByteRange 覆盖全文（结构需复核）"))
                : t("签名后存在 {0} 增量追加内容", [formatBytes(s.postSignedBytes)]))
              : t("缺少 ByteRange"),
          ].filter(Boolean);
          li.append(text("p", details.join(" · ")));
        }
        ul.append(li);
      }
      container.append(ul);
    }
    if (result.note) container.append(text("p", t(result.note), "hint"));
  }
}
