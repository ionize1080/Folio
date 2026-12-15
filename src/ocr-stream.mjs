// Keep page geometry independent of the lifetime of its bitmap and OCR results.
export function createOCRStream({
  host, canvas, boxes, pdf, rotation, getBlocks, onPage, isLocked, toast,
  onView = () => {}, zoomControl, display = () => ({ image: true, boxes: true }),
}) {
  let pages = [], active = 0, enabled = true, closed = false, pinned = false,
    busy = false, timer, zoomTimer, zoom = zoomControl?.value || "fit";
  const shells = new Map(), mounted = new Set();
  const original = document.createElement("div");
  original.className = "ocr-stream-original";
  host.replaceChildren(original);
  original.append(canvas, boxes);

  function contentWidth() {
    const style = globalThis.getComputedStyle?.(host);
    return Math.max(100, host.clientWidth - (parseFloat(style?.paddingLeft) || 0)
      - (parseFloat(style?.paddingRight) || 0));
  }
  let width = contentWidth();
  function size(s) {
    const base = s.base || { width: 595, height: 842 };
    s.scale = zoom === "fit" ? width / base.width : Number(zoom);
    s.w = base.width * s.scale;
    s.h = base.height * s.scale;
    s.el.style.width = s.w + "px";
    s.el.style.height = s.h + "px";
    if (s.page) {
      s.view = s.page.getViewport({scale: s.scale, rotation: rotation(s.n)});
      if (s.n === active) onView(s.view, s.page);
    }
  }

  // Find the first shell ending below y. A job can have thousands of pages.
  function at(y) {
    if (!enabled) return shells.get(active);
    let lo = 0, hi = pages.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (shells.get(pages[mid]).el.getBoundingClientRect().bottom <= y) lo = mid + 1;
      else hi = mid;
    }
    return shells.get(pages[Math.min(lo, pages.length - 1)]);
  }
  function anchor(x, y) {
    const b = host.getBoundingClientRect();
    x ??= b.left + host.clientWidth / 2;
    y ??= b.top + Math.min(host.clientHeight * .35, 220);
    const s = at(y);
    if (!s) return () => {};
    const r = s.el.getBoundingClientRect();
    const fx = (x - r.left) / s.w;
    const fy = 1 + (y - r.bottom) / s.h;
    return () => {
      if (s.el.hidden || shells.get(s.n) !== s) return;
      const next = s.el.getBoundingClientRect();
      host.scrollTop += next.bottom + (fy - 1) * s.h - y;
      if (Number.isFinite(fx)) host.scrollLeft += next.left + fx * s.w - x;
    };
  }
  function discard(s) {
    s.task?.cancel();
    s.task = null;
    s.passive?.remove();
    s.passive = null;
    s.blocks = null;
    s.request = null;
    if (s.bitmap) {
      s.bitmap.width = s.bitmap.height = 0;
      s.bitmap.remove();
      s.bitmap = null;
    }
    s.page = s.view = null;
    delete s.el.dataset.ready;
    mounted.delete(s);
  }
  function overlay(s) {
    if (closed || s.n === active || !s.view) return;
    s.passive?.remove();
    const flags = display();
    if (s.bitmap) s.bitmap.style.visibility = flags.image ? "visible" : "hidden";
    if (!s.blocks || (!flags.boxes && !flags.text)) return;
    const layer = document.createElement("div");
    layer.className = "ocr-passive-boxes";
    s.blocks.forEach((b, i) => {
      const points = b.quad.map(p => s.view.convertToViewportPoint(...p));
      const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
      const hit = document.createElement("button");
      hit.className = "ocr-hit" + (b.confidence < .85 && flags.boxes ? " ocr-low-hit" : "")
        + (flags.text ? " show-text" : "") + (b.excluded ? " excluded" : "");
      hit.style.cssText = `left:${Math.min(...xs)}px;top:${Math.min(...ys)}px;width:${Math.max(...xs)-Math.min(...xs)}px;height:${Math.max(...ys)-Math.min(...ys)}px;font-size:${(Math.max(...ys)-Math.min(...ys))*.8}px;${flags.boxes ? "" : "border-color:transparent;"}`;
      hit.title = b.text;
      if (flags.text) hit.textContent = b.text;
      hit.onclick = e => { e.stopPropagation(); change(s.n, i, true); };
      layer.append(hit);
    });
    s.passive = layer;
    s.el.append(layer);
  }
  async function refreshBlocks(s) {
    if (s.n === active || !s.view) return;
    const request = s.request = {};
    try {
      const blocks = await getBlocks(s.n);
      if (closed || s.request !== request || s.n === active) return;
      s.blocks = blocks;
      overlay(s);
    } catch (e) {
      if (s.request === request) s.el.dataset.error = e.message;
    }
  }
  function paint(s) {
    if (s.task) return s.task.promise;
    if (s.el.dataset.ready || closed) return;
    mounted.add(s);
    const task = s.task = { cancel() {} };
    task.promise = (async () => {
      try {
        const page = await pdf.getPage(s.n);
        if (closed || s.task !== task) return;
        const restore = anchor();
        s.page = page;
        s.base = page.getViewport({scale: 1, rotation: rotation(s.n)});
        size(s);
        restore();
        const v = s.view;
        // Bound raster memory separately from CSS size, including unusually large scans.
        const ratio = Math.min(globalThis.devicePixelRatio || 1, 2,
          Math.sqrt(8_000_000 / (v.width * v.height)), 8192 / Math.max(v.width, v.height));
        const c = document.createElement("canvas");
        c.width = Math.ceil(v.width * ratio);
        c.height = Math.ceil(v.height * ratio);
        const render = page.render({canvasContext: c.getContext("2d"), viewport: v,
          transform: [ratio, 0, 0, ratio, 0, 0]});
        task.cancel = () => render.cancel();
        await render.promise;
        if (closed || s.task !== task) return;
        if (s.n === active) {
          canvas.width = c.width;
          canvas.height = c.height;
          canvas.getContext("2d").drawImage?.(c, 0, 0);
          c.width = c.height = 0;
        } else {
          s.bitmap?.remove();
          s.bitmap = c;
          s.el.append(c);
          overlay(s);
          if (!s.blocks && !s.request) refreshBlocks(s);
        }
        s.el.dataset.ready = "1";
        delete s.el.dataset.error;
      } catch (e) {
        if (s.task !== task || e.name === "RenderingCancelledException") return;
        s.el.dataset.error = e.message;
        if (s.n === active) toast(e.message);
      } finally {
        if (s.task === task) s.task = null;
      }
    })();
    return task.promise;
  }

  function scan(navigate = true) {
    if (closed || !active) return;
    const b = host.getBoundingClientRect();
    const keep = new Set([shells.get(active)]);
    if (enabled) {
      const start = at(b.top - 400)?.index ?? 0;
      for (let i = start; i < pages.length && keep.size < 14; i++) {
        const s = shells.get(pages[i]);
        if (s.el.getBoundingClientRect().top > b.bottom + 400) break;
        keep.add(s);
      }
    }
    for (const s of mounted) if (!keep.has(s)) discard(s);
    for (const s of keep) if (s) paint(s);
    const y = b.top + Math.min(b.height * .35, 220), next = at(y);
    if (navigate && enabled && next && next.n !== active && next.el.getBoundingClientRect().top <= y
      && !busy && !pinned && !isLocked()) change(next.n, null, false);
  }
  async function change(n, index, reveal) {
    if (busy || (isLocked() && !reveal)) return;
    busy = true;
    try {
      await onPage(n, index, reveal);
      if (reveal) pinned = true;
    } catch (e) { toast(e.message); }
    finally { busy = false; }
  }
  function move(n, reveal = false) {
    if (!shells.has(n)) setPages([...pages, n]);
    const s = shells.get(n);
    if (!s || closed) return;
    if (active !== n || !s.el.dataset.ready) {
      const old = shells.get(active);
      if (old && old !== s) {
        old.el.classList.toggle("active", false);
        old.el.hidden = !enabled;
        discard(old);
      }
      active = n;
      s.el.hidden = false;
      s.el.classList.toggle("active", true);
      s.passive?.remove();
      s.passive = s.request = s.blocks = null;
      s.el.append(original);
      if (s.bitmap) {
        canvas.width = s.bitmap.width;
        canvas.height = s.bitmap.height;
        canvas.getContext("2d").drawImage?.(s.bitmap, 0, 0);
        s.bitmap.remove();
        s.bitmap = null;
      } else if (old !== s) canvas.width = 1;
    }
    if (s.view) onView(s.view, s.page);
    if (reveal) {
      pinned = true;
      host.scrollTop += s.el.getBoundingClientRect().top - host.getBoundingClientRect().top - (host.clientTop || 0);
    }
    const pending = paint(s);
    scan(false);
    return pending;
  }
  function setPages(list) {
    list = [...new Set(list)].sort((a,b) => a-b);
    if (pages.length === list.length && pages.every((n,i) => n === list[i])) return;
    const previous = active;
    const offset = shells.get(active)?.el.getBoundingClientRect().top;
    for (const s of mounted) discard(s);
    active = 0;
    pages = list;
    host.replaceChildren(original);
    shells.clear();
    pages.forEach((n, index) => {
      const el = document.createElement("section");
      el.className = "ocr-stream-page";
      el.dataset.page = n;
      el.hidden = !enabled && n !== previous;
      const label = document.createElement("div");
      label.className = "ocr-stream-label";
      label.textContent = `第 ${n} 页${index && n > pages[index-1]+1 ? " · 中间页面不在当前范围" : ""}`;
      el.append(label);
      el.onclick = e => {
        if (n !== active && !e.target.closest("button,input,textarea,select")) change(n, null, true);
      };
      const s = { n, el, index };
      shells.set(n, s);
      size(s);
      host.append(el);
    });
    if (shells.has(previous)) {
      move(previous);
      host.scrollTop += shells.get(previous).el.getBoundingClientRect().top - offset;
    }
  }
  function setMode(value) {
    const restore = anchor();
    enabled = value;
    host.classList.toggle("ocr-continuous", enabled);
    for (const s of shells.values()) s.el.hidden = !enabled && s.n !== active;
    restore();
    scan();
  }
  function rescale(mode, x, y) {
    const restore = anchor(x, y);
    zoom = mode;
    width = contentWidth();
    for (const s of shells.values()) {
      if (s.task) { s.task.cancel(); s.task = null; }
      delete s.el.dataset.ready;
      size(s);
      if (s.blocks) overlay(s);
    }
    restore();
    clearTimeout(zoomTimer);
    clearTimeout(timer);
    zoomTimer = setTimeout(scan, 85);
  }
  function wheel(e) {
    if (!e.ctrlKey && !e.metaKey) { pinned = false; return; }
    e.preventDefault();
    e.stopPropagation();
    if (!zoomControl || !e.deltaY || !active) return;
    const current = shells.get(active).scale;
    const stops = Array.from(zoomControl.options, o => Number(o.value)).filter(Number.isFinite);
    const next = e.deltaY < 0 ? stops.find(v => v > current + .001)
      : stops.findLast(v => v < current - .001);
    if (next == null) return;
    zoomControl.value = String(next);
    rescale(String(next), e.clientX, e.clientY);
  }
  function scroll() {
    clearTimeout(timer);
    timer = setTimeout(scan, 90);
  }
  const unpin = () => { pinned = false; };
  const scrollPointer = e => { if (e.target === host) unpin(); };
  host.addEventListener("wheel", wheel, { passive: false });
  host.addEventListener("scroll", scroll, { passive: true });
  host.addEventListener("touchstart", unpin, { passive: true });
  host.addEventListener("pointerdown", scrollPointer);
  const observer = globalThis.ResizeObserver && new ResizeObserver(() => {
    if (!closed && zoom === "fit" && width !== contentWidth()) rescale(zoom);
  });
  observer?.observe(host);
  return {
    pin() { pinned = true; },
    setPages, setMode, move,
    zoom: mode => rescale(mode),
    displayChanged() { for (const s of mounted) overlay(s); },
    refresh(changes) {
      const affected = changes && new Set(changes.map(c => c.page));
      for (const s of mounted) if (!affected || affected.has(s.n)) refreshBlocks(s);
    },
    destroy() {
      closed = true;
      clearTimeout(timer);
      clearTimeout(zoomTimer);
      observer?.disconnect();
      host.removeEventListener("scroll", scroll);
      host.removeEventListener("wheel", wheel);
      host.removeEventListener("touchstart", unpin);
      host.removeEventListener("pointerdown", scrollPointer);
      for (const s of mounted) discard(s);
    },
  };
}
