import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFString, PDFHexString } from "./vendor/pdf-lib.js";
import { decodePdfText } from "./pdf-text-string.mjs";
const N = key => PDFName.of(key);
const text = v => v instanceof PDFHexString || v instanceof PDFString ? decodePdfText(v) : "";
const name = v => v instanceof PDFName ? v.decodeText() : "";
const number = v => v instanceof PDFNumber ? v.asNumber() : NaN;
const markup = new Set(["Text", "FreeText", "Line", "Square", "Circle", "Polygon",
  "PolyLine", "Highlight", "Underline", "Squiggly", "StrikeOut", "Stamp",
  "Caret", "Ink", "FileAttachment", "Sound", "Redact"]);

function describe(list, index) {
  const a = list.lookup(index);
  if (!(a instanceof PDFDict)) return null;
  const type = name(a.lookup(N("Subtype")));
  if (!markup.has(type)) return null;
  const flags = number(a.lookup(N("F"))) || 0;
  if (flags & 2) return null; // Hidden annotations are not part of a review.
  const box = a.lookup(N("Rect"));
  if (!(box instanceof PDFArray) || box.size() !== 4) return null;
  const rect = [0,1,2,3].map(i => number(box.lookup(i)));
  if (!rect.every(Number.isFinite)) return null;
  const author = text(a.lookup(N("T"))), subject = text(a.lookup(N("Subj")));
  const contents = text(a.lookup(N("Contents")));
  const nm = text(a.lookup(N("NM")));
  const irt = a.get(N("IRT"));
  const ref = list.get(index);
  const signature = JSON.stringify([type, rect, nm, author, subject, contents]);
  return {type, rect, author: author.slice(0,256), subject: subject.slice(0,512),
    text: contents.slice(0,16384), truncated: contents.length > 16384,
    date: text(a.lookup(N("M"))).slice(0,48), isReply: irt instanceof PDFRef,
    ref: ref instanceof PDFRef ? ref.toString() : null,
    parent: irt instanceof PDFRef ? irt.toString() : null,
    // Object numbers can change on a native rewrite. Check the literal
    // parent at the same page and array slot before writing an /IRT.
    replyTo: ref instanceof PDFRef && !(flags & (32|64|128|512)) && signature.length < 20000
      ? {index, signature} : null};
}

export function replyParent(page, locator) {
  const {index, signature} = locator;
  const list = page.node.lookup(N("Annots"));
  if (list instanceof PDFArray && Number.isSafeInteger(index) && index >= 0 && index < list.size()
      && typeof signature === "string" && describe(list,index)?.replyTo?.signature === signature)
    return list.get(index);
  // Other editors and page transforms may move links/widgets in /Annots.
  // A unique, byte-for-byte equivalent parent is still safe to reply to.
  if (list instanceof PDFArray && typeof signature === "string" && signature.length < 20000) {
    let match;
    for (let i=0;i<list.size();i++) {
      try {
        if (describe(list,i)?.replyTo?.signature !== signature) continue;
        if (match) {match=null;break;}
        match=list.get(i);
      } catch { /* Ignore unrelated unreadable entries. */ }
    }
    if (match) return match;
  }
  throw Error("原批注已变化，无法定位回复对象。请重新打开文档后再回复。");
}

// Read the original document in bounded chunks when the sidebar is requested.
// Never evaluate actions, embedded files or rich-text markup from a PDF.
export function commentIndex(pages, cursor = {}) {
  let {page = 1, index = 0, endPage = pages.length} = cursor;
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(index) || index < 0)
    throw Error("批注列表位置无效");
  if (!Number.isSafeInteger(endPage) || endPage<0 || endPage>pages.length)
    throw Error("批注页码无效");
  const rows = [];
  let skipped = 0, work = 0, chars = 0;
  while (page <= endPage) {
    let list;
    try { list = pages[page-1].node.lookup(N("Annots")); }
    catch { skipped++; }
    if (list instanceof PDFArray) {
      while (index < list.size()) {
        try {
          const row = describe(list,index);
          if (row) {
            rows.push({...row, page, index});
            chars += row.text.length + (row.replyTo?.signature.length || 0);
          }
        } catch { skipped++; }
        index++;
        if (++work >= 2048 || rows.length >= 400 || chars >= 512000)
          return {rows, skipped, next: {page, index}};
      }
    }
    index = 0;
    page++;
    if (++work >= 2048) break;
  }
  return {rows, skipped, next: page <= endPage ? {page,index} : null};
}
