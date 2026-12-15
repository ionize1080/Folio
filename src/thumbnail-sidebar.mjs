// Virtualized, lazy-rendered PDF page thumbnail sidebar.
// Features commercial PDF reader Ctrl+Wheel continuous zooming with automatic
// multi-column reflow, scroll-anchor preservation, and zero-flicker LRU cache.
import {MAX_SCROLL_LENGTH, virtualAxis} from './scroll-axis.mjs';

const MAX_CACHE = 64;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const OVERSCAN_PX = 320;
const PAD_Y = 12;
const GAP = 10;
const LABEL_H = 22;
const MIN_THUMB_W = 72;
const MAX_THUMB_W = 240;
const DEFAULT_THUMB_W = 156;

export function installThumbnailSidebar({
  S,
  surface,
  goPage,
  contextMenu,
  actions,
  guarded,
  createBookmark,
  setRangeMark,
  onModeChange = () => {},
}) {
  const aside = document.querySelector(".outline-panel");
  const panel = document.getElementById("thumb-panel");
  const list = document.getElementById("thumb-list");
  const spacer = document.getElementById("thumb-spacer");
  const rowsHost = document.getElementById("thumb-rows");
  const emptyEl = document.getElementById("thumb-empty");
  const statusEl = document.getElementById("thumb-status");
  const footInfoEl = document.getElementById("thumb-foot-info");
  const countBadge = document.getElementById("thumb-page-count");
  const tabBookmarks = document.getElementById("sidebar-tab-bookmarks");
  const tabThumbnails = document.getElementById("sidebar-tab-thumbnails");
  const tabComments = document.getElementById("sidebar-tab-comments");
  const commentsPanel = document.getElementById("comments-panel");
  const modes = ["bookmarks", "thumbnails", ...(tabComments && commentsPanel ? ["comments"] : [])];
  const zoomSlider = document.getElementById("thumb-zoom-slider");
  const zoomOutBtn = document.querySelector('[data-thumb-zoom="out"]');
  const zoomInBtn = document.querySelector('[data-thumb-zoom="in"]');
  const organizeButtons = [...document.querySelectorAll('[data-thumb-action="organize"]')];

  if (!aside || !panel || !list || !spacer || !rowsHost) {
    return {
      mode: () => "bookmarks",
      setMode: () => {},
      syncDocument: () => {},
      syncActivePage: () => {},
      invalidate: () => {},
      onVisibilityChange: () => {},
    };
  }

  let mode = "bookmarks";
  let thumbWidth = DEFAULT_THUMB_W;
  try {
    const savedMode = localStorage.getItem("folio-sidebar-tab");
    if (modes.includes(savedMode)) mode = savedMode;
    const savedW = Number(localStorage.getItem("folio-thumb-width"));
    if (Number.isFinite(savedW) && savedW >= MIN_THUMB_W && savedW <= MAX_THUMB_W) {
      thumbWidth = Math.round(savedW);
    }
  } catch {}

  let docRevision = 0;
  let renderEpoch = 0;
  let scrollFrame = 0;
  let zoomFrame = 0;
  let pendingWheelDelta = 0;
  let pendingWheelY = null;
  let zoomRenderTimer = 0;
  let activeTask = null;
  let lastStatusPage = -1, lastStatusCount = -1;
  let rendering = null;
  let pendingCard = null;
  let rowMetrics = [];
  let frameHeights = new Uint16Array(0);
  let totalHeight = 0;
  let virtualY = null;
  let originY = 0;
  let lastLayoutKey = "";
  let renderedRows = new Map(); // rowIndex -> element
  let renderedCards = new Map(); // page -> { el, canvas, frame, frameW, frameH, renderedKey, renderedPx }
  const bitmapCache = new Map(); // exactKey -> { canvas, page, rot, px } (LRU)
  let cacheBytes = 0;
  const fallbackByPage = new Map(); // `${docRevision}:${page}:${rot}` -> HTMLCanvasElement (latest rendered)

  const clampWidth = (w) => Math.max(MIN_THUMB_W, Math.min(MAX_THUMB_W, Math.round(w)));
  const currentTop = () => virtualY?.value ?? list.scrollTop;
  function moveTo(y) {
    if (virtualY) virtualY.value = y;
    else list.scrollTop = y;
  }

  function isVisible() {
    return (
      mode === "thumbnails" &&
      document.body.dataset.left === "full" &&
      !document.body.classList.contains("studio-active")
    );
  }

  function clearCache() {
    for (const entry of bitmapCache.values()) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
    bitmapCache.clear();
    cacheBytes = 0;
    fallbackByPage.clear();
  }

  function putCache(key, entry) {
    entry.bytes = entry.canvas.width * entry.canvas.height * 4;
    cacheBytes += entry.bytes;
    bitmapCache.set(key, entry);
    fallbackByPage.set(`${docRevision}:${entry.page}:${entry.rot}`, entry.canvas);
    // A 2x display at maximum thumbnail width can exhaust the byte budget
    // well before 64 pages. The visible cards have independent bitmaps.
    while (bitmapCache.size > MAX_CACHE || cacheBytes > MAX_CACHE_BYTES) {
      const oldestKey = bitmapCache.keys().next().value;
      const oldest = bitmapCache.get(oldestKey);
      bitmapCache.delete(oldestKey);
      cacheBytes -= oldest.bytes;
      const fbKey = `${docRevision}:${oldest.page}:${oldest.rot}`;
      if (fallbackByPage.get(fbKey) === oldest.canvas) fallbackByPage.delete(fbKey);
      oldest.canvas.width = 0;
      oldest.canvas.height = 0;
    }
  }

  function getCache(key) {
    const hit = bitmapCache.get(key);
    if (!hit) return null;
    bitmapCache.delete(key);
    bitmapCache.set(key, hit);
    return hit;
  }

  function cancelPending() {
    renderEpoch++;
    rendering = null;
    pendingCard = null;
    if (zoomRenderTimer) {
      clearTimeout(zoomRenderTimer);
      zoomRenderTimer = 0;
    }
    if (activeTask) {
      try {
        activeTask.cancel();
      } catch {}
      activeTask = null;
    }
  }

  function pageCount() {
    return S.pdf && S.info?.pageCount ? S.info.pageCount : 0;
  }

  function pageAspect(p) {
    const info = S.info?.pages?.[p - 1];
    if (!info?.box) return 1.414;
    let w = info.box.width * (info.userUnit || 1);
    let h = info.box.height * (info.userUnit || 1);
    if ((surface.rotation(p) || 0) % 180) [w, h] = [h, w];
    if (!w || !h) return 1.414;
    return Math.max(0.45, Math.min(2.4, h / w));
  }

  // Commercial PDF reader auto-reflow: columns derive naturally from sidebar width & target thumbnail size.
  function computeLayout(force = false) {
    const count = pageCount();
    const hostW = list.clientWidth || 248;
    const innerW = Math.max(104, hostW - 22);
    const effectiveCols = Math.max(1, Math.floor((innerW + GAP) / (thumbWidth + GAP)));
    const cardW =
      effectiveCols === 1
        ? Math.min(innerW, Math.max(MIN_THUMB_W, thumbWidth))
        : Math.floor((innerW - GAP * (effectiveCols - 1)) / effectiveCols);
    const frameW = Math.max(52, cardW - 12);
    const rotSig = surface.viewRotation || 0;
    const layoutKey = `${docRevision}:${count}:${effectiveCols}:${cardW}:${rotSig}`;
    if (!force && layoutKey === lastLayoutKey) return false;
    lastLayoutKey = layoutKey;

    // Reuse the row index during slider/width changes. Per-page DOM and
    // card objects are only created for rows inside the overscan window.
    if (frameHeights.length !== count) frameHeights = new Uint16Array(count);
    let y = PAD_Y, i = 0;
    for (let p = 1; p <= count; p += effectiveCols) {
      const lastPage = Math.min(p + effectiveCols - 1, count);
      let maxFrameH = 0;
      for (let pn = p; pn <= lastPage; pn++) {
        const aspect = pageAspect(pn);
        const fh = Math.max(46, Math.min(Math.round(frameW * 1.85), Math.round(frameW * aspect)));
        frameHeights[pn - 1] = fh;
        if (fh > maxFrameH) maxFrameH = fh;
      }
      const rowH = maxFrameH + LABEL_H + 14;
      const row = rowMetrics[i] ??= {};
      row.top = y;
      row.height = rowH;
      row.firstPage = p;
      row.lastPage = lastPage;
      row.frameW = frameW;
      row.cardW = cardW;
      row.effectiveCols = effectiveCols;
      i++;
      y += rowH + GAP;
    }
    rowMetrics.length = i;
    totalHeight = count ? y - GAP + PAD_Y : 0;
    virtualY = virtualAxis(list, totalHeight);
    spacer.style.height = Math.min(totalHeight, MAX_SCROLL_LENGTH) + "px";
    rowsHost.style.height = virtualY ? spacer.style.height : "";
    rowsHost.style.overflow = virtualY ? "clip" : "";
    return true;
  }

  function clearDomRows() {
    for (const card of renderedCards.values()) {
      card.canvas.width = 0;
      card.canvas.height = 0;
    }
    renderedCards.clear();
    renderedRows.clear();
    rowsHost.replaceChildren();
  }

  function pageLabelText(p) {
    const label = S.labels?.[p - 1];
    return label && String(label) !== String(p) ? `${p} · ${label}` : String(p);
  }

  function targetPixelWidth(frameW) {
    const dpr = Math.min(2, Math.max(1, Math.round((window.devicePixelRatio || 1) * 2) / 2));
    // Bucket render widths in 24px steps so slight zoom tweaks reuse sharp cached bitmaps cleanly.
    return Math.max(96, Math.ceil((frameW * dpr) / 24) * 24);
  }

  function cacheKeyFor(page, frameW) {
    const rot = surface.rotation(page) || 0;
    return `${docRevision}:${page}:${rot}:${targetPixelWidth(frameW)}`;
  }

  function drawBitmapInto(card, sourceCanvas, cacheKey, isExact) {
    const target = card.canvas;
    if (target.width !== sourceCanvas.width || target.height !== sourceCanvas.height) {
      target.width = sourceCanvas.width;
      target.height = sourceCanvas.height;
    }
    const ctx = target.getContext("2d", { alpha: false });
    if (ctx) ctx.drawImage(sourceCanvas, 0, 0);
    if (isExact) card.renderedKey = cacheKey;
    card.el.dataset.loaded = "true";
  }

  function createRowElement(rowIdx, metric) {
    const row = document.createElement("div");
    row.className = "thumb-row";
    row.dataset.row = String(rowIdx);
    row.dataset.cols = String(metric.effectiveCols);
    row.style.top = metric.top - originY + "px";
    row.style.height = metric.height + "px";

    for (let page = metric.firstPage; page <= metric.lastPage; page++) {
      const item = { page, frameW: metric.frameW, frameH: frameHeights[page - 1], cardW: metric.cardW };
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "thumb-card" + (item.page === S.page ? " active" : "");
      btn.dataset.page = String(item.page);
      btn.style.width = item.cardW + "px";
      if (item.page === S.page) btn.setAttribute("aria-current", "page");
      btn.setAttribute("aria-label", `第 ${item.page} 页`);

      const frame = document.createElement("span");
      frame.className = "thumb-frame";
      frame.style.width = item.frameW + "px";
      frame.style.height = item.frameH + "px";

      const canvas = document.createElement("canvas");
      canvas.className = "thumb-canvas";
      canvas.setAttribute("aria-hidden", "true");
      frame.append(canvas);

      const num = document.createElement("span");
      num.className = "thumb-label";
      num.translate = false;
      num.textContent = pageLabelText(item.page);

      btn.append(frame, num);
      row.append(btn);

      const card = {
        el: btn,
        canvas,
        frame,
        frameW: item.frameW,
        frameH: item.frameH,
        renderedKey: "",
      };
      renderedCards.set(item.page, card);

      const key = cacheKeyFor(item.page, item.frameW);
      const exact = getCache(key);
      if (exact) {
        drawBitmapInto(card, exact.canvas, key, true);
      } else {
        // Zero-flicker zoom: immediately display last rendered bitmap scaled to new frame while sharper render queues.
        const rot = surface.rotation(item.page) || 0;
        const fb = fallbackByPage.get(`${docRevision}:${item.page}:${rot}`);
        if (fb && fb.width > 0) drawBitmapInto(card, fb, key, false);
      }
    }

    return row;
  }

  function findFirstRow(scrollTop) {
    let lo = 0;
    let hi = rowMetrics.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rowMetrics[mid].top + rowMetrics[mid].height >= scrollTop) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  function syncStatus(page, count) {
    if (page === lastStatusPage && count === lastStatusCount) return;
    const countChanged = count !== lastStatusCount;
    lastStatusPage = page;
    lastStatusCount = count;
    if (statusEl) statusEl.textContent = count ? `第 ${page || 1} / ${count} 页` : "未打开文档";
    if (!countChanged) return;
    if (countBadge) countBadge.textContent = count ? count.toLocaleString() : "0";
    if (footInfoEl) {
      footInfoEl.textContent = count ? `共 ${count.toLocaleString()} 页` : "打开 PDF 浏览页面";
    }
    if (emptyEl) emptyEl.hidden = count > 0;
    for (const btn of organizeButtons) btn.disabled = !count;

  }

  function syncVisibleRows(forceRebuild = false, { deferRender = false } = {}) {
    const count = pageCount();
    syncStatus(S.page, count);
    if (!count || !isVisible()) {
      cancelPending();
      if (!count) {
        lastLayoutKey = "";
        rowMetrics = [];
        frameHeights = new Uint16Array(0);
        totalHeight = 0;
        virtualY = null;
        rowsHost.style.height = rowsHost.style.overflow = "";
        spacer.style.height = "0px";
        clearDomRows();
      }
      return;
    }

    const layoutChanged = computeLayout(forceRebuild);
    if (layoutChanged) clearDomRows();

    const scrollTop = currentTop();
    const offset = virtualY ? scrollTop - list.scrollTop : 0;
    const shifted = offset !== originY;
    originY = offset;
    const viewH = list.clientHeight || 500;
    const low = Math.max(0, scrollTop - OVERSCAN_PX);
    const high = scrollTop + viewH + OVERSCAN_PX;

    const first = findFirstRow(low);
    const keepRows = new Set();
    for (let i = first; i < rowMetrics.length && rowMetrics[i].top <= high; i++) {
      keepRows.add(i);
    }

    for (const [idx, el] of renderedRows) {
      if (!keepRows.has(idx)) {
        for (const cardEl of el.querySelectorAll(".thumb-card")) {
          const p = Number(cardEl.dataset.page);
          const card = renderedCards.get(p);
          if (card) {
            card.canvas.width = 0;
            card.canvas.height = 0;
            renderedCards.delete(p);
          }
        }
        el.remove();
        renderedRows.delete(idx);
      }
    }

    // Insert rows in page order even when scrolling upward. Appending
    // those rows at the end would reverse keyboard Tab traversal.
    let before = rowsHost.firstElementChild;
    for (const idx of keepRows) {
      if (renderedRows.has(idx)) {
        const row = renderedRows.get(idx);
        if (shifted) row.style.top = rowMetrics[idx].top - originY + "px";
        before = row.nextElementSibling;
      } else {
        const row = createRowElement(idx, rowMetrics[idx]);
        renderedRows.set(idx, row);
        rowsHost.insertBefore(row, before);
      }
    }
    if (pendingCard && renderedCards.get(pendingCard.page) !== pendingCard.card) cancelPending();

    if (deferRender) {
      if (zoomRenderTimer) clearTimeout(zoomRenderTimer);
      zoomRenderTimer = setTimeout(() => {
        zoomRenderTimer = 0;
        pumpRenderQueue();
      }, 90);
    } else if (!zoomRenderTimer) {
      pumpRenderQueue();
    }
  }

  function pumpRenderQueue() {
    if (rendering !== null || zoomRenderTimer || !isVisible() || !S.pdf) return;
    const epoch = renderEpoch;
    rendering = epoch;

    (async () => {
      try {
        while (epoch === renderEpoch && isVisible() && S.pdf) {
          const centerY = list.scrollTop + (list.clientHeight || 500) / 2;
          let best = null;
          let bestDist = Infinity;

          for (const [page, card] of renderedCards) {
            const key = cacheKeyFor(page, card.frameW);
            if (card.renderedKey === key) continue;
            const exact = getCache(key);
            if (exact) {
              drawBitmapInto(card, exact.canvas, key, true);
              continue;
            }
            const rowTop = parseFloat(card.el.parentElement?.style.top || "0");
            const dist = Math.abs(rowTop + card.frameH / 2 - centerY);
            if (dist < bestDist) {
              bestDist = dist;
              best = { page, card, key };
            }
          }

          if (!best) break;

          const pdf = S.pdf;
          pendingCard = best;
          const { page, card, key } = best;
          const targetPx = targetPixelWidth(card.frameW);
          const rot = surface.rotation(page) || 0;
          try {
            const pdfPage = await pdf.getPage(page);
            if (epoch !== renderEpoch || !isVisible() || S.pdf !== pdf) break;
            const baseVp = pdfPage.getViewport({ scale: 1, rotation: rot });
            const scale = Math.min(targetPx / Math.max(1, baseVp.width),
              targetPx * 2.4 / Math.max(1, baseVp.height));
            const vp = pdfPage.getViewport({ scale, rotation: rot });

            const off = document.createElement("canvas");
            off.width = Math.max(1, Math.ceil(vp.width));
            off.height = Math.max(1, Math.ceil(vp.height));
            const ctx = off.getContext("2d", { alpha: false });
            if (!ctx) throw Error("Thumbnail canvas is unavailable");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, off.width, off.height);

            const task = pdfPage.render({
              canvasContext: ctx,
              viewport: vp,
              background: "white",
            });
            activeTask = task;
            try {
              await task.promise;
            } finally {
              if (activeTask === task) activeTask = null;
            }

            if (epoch !== renderEpoch || S.pdf !== pdf) {
              off.width = 0;
              off.height = 0;
              break;
            }

            putCache(key, { canvas: off, page, rot, px: targetPx });
            const liveCard = renderedCards.get(page);
            if (liveCard && cacheKeyFor(page, liveCard.frameW) === key) {
              drawBitmapInto(liveCard, off, key, true);
            }
          } catch (err) {
            if (epoch !== renderEpoch || err?.name === "RenderingCancelledException") break;
            if (renderedCards.get(page) === card) card.renderedKey = key;
          } finally {
            if (pendingCard === best) pendingCard = null;
          }

          await new Promise((r) => requestAnimationFrame(r));
        }
      } finally {
        if (rendering === epoch) rendering = null;
        if (epoch === renderEpoch && !zoomRenderTimer && isVisible() && S.pdf) {
          for (const [page, card] of renderedCards) {
            if (card.renderedKey !== cacheKeyFor(page, card.frameW)) {
              requestAnimationFrame(pumpRenderQueue);
              break;
            }
          }
        }
      }
    })();
  }

  function captureAnchor(clientY = null) {
    if (!rowMetrics.length) return null;
    const rect = list.getBoundingClientRect();
    const viewOffset =
      clientY == null
        ? Math.min(48, (list.clientHeight || 200) * 0.25)
        : Math.max(0, Math.min(list.clientHeight || 200, clientY - rect.top));
    const targetY = currentTop() + viewOffset;
    const rowIdx = Math.min(rowMetrics.length - 1, findFirstRow(targetY));
    const metric = rowMetrics[rowIdx];
    if (!metric) return null;
    const frac = metric.height > 0 ? Math.max(0, Math.min(1, (targetY - metric.top) / metric.height)) : 0;
    return { page: metric.firstPage, frac, viewOffset };
  }

  function restoreAnchor(anchor) {
    if (!anchor || !rowMetrics.length) return;
    const effectiveCols = rowMetrics[0]?.effectiveCols || 1;
    const rowIdx = Math.min(rowMetrics.length - 1, Math.floor((anchor.page - 1) / effectiveCols));
    const metric = rowMetrics[rowIdx];
    if (!metric) return;
    const targetY = metric.top + anchor.frac * metric.height - anchor.viewOffset;
    moveTo(Math.max(0, targetY));
  }

  function syncZoomControls() {
    if (zoomSlider && Number(zoomSlider.value) !== thumbWidth) {
      zoomSlider.value = String(thumbWidth);
    }
    if (zoomOutBtn) zoomOutBtn.disabled = thumbWidth <= MIN_THUMB_W;
    if (zoomInBtn) zoomInBtn.disabled = thumbWidth >= MAX_THUMB_W;
  }

  function setThumbWidth(nextWidth, { clientY = null, deferRender = false } = {}) {
    const clamped = clampWidth(nextWidth);
    if (clamped === thumbWidth) {
      syncZoomControls();
      return;
    }
    const anchor = captureAnchor(clientY);
    thumbWidth = clamped;
    try {
      localStorage.setItem("folio-thumb-width", String(thumbWidth));
    } catch {}
    syncZoomControls();
    if (!computeLayout()) return;
    cancelPending();
    restoreAnchor(anchor);
    clearDomRows();
    syncVisibleRows(false, { deferRender });
  }

  function scrollPageIntoView(page) {
    if (!isVisible() || !rowMetrics.length) return;
    const effectiveCols = rowMetrics[0]?.effectiveCols || 1;
    const rowIdx = Math.floor((page - 1) / effectiveCols);
    const metric = rowMetrics[rowIdx];
    if (!metric) return;
    const top = currentTop();
    const viewH = list.clientHeight || 500;
    if (metric.top < top + 8) {
      moveTo(Math.max(0, metric.top - 12));
    } else if (metric.top + metric.height > top + viewH - 8) {
      moveTo(Math.max(0, metric.top + metric.height - viewH + 12));
    }
  }

  function syncActivePage(page = S.page, follow = true) {
    syncStatus(page, pageCount());
    for (const [p, card] of renderedCards) {
      const isActive = p === page;
      card.el.classList.toggle("active", isActive);
      if (isActive && !card.el.hasAttribute("aria-current")) card.el.setAttribute("aria-current", "page");
      else if (!isActive && card.el.hasAttribute("aria-current")) card.el.removeAttribute("aria-current");
    }
    if (follow && isVisible() && page) {
      scrollPageIntoView(page);
      syncVisibleRows(false);
    }
  }

  function setMode(nextMode, { persist = true, focus = false } = {}) {
    const normalized = modes.includes(nextMode) ? nextMode : "bookmarks";
    const changed = mode !== normalized;
    mode = normalized;
    aside.dataset.sidebarMode = mode;
    panel.hidden = mode !== "thumbnails";
    if (commentsPanel) commentsPanel.hidden = mode !== "comments";
    if (tabComments) {
      tabComments.setAttribute("aria-selected", String(mode === "comments"));
      tabComments.tabIndex = mode === "comments" ? 0 : -1;
    }
    if (tabBookmarks) {
      tabBookmarks.setAttribute("aria-selected", String(mode === "bookmarks"));
      tabBookmarks.tabIndex = mode === "bookmarks" ? 0 : -1;
    }
    if (tabThumbnails) {
      tabThumbnails.setAttribute("aria-selected", String(mode === "thumbnails"));
      tabThumbnails.tabIndex = mode === "thumbnails" ? 0 : -1;
    }
    const railLabel = aside.querySelector(".panel-rail > span");
    if (railLabel) railLabel.textContent = mode === "comments" ? "批注" : mode === "thumbnails" ? "缩略图" : "书签";

    if (persist) {
      try {
        localStorage.setItem("folio-sidebar-tab", mode);
      } catch {}
    }

    if (mode === "thumbnails") {
      syncVisibleRows(false);
      if (S.page) {
        scrollPageIntoView(S.page);
        syncVisibleRows(false);
      }
    } else {
      cancelPending();
    }

    if (focus) {
      (mode === "comments" ? tabComments : mode === "thumbnails" ? tabThumbnails : tabBookmarks)?.focus({ preventScroll: true });
    }
    if (changed) onModeChange(mode);
  }

  function bindFastTab(btn, targetMode) {
    if (!btn) return;
    btn.addEventListener("pointerdown", (e) => {
      if (e.button === 0 && e.pointerType !== "touch") {
        setMode(targetMode);
      }
    });
    btn.addEventListener("click", () => setMode(targetMode));
  }

  bindFastTab(tabBookmarks, "bookmarks");
  bindFastTab(tabThumbnails, "thumbnails");
  bindFastTab(tabComments, "comments");

  const tabStrip = aside.querySelector(".sidebar-mode-tabs");
  tabStrip?.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next = modes.indexOf(mode) + (e.key === "ArrowRight" ? 1 : -1);
    const target = e.key === "Home" ? modes[0] : e.key === "End" ? modes.at(-1)
      : modes[(next + modes.length) % modes.length];
    setMode(target, { focus: true });
  });

  // Commercial PDF reader Ctrl+Wheel zooming inside the thumbnail sidebar.
  panel.addEventListener(
    "wheel",
    (e) => {
      if (!isVisible()) return;
      if (!e.ctrlKey) {
        if (virtualY && list.contains(e.target)) {
          e.preventDefault();
          const unit = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? list.clientHeight : 1;
          moveTo(currentTop() + e.deltaY * unit);
          scheduleScroll();
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      pendingWheelDelta += e.deltaY;
      pendingWheelY = e.clientY;
      if (zoomFrame) return;
      zoomFrame = requestAnimationFrame(() => {
        zoomFrame = 0;
        const delta = pendingWheelDelta;
        const cy = pendingWheelY;
        pendingWheelDelta = 0;
        pendingWheelY = null;
        if (!delta) return;
        const factor = Math.exp(-delta * 0.0018);
        let next = Math.round(thumbWidth * factor);
        // Guarantee a crisp noticeable step per notched wheel detent.
        if (Math.abs(next - thumbWidth) < 8) {
          next = thumbWidth + (delta < 0 ? 12 : -12);
        }
        setThumbWidth(next, { clientY: cy, deferRender: true });
      });
    },
    { passive: false },
  );

  zoomSlider?.addEventListener("input", () => {
    setThumbWidth(Number(zoomSlider.value), { deferRender: true });
  });
  zoomOutBtn?.addEventListener("click", () => setThumbWidth(thumbWidth - 24));
  zoomInBtn?.addEventListener("click", () => setThumbWidth(thumbWidth + 24));

  for (const btn of organizeButtons) {
    btn.addEventListener("click", () => {
      document.getElementById("page-organizer")?.click();
    });
  }

  function scheduleScroll() {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      syncVisibleRows(false);
    });
  }
  list.addEventListener("scroll", scheduleScroll, { passive: true });

  list.addEventListener("click", (e) => {
    const card = e.target.closest(".thumb-card");
    if (!card || !S.pdf) return;
    const p = Number(card.dataset.page);
    if (p) guarded(() => goPage(p));
  });

  list.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "0") {
      e.preventDefault();
      setThumbWidth(DEFAULT_THUMB_W);
      return;
    }
    const count = pageCount();
    if (!count) return;
    const activeEl = document.activeElement?.closest?.(".thumb-card");
    const cur = Number(activeEl?.dataset.page) || S.page || 1;
    const step = rowMetrics[0]?.effectiveCols || 1;
    let next = null;
    if (e.key === "ArrowRight") next = Math.min(count, cur + 1);
    else if (e.key === "ArrowLeft") next = Math.max(1, cur - 1);
    else if (e.key === "ArrowDown") next = Math.min(count, cur + step);
    else if (e.key === "ArrowUp") next = Math.max(1, cur - step);
    else if (e.key === "Home") next = 1;
    else if (e.key === "End") next = count;
    if (next == null || next === cur) return;
    e.preventDefault();
    scrollPageIntoView(next);
    syncVisibleRows(false);
    renderedCards.get(next)?.el.focus({ preventScroll: true });
    guarded(() => goPage(next));
  });

  list.addEventListener("contextmenu", (e) => {
    const card = e.target.closest(".thumb-card");
    if (!card || !S.pdf) return;
    e.preventDefault();
    const p = Number(card.dataset.page);
    if (!p) return;
    contextMenu(e.clientX, e.clientY, [
      [`转到第 ${p} 页`, () => guarded(() => goPage(p))],
      null,
      ["标记为范围起点", () => setRangeMark?.("start", p)],
      ["标记为范围终点", () => setRangeMark?.("end", p)],
      [
        "为该页新建书签",
        () =>
          guarded(async () => {
            await goPage(p);
            createBookmark?.("after");
          }),
      ],
      null,
      ["组织页面…", () => document.getElementById("page-organizer")?.click()],
      ["页面操作…", () => actions?.pages?.()],
    ]);
  });

  const resizeObserver = new ResizeObserver(() => {
    if (!isVisible()) return;
    const anchor = captureAnchor();
    if (computeLayout()) {
      restoreAnchor(anchor);
      clearDomRows();
    }
    syncVisibleRows(false);
  });
  resizeObserver.observe(list);

  syncZoomControls();
  setMode(mode, { persist: false });

  return {
    mode: () => mode,
    setMode,
    thumbWidth: () => thumbWidth,
    setThumbWidth,
    syncDocument({ resetScroll = true } = {}) {
      docRevision++;
      cancelPending();
      clearCache();
      lastLayoutKey = "";
      rowMetrics = [];
      frameHeights = new Uint16Array(0);
      virtualY = null;
      clearDomRows();
      if (resetScroll) list.scrollTop = 0;
      syncVisibleRows(true);
      if (S.page && isVisible()) {
        scrollPageIntoView(S.page);
        syncVisibleRows(false);
      }
    },
    invalidate() {
      docRevision++;
      cancelPending();
      clearCache();
      lastLayoutKey = "";
      syncVisibleRows(true);
    },
    syncActivePage,
    onVisibilityChange() {
      if (isVisible()) {
        syncVisibleRows(false);
        if (S.page) {
          scrollPageIntoView(S.page);
          syncVisibleRows(false);
        }
      } else {
        cancelPending();
      }
    },
  };
}
