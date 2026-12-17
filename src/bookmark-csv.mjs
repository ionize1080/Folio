import { depths, makeNode, MODES, validate } from "./model.mjs";
import { exchangeBudget } from "./bookmark-transfer.mjs";

// Arguments use PDF user space. Zoom is a factor (1.5 = 150%). Keep the
// two edges of FitR explicit so sorting columns never changes their order.
const fields = {
  Level:["层级","層級","Depth"], Title:["标题","標題","书签","書籤","Bookmark"],
  Page:["页码","頁碼","Page Number"], Mode:["模式","视图","檢視","View"],
  Left:["左","X"], Top:["上","Y"], Right:["右"], Bottom:["下"], Zoom:["缩放","縮放"],
  Color:["颜色","顏色","Colour"], Bold:["粗体","粗體"], Italic:["斜体","斜體"],
  Expanded:["展开","展開","Open"], Destination:["命名目标","命名目標","Named Destination"],
};
const columns = Object.keys(fields);
const aliases = new Map();
for (const [key,names] of Object.entries(fields))
  for (const alias of [key,...names]) aliases.set(alias.toLowerCase(), key);
const params = {
  XYZ:["Left","Top","Zoom"], Fit:[], FitB:[], FitH:["Top"], FitBH:["Top"],
  FitV:["Left"], FitBV:["Left"], FitR:["Left","Bottom","Right","Top"],
};
const protect = v => /^['\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(v);
const asText = v => protect(v) ? "'" + v : v;
const unescapeText = v => v.startsWith("'") && protect(v.slice(1)) ? v.slice(1) : v;
const quote = v => '"' + String(v ?? "").replaceAll('"','""') + '"';

export function writeBookmarkCSV(nodes) {
  validate(nodes);
  const levels = depths(nodes);
  const lines = [columns.join(",")];
  let size = 0;
  for (const n of nodes) {
    const v = {
      Level:levels.get(n.id)+1, Title:asText(n.title), Color:n.color,
      Bold:+!!n.bold, Italic:+!!n.italic, Expanded:+(n.open !== false),
    };
    const t = n.target;
    if (t.kind === "dest") {
      v.Page = t.page;
      v.Mode = t.mode;
      v.Destination = asText(t.named || "");
      params[t.mode].forEach((key,i) => { v[key] = t.args[i]; });
    }
    const line = columns.map(key => quote(v[key])).join(",");
    if ((size += line.length + 2) > exchangeBudget) throw Error("书签文件过大，请分支导出");
    lines.push(line);
  }
  return "\ufeff" + lines.join("\r\n") + "\r\n";
}

// Quoted commas, tabs, quotes and newlines are data. Never evaluate formulas.
function* rows(text, delimiter) {
  let row = [], value = "", quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (value.length > 32769 || row.length >= 128) throw Error("CSV 单元格过长或列数过多");
    if (quoted) {
      if (ch === undefined) throw Error("CSV 引号未闭合");
      if (ch !== '"') value += ch;
      else if (text[i+1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === delimiter || ch === "\n" || ch === "\r" || ch === undefined) {
      row.push(value);
      value = "";
      closed = false;
      if (ch !== delimiter) {
        if (row.some(v=>v.trim())) yield row;
        row = [];
        if (ch === "\r" && text[i+1] === "\n") i++;
      }
    } else if (ch === '"' && !value && !closed) quoted = true;
    else if (closed || ch === '"') throw Error("CSV 引号位置无效");
    else value += ch;
  }
}

const badRow = row => Error("CSV 记录无效 (" + row + ")");
function numeric(s, row, zoom = false) {
  const v = s?.trim();
  if (!v) return null;
  const percent = zoom && v.endsWith("%");
  const token = percent ? v.slice(0,-1) : v;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(token)) throw badRow(row);
  const n = Number(token) / (percent ? 100 : 1);
  if (!Number.isFinite(n)) throw badRow(row);
  return n;
}
function flag(s, fallback, row) {
  const v = s?.trim();
  if (!v) return fallback;
  if (/^(?:1|yes|true|是|开|開)$/i.test(v)) return true;
  if (/^(?:0|no|false|否|关|關)$/i.test(v)) return false;
  throw badRow(row);
}

export function readBookmarkCSV(input) {
  let text = input.replace(/^\ufeff/,"");
  const sep = /^sep=([,;\t])(?:\r\n|\r|\n)/i.exec(text);
  if (sep) text = text.slice(sep[0].length);
  const delimiter = sep?.[1] || text.split(/[\r\n]/,1)[0].match(/[,;\t]/)?.[0] || ",";
  const nodes = [], parents = [];
  let keys, row = 0;
  for (const cells of rows(text, delimiter)) {
    row++;
    if (!keys) {
      keys = cells.map(v=>aliases.get(v.trim().toLowerCase()));
      const known = keys.filter(Boolean);
      if (!keys.includes("Title") || !keys.includes("Page") || new Set(known).size !== known.length)
        throw Error("CSV 需要标题和页码两列，列名不能重复");
      continue;
    }
    if (row > 200001) throw Error("书签数量无效（最多 200,000 条）");
    if (cells.length > keys.length && cells.slice(keys.length).some(s=>s.trim())) throw badRow(row);
    const data = Object.create(null);
    for (let i=0; i<keys.length; i++) if (keys[i]) data[keys[i]] = cells[i] ?? "";
    const level = numeric(data.Level,row) ?? 1;
    const page = numeric(data.Page,row);
    if (!Number.isInteger(level) || level < 1 || level > parents.length+1 ||
        (page !== null && (!Number.isSafeInteger(page) || page < 1))) throw badRow(row);
    const node = makeNode(unescapeText(data.Title),page,parents[level-2] ?? null);
    node.bold = flag(data.Bold,false,row);
    node.italic = flag(data.Italic,false,row);
    node.open = flag(data.Expanded,true,row);
    if (data.Color?.trim()) {
      const hex = data.Color.trim().replace(/^#/,"");
      if (!/^[\da-f]{6}$/i.test(hex)) throw badRow(row);
      node.color = "#" + hex;
    }
    if (page === null) node.target = {kind:"none"};
    else {
      const label = data.Mode?.trim() || "XYZ";
      const mode = Object.keys(MODES).find(k=>k.toLowerCase() === label.toLowerCase());
      if (!mode) throw badRow(row);
      const args = params[mode].map(k=>numeric(data[k],row,k==="Zoom"));
      node.target = {kind:"dest",page,mode,args};
      if (data.Destination?.trim()) node.target.named = unescapeText(data.Destination);
    }
    parents.length = level-1;
    parents.push(node.id);
    nodes.push(node);
  }
  if (!keys) throw Error("CSV 需要标题和页码两列，列名不能重复");
  return {nodes:validate(nodes),skipped:0};
}
