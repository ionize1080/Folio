import { hardGapStarts } from "./hard-gaps.mjs";
// Keep untouched physical lines when a local edit fits its original line.
// Added/deleted hard breaks, changed formatting or insufficient space use the
// normal paragraph layout; never force characters into overlapping slots.
export function preserveLine(model, glyphs, anchors) {
  const original = model.originalLayout,
    old = original?.text,
    text = model.text;
  if (
    !original ||
    old === text ||
    model.layoutMode === "reflow" ||
    model.rotation ||
    model.writingMode?.startsWith("vertical") ||
    model.align !== "left"
  )
    return false;
  const geometry = [
    "size",
    "align",
    "lineHeight",
    "charSpacing",
    "wordSpacing",
    "firstIndent",
    "paragraphBefore",
    "paragraphGap",
  ];
  if (
    !geometry.every((k) => model[k] === original.settings?.[k]) ||
    !["x", "y", "width", "height"].every(
      (k) => Math.abs(model.frame[k] - original.frame[k]) < 0.01,
    )
  )
    return false;
  const source = original.glyphs;
  if (source.map((g) => g.text).join("") !== old) return false;
  let a = 0,
    b = 0;
  while (a < old.length && a < text.length && old[a] === text[a]) a++;
  while (
    b < old.length - a &&
    b < text.length - a &&
    old.at(-1 - b) === text.at(-1 - b)
  )
    b++;
  if (
    /[\r\n\t]/.test(
      old.slice(a, old.length - b) + text.slice(a, text.length - b),
    )
  )
    return false;
  const first = source.findIndex((g) => g.end > a);
  const start = first < 0 ? source.length - 1 : first;
  const last = source.findIndex(
    (g) => g.end >= Math.max(a + 1, old.length - b),
  );
  const end = last < 0 ? source.length - 1 : last;
  if (
    !source[start] ||
    Math.abs(source[start].baseline - source[end].baseline) > 0.5
  )
    return false;
  // A split ligature has no independent source advances. Reusing the shared
  // origin would overprint the replacement. Keep unrelated lines eligible.
  for (let i = Math.max(1, start); i <= Math.min(source.length - 1, end + 1); i++) {
    const left = source[i - 1], right = source[i];
    if (!left.synthetic && !right.synthetic && /^[fs]$/.test(left.text) &&
        Math.abs(left.originX - right.originX) <= 0.001 &&
        Math.abs(left.baseline - right.baseline) <= 0.001)
      return false;
  }
  const boundaries = hardGapStarts(source);
  let lo = start,
    hi = end;
  while (
    lo > 0 &&
    !boundaries.has(lo) &&
    source[lo - 1].text !== "\n" &&
    Math.abs(source[lo - 1].baseline - source[start].baseline) < 0.5
  )
    lo--;
  while (
    hi + 1 < source.length &&
    !boundaries.has(hi + 1) &&
    source[hi].text !== "\n" &&
    Math.abs(source[hi + 1].baseline - source[start].baseline) < 0.5
  )
    hi++;
  const from = source[lo].start,
    oldEnd = source[hi].end,
    delta = text.length - old.length,
    to = oldEnd + delta;
  const byOffset = new Map(source.map((g) => [g.start, g]));
  const sameStyle = (g, s) =>
    (g.sourceFontKey || g.fontKey) === s.style?.fontKey &&
    g.size === s.style?.size &&
    Math.abs(g.scale - (s.style?.horizontalScale ?? 100) / 100) < 0.001;
  const placements = [];
  const expanded = [];
  let canTighten = !boundaries.size, overflow = 0;
  let x = source[lo].originX;
  const right = boundaries.has(hi + 1)
    ? source[hi + 1].originX - model.size * 0.3
    : Math.max(
        model.frame.x + model.frame.width,
        ...source.slice(lo, hi + 1).map((g) => g.x + g.w),
      );
  for (const g of glyphs) {
    const oldAt =
      g.start < a
        ? g.start
        : g.start >= text.length - b
          ? g.start - delta
          : null;
    const before = oldAt == null ? null : byOffset.get(oldAt);
    if (before && (!sameStyle(g, before) || before.text !== g.text))
      return false;
    if (g.start < from || g.start >= to) {
      if (!before) return false;
      placements.push({
        g,
        x: before.originX,
        y: before.baseline,
        source: before,
      });
    } else {
      const ox = g.start < a && before ? before.originX : x;
      if (g.text.trim()) {
        const ink = before || g;
        overflow = Math.max(overflow, ox + (ink.x - ink.originX) + ink.w - right);
      }
      placements.push({ g, x: ox, y: source[lo].baseline, source: before });
      const next = before && byOffset.get(before.end);
      if (g.text === " " || g.text === "\xa0") {
        const gap = next ? next.originX - before.originX : 0;
        // Use only excess justification space already present in the PDF.
        // Tabular spacing, geometric gaps and custom tracking stay intact.
        if (!next || before.synthetic || !next.text.trim() ||
            !placements.at(-2)?.g.text.trim() || gap > g.size * 0.8 ||
            !Number.isFinite(g.advance) || g.advance <= 0 || gap <= g.advance ||
            Math.abs(next.baseline - before.baseline) >= 0.5)
          canTighten = false;
        else expanded.push({ index: placements.length - 1, gap, spare: gap - g.advance });
      }
      x =
        ox +
        (next && Math.abs(next.baseline - before.baseline) < 0.5
          ? Math.max(0, next.originX - before.originX)
          : g.advance);
    }
  }
  if (overflow > 0.25) {
    if (!canTighten || expanded.length < 3) return false;
    const step = overflow / expanded.length;
    const widths = expanded.map(g => g.gap);
    if (Math.max(...widths) - Math.min(...widths) > 0.25 ||
        expanded.some(g => g.spare < step)) return false;
    let count = 0;
    for (let i = expanded[0].index; i < placements.length; i++) {
      const pos = placements[i];
      if (pos.g.start >= to) break;
      pos.x -= count * step;
      if (pos.g.text.trim()) {
        const ink = pos.source || pos.g;
        if (pos.x + ink.x - ink.originX + ink.w > right + 0.25) return false;
      }
      if (i === expanded[count]?.index) count++;
    }
  }
  for (const { g, x, y, source: s } of placements) {
    const ink = s || g,
      dx = x - ink.originX,
      dy = y - ink.baseline;
    Object.assign(g, {
      x: ink.x + dx,
      y: ink.y + dy,
      w: ink.w,
      h: ink.h,
      originX: x,
      baseline: y,
      line: y,
    });
    anchors[g.start] = {
      x,
      y: y - g.size * 0.85,
      h: g.size,
      w: 1,
      vertical: false,
    };
  }
  const lastGlyph = glyphs.at(-1);
  if (lastGlyph)
    anchors[text.length] = {
      x: lastGlyph.originX + lastGlyph.advance,
      y: lastGlyph.baseline - lastGlyph.size * 0.85,
      h: lastGlyph.size,
      w: 1,
      vertical: false,
    };
  return true;
}
