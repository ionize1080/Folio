import { createPageInspectionCache } from "./page-inspection-cache.mjs";

const sources = new WeakMap();
const pendingPages = new WeakMap();

// Share an in-flight validated page with a Save pressed during a typing
// pause. The native bridge already caches completed pages by source digest.
export function flowPageRequest(bytes, page, edits, ocr, reference, patch) {
  const options = {
    command: "flow-background", page,
    ...(patch ? { contentPatch: true } : {}),
    edits, ocr: reference ? [] : ocr, ocrReference: reference,
  };
  if (!patch || edits.length !== 1 || edits[0].model?.text?.length > 2048 ||
      edits[0].fragment?.length > 1024 * 1024)
    return nativeRequest({bytes, ...options});
  const key = JSON.stringify(options);
  const prior = pendingPages.get(bytes);
  if (prior?.key === key) return prior.task;
  const item = {key};
  item.task = nativeRequest({bytes, ...options}).finally(() => {
    if (pendingPages.get(bytes) === item) pendingPages.delete(bytes);
  });
  pendingPages.set(bytes, item);
  return item.task;
}
export const inspectPage = createPageInspectionCache((bytes, page, kind) =>
  nativeRequest({
    command: "inspect", bytes, page,
    ...(kind === "images" ? { imagesOnly: true } : kind === "graphics" ? { graphicsOnly: true } : {}),
  }),
);
export const analyzePage = createPageInspectionCache((bytes, page) =>
  nativeRequest({ command: "layout", bytes, page }),
);
export async function nativeRequest(data) {
  if (!window.desktop?.native) throw Error("此功能需要完整桌面运行包");
  if (
    !data.bytes || data.bytes.length < 5 ||
    !window.desktop.registerSource ||
    !(data.command==="document-utilities" && ["bookmark-tools","text-outlines"].includes(data.action)) &&
    ![
      "inspect",
      "font-warm-document",
      "ocr",
      "layout",
      "heading-styles",
      "apply",
      "flow-background",
      "table-render",
      "vector-list", "studio-list", "studio-reference", "image-replace", "image-export", "document-assemble",
      "image-preview",
    ].includes(data.command)
  )
    return window.desktop.native(data);
  const bytes = data.bytes;
  const registered=await registerSource(bytes);
  const { bytes: ignored, ...args } = data;
  return window.desktop.native({ ...args, sourceHandle: registered.handle });
}
export async function registerSource(bytes) {
  let entry = sources.get(bytes);
  if (!entry) {
    entry = { promise: window.desktop.registerSource(bytes) };
    sources.set(bytes, entry);
  }
  let registered;
  try {
    registered = await entry.promise;
  } catch (e) {
    if (sources.get(bytes) === entry) sources.delete(bytes);
    throw e;
  }
  return registered;
}
export async function releaseSource(bytes) {
  pendingPages.delete(bytes);
  inspectPage.release(bytes);
  analyzePage.release(bytes);
  const entry = bytes && sources.get(bytes);
  if (!entry) return;
  sources.delete(bytes);
  try {
    await window.desktop.releaseSource((await entry.promise).handle);
  } catch {}
}
