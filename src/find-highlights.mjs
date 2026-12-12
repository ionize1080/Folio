import { pageMarks } from "./find-index.mjs";

// PDF.js often returns a whole line as one text item. Measure the matched
// glyphs in the mounted text layer instead of coloring the whole line for
// each result. Cache only for this text layer and this result set.
const measurements = new WeakMap();

function measure(task, layer, hits) {
  if (!task?.textDivs?.length || hits.length > 256) return null;
  if (!measurements.has(task)) measurements.set(task, new WeakMap());
  const cache = measurements.get(task);
  if (cache.has(hits)) return cache.get(hits);
  const nodes = task.textDivs.filter(el => el.firstChild).map(el => el.firstChild);
  const { offsets, text, count } = hits[0].entry;
  if (nodes.length !== count) return null;
  const origin = layer.getBoundingClientRect();
  const range = document.createRange(), rects = [];
  for (const hit of hits) {
    const { first, last } = hit;
    if (last - first > 64) return null;
    const start = offsets[first * 2], end = offsets[last * 2];
    if (nodes[first].data !== text.slice(start, offsets[first * 2 + 1]) ||
        nodes[last].data !== text.slice(end, offsets[last * 2 + 1])) return null;
    range.setStart(nodes[first], Math.max(0, hit.start - start));
    range.setEnd(nodes[last], Math.min(nodes[last].length, hit.end - end));
    const before = rects.length;
    for (const r of range.getClientRects()) {
      if (r.width <= 0 || r.height <= 0) continue;
      rects.push({
        hit, left: r.left - origin.left, top: r.top - origin.top, width: r.width, height: r.height,
      });
    }
    if (rects.length === before || rects.length > 512) return null;
  }
  cache.set(hits, rects);
  return rects;
}

export function drawFindMarks(hits, current, task, layer, view) {
  const fragment = document.createDocumentFragment();
  function append(active, left, top, width, height) {
    const el = document.createElement("div");
    el.className = "search-mark" + (active ? " current" : "");
    Object.assign(el.style, {
      left: left + "px", top: top + "px", width: width + "px", height: height + "px",
    });
    fragment.append(el);
  }
  const rects = measure(task, layer, hits);
  if (rects) {
    for (const r of rects) append(r.hit === current, r.left, r.top, r.width, r.height);
  } else {
    // Very dense pages, incomplete text layers, and oversized expressions
    // retain the inexpensive one-mark-per-run behavior.
    for (const run of pageMarks(hits, current)) {
      const a = view.convertToViewportPoint(run.x, run.y);
      const b = view.convertToViewportPoint(run.x + run.width, run.y + run.height);
      append(run.active, Math.min(a[0], b[0]), Math.min(a[1], b[1]),
        Math.abs(b[0] - a[0]), Math.max(8, Math.abs(b[1] - a[1])));
    }
  }
  layer.append(fragment);
}
