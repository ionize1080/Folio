import {
  PDFName, PDFDict, PDFArray, PDFNumber, PDFString, PDFHexString, PDFNull,
} from "./vendor/pdf-lib.js";
import {decodePdfText,pdfStringBytes} from "./pdf-text-string.mjs";

const N = PDFName.of;
const stringKey = value => value instanceof PDFHexString || value instanceof PDFString;

// PDF byte strings compare by bytes, not by the Unicode text shown in the UI.
// In particular, (A) and <FEFF0041> can name two different destinations.
export function byteKey(bytes) {
  let key="";
  for (let i=0;i<bytes.length;i+=4096)
    key+=String.fromCharCode(...bytes.subarray(i,i+4096));
  return key;
}

// Keep original byte strings. A destination in a Link elsewhere in the file
// may reference exactly those bytes, including a BOM or PDFDocEncoding.
function compareKeys(a,b) {
  const m = Math.min(a.bytes.length,b.bytes.length);
  for (let i = 0; i < m; ++i) if (a.bytes[i] !== b.bytes[i]) return a.bytes[i] - b.bytes[i];
  return a.bytes.length - b.bytes.length;
}
function spelling(name) {
  if (/^[\x20-\x7e]+$/.test(name))
    return PDFHexString.of(Array.from(name, ch => ch.charCodeAt(0).toString(16)).join(""));
  return PDFHexString.fromText(name);
}

export function destinationNames(engine) {
  const {doc,lookup} = engine;
  const legacy = new Map(), modern = new Map(), byBytes = new Map(), entries = [];
  const old = lookup(doc.catalog.get(N("Dests")));
  if (old instanceof PDFDict)
    for (const [key,value] of old.entries()) legacy.set(key.decodeText(),value);
  const names = lookup(doc.catalog.get(N("Names")));
  const root = names instanceof PDFDict ? names.get(N("Dests")) : null;
  const stack = root ? [root] : [], seen = new Set();
  let malformed = !!names && !(names instanceof PDFDict);
  while (stack.length) {
    const ref = stack.pop(), node = lookup(ref);
    if (!(node instanceof PDFDict) || seen.has(node)) {
      malformed = true;
      continue;
    }
    seen.add(node);
    const pairs = lookup(node.get(N("Names"))), kids = lookup(node.get(N("Kids")));
    if ((!pairs && !kids) || (pairs && kids)) malformed = true;
    if (pairs instanceof PDFArray) {
      if (pairs.size() % 2) malformed = true;
      for (let i = 0; i + 1 < pairs.size(); i += 2) {
        const raw = pairs.get(i), key = lookup(raw), value = pairs.get(i+1);
        if (!stringKey(key)) {
          malformed = true;
          continue;
        }
        const bytes=pdfStringBytes(key), name=decodePdfText(key,bytes,false);
        byBytes.set(byteKey(bytes),value);
        modern.set(name,value);
        entries.push({raw, name, value, bytes});
      }
    } else if (pairs) malformed = true;
    if (kids instanceof PDFArray) {
      for (let i = kids.size()-1; i >= 0; --i) stack.push(kids.get(i));
    } else if (kids) malformed = true;
  }
  return {entries,legacy,modern,byBytes,names,malformed};
}

function createTree(ctx,entries) {
  // §7.9.6 – only non-root nodes carry Limits, inclusive and in byte order.
  entries.sort(compareKeys);
  for (let i=1; i<entries.length; ++i)
    if (!compareKeys(entries[i-1],entries[i])) throw Error("命名目标存在重复键，请先修复目标名称");
  const fanout = 64;
  let level = entries.map(e => ({first:e.raw,last:e.raw,pair:[e.raw,e.value]}));
  for (;;) {
    const built = [];
    for (let at=0; at < level.length; at+=fanout) {
      const group=level.slice(at,at+fanout);
      const first=group[0].first, last=group.at(-1).last;
      const node = group[0].pair ? ctx.obj({Names:group.flatMap(e=>e.pair)})
        : ctx.obj({Kids:group.map(e=>e.ref)});
      if (level.length > fanout) node.set(N("Limits"),ctx.obj([first,last]));
      built.push({first,last,ref:ctx.register(node)});
    }
    if (built.length === 1) return built[0].ref;
    level=built;
  }
}

export function destinationArray(engine,target) {
  return engine.doc.context.obj([engine.pages[target.page-1].ref, N(target.mode),
    ...target.args.map(v=>v===null ? PDFNull : PDFNumber.of(v))]);
}
export function sameDestination(a,b) {
  return a?.page === b?.page && a?.mode === b?.mode && Array.isArray(a?.args)
    && Array.isArray(b?.args) && a.args.length === b.args.length && a.args.every((v,i)=>v===b.args[i]);
}

// Only entries created by the current editing session can be replaced on a
// later incremental save or undone. Existing destinations and all other name
// trees (embedded files, page templates, etc.) keep their original objects.
export function writeNamedDestinations(engine,nodes,previous=[]) {
  const pending = nodes.filter(n=>n.target.kind==="dest" && n.target.named);
  engine.addedDestinations=[];
  const refs = new Map();
  if (!pending.length && !previous.length) return refs;
  const {doc}=engine, ctx=doc.context;
  const {entries,legacy,modern,byBytes,names,malformed}=destinationNames(engine);
  if (malformed) throw Error("原文档的命名目标树不完整，请改用直接跳转");
  const ephemeral=new Set(previous);
  const kept = entries.filter(e=>!ephemeral.has(e.name));
  const available=new Map(kept.map(e=>[e.name,e]));
  const known=new Map([...legacy,...modern]);
  engine.named=known;
  engine.legacyDests=legacy;
  engine.treeDests=modern;
  engine.byteDests=byBytes;
  for (const n of pending) {
    const t=n.target, name=t.named;
    let entry=available.get(name);
    if (entry) {
      const destination = entry.target || engine.parseDest(entry.value);
      if (!sameDestination(destination,t))
        throw Error("已有同名目标指向其他位置，请修改名称或改用直接跳转");
    } else {
      if (legacy.has(name)) throw Error("名称与原有目标冲突，请使用其他名称");
      const raw=spelling(name);
      entry={raw, name, bytes:raw.asBytes(), value:destinationArray(engine,t), target:t};
      available.set(name,entry);
      kept.push(entry);
      engine.addedDestinations.push(name);
    }
    refs.set(n.id,entry.raw);
  }
  if (!engine.addedDestinations.length && !previous.length) return refs;
  const next=ctx.obj({});
  if (names instanceof PDFDict)
    for (const [key,value] of names.entries()) if (key !== N("Dests")) next.set(key,value);
  if (kept.length) next.set(N("Dests"),createTree(ctx,kept));
  if (next.keys().length) doc.catalog.set(N("Names"),ctx.register(next));
  else doc.catalog.delete(N("Names"));
  return refs;
}
