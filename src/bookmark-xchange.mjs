import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, PDFString,
} from "./vendor/pdf-lib.js";
import { pdfObjectBatch } from "./pdf-scheduling.mjs";
import { localTarget, makeNode, validate } from "./model.mjs";
import { decodePdfText } from "./pdf-text-string.mjs";
import { indexedView, linkOutlines } from "./outline-links.mjs";
import { exchangeBudget } from "./bookmark-transfer.mjs";

const N = name => PDFName.of(name);
const number = v => v instanceof PDFNumber ? v.asNumber() : NaN;
const text = v => v instanceof PDFHexString || v instanceof PDFString ? decodePdfText(v) : undefined;
const invalid = () => Error("无法读取 PDF-XChange 书签文件，请检查文件格式或重新导出");

// A PDF-XChange outline exchange file has an empty page tree. A local
// destination stores a zero-based page number instead of a Page reference.
export async function readXChange(bytes) {
  if (!bytes?.length || bytes.length > exchangeBudget) throw invalid();
  let doc;
  try {
    doc = await PDFDocument.load(bytes, {updateMetadata:false, throwOnInvalidObject:true, parseSpeed:pdfObjectBatch});
  } catch {
    throw invalid();
  }
  const read = x => doc.context.lookup(x);
  const get = (dict,key) => read(dict.get(N(key)));
  const roots = get(doc.catalog, "Bookmarks"), pages = get(doc.catalog, "Pages");
  if (!(roots instanceof PDFArray) || !(pages instanceof PDFDict) ||
      number(get(pages, "Count")) !== 0 || roots.size() > 200000) throw invalid();
  function destination(d) {
    const action = get(d, "A");
    let a = get(d, "Dest");
    if (action) {
      if (a || !(action instanceof PDFDict) || get(action, "S") !== N("GoTo") ||
          action.has(N("Next"))) return;
      a = get(action,"D");
    }
    let named = a instanceof PDFName ? a.decodeText() : text(a);
    if (named !== undefined) a = get(d, "N");
    const view = indexedView(a, read);
    if (!view) return;
    const target = {kind:"dest", ...view};
    if (named?.trim() && named.length <= 1024 && !/[\0-\x1f]/.test(named)) target.named = named;
    return target;
  }

  const stack = [], seen = new Set(), nodes = [];
  for (let i = roots.size()-1; i >= 0; i--) stack.push([roots.get(i), null]);
  const skippedAt = [];
  let units = 0;
  while (stack.length) {
    const [ref, parent] = stack.pop();
    const d = read(ref);
    if (!(d instanceof PDFDict) || seen.has(d) || seen.size >= 200000) throw invalid();
    seen.add(d);
    const title = text(get(d,"Title"));
    if (title === undefined || title.length > 32768 || (units += title.length) > exchangeBudget/2)
      throw invalid();
    const node = makeNode(title, 1, parent), flags = number(get(d,"F"));
    node.bold = !!(flags & 2);
    node.italic = !!(flags & 1);
    node.open = !(number(get(d,"Count")) < 0);
    const color = get(d,"C");
    if (color instanceof PDFArray && color.size() === 3) {
      const rgb = color.asArray().map(v=>number(read(v)));
      if (rgb.every(Number.isFinite))
        node.color = "#" + rgb.map(v=>Math.round(255*Math.max(0,Math.min(1,v))).toString(16).padStart(2,"0")).join("");
    }
    const target = destination(d);
    if (!target && (d.has(N("A")) || d.has(N("Dest")))) skippedAt.push(nodes.length);
    node.target = target || {kind:"none"};
    nodes.push(node);
    const next = d.get(N("Next")), first = d.get(N("First"));
    if (parent && next) stack.push([next, parent]);
    if (first) stack.push([first, node.id]);
  }
  return {nodes:validate(nodes), skipped:skippedAt.length, skippedAt};
}

export async function writeXChange(nodes) {
  validate(nodes);
  const doc = await PDFDocument.create({updateMetadata:false});
  const ctx = doc.context, dicts = new Map(), refs = new Map();
  for (const n of nodes) {
    const d = ctx.obj({
      Title: PDFHexString.fromText(n.title),
      F: (n.bold ? 2 : 0) + (n.italic ? 1 : 0),
      C: [1,3,5].map(i=>parseInt(n.color.slice(i,i+2),16)/255),
    });
    const t = n.target;
    if (t.kind === "dest" && localTarget(t) && !t.hasNext) {
      const dest = ctx.obj([t.page - 1, N(t.mode), ...t.args.map(v=>v === null ? PDFNull : v)]);
      // An importing PDF may not have the named destination. Some
      // versions then copy /N's numeric page into a PDF /Dest unchanged.
      // Use a self-contained direct target even for a named source.
      d.set(N("Dest"), dest);
    }
    dicts.set(n.id,d);
    refs.set(n.id,ctx.register(d));
  }
  doc.catalog.set(N("Bookmarks"), ctx.obj(linkOutlines(nodes,dicts,refs)));
  return doc.save({objectsPerTick:pdfObjectBatch, addDefaultPage:false, useObjectStreams:false, updateFieldAppearances:false});
}
