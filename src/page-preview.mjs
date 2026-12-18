// Page previews share the unchanged document. A full PDF is materialized only
// for save/export, and its bytes are tied to this immutable edit revision.
const versions = new WeakMap();

// Keys include every edit and OCR block on the page, in painting order.
// Also invalidate pages whose last edit has been undone.
export function changedPreviewPages(previous, keys) {
  const before = versions.get(previous)?.keys || new Map();
  const changed = new Set();
  for (const [n, key] of keys) if (before.get(n) !== key) changed.add(n);
  for (const n of before.keys()) if (!keys.has(n)) changed.add(n);
  return changed;
}

// A restored project, recovery draft or history checkpoint has a complete
// rendered PDF. Only its edited pages are overrides. Keep the original PDF
// as the base so undoing the last change on a page reveals its original text.
export function restoredPreview(original, composed, pageKeys) {
  if (!pageKeys.size || original.numPages !== composed.numPages ||
      [...pageKeys.keys()].some(n=>!Number.isInteger(n)||n<1||n>original.numPages))
    throw Error("内容预览页码无效");
  const shared={refs:pageKeys.size}, promise=Promise.resolve(composed);
  const pages=new Map();
  for(const [number,key] of pageKeys)pages.set(number,{key,number,shared,promise,refs:1});
  return createPreview({pdf:original,refs:1},pageKeys,pages,null,()=>composed.getData());
}

export function pagePreview(previous, pageKeys, renderPage, materialize) {
  let old = versions.get(previous);
  if (!old) {
    old = { root: { pdf: previous, refs: 1 }, pages: new Map() };
    versions.set(previous, old);
  }
  const root = old.root;
  root.refs++;
  const pages = new Map();
  for (const [number, entry] of old.pages) {
    if (pageKeys.get(number) === entry.key) {
      entry.refs++;
      pages.set(number, entry);
    }
  }
  return createPreview(root,pageKeys,pages,renderPage,materialize);
}

function createPreview(root,pageKeys,pages,renderPage,materialize) {
  const state = {root,keys:pageKeys,pages,closed:false,bytes:null};
  const data = () => state.bytes ||= Promise.resolve().then(materialize).catch((error) => {
    state.bytes = null;
    throw error;
  });
  const methods = {
    prepareExport() {
      if (!state.closed) void data().catch(() => {});
    },
    async getPage(number) {
      if (state.closed) throw Error("页面预览已关闭");
      if (!pageKeys.has(number)) return root.pdf.getPage(number);
      let entry = state.pages.get(number);
      if (!entry) {
        entry = { key: pageKeys.get(number), refs: 1 };
        entry.promise = Promise.resolve().then(() => renderPage(number));
        state.pages.set(number, entry);
      }
      const doc = await entry.promise;
      if (state.closed) throw Error("页面预览已关闭");
      const page = await doc.getPage(entry.number||1);
      return new Proxy(page, {
        get(target, property) {
          if (property === "pageNumber") return number;
          // Cross-page destinations belong to the original document.
          if (property === "getAnnotations")
            return async (...args) =>
              (await root.pdf.getPage(number)).getAnnotations(...args);
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
    async getData() {
      if (state.closed) throw Error("页面预览已关闭");
      return new Uint8Array(await data()).slice();
    },
    destroy() {
      return disposePreview(proxy);
    },
  };
  const proxy = new Proxy(root.pdf, {
    get(target, property) {
      if (property in methods) return methods[property];
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  versions.set(proxy, state);
  return proxy;
}

export async function disposePreview(pdf) {
  const state = versions.get(pdf);
  if (!state) return pdf.destroy();
  if (state.closed) return;
  state.closed = true;
  const pending = [];
  for (const entry of state.pages.values()) {
    if (--entry.refs === 0 && (!entry.shared || --entry.shared.refs===0))
      pending.push(
        entry.promise.then(
          (doc) => doc.destroy(),
          () => {},
        ),
      );
  }
  state.pages.clear();
  if (--state.root.refs === 0) pending.push(state.root.pdf.destroy());
  await Promise.all(pending);
}
