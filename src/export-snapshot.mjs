import { annotationTitles } from "./annotation-style.mjs";
import { t } from "./i18n.mjs";

// One immutable input for save, append and output comparison. Applied native
// content lives in PDF.js; the structural worker can still hold original bytes.
const contentSnapshots=new WeakMap();
// Only live, native-validated previews may supply a page stream. Never read
// one from a project, recovery record, clipboard or an edit's own fields.
const preparedPages = new WeakMap();
export function rememberPageContent(pdf, edits, patch) {
  if (patch && edits.length === 1 && edits[0].page === patch.page &&
      edits[0].type === "flow" && Object.isFrozen(edits)) {
    preparedPages.set(pdf, { edits, patch, id: crypto.randomUUID() });
    return true;
  }
  return false;
}
export async function buildExportSnapshot(S, settings, session, allowPageContent = false) {
  const token = session.capture();
  const pdf = S.pdf;
  const snapshot = structuredClone({
    nodes: S.nodes,
    rotations: S.rotation,
    annotations: S.annotations.map(a => ({...a,
      subject: a.subject || t(a.replyTo ? "回复" : annotationTitles[a.type] || "批注")})),
    metadata: S.metadata,
    showBookmarks: settings.showBookmarks,
  });
  let contentBytes=null,contentRevision=null;
  const prepared = allowPageContent && !S.ocr.length && !S.ocrReference && preparedPages.get(pdf);
  if (prepared && prepared.edits === S.nativeEdits) {
    snapshot.contentPatch = prepared.patch;
    contentRevision = prepared.id;
  } else if(S.nativeEdits.length||S.ocr.length){
    let cached=contentSnapshots.get(pdf);
    if(!cached){cached={id:crypto.randomUUID(),bytes:Promise.resolve(pdf.getData()).then(b=>new Uint8Array(b))};contentSnapshots.set(pdf,cached);cached.bytes.catch(()=>contentSnapshots.delete(pdf));}
    contentBytes=await cached.bytes;contentRevision=cached.id;
  }
  session.assert(token);
  if (pdf !== S.pdf) throw Error("文档已变化，本次结果未应用");
  return { ...snapshot, contentBytes, contentRevision };
}
