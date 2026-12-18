import { validExternal, webAddress } from "./external-links.mjs";
import { EditAssets } from "./edit-assets.mjs";
import { parsePageLabel } from "./page-labels.mjs";
import { caseFormatter } from "./title-case.mjs";
// Flat preorder outline model. Parent references avoid recursive traversal limits.
export const MODES = {
  XYZ: 3,
  Fit: 0,
  FitH: 1,
  FitV: 1,
  FitR: 4,
  FitB: 0,
  FitBH: 1,
  FitBV: 1,
};
export const uid = () => globalThis.crypto.randomUUID();
export const clone = (x) => structuredClone(x);
export function makeNode(title, page = 1, parent = null) {
  return {
    id: uid(),
    parent,
    title,
    open: true,
    bold: false,
    italic: false,
    color: "#263449",
    sourceRef: null,
    target: { kind: "dest", page, mode: "XYZ", args: [null, null, null] },
  };
}
export function validate(nodes, pageCount = Infinity) {
  if (!Array.isArray(nodes) || nodes.length > 200000)
    throw Error("书签数量无效（最多 200,000 条）");
  const ids = new Set(),
    stack = [];
  for (const n of nodes) {
    if (!n || typeof n.id !== "string" || ids.has(n.id))
      throw Error("书签 ID 缺失或重复");
    if (typeof n.title !== "string" || n.title.length > 32768)
      throw Error("标题无效或过长");
    if (n.parent !== null) {
      while (stack.length && stack.at(-1) !== n.parent) stack.pop();
      if (!stack.length) throw Error("书签层级必须为合法的前序树");
    } else stack.length = 0;
    stack.push(n.id);
    ids.add(n.id);
    if (!/^#[0-9a-f]{6}$/i.test(n.color)) throw Error("书签颜色无效");
    const t = n.target;
    if (!t || !["dest", "preserve", "none", "external"].includes(t.kind) ||
        (t.kind==="external" && !validExternal(t,MODES)))
      throw Error("跳转目标无效");
    if (t.kind === "none" && t.page != null) throw Error("无动作书签不能包含跳转页码");
    if (t.kind === "dest" && t.named != null &&
        (typeof t.named !== "string" || !t.named.trim() || t.named.length > 1024 || /[\x00-\x1f]/.test(t.named)))
      throw Error("命名目标名称无效");
    if (
      t.kind === "preserve" &&
      t.page != null &&
      (!Number.isInteger(t.page) || t.page < 1 || t.page > pageCount)
    )
      throw Error("原始目标页码无效");
    if (t.kind === "dest") {
      if (!Number.isInteger(t.page) || t.page < 1 || t.page > pageCount)
        throw Error(`「${n.title}」的页码超出文档范围`);
      if (
        typeof t.mode!=="string" || !Object.hasOwn(MODES,t.mode) ||
        !Array.isArray(t.args) ||
        t.args.length !== MODES[t.mode]
      )
        throw Error("跳转模式或坐标数量无效");
      if (
        t.args.some(
          (v) => v !== null && (typeof v !== "number" || !Number.isFinite(v)),
        )
      )
        throw Error("坐标必须是有限数值或 null");
      if (
        t.mode === "FitR" &&
        (t.args.some((v) => v === null) ||
          t.args[2] <= t.args[0] ||
          t.args[3] <= t.args[1])
      )
        throw Error("FitR 需要有效的 left、bottom、right、top 矩形");
      if (t.mode === "XYZ" && t.args[2] !== null && t.args[2] < 0)
        throw Error("缩放比例不能为负数");
    }
  }
  return nodes;
}
export function childrenMap(nodes) {
  const m = new Map();
  for (const n of nodes) {
    if (!m.has(n.parent)) m.set(n.parent, []);
    m.get(n.parent).push(n);
  }
  return m;
}
export function descendants(nodes, ids) {
  const set = new Set(ids);
  for (const n of nodes) if (set.has(n.parent)) set.add(n.id);
  return set;
}
export function depths(nodes) {
  const m = new Map();
  for (const n of nodes)
    m.set(n.id, n.parent === null ? 0 : (m.get(n.parent) ?? -1) + 1);
  return m;
}
export function flattenChildren(map) {
  const out = [],
    stack = [...(map.get(null) || [])].reverse();
  while (stack.length) {
    const n = stack.pop();
    out.push(n);
    const c = map.get(n.id) || [];
    for (let i = c.length - 1; i >= 0; i--) stack.push(c[i]);
  }
  return out;
}
export function move(nodes, ids, targetId, where) {
  const out = clone(nodes),
    chosen = descendants(out, ids),
    roots = out.filter((n) => ids.has(n.id) && !chosen.has(n.parent));
  if (!roots.length) return out;
  if (targetId && chosen.has(targetId)) throw Error("不能移动到自身或子书签中");
  const rest = out.filter((n) => !chosen.has(n.id));
  const target = rest.find((n) => n.id === targetId);
  const parent = where === "inside" ? targetId : (target?.parent ?? null);
  for (const n of roots) n.parent = parent;
  const chunk = out.filter((n) => chosen.has(n.id));
  let at = rest.length;
  if (target) {
    at = rest.indexOf(target);
    if (where !== "before") {
      at++;
      const sub = descendants(rest, new Set([targetId]));
      while (at < rest.length && sub.has(rest[at].id)) at++;
    }
  }
  rest.splice(at, 0, ...chunk);
  return validate(rest);
}
export function applyBatch(nodes, ids, rule, pageCount) {
  const out = clone(nodes);
  const changeCase = rule.op === "case" && caseFormatter(rule.caseMode, rule.exceptions);
  let re;
  if (rule.op === "replace")
    re = new RegExp(rule.find, rule.caseSensitive ? "gu" : "giu");
  if (rule.op === "zoom") {
    if (
      ![
        "inherit",
        "fixed",
        "Fit",
        "FitH",
        "FitV",
        "FitB",
        "FitBH",
        "FitBV",
      ].includes(rule.zoomMode)
    )
      throw Error("缩放模式无效");
    const percent = Number(rule.zoomPercent);
    if (
      rule.zoomMode === "fixed" &&
      (!Number.isFinite(percent) || percent < 8.33 || percent > 6400)
    )
      throw Error("缩放比例应为 8.33%–6400%");
  }
  const d = depths(out);
  let serial = Number(rule.start) || 1;
  for (const n of out) {
    if (!ids.has(n.id)) continue;
    switch (rule.op) {
      case "replace":
        n.title = n.title.replace(re, rule.replacement || "");
        break;
      case "prefix":
        n.title = (rule.prefix || "") + n.title + (rule.suffix || "");
        break;
      case "trim":
        n.title = n.title.trim().replace(/\s+/g, " ");
        break;
      case "case": {
        n.title = changeCase(n.title);
        break;
      }
      case "zoom": {
        const t = n.target;
        // External actions are never converted into local destinations.
        if (!t.page || t.external) break;
        if (t.kind === "preserve" && !rule.convert)
          throw Error("原始目标需要勾选「转换原始本地目标」");
        const x = ["XYZ", "FitR", "FitV", "FitBV"].includes(t.mode)
          ? (t.args?.[0] ?? null)
          : null;
        const y = ["XYZ"].includes(t.mode)
          ? (t.args?.[1] ?? null)
          : ["FitH", "FitBH"].includes(t.mode)
            ? (t.args?.[0] ?? null)
            : t.mode === "FitR"
              ? (t.args?.[3] ?? null)
              : null;
        let mode = rule.zoomMode,
          args;
        if (["inherit", "fixed"].includes(mode)) {
          const percent = Number(rule.zoomPercent);
          args = [x, y, mode === "inherit" ? null : percent / 100];
          mode = "XYZ";
        } else
          args = ["FitH", "FitBH"].includes(mode)
            ? [y]
            : ["FitV", "FitBV"].includes(mode)
              ? [x]
              : [];
        n.target = { kind: "dest", page: t.page, mode, args };
        break;
      }
      case "number":
        n.title = (rule.template || "{n}. {title}")
          .replaceAll("{n}", String(serial++))
          .replaceAll("{level}", String(d.get(n.id) + 1))
          .replaceAll("{page}", String(n.target.page || ""))
          .replaceAll("{title}", () => n.title);
        break;
      case "offset":
        if (n.target.kind === "dest") n.target.page += Number(rule.amount);
        break;
      case "coordinates":
        if (n.target.kind === "dest") {
          n.target.mode = rule.mode;
          n.target.args = clone(rule.args);
        }
        break;
      case "parameters": {
        const original = n.target;
        if (!original.page || original.external)
          throw Error(`「${n.title}」不是本地页目标`);
        const edits = rule.edits || {};
        if (!Object.values(edits).some((e) => e.op !== "keep")) break;
        if (original.kind === "preserve" && !rule.convert)
          throw Error("原始目标需要勾选「转换原始本地目标」");
        const t = {
          kind: "dest",
          page: original.page,
          mode: original.mode,
          args: clone(original.args),
        };
        for (const [key, e] of Object.entries(edits)) {
          if (e.op === "keep") continue;
          const i = Number(key),
            prev = key === "page" ? t.page : t.args[i];
          if (key !== "page" && (i < 0 || i >= t.args.length))
            throw Error("所选目标模式参数不同，请分模式处理");
          let value;
          if (e.op === "null") value = null;
          else {
            if (!Number.isFinite(Number(e.value)))
              throw Error("参数不是有效数字");
            value = Number(e.value);
            if (e.op === "relative") {
              if (prev === null)
                throw Error("null 参数不能相对偏移，请先设绝对值");
              value += prev;
            }
          }
          if (key === "page") {
            if (value === null) throw Error("页码不能为 null");
            t.page = value;
          } else t.args[i] = value;
        }
        n.target = t;
        break;
      }
      case "style":
        n.bold = !!rule.bold;
        n.italic = !!rule.italic;
        n.color = rule.color || n.color;
        break;
      case "open":
        n.open = !!rule.open;
        break;
      default:
        throw Error("未知批处理规则");
    }
  }
  return validate(out, pageCount);
}
export function sortTree(nodes, by = "page") {
  const map = childrenMap(clone(nodes));
  for (const a of map.values())
    a.sort((x, y) =>
      by === "title"
        ? x.title.localeCompare(y.title, "zh-CN", { numeric: true })
        : (x.target.page ?? Infinity) - (y.target.page ?? Infinity),
    );
  return flattenChildren(map);
}
export function deduplicate(nodes) {
  const seen = new Set(),
    removed = new Map(),
    out = [];
  for (const n0 of nodes) {
    const n = clone(n0);
    while (removed.has(n.parent)) n.parent = removed.get(n.parent);
    const key = JSON.stringify([n.parent, n.title, n.target]);
    if (seen.has(key)) {
      removed.set(n.id, n.parent);
      continue;
    }
    seen.add(key);
    out.push(n);
  }
  return out;
}
export function localTarget(t,count=Infinity) {
  return t && !t.external && (!t.actionType || t.actionType==="GoTo") &&
    Number.isSafeInteger(t.page) && t.page>0 && t.page<=count &&
    typeof t.mode==="string" && Object.hasOwn(MODES,t.mode) && Array.isArray(t.args) && t.args.length===MODES[t.mode]
    && t.args.every(v=>v===null || Number.isFinite(v))
    && (t.mode!=="FitR" || (t.args.every(Number.isFinite) && t.args[2]>t.args[0] && t.args[3]>t.args[1]))
    && (t.mode!=="XYZ" || t.args[2]===null || t.args[2]>=0);
}

function validName(name) {
  return typeof name === "string" && name.length <= 1024 &&
    name.trim() && !/[\0-\x1f]/.test(name);
}

// The exchange dialog can offer a separate, unchecked list of web and
// relative PDF links. Never copy a file specification or a PDF action.
// Only names that can be exchanged without guessing their encoding qualify.
export function exchangeLink(t) {
  if(!t?.external||t.hasNext||t.page!=null||t.named!=null)return null;
  const base={kind:"external",external:true};
  if(t.actionType==="URI"){
    if(t.kind==="preserve"&&!t.web)return null;
    const uri=webAddress(t.uri);
    return uri?{...base,actionType:"URI",uri}:null;
  }
  if(t.actionType!=="GoToR"||!validExternal(t,MODES))return null;
  const {file,destination:d,newWindow}=t.remote;
  const parts=file.replace(/\\/g,"/").split("/");
  if(parts[0]===".")parts.shift();
  if(parts.some(p=>!p||/[. ]$|^ |[\ud800-\udfff\ufffe\uffff]/u.test(p)||
      /^(?:aux|prn|con|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)||
      /%(?:[02][0-9a-f]|5c|3a)/i.test(p)))return null;
  let destination;
  if(d.page)destination={page:d.page,mode:d.mode,args:[...d.args]};
  else if(d.legacy)destination={legacy:d.legacy};
  else if(d.bytes.every(v=>v>=32&&v<=126))destination={bytes:[...d.bytes]};
  else return null;
  const remote={file:parts.join("/"),destination};
  if(typeof newWindow==="boolean")remote.newWindow=newWindow;
  return {...base,actionType:"GoToR",remote};
}

// Keep imported links out of the portable tree until explicitly enabled.
// Manual edits to a local page have priority over the optional link.
export function withExchangeLinks(nodes,links,overrides) {
  const output=nodes.slice();
  for(const {index,target}of links){
    if(overrides?.has(index)||output[index]?.target.kind!=="none")continue;
    const link=exchangeLink(target);
    if(link)output[index]={...output[index],target:link};
  }
  return output;
}

// Never serialize sourceRef, raw PDF dictionaries, decoded action records,
// OCR text, project-only data or the local path of a linked document.
export function portableBookmarks(nodes, scope = "all", selected = new Set(), offerLinks = false) {
  validate(nodes);
  const keep = scope === "branch" ? descendants(nodes, selected)
    : scope === "selected" ? selected : null;
  const parents = new Map(), result = [], skippedAt = [], links = [];
  for (const n of nodes) {
    const parent = parents.get(n.parent) ?? null;
    if (keep && !keep.has(n.id)) {
      parents.set(n.id, parent);
      continue;
    }
    const out = makeNode(n.title, 1, parent);
    parents.set(n.id, out.id);
    out.open = n.open !== false;
    out.color = n.color;
    out.bold = !!n.bold;
    out.italic = !!n.italic;
    const t = n.target;
    if (t.kind !== "none" && localTarget(t) && !t.hasNext) {
      out.target = {kind:"dest", page:t.page, mode:t.mode, args:[...t.args]};
      if (validName(t.named)) out.target.named = t.named;
    } else {
      out.target = {kind:"none"};
      if (t.kind !== "none") skippedAt.push(result.length);
      if (offerLinks) {
        const target=exchangeLink(t);
        if(target)links.push({index:result.length,target});
      }
    }
    result.push(out);
  }
  return {nodes:result, skipped:skippedAt.length, skippedAt, ...(links.length?{links}:{})};
}

export function importJSON(text, pageCount) {
  const data = JSON.parse(text);
  if (data?.format !== "folio-outline/1") throw Error("不是 Folio 书签 JSON 文件");
  const result = portableBookmarks(data.nodes);
  validate(result.nodes, pageCount);
  return result;
}
export function parseTOC(text, pageCount, offset = 0, allowHeaders = false) {
  if (!Number.isInteger(offset)) throw Error("页码偏移必须为整数");
  const nodes = [],
    parents = [];
  let bad = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const leading = line.match(/^\s*/)[0],
      body = line.slice(leading.length);
    const separators = [
      ...body.matchAll(/\t|\.{2,}|…+|·{2,}| {2,}/g),
    ].reverse();
    const separator = separators.find((m) =>
      parsePageLabel(body.slice(m.index + m[0].length).trim()),
    );
    const rawLabel =
      separator && body.slice(separator.index + separator[0].length).trim();
    const label = rawLabel && parsePageLabel(rawLabel);
    const header = allowHeaders && /\t *$/.test(body);
    const title = header ? body.trim() : separator && body.slice(0, separator.index).trim();
    if (!title || (!label && !header)) {
      bad++;
      continue;
    }
    const indent = leading.replaceAll("\t", "  ").length,
      depth = Math.min(Math.floor(indent / 2), parents.length),
      page = header ? null : label.value + offset;
    const n = makeNode(title, page, depth ? parents[depth - 1] : null);
    if (header) n.target = { kind: "none" };
    n.origin = {
      source: "TOC",
      text: line,
      printedPageLabel: rawLabel,
      pageLabelSystem: label?.system,
    };
    parents.length = depth;
    parents.push(n.id);
    nodes.push(n);
  }
  validate(nodes, pageCount);
  return { nodes, bad };
}
// Large OCR datasets are immutable shared assets, not copied into every undo step.
const immutableOCR = new WeakSet(),
  ocrSizes = new WeakMap();
