import { PdfEngine } from "./pdf-core.mjs";
import { portableBookmarks } from "./model.mjs";
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFString } from "./vendor/pdf-lib.js";
import { decodePdfText } from "./pdf-text-string.mjs";
import { formatPageLabel } from "./page-labels.mjs";

const N = key => PDFName.of(key);

// ISO 32000-2, 7.9.7 and 12.4.2. Absence means physical numbering.
// An invalid or ambiguous number tree disables label matching, without
// preventing the user from copying the outlines by physical page.
export function sourcePageLabels(doc,count) {
  if (!doc.catalog.has(N("PageLabels"))) return null;
  if (!Number.isSafeInteger(count) || count<1 || count>500000) return false;
  const read = obj => doc.context.lookup(obj);
  const get = (dict,key) => read(dict.get(N(key)));
  const stack=[get(doc.catalog,"PageLabels")], seen=new Set(), ranges=new Map();
  let cost=0;
  while (stack.length) {
    const node=stack.pop();
    if (!(node instanceof PDFDict) || seen.has(node) || seen.size>count*2+64) return false;
    seen.add(node);
    const kids=get(node,"Kids"), nums=get(node,"Nums");
    if (kids !== undefined) {
      if (nums !== undefined || !(kids instanceof PDFArray) || !kids.size() ||
          kids.size()+stack.length>count) return false;
      for (let i=kids.size()-1;i>=0;i--) stack.push(read(kids.get(i)));
      continue;
    }
    if (!(nums instanceof PDFArray) || !nums.size() || nums.size()%2 || nums.size()>2*count) return false;
    for (let i=0;i<nums.size();i+=2) {
      const key=read(nums.get(i)), d=read(nums.get(i+1));
      if (!(key instanceof PDFNumber) || !(d instanceof PDFDict)) return false;
      const index=key.asNumber();
      if (!Number.isInteger(index) || index<0 || index>=count || ranges.has(index)) return false;
      const s=get(d,"S"), p=get(d,"P"), n=get(d,"St");
      if ((s !== undefined && !(s instanceof PDFName)) ||
          (p !== undefined && !(p instanceof PDFString || p instanceof PDFHexString)) ||
          (n !== undefined && !(n instanceof PDFNumber))) return false;
      const style=s?.decodeText() ?? "", prefix=p ? decodePdfText(p) : "", start=n?.asNumber() ?? 1;
      if ((s && !/^[DRrAa]$/.test(style)) || !Number.isSafeInteger(start) || start<1 ||
          prefix.length>2048 || (cost+=prefix.length)>4*1024*1024) return false;
      ranges.set(index,{style,prefix,start});
    }
  }
  if (!ranges.has(0)) return false;
  const labels=[];
  let r, first, size=0;
  for (let i=0;i<count;i++) {
    if (ranges.has(i)) {r=ranges.get(i);first=i;}
    const value=r.start+(i-first);
    if (!Number.isSafeInteger(value) || (/[aA]/.test(r.style) && value>2048*26) ||
        (/[rR]/.test(r.style) && value>2048000)) return false;
    const label=formatPageLabel(r.style,value,r.prefix);
    if (label.length>2048 || (size+=label.length)>8*1024*1024) return false;
    labels.push(label);
  }
  return labels;
}

export async function readPDFBookmarks(bytes,offerLinks=false) {
  const engine=new PdfEngine();
  let source;
  try {
    source=await engine.open(bytes);
  } catch (e) {
    if (/encrypted|password/i.test(e?.message))
      throw Error("请先解锁来源 PDF，再复制书签");
    throw Error("无法读取来源 PDF 的书签，请检查文件或打开修复副本");
  }
  const result=portableBookmarks(source.nodes,"all",undefined,offerLinks);
  let labels;
  try { labels=sourcePageLabels(engine.doc,source.pageCount); }
  catch { labels=false; }
  return {...result, pageCount:source.pageCount, labels};
}
