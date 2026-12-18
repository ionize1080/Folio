import { depths, localTarget, MODES } from "./model.mjs";

// Keep raw PDF dictionaries, URLs, file names and action arguments out of
// the search worker. A plain title search needs no destination details.
export function filterRecord(n, options) {
  const row={id:n.id,parent:n.parent,title:n.title};
  if (options.style) {row.bold=!!n.bold;row.italic=!!n.italic;}
  if (options.color) row.color=n.color;
  const t=n.target||{};
  if (options.action || options.view) {
    row.target={kind:t.kind, page:t.page, mode:t.mode, named:!!t.named,
      actionType:t.actionType, hasNext:!!t.hasNext, external:!!t.external, args:t.args};
  } else if(options.page) row.target={page:t.page};
  return row;
}

function parseLevels(value) {
  if (!value) return null;
  const levels=new Uint8Array(200001);
  if (value.length>1024) throw Error("筛选表达式过长");
  for (const part of value.normalize("NFKC").split(/[,、]/u)) {
    const range=/^\s*(\d+)(?:\s*[-–—]\s*(\d+))?\s*$/u.exec(part);
    const first=Number(range?.[1]),last=Number(range?.[2]??first);
    if (!(1<=first && first<=last && last<levels.length))
      throw Error("请填写有效层级，例如 1, 3-5");
    levels.fill(1,first,last+1);
  }
  return levels;
}

function matchesAction(t,action) {
  if (!action) return true;
  switch (action) {
    case "any": return t.kind!=="none";
    case "none": return t.kind==="none";
    case "local": return localTarget(t);
    case "named": return !!t.named && localTarget(t);
    case "direct": return !t.named && localTarget(t);
    case "file": return t.actionType==="GoToR" || t.actionType==="Launch" || t.actionType==="GoToE";
    case "chain": return !!t.hasNext;
    case "unresolved": return t.kind!=="none" && (!t.actionType || t.actionType==="GoTo") && !localTarget(t);
    case "other": return !!t.actionType && !["GoTo","GoToR","Launch","GoToE","URI","JavaScript"].includes(t.actionType);
    case "URI": case "JavaScript": return t.actionType===action;
    default: return false;
  }
}

function matchesStyle(n,style) {
  if (!style) return true;
  switch (style) {
    case "regular": return !n.bold && !n.italic;
    case "bold": return !!n.bold;
    case "italic": return !!n.italic;
    case "both": return !!n.bold && !!n.italic;
    case "bold-only": return !!n.bold && !n.italic;
    case "italic-only": return !!n.italic && !n.bold;
    default: return false;
  }
}

export function filterBookmarks(nodes, query, options={}) {
  const {regex=false,caseSensitive=false,page="",levels,children,action,view,style,color=""}=options;
  if (query.length > 10000) throw Error("筛选表达式过长");
  let re;
  try { if (regex && query) re = new RegExp(query, caseSensitive ? "u" : "iu"); }
  catch (e) { throw Error("正则表达式未完成或无效：" + e.message); }
  if (page && !/^[1-9]\d*$/.test(page)) throw Error("页码须为正整数");
  const byLevel=parseLevels(levels);
  const depth=byLevel && depths(nodes);
  const branches=children && new Set(nodes.map(n=>n.parent));
  const hex=color.trim().toLowerCase().replace(/^#/,"").replace(/^(.)(.)(.)$/,"$1$1$2$2$3$3");
  if (color && !/^[0-9a-f]{6}$/.test(hex)) throw Error("请输入十六进制颜色，例如 #336699");
  const needle = caseSensitive ? query : query.toLocaleLowerCase();
  const matches = new Set();
  for (const n of nodes) {
    const t=n.target||{};
    if (page && t.page!==+page) continue;
    if (byLevel && !byLevel[depth.get(n.id)+1]) continue;
    if (branches && children!==(branches.has(n.id)?"parent":"leaf")) continue;
    if (hex && n.color?.toLowerCase()!=="#"+hex) continue;
    if (!matchesStyle(n,style) || !matchesAction(t,action)) continue;
    if (view && (!Object.hasOwn(MODES,view) || t.mode!==view || !localTarget(t))) continue;
    if (query && !(re ? re.test(n.title) : (caseSensitive ? n.title : n.title.toLocaleLowerCase()).includes(needle))) continue;
    matches.add(n.id);
  }
  const visible = new Set(matches), byId = new Map(nodes.map(n => [n.id,n]));
  for (const id of matches) {
    let parent = byId.get(id)?.parent;
    while (parent!=null && !visible.has(parent)) { visible.add(parent); parent = byId.get(parent)?.parent; }
  }
  return { matches: [...matches], visible: [...visible] };
}

// Resolve each removed ancestor once. Nested matches must not count a
// branch twice or turn matching paths into additional deletion targets.
export function pruneMatches(nodes, ids, branches=false) {
  const removed=new Map(), kept=[];
  for (const n of nodes) {
    const parent=removed.has(n.parent) ? removed.get(n.parent) : n.parent;
    if (ids.has(n.id) || branches && removed.has(n.parent)) removed.set(n.id,parent);
    else kept.push(n.parent===parent ? n : {...n,parent});
  }
  return kept;
}
