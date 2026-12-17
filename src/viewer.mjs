import {installTextSelection} from './text-selection.mjs';
import {readingContent} from './reading-content.mjs';
import {scrollDelta} from './scroll-preferences.mjs';
import {boundedCanvasScale} from './canvas-budget.mjs';
import {MAX_SCROLL_LENGTH, virtualAxis} from './scroll-axis.mjs';

// Both pages of a spread share its trailing edge, so this stays monotone
// even for a tall foldout next to a short page.
function firstRowAt(boxes, coord) {
  let lo = 0, hi = boxes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (boxes[mid].rowEnd < coord) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function entryBytes(entry) {
  let pixels = entry.canvas.width * entry.canvas.height;
  for (const { canvas } of entry.tiles.values()) pixels += canvas.width * canvas.height;
  return pixels * 4;
}

function intersects(b, x, y, w, h) {
  return b.x + b.w > x && b.x < x + w && b.y + b.h > y && b.y < y + h;
}

// Virtual page surface. PDF coordinates are always transformed by PDF.js viewports.
export class PageSurface {
  constructor(pdfjs, host, state, settings, onActive, onError) {
    Object.assign(this, { pdfjs, host, s: state, settings, onActive, onError });
    this.layout = "continuous";
    this.cover = true;
    this.gaps = true;
    this.viewRotation = 0;
    this.entries = new Map();
    this.fallback = new Map();
    this.tileSerial = 0;
    this.boxes = [];
    this.boxByPage = new Map();
    this.renderSignature = "";
    this.wheelZoomFrame = 0;
    this.wheelZoomTarget = null;
    this.epoch = 0;
    this.navigation = 0;
    this.pinnedNav = null;
    this.past = [];
    this.future = [];
    host.tabIndex = 0;
    host.addEventListener("scroll", () => this.schedule(), { passive: true });
    this.activated = null;
    host.addEventListener("pointerdown", (e) => {
      if (
        !e.target.closest(
          "input,button,textarea,[contenteditable],.page-edit-layer",
        )
      )
        host.focus({ preventScroll: true });
    });
    host.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    this.space = false;
    this.lastWheel = 0;
    this.boundary = 0;
    this.textSelection=installTextSelection(this);
    host.addEventListener("pointerdown", (e) => {
      if (!(this.space || this.hand) || e.button !== 0) return;
      e.preventDefault();
      this.drag = [e.clientX, e.clientY, this.scrollLeft, this.scrollTop];
      host.setPointerCapture(e.pointerId);
    });
    host.addEventListener("pointermove", (e) => {
      if (!this.drag) return;
      this.scrollLeft = this.drag[2] + this.drag[0] - e.clientX;
      this.scrollTop = this.drag[3] + this.drag[1] - e.clientY;
    });
    host.addEventListener("pointerup", () => (this.drag = null));
    host.addEventListener("pointercancel", () => (this.drag = null));
  }
  reset() {
    this.cancel();
    cancelAnimationFrame(this.wheelZoomFrame);
    this.wheelZoomFrame = 0;
    this.wheelZoomTarget = null;
    this.past = [];
    this.future = [];
    this.viewRotation = 0;
    this.virtualX = this.virtualY = null;
    this.originX = this.originY = 0;
    this.boxes = [];
    this.boxByPage = new Map();
    this.signature = "";
    this.renderSignature = "";
    this.activated = null;
    this.pinnedNav = null;
    this.host.querySelector("#page-shell")?.remove();
    this.host.querySelector("#page-stage")?.remove();
    this.stage = document.createElement("div");
    this.stage.id = "page-stage";
    this.host.append(this.stage);
  }
  stopRendering(e) {
    if (e.cancelled) return;
    e.cancelled = true;
    // getPage and getTextContent have no abort signal. Wake the queue now
    // and let their guarded continuations exit when the worker responds.
    e.interrupt?.();
    e.task?.cancel();
    e.textTask?.cancel();
    for (const t of e.tiles?.values() || []) t.task?.cancel();
  }
  dispose(e) {
    this.stopRendering(e);
    e.shell.remove();
    // The base canvas is detached until the first render succeeds.
    if (!e.canvas.parentNode) e.canvas.width = e.canvas.height = 0;
    for (const c of e.shell.querySelectorAll("canvas")) {
      c.width = 0;
      c.height = 0;
    }
  }
  cancel(keep = false, changedPages = null) {
    this.epoch++;
    this.tileSerial++;
    for (const [p, e] of this.entries) {
      // A new preview shares its root and unchanged page documents. Retain
      // finished canvases, but never carry a pending old getPage() across.
      if (keep && changedPages && !changedPages.has(p) && !e.interrupt &&
          e.content && e.shell.dataset.ready === "true") continue;
      this.entries.delete(p);
      this.stopRendering(e);
      if (keep && e.shell.dataset.ready === "true") {
        if (this.fallback.has(p)) this.dispose(this.fallback.get(p));
        e.canvas.style.opacity = "1";
        for (const el of [e.shell, ...e.shell.querySelectorAll("[id]")])
          el.removeAttribute("id");
        e.text.hidden = true;
        e.shell.querySelector(".pdf-navigation")?.remove();
        e.marks.hidden = true;
        e.draw.hidden = true;
        e.shell.querySelector(".target-marker")?.remove();
        e.shell.classList.add("page-fallback");
        e.shell.style.pointerEvents = "none";
        this.fallback.set(p, e);
      } else this.dispose(e);
    }
    this.activated = null;
    if (!keep) {
      this.navigation++;
      this.navigating = null;
      this.pinnedNav = null;
      // A queued scroll callback may arrive while the old PDF is being
      // destroyed. It must not remount pages from that document.
      this.boxes = [];
      this.boxByPage = new Map();
      this.signature = "";
      this.updateAgain = false;
      for (const e of this.fallback.values()) this.dispose(e);
      this.fallback.clear();
    }
  }
  get scrollLeft() {
    return this.virtualX?.value ?? this.host.scrollLeft;
  }
  set scrollLeft(x) {
    if (!this.virtualX) this.host.scrollLeft = x;
    else {
      this.virtualX.value = x;
      this.schedule();
    }
  }
  get scrollTop() {
    return this.virtualY?.value ?? this.host.scrollTop;
  }
  set scrollTop(y) {
    if (!this.virtualY) this.host.scrollTop = y;
    else {
      this.virtualY.value = y;
      this.schedule();
    }
  }
  reveal(element, block = "nearest") {
    if (!this.virtualX && !this.virtualY)
      return element.scrollIntoView({ block, inline: "nearest" });
    // Native scrollIntoView moves the compressed scrollbar by screen pixels,
    // which would overshoot a caret or placement handle in a long document.
    const view = this.host.getBoundingClientRect(), r = element.getBoundingClientRect();
    const nearest = (start, end) =>
      start * end <= 0 ? 0 : Math.abs(start) < Math.abs(end) ? start : end;
    const dx = nearest(r.left - view.left, r.right - view.left - this.host.clientWidth);
    const dy = block === "center"
      ? (r.top + r.bottom - this.host.clientHeight) / 2 - view.top
      : nearest(r.top - view.top, r.bottom - view.top - this.host.clientHeight);
    if (dx) this.scrollLeft += dx;
    if (dy) this.scrollTop += dy;
    this.positionPages();
  }
  // Rebase only mounted pages when scrolling a compressed strip.
  positionPages(force = false) {
    const x = this.virtualX ? this.scrollLeft - this.host.scrollLeft : 0;
    const y = this.virtualY ? this.scrollTop - this.host.scrollTop : 0;
    if (!force && x === this.originX && y === this.originY) return;
    this.originX = x;
    this.originY = y;
    const position = (e, b) => {
      e.shell.style.left = b.x - x + "px";
      e.shell.style.top = b.y - y + "px";
    };
    for (const e of this.entries.values()) position(e, e.b);
    for (const [p,e] of this.fallback) position(e, this.boxByPage.get(p));
  }
  rotation(p) {
    return (
      ((this.s.rotation[p] ?? this.s.info.pages[p - 1].rotation) +
        this.viewRotation) %
      360
    );
  }
  geometry(p) {
    const a = this.s.info.pages[p - 1],
      b = a.box;
    let w = b.width * (a.userUnit || 1),
      h = b.height * (a.userUnit || 1);
    if (this.rotation(p) % 180) [w, h] = [h, w];
    return { w, h };
  }
  capture(clientX, clientY) {
    if (!this.boxes.length) return null;
    const r = this.host.getBoundingClientRect();
    const sx =
        clientX === undefined ? this.host.clientWidth / 2 : clientX - r.left,
      sy = clientY === undefined ? this.host.clientHeight / 2 : clientY - r.top;
    const x = this.scrollLeft + sx,
      y = this.scrollTop + sy;
    const boxes = this.boxes, axis = this.boxAxis;
    const coord = axis === "x" ? x : y;
    const first = Math.min(firstRowAt(boxes, coord), boxes.length - 1);
    let b = boxes[first], best = this.distance(b, x, y);
    for (let i = first - 1; i >= 0; i--) {
      const gap = Math.max(0, coord - boxes[i].rowEnd);
      if (gap * gap > best) break;
      const d = this.distance(boxes[i], x, y);
      if (d <= best) { best = d; b = boxes[i]; }
    }
    for (let i = first + 1; i < boxes.length; i++) {
      const gap = Math.max(0, boxes[i][axis] - coord);
      if (gap * gap > best) break;
      const d = this.distance(boxes[i], x, y);
      if (d < best) { best = d; b = boxes[i]; }
    }
    const e = this.entries.get(b.page);
    const rx = (x - b.x) / b.w,
      ry = (y - b.y) / b.h;
    return {
      page: b.page,
      rx,
      ry,
      sx,
      sy,
      zoom: this.s.zoom,
      layout: this.layout,
      viewRotation: this.viewRotation,
      point: e?.viewport?.convertToPdfPoint(x - b.x, y - b.y),
    };
  }
  distance(b, x, y) {
    return (
      Math.max(b.x - x, 0, x - b.x - b.w) ** 2 +
      Math.max(b.y - y, 0, y - b.y - b.h) ** 2
    );
  }
  restoreAnchor(a) {
    if (!a) return;
    const b = this.boxByPage.get(a.page);
    if (!b) return;
    this.scrollLeft = b.x + a.rx * b.w - a.sx;
    this.scrollTop = b.y + a.ry * b.h - a.sy;
  }
  remember() {
    const a = this.capture();
    if (a) {
      this.past.push(a);
      if (this.past.length > 100) this.past.shift();
      this.future = [];
    }
  }
  async history(dir) {
    const from = dir < 0 ? this.past : this.future,
      to = dir < 0 ? this.future : this.past,
      a = from.at(-1);
    if (!a) return;
    const nav = ++this.navigation;
    await this.finishPageEdit(a.page);
    if (nav !== this.navigation || from.at(-1) !== a) return;
    from.pop();
    const current = this.capture();
    if (current) to.push(current);
    this.s.page = a.page;
    this.s.zoom = a.zoom;
    this.layout = a.layout;
    this.viewRotation = a.viewRotation;
    await this.refresh(a);
  }
  async refresh(anchor = this.capture(), render = true) {
    if (!this.s.pdf) return;
    const { s, host } = this;
    const width = host.clientWidth, height = host.clientHeight;
    const facing = this.layout === "two" || this.layout === "two-continuous",
      horizontal = this.layout === "horizontal",
      single = this.layout === "single" || this.layout === "two";
    const spread = (p) => Math.floor((this.cover ? p : p - 1) / 2);
    const base = this.geometry(s.page),
      margin = this.gaps ? 24 : 0,
      gap = this.gaps ? 16 : 0;
    let scale = Number(s.zoom);
    if (s.zoom === "width")
      scale =
        (width - margin * 2 - (facing ? gap : 0)) /
        (base.w * (facing ? 2 : 1));
    if (s.zoom === "fit")
      scale = Math.min(
        (width - margin * 2 - (facing ? gap : 0)) /
          (base.w * (facing ? 2 : 1)),
        (height - margin * 2) / base.h,
      );
    scale = Math.max(0.1, Math.min(12, scale || 1));
    s.scale = scale;

    const renderKey = JSON.stringify([
      this.layout,
      this.cover,
      this.gaps,
      scale,
      devicePixelRatio || 1,
      this.settings.quality || 2,
      s.rotation,
      this.viewRotation,
      single ? (facing ? spread(s.page) : s.page) : 0,
    ]);
    const key = `${renderKey}|${width}x${height}`;
    const changed = key !== this.signature;
    if (changed) {
      const needsRerender = !this.signature || renderKey !== this.renderSignature;
      this.signature = key;
      this.renderSignature = renderKey;
      if (needsRerender) this.cancel(true);
      let firstPage = single ? s.page : 1;
      let lastPage = single ? s.page : s.info.pageCount;
      if (this.layout === "two") {
        if (firstPage > 1 && spread(firstPage - 1) === spread(s.page)) firstPage--;
        if (lastPage < s.info.pageCount && spread(lastPage + 1) === spread(s.page)) lastPage++;
      }
      // Zoom and splitter drags change geometry, not page membership. Keep
      // the page index and write each box once; mounted entries hold copies.
      const count = lastPage - firstPage + 1;
      if (this.boxes?.length !== count || this.boxes[0]?.page !== firstPage) {
        this.boxes = new Array(count);
        this.boxByPage = new Map();
        for (let i = 0; i < count; i++) {
          const page = firstPage + i;
          const b = {page, rowEnd: 0, x: 0, y: 0, w: 0, h: 0};
          this.boxes[i] = b;
          this.boxByPage.set(page, b);
        }
      }
      let y = margin,
        x = margin,
        totalW = width,
        totalH = height;
      for (let i = 0; i < count;) {
        const left = this.boxes[i++];
        const pair = facing && i < count && spread(left.page) === spread(left.page + 1);
        const right = pair ? this.boxes[i++] : null;
        const a = this.geometry(left.page);
        left.w = a.w * scale;
        left.h = a.h * scale;
        let w = left.w, h = left.h;
        if (right) {
          const b = this.geometry(right.page);
          right.w = b.w * scale;
          right.h = b.h * scale;
          w += right.w + gap;
          h = Math.max(h, right.h);
        }
        left.x = horizontal ? x : Math.max(margin, (width - w) / 2);
        left.y = y;
        left.rowEnd = horizontal ? x + w : y + h;
        if (right) {
          right.x = left.x + left.w + gap;
          right.y = y;
          right.rowEnd = left.rowEnd;
        }
        totalW = Math.max(totalW, left.x + w + margin);
        if (horizontal) {
          x += w + gap;
          totalH = Math.max(totalH, h + 2 * margin);
        } else {
          y += h + gap;
          totalH = Math.max(totalH, y - gap + margin);
        }
      }
      this.virtualX = virtualAxis(host, totalW, true);
      this.virtualY = virtualAxis(host, totalH);
      this.stage.style.width = Math.min(totalW, MAX_SCROLL_LENGTH) + "px";
      this.stage.style.height = Math.min(totalH, MAX_SCROLL_LENGTH) + "px";
      this.stage.style.overflow = this.virtualX || this.virtualY ? "clip" : "";
      // Boxes are laid out in page order along one axis; updateVisible()
      // binary-searches that axis instead of scanning every page per frame.
      this.boxAxis = horizontal ? "x" : "y";
      if (!needsRerender) {
        // Viewport resized without changing render scale/layout: reposition
        // mounted pages in place without discarding or re-rendering canvases.
        for (const [p, e] of this.entries) {
          const b = this.boxByPage.get(p);
          if (!b) {
            this.dispose(e);
            this.entries.delete(p);
            continue;
          }
          e.b = { ...b };
        }
      }
    }
    for (const [p, e] of this.fallback) {
      const b = this.boxByPage.get(p);
      if (!b) {
        this.dispose(e);
        this.fallback.delete(p);
        continue;
      }
      e.shell.style.transformOrigin = "0 0";
      e.shell.style.transform = `scale(${b.w / e.b.w},${b.h / e.b.h})`;
    }
    this.restoreAnchor(anchor);
    this.positionPages(changed);
    if (render) await this.update();
  }
  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.update(false).catch(this.onError);
    });
  }
  // Scroll-driven updates (force = false) skip re-activating the page that is
  // already active; any other caller keeps the full onActive refresh.
  async update(force = true) {
    if (force) this.forceActivate = true;
    this.updateAgain = true;
    if (this.updatePromise) {
      // A scrollbar jump can otherwise sit behind an expensive, obsolete
      // page fetch, render or text-layer pass. Preserve nearby prefetches.
      const pending = this.pendingPage, entry = this.entries.get(pending);
      if (entry && !(this.navigating && pending === this.s.page) && !this.isEditing(pending)) {
        const {clientWidth: w, clientHeight: h} = this.host;
        const x = this.scrollLeft, y = this.scrollTop;
        if (!intersects(entry.b, x - 150, y - h * 0.65, w + 300, h * 2.3)) {
          this.dispose(entry);
          this.entries.delete(pending);
        }
      }
      return this.updatePromise;
    }
    this.updatePromise = (async () => {
      while (this.updateAgain) {
        this.updateAgain = false;
        await this.updateVisible();
      }
    })();
    try {
      await this.updatePromise;
    } finally {
      this.updatePromise = null;
    }
  }
  isEditing(page) {
    return this.s.flowEdit?.editing && this.s.flowEdit.page === page;
  }
  boxesIn(x, y, w, h) {
    const boxes = this.boxes,
      axis = this.boxAxis || "y",
      low = axis === "x" ? x : y,
      high = axis === "x" ? x + w : y + h;
    const candidates = [];
    for (let i = firstRowAt(boxes, low); i < boxes.length && boxes[i][axis] < high; i++)
      if (intersects(boxes[i], x, y, w, h)) candidates.push(boxes[i]);
    return candidates;
  }
  async updateVisible() {
    if (!this.boxes.length) return;
    this.positionPages();
    const {clientWidth: w, clientHeight: h} = this.host;
    const x = this.scrollLeft, y = this.scrollTop;
    const wanted = this.boxesIn(x - 150, y - h * 0.65, w + 300, h * 2.3)
      .sort(
        (a, b) =>
          this.distance(a, x + w / 2, y + h / 2) -
          this.distance(b, x + w / 2, y + h / 2),
      )
      .slice(0, 8);
    // Keep the active editor mounted while its caret travels into the
    // pasteboard. Scroll position must not silently select the next PDF page.
    const editingPage = this.s.flowEdit?.editing ? this.s.flowEdit.page : null;
    const editingBox =
      editingPage && this.boxByPage.get(editingPage);
    if (editingBox && !wanted.some((b) => b.page === editingPage))
      wanted.push(editingBox);
    const keep = new Set(wanted.map((b) => b.page));
    for (const [p, e] of this.entries)
      if (!keep.has(p) && this.entries.size > 6) {
        this.dispose(e);
        this.entries.delete(p);
      }
    for (const [p, e] of this.fallback)
      if (!keep.has(p)) {
        this.dispose(e);
        this.fallback.delete(p);
      }
    // Sequential render prioritizes center; already running work is shared by its promise.
    const epoch = this.epoch;
    for (const b of wanted) {
      if (epoch !== this.epoch || this.updateAgain) return;
      const promise = this.ensure(b);
      this.pendingPage = b.page;
      try {
        await promise;
      } finally {
        this.pendingPage = null;
      }
    }
    if (epoch !== this.epoch || this.updateAgain) return;
    const visible = wanted.filter(
      (b) => this.distance(b, x + w / 2, y + h / 2) === 0,
    );
    if (
      this.pinnedNav &&
      (performance.now() > this.pinnedNav.until ||
        Math.abs(x - this.pinnedNav.x) > 2 ||
        Math.abs(y - this.pinnedNav.y) > 2)
    ) {
      this.pinnedNav = null;
    }
    const pinnedBox =
      this.pinnedNav && this.boxByPage.get(this.pinnedNav.page);
    const b =
      pinnedBox || visible.find((b) => b.page === this.s.page) || wanted[0];
    const force = this.forceActivate;
    this.forceActivate = false;
    const activatePage = editingBox ? editingPage : b && !this.navigating ? b.page : null;
    // Each scroll frame used to re-run activate(): strip/reassign the ids of
    // every cached page (style invalidation) and the app's onActive callback
    // (marks, overlays, toolbar sync). Skip it when nothing it depends on changed.
    if (activatePage != null && (force || !this.isActive(activatePage)))
      this.activate(activatePage);
    this.onScroll?.();
    this.scheduleTiles();
  }
  async ensure(b) {
    if (this.entries.has(b.page)) return this.entries.get(b.page).promise;
    const shell = document.createElement("div");
    shell.className = "pdf-page";
    shell.dataset.page = b.page;
    shell.style.cssText = `left:${b.x - this.originX}px;top:${b.y - this.originY}px;width:${b.w}px;height:${b.h}px;--scale-factor:${this.s.scale};--total-scale-factor:${this.s.scale};--user-unit:1`;
    const canvas = document.createElement("canvas"),
      text = document.createElement("div"),
      marks = document.createElement("div"),
      draw = document.createElement("div");
    text.className = "textLayer precise-text-layer";
    marks.className = "marks";
    draw.className = "draw";
    shell.style.background = "transparent";
    const tileLayer = document.createElement("div");
    tileLayer.className = "page-tiles";
    shell.append(tileLayer, text, marks, draw);
    // Render the nearest page first, but keep native text selection and reading
    // order aligned with PDF page numbers when cached pages remount.
    let before = null;
    for (let node = this.stage.lastElementChild; node && Number(node.dataset.page) > b.page; node = node.previousElementSibling) {
      before = node;
    }
    this.stage.insertBefore(shell, before);
    const e = {
      shell,
      canvas,
      text,
      marks,
      draw,
      tileLayer,
      tiles: new Map(),
      b: { ...b },
      cancelled: false,
    };
    this.entries.set(b.page, e);
    const pdf = this.s.pdf,
      scale = this.s.scale;
    const interrupted = new Promise(resolve => { e.interrupt = resolve; });
    const rendering = (async () => {
      const p = await pdf.getPage(b.page);
      if (e.cancelled) return;
      e.page = p;
      e.viewport = p.getViewport({ scale, rotation: this.rotation(b.page) });
      // PDF.js TextLayer needs scale * userUnit and the minimum font-size correction.
      shell.style.setProperty(
        "--total-scale-factor",
        e.viewport.scale * e.viewport.userUnit,
      );
      const vp = e.viewport,
        ratio = boundedCanvasScale(
          vp.width, vp.height,
          Math.min(devicePixelRatio || 1, this.settings.quality || 2),
        );
      e.ratio = ratio;
      e.lastUsed = performance.now();
      canvas.width = Math.max(1, Math.ceil(vp.width * ratio));
      canvas.height = Math.max(1, Math.ceil(vp.height * ratio));
      canvas.style.width = vp.width + "px";
      canvas.style.height = vp.height + "px";
      // A prepared tab can get just one animation frame per second on
      // Windows. Keep the screen intent (fonts, layers and annotations)
      // while letting this isolated renderer run the first paint off-clock.
      const preparing = document.body.classList.contains("inactive-document-view");
      e.task = p.render({
        useRequestAnimationFrame: !preparing,
        canvasContext: canvas.getContext("2d", { alpha: false }),
        viewport: vp,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null,
      });
      await e.task.promise;
      if (e.cancelled) return;
      shell.prepend(canvas);
      shell.style.background = "white";
      shell.dataset.ready = "true";
      const old = this.fallback.get(b.page);
      if (
        old &&
        ratio >=
          Math.min(devicePixelRatio || 1, this.settings.quality || 2) - 0.001
      ) {
        this.dispose(old);
        this.fallback.delete(b.page);
      }
      if (this.fallback.has(b.page)) {
        canvas.style.opacity = "0";
        shell.style.background = "transparent";
      }
      this.scheduleTiles();
      void this.mountLinks?.(e,b.page).catch(()=>{});
      const content = await readingContent(p);
      if (e.cancelled) return;
      e.content = content;
      e.textTask = new this.pdfjs.TextLayer({
        textContentSource: content,
        container: text,
        viewport: vp,
      });
      await e.textTask.render();
      if (e.cancelled) return;
      this.textSelection.schedule();
      shell.dataset.ready = "true";
    })().catch((err) => {
      if (!e.cancelled && err.name !== "RenderingCancelledException")
        this.onError(err);
    });
    e.promise = Promise.race([rendering, interrupted]).finally(() => { e.interrupt = null; });
    return e.promise;
  }
  scheduleTiles() {
    this.tilesAgain = true;
    if (this.tileRunning || this.tileTimer) return;
    this.tileTimer = setTimeout(async () => {
      this.tileTimer = null;
      if (this.tileRunning) return;
      this.tileRunning = true;
      try {
        while (this.tilesAgain) {
          this.tilesAgain = false;
          await this.renderTiles(this.tileSerial);
        }
      } catch (e) {
        this.onError(e);
      } finally {
        this.tileRunning = false;
      }
    }, 16);
  }
  canvasBytes() {
    let bytes = 0;
    for (const e of this.entries.values()) bytes += entryBytes(e);
    for (const e of this.fallback.values()) bytes += entryBytes(e);
    return bytes;
  }
  async renderTiles(serial) {
    const ratio = Math.min(devicePixelRatio || 1, this.settings.quality || 2),
      size = 512,
      budget = 128 * 1024 * 1024,
      h = this.host;
    const desired = [],
      visibleKeys = new Map();
    const vx = this.scrollLeft,
      vy = this.scrollTop,
      vw = h.clientWidth,
      vh = h.clientHeight;
    for (const e of this.entries.values()) {
      if (e.cancelled || e.shell.dataset.ready !== "true") continue;
      const b = e.b,
        v = e.viewport;
      const visible = intersects(b, vx, vy, vw, vh);
      if (visible) e.lastUsed = performance.now();
      if (e.ratio >= ratio - 0.001) {
        if (!e.shell.dataset.sharp) e.shell.dataset.sharp = "true";
        continue;
      }
      const keys = new Set();
      visibleKeys.set(e, keys);
      for (
        let iy = Math.max(0, Math.floor((vy - b.y - size) / size));
        iy <=
        Math.min(
          Math.ceil(v.height / size) - 1,
          Math.floor((vy + vh - b.y + size) / size),
        );
        iy++
      )
        for (
          let ix = Math.max(0, Math.floor((vx - b.x) / size));
          ix <=
          Math.min(
            Math.ceil(v.width / size) - 1,
            Math.floor((vx + vw - b.x) / size),
          );
          ix++
        ) {
          const key = ix + ":" + iy,
            x = ix * size,
            y = iy * size;
          const isVisible =
            b.x + x + size > vx &&
            b.x + x < vx + vw &&
            b.y + y + size > vy &&
            b.y + y < vy + vh;
          if (isVisible) keys.add(key);
          const t = e.tiles.get(key);
          if (t) {
            t.lastUsed = performance.now();
            continue;
          }
          desired.push({
            e,
            key,
            x,
            y,
            priority: isVisible ? 0 : 1,
            distance: Math.abs(b.y + y - vy - vh / 2),
          });
        }
    }
    desired.sort((a, b) => a.priority - b.priority || a.distance - b.distance);
    for (const q of desired) {
      if (serial !== this.tileSerial) return;
      const { e, key, x, y } = q,
        v = e.viewport;
      if (e.cancelled || e.tiles.has(key)) continue;
      // Scroll updates reprioritize after the current tile, without discarding completed work.
      if (this.tilesAgain) break;
      const w = Math.min(size, v.width - x),
        hh = Math.min(size, v.height - y);
      if (q.priority && this.canvasBytes() + Math.ceil(w * ratio) * Math.ceil(hh * ratio) * 4 > budget) break;
      const c = document.createElement("canvas");
      c.width = Math.ceil(w * ratio);
      c.height = Math.ceil(hh * ratio);
      c.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${hh}px`;
      const t = { canvas: c, lastUsed: performance.now() };
      e.tiles.set(key, t);
      try {
        t.task = e.page.render({
          canvasContext: c.getContext("2d", { alpha: false }),
          viewport: v,
          transform: [ratio, 0, 0, ratio, -x * ratio, -y * ratio],
          background: "white",
        });
        await t.task.promise;
        if (serial !== this.tileSerial || e.cancelled) {
          e.tiles.delete(key);
          c.width = 0;
          continue;
        }
        e.tileLayer.append(c);
        t.ready = true;
        // Yield a frame after offscreen prefetch tiles so UI clicks & scrolling stay instant.
        if (q.priority > 0) await new Promise((r) => requestAnimationFrame(r));
      } catch (err) {
        e.tiles.delete(key);
        c.width = 0;
        if (err.name !== "RenderingCancelledException") throw err;
      }
    }
    // A canceled tile can finish after the next zoom has installed its own
    // fallback. Never evict that fallback using an obsolete visibility map.
    if (serial !== this.tileSerial) return;
    for (const [e, keys] of visibleKeys) {
      if (e.cancelled) continue;
      // Once a page leaves the viewport, its current base render suffices
      // for prefetch. Retaining a second full-size fallback wastes memory.
      if ([...keys].every((key) => e.tiles.get(key)?.ready)) {
        const old = this.fallback.get(e.b.page);
        if (old) {
          this.dispose(old);
          this.fallback.delete(e.b.page);
        }
        e.canvas.style.opacity = "1";
        e.shell.style.background = "white";
        if (keys.size && !e.shell.dataset.sharp) e.shell.dataset.sharp = "true";
      }
    }
    // Byte-based LRU includes base canvases, tiles and fallback canvases, not just a page count.
    let bytes = this.canvasBytes();
    if (bytes > budget) {
      // Prefer dropping old high-resolution tiles to discarding whole text
      // layers and base renders. Never unmount the page being edited.
      const stale = [];
      for (const e of this.entries.values())
        for (const [key, t] of e.tiles)
          if (!visibleKeys.get(e)?.has(key) && t.ready) stale.push({ e, key, t });
      stale.sort((a, b) => a.t.lastUsed - b.t.lastUsed);
      for (const { e, key, t } of stale) {
        if (bytes <= budget) break;
        bytes -= t.canvas.width * t.canvas.height * 4;
        t.canvas.remove();
        t.canvas.width = 0;
        e.tiles.delete(key);
      }
    }
    if (bytes > budget) {
      const offscreen = [...this.entries.values()]
        .filter(e => !this.isEditing(e.b.page) && !intersects(e.b, vx, vy, vw, vh))
        .sort((a, b) => (a.lastUsed || 0) - (b.lastUsed || 0));
      for (const e of offscreen) {
        if (bytes <= budget) break;
        bytes -= entryBytes(e);
        this.dispose(e);
        this.entries.delete(e.b.page);
      }
    }
    this.tileBytes = [...this.entries.values()].reduce(
      (n, e) =>
        n +
        [...e.tiles.values()].reduce(
          (v, t) => v + t.canvas.width * t.canvas.height * 4,
          0,
        ),
      0,
    );
  }
  isActive(page) {
    const e = this.entries.get(page),
      a = this.activated;
    return (
      !!a &&
      a.entry === e &&
      a.page === page &&
      this.s.page === page &&
      this.s.view === e.viewport &&
      this.s.currentText === e.content &&
      e.shell.id === "page-shell"
    );
  }
  activate(page) {
    const e = this.entries.get(page);
    if (!e?.viewport || e.cancelled) return;
    const prev = this.activated?.entry;
    if (prev && prev !== e) {
      for (const el of [prev.shell, prev.canvas, prev.text, prev.marks, prev.draw])
        el.removeAttribute("id");
    }
    this.activated = { entry: e, page };
    if (e.shell.id !== "page-shell") {
      [e.shell.id, e.canvas.id, e.text.id, e.marks.id, e.draw.id] = [
        "page-shell",
        "pdf-canvas",
        "text-layer",
        "mark-layer",
        "draw-layer",
      ];
    }
    this.s.page = page;
    this.s.view = e.viewport;
    this.s.currentText = e.content;
    this.onActive(e);
  }
  context() {
    const {host}=this,x=this.scrollLeft,y=this.scrollTop,w=host.clientWidth,h=host.clientHeight;
    const visible=this.boxesIn(x,y,w,h).map(b=>{
      const left=Math.max(x,b.x),top=Math.max(y,b.y),right=Math.min(x+w,b.x+b.w),bottom=Math.min(y+h,b.y+b.h);
      return {page:b.page,region:[(left-b.x)/b.w,(top-b.y)/b.h,(right-left)/b.w,(bottom-top)/b.h],area:Math.max(0,right-left)*Math.max(0,bottom-top)};
    }).filter(b=>b.area>0).sort((a,b)=>b.area-a.area);
    return {currentPage:this.s.flowEdit?.editing?this.s.flowEdit.page:visible[0]?.page||this.s.page,
      visiblePages:visible.slice(0,16).map(({area,...rest})=>rest),zoom:this.s.scale,layout:this.layout};
  }
  async finishPageEdit(destination) {
    const editor = this.s.flowEdit || this.s.imageEdit;
    if (!editor) return;
    // Consecutive page jumps can arrive while the editor is generating its
    // fragment. Apply the draft once and let the latest navigation win.
    if (this.leavingEditor?.editor === editor) return this.leavingEditor.promise;
    if (editor.page === destination) return;
    const pending = { editor, promise: editor.finish(true) };
    this.leavingEditor = pending;
    try {
      await pending.promise;
    } finally {
      if (this.leavingEditor === pending) this.leavingEditor = null;
    }
  }
  async go(page, target = null, history = true) {
    if (!this.s.pdf) return;
    const nav=++this.navigation;this.navigating=nav;
    page=Math.max(1,Math.min(this.s.info.pageCount,Number(page)||1));
    try{
      await this.finishPageEdit(page);
      if(nav!==this.navigation)return;
      if(history)this.remember();
      // Resolve geometry before moving the viewport. In particular, never scroll
      // to b.y, paint, and then scroll another 16 px for a page-top destination.
      const pdfPage=await this.s.pdf.getPage(page);if(nav!==this.navigation)return;
      this.s.page=page;await this.refresh(null,false);if(nav!==this.navigation)return;
      const b=this.boxByPage.get(page);if(!b)return;
      const vp=pdfPage.getViewport({scale:this.s.scale,rotation:this.rotation(page)}),a=target?.args||[];
      const clamp=(val,lo,hi)=>Math.max(lo,Math.min(hi,val));
      const [topX,topY]=vp.convertToPdfPoint(0,0);
      let point=null,hasX=false,hasY=false;
      if(target?.mode==='XYZ'){
        hasX=Number.isFinite(a[0]);
        hasY=Number.isFinite(a[1]);
        const p=vp.convertToViewportPoint(hasX?a[0]:topX,hasY?a[1]:topY);
        point=[clamp(p[0],0,vp.width),clamp(p[1],0,vp.height)];
      }else if(['FitH','FitBH'].includes(target?.mode)){
        hasY=Number.isFinite(a[0]);
        const p=vp.convertToViewportPoint(topX,hasY?a[0]:topY);
        point=[0,clamp(p[1],0,vp.height)];
      }else if(['FitV','FitBV'].includes(target?.mode)){
        hasX=Number.isFinite(a[0]);
        const p=vp.convertToViewportPoint(hasX?a[0]:topX,topY);
        point=[clamp(p[0],0,vp.width),0];
      }else if(target?.mode==='FitR'&&a.length>=4&&a.slice(0,4).every(Number.isFinite)){
        hasX=hasY=true;
        const r=vp.convertToViewportRectangle(a);
        point=[clamp(Math.min(r[0],r[2]),0,vp.width),clamp(Math.min(r[1],r[3]),0,vp.height)];
      }
      this.marker=point&&(hasX||hasY)?{page,point,native:vp.convertToPdfPoint(...point)}:null;
      const vw=this.host.clientWidth;
      if(b.w<=vw){
        this.scrollLeft=Math.max(0,b.x-Math.max(0,(vw-b.w)/2));
      }else if(point&&hasX){
        const maxLeft=Math.max(0,b.x+b.w-vw+16);
        this.scrollLeft=Math.max(0,Math.min(b.x+point[0]-16,maxLeft));
      }else{
        this.scrollLeft=Math.max(0,b.x-24);
      }
      const padY=point&&hasY&&point[1]>0?16:0;
      this.scrollTop=Math.max(0,Math.max(b.y,b.y+(point?.[1]||0)-padY));
      this.pinnedNav={page,x:this.scrollLeft,y:this.scrollTop,until:performance.now()+300};
      this.positionPages();
      await this.ensure(b);if(nav!==this.navigation)return;
      await this.update();if(nav===this.navigation)this.activate(page);
    }finally{if(this.navigating===nav)this.navigating=null;}
  }
  async zoom(value, cx, cy) {
    this.navigation++;
    this.navigating = null;
    this.pinnedNav = null;
    const a = this.capture(cx, cy);
    this.s.zoom = value;
    await this.refresh(a);
  }
  wheel(e) {
    if (!this.s.pdf) return;
    const now = performance.now(),
      fresh = now - this.lastWheel > 200;
    this.lastWheel = now;
    if (e.ctrlKey) {
      e.preventDefault();
      const baseScale = this.wheelZoomTarget ? this.wheelZoomTarget.scale : this.s.scale;
      const nextScale = Math.max(
        0.1,
        Math.min(12, baseScale * Math.exp(-e.deltaY * 0.002)),
      );
      this.wheelZoomTarget = { scale: nextScale, cx: e.clientX, cy: e.clientY };
      if (!this.wheelZoomFrame) {
        this.wheelZoomFrame = requestAnimationFrame(() => {
          this.wheelZoomFrame = 0;
          const target = this.wheelZoomTarget;
          this.wheelZoomTarget = null;
          if (target)
            this.zoom(String(target.scale), target.cx, target.cy).catch(
              this.onError,
            );
        });
      }
      return;
    }
    const delta=scrollDelta(e,this.settings.wheelLines||3);
    if (e.shiftKey) {
      e.preventDefault();
      this.scrollLeft += delta || e.deltaX;
      return;
    }
    if (this.layout === "horizontal" && !e.deltaX) {
      e.preventDefault();
      this.scrollLeft += delta;
      return;
    }
    if (!["single", "two"].includes(this.layout)) {
      if (delta !== e.deltaY || this.virtualY || this.virtualX) {
        e.preventDefault();
        this.scrollTop += delta;
        if (e.deltaX) this.scrollLeft += e.deltaX;
      }
      return;
    }
    const down = e.deltaY > 0,
      at = down
        ? this.host.scrollTop + this.host.clientHeight >=
          this.host.scrollHeight - 2
        : this.host.scrollTop <= 1;
    if (at) {
      e.preventDefault();
      const step = this.layout === "two" ? 2 : 1;
      const next = Math.max(1, Math.min(this.s.info.pageCount, this.s.page + (down ? 1 : -1) * step));
      if (next !== this.s.page && fresh && now - this.boundary > 350) {
        this.boundary = now;
        this.go(next)
          .then(() => {
            if (!down) this.host.scrollTop = this.host.scrollHeight;
          })
          .catch(this.onError);
      }
    }else if(delta!==e.deltaY){e.preventDefault();this.host.scrollTop+=delta;}
  }
  screen(dir) {
    const h = this.host;
    if (
      ["single", "two"].includes(this.layout) &&
      ((dir > 0 && h.scrollTop + h.clientHeight >= h.scrollHeight - 2) ||
        (dir < 0 && h.scrollTop <= 1))
    ) {
      const step = this.layout === "two" ? 2 : 1;
      const next = Math.max(1, Math.min(this.s.info.pageCount, this.s.page + dir * step));
      if (next === this.s.page) return;
      return this.go(next).then(
        () => {
          if (dir < 0) h.scrollTop = h.scrollHeight;
        },
      );
    }
    if (this.layout === "horizontal") this.scrollLeft += dir * h.clientWidth * 0.9;
    else this.scrollTop += dir * h.clientHeight * 0.9;
  }
  point() {
    const e = this.entries.get(this.s.page);
    if (!e?.viewport) return [0, 0];
    const h = this.host.getBoundingClientRect(),
      r = e.shell.getBoundingClientRect();
    return e.viewport.convertToPdfPoint(
      Math.max(0, h.left - r.left),
      Math.max(0, h.top - r.top),
    );
  }
  selection() {
    const sel = window.getSelection();
    if (!sel?.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0),
      el = (
        range.startContainer.nodeType === 1
          ? range.startContainer
          : range.startContainer.parentElement
      )?.closest(".pdf-page");
    if (!el) return null;
    const page = Number(el.dataset.page),
      e = this.entries.get(page),
      rect = range.getClientRects()[0],
      r = el.getBoundingClientRect();
    if (!e || !rect) return null;
    return {
      page,
      text: sel.toString().trim(),
      point: e.viewport.convertToPdfPoint(rect.left - r.left, rect.top - r.top),
    };
  }
}