function ocrSize(blocks) {
  if (!blocks) return 0;
  if (!ocrSizes.has(blocks))
    ocrSizes.set(
      blocks,
      blocks.reduce(
        (n, b) =>
          n + 256 + (b.text?.length || 0) * 2 + (b.rawText?.length || 0) * 2,
        0,
      ),
    );
  return ocrSizes.get(blocks);
}
export function shareOCR(blocks) {
  if (!blocks || immutableOCR.has(blocks)) return blocks;
  for (const b of blocks) {
    if (b.quad) {
      for (const point of b.quad) Object.freeze(point);
      Object.freeze(b.quad);
    }
    Object.freeze(b);
  }
  Object.freeze(blocks);
  immutableOCR.add(blocks);
  return blocks;
}
export class History {
  constructor(
    limit = 40,
    budget = 32 * 1024 * 1024,
    assetBudget = 256 * 1024 * 1024,
  ) {
    this.assets = new EditAssets();
    this.assetBudget = assetBudget;
    this.limit = limit;
    this.budget = budget;
    this.past = [];
    this.future = [];
  }
  pack(value) {
    if (value && !Array.isArray(value) && Array.isArray(value.ocr)) {
      const { ocr, nativeEdits, pageRevision, ...small } = value;
      return {
        json: JSON.stringify(small),
        ocr: shareOCR(ocr),
        // Whole-document transitions own an immutable PDF, not a JSON array
        // of every byte. Ordinary edits still retain only the model data.
        ...(pageRevision ? {pageRevision} : {}),
        ...(nativeEdits ? { editId: this.assets.put(nativeEdits) } : {}),
      };
    }
    return { json: JSON.stringify(value) };
  }
  unpack(entry) {
    const v = JSON.parse(entry.json);
    if (entry.ocr) v.ocr = entry.ocr;
    if (entry.pageRevision) v.pageRevision=entry.pageRevision;
    if (entry.editId) v.nativeEdits = this.assets.get(entry.editId);
    return v;
  }
  trim() {
    let bytes = this.past.reduce((n, e) => n + e.json.length * 2, 0);
    const assetBytes = () => {
      const entries=[...this.past,...this.future];
      const pdfs=new Set(entries.flatMap(e=>e.pageRevision?
        [e.pageRevision.bytes,e.pageRevision.composed]:[]));
      const size=[...pdfs].reduce((n,b)=>n+(b?.byteLength||0),0);
      return [...new Set(entries.map(e=>e.ocr))].reduce((n,ocr)=>n+ocrSize(ocr),size);
    };
    // Keep at least the most recent operation, even for an unusually large node tree.
    while (
      this.past.length > Math.max(1, this.limit) ||
      ((bytes > this.budget ||
        assetBytes() +
          this.assets.bytes(
            [...this.past, ...this.future].map((e) => e.editId).filter(Boolean),
          ) >
          this.assetBudget) &&
        this.past.length > 1)
    )
      bytes -= this.past.shift().json.length * 2;
    this.assets.retain(
      [...this.past, ...this.future].map((e) => e.editId).filter(Boolean),
    );
  }
  push(value) {
    this.past.push(this.pack(value));
    this.future = [];
    this.trim();
  }
  undo(value) {
    if (!this.past.length) return null;
    this.future.push(this.pack(value));
    return this.unpack(this.past.pop());
  }
  redo(value) {
    if (!this.future.length) return null;
    this.past.push(this.pack(value));
    this.trim();
    return this.unpack(this.future.pop());
  }
  clear() {
    this.past = [];
    this.future = [];
    this.assets.retain([]);
  }
}
