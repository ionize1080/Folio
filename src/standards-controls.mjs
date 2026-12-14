// ISO 32000-2:2020 commercial tools UI for Document Tools dialog.
// All document-derived values are written via textContent/DOM APIs, never HTML interpolation.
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
      '<p class="hint">按 ISO 32000-2 §12.5.6.23 彻底擦除遮盖区域内的底层文字、图像像素与矢量路径，并在保存后校验残留。原文件不受影响。</p>';
  }
  if (action === "flatten") {
    container.innerHTML =
      '<div class="dt-check-group">' +
      '<label class="dt-check"><input type="checkbox" data-key="flatten-forms" checked><span>拼合交互表单字段（固化填写内容与外观）</span></label>' +
      '<label class="dt-check"><input type="checkbox" data-key="flatten-annotations" checked><span>拼合批注与标记（转为静态页面内容）</span></label>' +
      '</div>' +
      '<p class="hint">拼合后表单与批注将不可再编辑，但可在所有阅读器与打印设备上保持完全一致的视觉呈现。</p>';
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
    hint.textContent = `文档共 ${pageCount} 页。点击「读取信息」加载或编辑逻辑页码分段（如前言 i, ii, iii，正文 1, 2, 3，附录 A-1）。`;
    container.append(hint);
  }
  if (action === "viewer-preferences") {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "点击「读取信息」查看并设置 PDF 打开时的默认布局、侧栏模式、阅读方向与起始页。";
    container.append(hint);
  }
  if (action === "attachments") {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "点击「读取信息」查看文档内嵌附件与 PDF 2.0 关联文件（/AF），支持提取、添加与移除。";
    container.append(hint);
  }
  if (action === "signatures") {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "点击「读取信息」检查数字签名字典、证书主体与 ByteRange 全文覆盖范围。";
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

export function standardsResult(action, result, container, { run, writeFile, goPage, closeDialog, docName = "document.pdf" }) {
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
    b.textContent = label;
    b.onclick = async () => {
      b.disabled = true;
      const orig = label;
      try {
        const r = await work();
        if (r && "saved" in r) b.textContent = r.saved ? "已保存" : "已取消";
        else if (r && typeof r === "string") b.textContent = r;
        else b.textContent = orig;
      } catch (e) {
        b.textContent = e.message;
      } finally {
        b.disabled = false;
      }
    };
    return b;
  };

  if (action === "redact" && ("redactedCount" in result || "totalMatches" in result)) {
    const summary = "redactedCount" in result
      ? `已永久擦除 ${result.redactedCount} 处内容（涉及 ${result.pagesAffected} 页）${result.sanitized ? "，并已清理隐藏元数据" : ""} · 残留校验：${result.verified ? "通过（0 残留）" : `发现 ${result.residualMatches} 处可能残留`}`
      : `预览命中 ${result.totalMatches} 处（涉及 ${result.pagesAffected} 页）`;
    container.append(text("p", summary, "conversion-report"));
    if (Array.isArray(result.samples) && result.samples.length) {
      const ul = document.createElement("ul");
      ul.className = "dt-list";
      for (const s of result.samples.slice(0, 60)) {
        const li = document.createElement("li");
        li.textContent = `第 ${s.page} 页 · [${s.source}] ${s.text}`;
        ul.append(li);
      }
      container.append(ul);
    }
  }

  if (action === "flatten" && "flattenedForms" in result) {
    container.append(
      text(
        "p",
        `已拼合 ${result.flattenedForms} 个表单控件、${result.flattenedAnnotations} 条批注（共 ${result.pages} 页）。`,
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
    const preview = text("p", "", "hint");
    const syncPreview = () => {
      preview.textContent = "当前前 12 页标签预览：" + (result.preview || []).slice(0, 12).join("，");
    };
    syncPreview();
    const renderRanges = () => {
      list.replaceChildren();
      ranges.forEach((r, idx) => {
        const row = document.createElement("div");
        row.className = "structure-row dt-range-row";
        const sp = document.createElement("input");
        sp.type = "number";
        sp.min = 1;
        sp.max = result.pages || 100000;
        sp.value = String(r.startPage);
        sp.setAttribute("aria-label", "起始物理页");
        sp.oninput = () => (r.startPage = Math.max(1, Number(sp.value) || 1));

        const st = document.createElement("select");
        st.setAttribute("aria-label", "编号样式");
        for (const [val, lbl] of [
          ["D", "阿拉伯数字 (1, 2, 3)"],
          ["r", "小写罗马 (i, ii, iii)"],
          ["R", "大写罗马 (I, II, III)"],
          ["A", "大写字母 (A, B, C)"],
          ["a", "小写字母 (a, b, c)"],
          ["", "仅前缀（无数字）"],
        ]) {
          st.add(new Option(lbl, val));
        }
        st.value = r.style ?? "D";
        st.onchange = () => (r.style = st.value);

        const pref = document.createElement("input");
        pref.type = "text";
        pref.value = r.prefix || "";
        pref.placeholder = "前缀（如 A-）";
        pref.setAttribute("aria-label", "标签前缀");
        pref.oninput = () => (r.prefix = pref.value);

        const start = document.createElement("input");
        start.type = "number";
        start.min = 1;
        start.value = String(r.start || 1);
        start.setAttribute("aria-label", "起始序号");
        start.oninput = () => (r.start = Math.max(1, Number(start.value) || 1));

        const del = document.createElement("button");
        del.type = "button";
        del.textContent = "删除";
        del.disabled = ranges.length <= 1;
        del.onclick = () => {
          ranges.splice(idx, 1);
          renderRanges();
        };
        row.append(sp, st, pref, start, del);
        list.append(row);
      });
    };
    renderRanges();
    const bar = document.createElement("div");
    bar.className = "dt-inline-actions";
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.textContent = "添加分段";
    addBtn.onclick = () => {
      const next = Math.min(result.pages || 1, (ranges.at(-1)?.startPage || 1) + 1);
      ranges.push({ startPage: next, style: "D", prefix: "", start: 1 });
      renderRanges();
    };
    bar.append(
      addBtn,
      opBtn("保存页码标签副本…", () => run({ action: "page-labels", options: { operation: "set", ranges } }), true),
      opBtn("清除自定义页码标签…", () => run({ action: "page-labels", options: { operation: "set", ranges: [] } })),
    );
    container.append(preview, list, bar);
  }

  if (action === "viewer-preferences" && "direction" in result) {
    const grid = document.createElement("div");
    grid.className = "form-grid";
    const addSelect = (label, key, options, value) => {
      const l = document.createElement("label");
      l.textContent = label;
      const sel = document.createElement("select");
      sel.dataset.vpKey = key;
      for (const [v, t] of options) sel.add(new Option(t, v));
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
    openLabel.textContent = "默认打开页码（留空不指定）";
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
      sp.textContent = label;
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
    container.append(text("p", items.length ? `共 ${items.length} 个嵌入 / 关联附件` : "当前文档没有嵌入附件。", "hint"));
    if (items.length) {
      const ul = document.createElement("ul");
      ul.className = "dt-list";
      for (const it of items) {
        const li = document.createElement("li");
        li.className = "dt-att-row";
        const meta = [
          formatBytes(it.size),
          it.mimeType,
          it.relationship ? `AF:${it.relationship}` : "",
          it.page ? `第 ${it.page} 页批注` : "",
          it.description || "",
        ].filter(Boolean).join(" · ");
        const info = document.createElement("div");
        info.append(text("strong", it.filename), text("small", meta));
        const acts = document.createElement("div");
        acts.className = "dt-inline-actions";
        acts.append(
          opBtn("提取…", async () => {
            const res = await run({ action: "attachments", options: { operation: "extract", id: it.id }, filename: it.filename });
            return res;
          }),
          opBtn("移除并另存…", () => run({ action: "attachments", options: { operation: "remove", id: it.id, name: it.name } })),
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
    fileLabel.textContent = "添加新附件（≤ 64 MB）";
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileLabel.append(fileInput);

    const relLabel = document.createElement("label");
    relLabel.textContent = "PDF 2.0 关联关系 (/AFRelationship)";
    const relSel = document.createElement("select");
    for (const [v, lbl] of [
      ["Supplement", "Supplement · 补充材料"],
      ["Source", "Source · 源文件"],
      ["Data", "Data · 数据表"],
      ["Alternative", "Alternative · 替代格式"],
      ["FormData", "FormData · 表单数据"],
      ["Unspecified", "Unspecified · 未指定"],
    ]) relSel.add(new Option(lbl, v));
    relLabel.append(relSel);

    const descLabel = document.createElement("label");
    descLabel.textContent = "附件说明（可选）";
    const descInput = document.createElement("input");
    descInput.type = "text";
    descInput.placeholder = "例如：原始 Excel 数据源";
    descLabel.append(descInput);
    addBox.append(fileLabel, relLabel, descLabel);
    container.append(
      addBox,
      opBtn("嵌入附件并另存副本…", async () => {
        const f = fileInput.files?.[0];
        if (!f) throw Error("请先选择要嵌入的文件");
        if (f.size > 64 * 1024 * 1024) throw Error("单个附件最大 64 MB");
        const bytes = new Uint8Array(await f.arrayBuffer());
        return run({
          action: "attachments",
          options: {
            operation: "add",
            filename: f.name,
            mimeType: f.type || undefined,
            description: descInput.value.trim(),
            relationship: relSel.value,
            data: encodeBase64(bytes),
          },
        });
      }, true),
    );
  }

  if (action === "annotations-report" && Array.isArray(result.annotations)) {
    const items = result.annotations;
    const summaryParts = [`共 ${result.total} 条批注`];
    for (const [k, v] of Object.entries(result.byType || {})) summaryParts.push(`${k}: ${v}`);
    container.append(text("p", summaryParts.join(" · "), "conversion-report"));
    const bar = document.createElement("div");
    bar.className = "dt-inline-actions";
    const filterInput = document.createElement("input");
    filterInput.type = "search";
    filterInput.placeholder = "按作者、类型或内容筛选…";
    filterInput.setAttribute("aria-label", "筛选批注");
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
        ul.append(text("li", "没有匹配的批注。"));
        return;
      }
      for (const it of filtered.slice(0, 200)) {
        const li = document.createElement("li");
        li.className = "dt-annot-item";
        const head = document.createElement("div");
        head.className = "dt-annot-head";
        head.append(text("strong", `第 ${it.page} 页 · ${it.subtype}${it.author ? " · " + it.author : ""}`));
        if (goPage) {
          const jumpBtn = document.createElement("button");
          jumpBtn.type = "button";
          jumpBtn.textContent = "跳转";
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
          li.append(text("small", [it.modDate, it.state ? `状态：${it.state}` : ""].filter(Boolean).join(" · ")));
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
      container.append(text("p", "当前文档不包含数字签名字段。", "hint"));
    } else {
      const ul = document.createElement("ul");
      ul.className = "dt-list";
      for (const s of result.signatures) {
        const li = document.createElement("li");
        const title = `${s.fieldName}${s.page ? ` · 第 ${s.page} 页` : ""} · ${s.signed ? (s.signer || "已签名") : "未签署占位字段"}`;
        li.append(text("strong", title));
        if (s.signed) {
          const details = [
            s.subFilter ? `格式：${s.subFilter}` : "",
            s.signingTime ? `签署时间：${s.signingTime}` : "",
            s.reason ? `原因：${s.reason}` : "",
            s.location ? `地点：${s.location}` : "",
            s.certificateCNs?.length ? `证书 CN：${s.certificateCNs.join(", ")}` : "",
            s.byteRange
              ? (s.coversWholeFile
                ? (s.byteRangeValid ? "ByteRange 覆盖全文且结构有效" : "ByteRange 覆盖全文（结构需复核）")
                : `签名后存在 ${formatBytes(s.postSignedBytes)} 增量追加内容`)
              : "缺少 ByteRange",
          ].filter(Boolean);
          li.append(text("p", details.join(" · ")));
        }
        ul.append(li);
      }
      container.append(ul);
    }
    if (result.note) container.append(text("p", result.note, "hint"));
  }
}
