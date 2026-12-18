import { depths, importJSON, parseTOC } from "./model.mjs";
import { exchangeBudget } from "./bookmark-transfer.mjs";
import { readBookmarkCSV, writeBookmarkCSV } from "./bookmark-csv.mjs";
import { bookmarkHTML } from "./bookmark-html.mjs";

function decode(bytes) {
  const encoding = bytes[0]===0xff && bytes[1]===0xfe ? "utf-16le" :
    bytes[0]===0xfe && bytes[1]===0xff ? "utf-16be" : "utf-8";
  try { return new TextDecoder(encoding,{fatal:true}).decode(bytes); }
  catch { throw Error("请将文本保存为 UTF-8 或带字节序标记的 UTF-16"); }
}

async function read(kind, bytes, control) {
  if (kind === "outline-pdf") {
    if (bytes.byteLength > 768 * 1024 ** 2) throw Error("当前版本单文件上限为 768 MB");
    return (await import("./bookmark-pdf.mjs")).readPDFBookmarks(bytes,true);
  }
  if (bytes.byteLength > exchangeBudget) throw Error("书签文件过大，请分支导出");
  if (kind === "xcbkm") return (await import("./bookmark-xchange.mjs")).readXChange(bytes);
  const text = decode(bytes);
  if (kind === "abtxt") return (await import("./bookmark-control.mjs")).readBookmarkControl(text,control);
  if (kind === "xml") return (await import("./bookmark-xml.mjs")).readBookmarkXML(text);
  if (kind === "csv") return readBookmarkCSV(text);
  if (kind === "json") return importJSON(text);
  if (kind === "txt") return parseTOC(text, Infinity, 0, true);
  throw Error("不支持的文件类型");
}

async function write({kind,nodes,source,labels}) {
  if (kind === "xcbkm") return (await import("./bookmark-xchange.mjs")).writeXChange(nodes);
  let text;
  if (kind === "json") text = JSON.stringify({format:"folio-outline/1",source,nodes});
  else if (kind === "xml") text = (await import("./bookmark-xml.mjs")).writeBookmarkXML(nodes);
  else if (kind === "csv") text = writeBookmarkCSV(nodes);
  else if (kind === "html") text = bookmarkHTML(nodes,source,labels);
  else if (kind === "txt") {
    const d = depths(nodes);
    let size = 0;
    text = "\ufeff" + nodes.map(n => {
      const depth = d.get(n.id);
      size += 2*depth + n.title.length + 16;
      if (size > exchangeBudget) throw Error("书签文件过大，请分支导出");
      return "  ".repeat(depth) + n.title.replace(/[\r\n\t]/g," ") + "\t" + (n.target.page || "");
    }).join("\r\n");
  } else throw Error("不支持的文件类型");
  return new TextEncoder().encode(text);
}

// Do not share the document worker or its PDF object graph with the
// exchange-file parser. Closing the dialog cancels the isolated operation.
self.onmessage = async ({data}) => {
  try {
    if (data.bytes) {
      const result = await read(data.kind,data.bytes,data.control);
      if (data.pair && result.references?.length && data.reserved?.length)
        (await import("./bookmark-xml.mjs")).resolveXMLNames(result,data.reserved);
      postMessage(data.pair ? (await import("./bookmark-pairs.mjs")).pairData(result) : result);
    } else {
      const bytes = await write(data);
      if (data.kind !== "html" && bytes.length > exchangeBudget) throw Error("书签文件过大，请分支导出");
      postMessage({bytes}, [bytes.buffer]);
    }
  } catch (e) { postMessage({error:e.message || String(e)}); }
};
