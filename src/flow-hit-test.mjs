import { rotatePoint } from "./angled-text.mjs";

// Keep adjacent glyphs together without assuming X/Y order. A paragraph can
// span columns, contain superscripts, or have overlapping source ink. The tree
// is built once per drag and discarded with its preview, never cached by ID.
function boundsTree(glyphs, start, end) {
  if (end - start <= 12) {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (let i = start; i < end; i++) {
      const g = glyphs[i];
      x0 = Math.min(x0, g.x);
      y0 = Math.min(y0, g.y);
      x1 = Math.max(x1, g.x + g.w);
      y1 = Math.max(y1, g.y + g.h);
    }
    return { start, end, x0, y0, x1, y1 };
  }
  const mid = (start + end) >> 1;
  const a = boundsTree(glyphs, start, mid);
  const b = boundsTree(glyphs, mid, end);
  return {
    a,
    b,
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

function nearest(glyphs, x, y, root) {
  // Prefer the same line over a neighbouring line across a gutter. For a
  // vertical column the roles of X and Y are reversed.
  const vertical = glyphs[0]?.vertical;
  const wx = vertical ? 4 : 1,
    wy = vertical ? 1 : 4;
  let best = Infinity,
    index = glyphs.length;
  function scan(start, end) {
    for (let i = start; i < end; i++) {
      const g = glyphs[i];
      const dx = Math.max(g.x - x, 0, x - g.x - g.w);
      const dy = Math.max(g.y - y, 0, y - g.y - g.h);
      const distance = wx * dx * dx + wy * dy * dy;
      // PDF paint order wins ties, even if the right subtree was nearer.
      if (distance < best || (distance === best && i < index)) {
        best = distance;
        index = i;
      }
    }
  }
  function lowerBound(box) {
    const dx = Math.max(box.x0 - x, 0, x - box.x1);
    const dy = Math.max(box.y0 - y, 0, y - box.y1);
    return wx * dx * dx + wy * dy * dy;
  }
  function visit(node) {
    if (!node.a) return scan(node.start, node.end);
    const da = lowerBound(node.a),
      db = lowerBound(node.b);
    visit(da <= db ? node.a : node.b);
    // Allow rounding at an ink edge. Only exact glyph distances choose ties.
    if (Math.max(da, db) <= best + 1e-9 * Math.max(1, best))
      visit(da <= db ? node.b : node.a);
  }
  if (root) visit(root);
  else scan(0, glyphs.length);
  return glyphs[index] ?? null;
}

function hasInk(glyphs, node, vertical, lo, hi) {
  if (
    vertical ? node.x1 <= lo || node.x0 >= hi : node.y1 <= lo || node.y0 >= hi
  )
    return false;
  if (node.a)
    return (
      hasInk(glyphs, node.a, vertical, lo, hi) ||
      hasInk(glyphs, node.b, vertical, lo, hi)
    );
  for (let i = node.start; i < node.end; i++) {
    const g = glyphs[i];
    if (g.w <= 0.05 || g.h <= 0.05) continue;
    if (vertical ? g.x < hi && g.x + g.w > lo : g.y < hi && g.y + g.h > lo)
      return true;
  }
  return false;
}

function blankLines(glyphs, anchors, root) {
  // Story emits sparse anchors. Fast layout emits one per UTF-16 position,
  // usually all on the same baseline, so only test a repeated band once.
  const blanks = [];
  let previous;
  function add(a, offset) {
    if (!a) return;
    const vertical = !!a.vertical;
    const lo = vertical ? a.x : a.y;
    const hi = lo + (vertical ? (a.w ?? a.h) : a.h);
    if (
      previous &&
      previous.vertical === vertical &&
      previous.lo === lo &&
      previous.hi === hi
    )
      return;
    previous = { vertical, lo, hi, offset };
    if (!hasInk(glyphs, root, vertical, lo, hi)) blanks.push(previous);
  }
  if (Array.isArray(anchors)) anchors.forEach(add);
  else if (anchors)
    for (const offset of Object.keys(anchors)) add(anchors[offset], +offset);
  return blanks;
}

function offsetFor(g, x, y) {
  if (!g) return 0;
  const after = g.vertical
    ? g.rotation === 270 && !g.topDown
      ? y < g.y + g.h / 2
      : y > g.y + g.h / 2
    : g.rotation === 180 || g.rtl
      ? x < g.x + g.w / 2
      : x > g.x + g.w / 2;
  return after ? g.end : g.start;
}

export function createHitTester(glyphs, anchors) {
  if (glyphs[0]?.local && glyphs[0].rotation % 90) {
    const project = rotatePoint(-glyphs[0].rotation);
    const local = glyphs.map(g => ({...g,...g.local,rotation:0}));
    const stops = anchors?.map?.(a => a && ({...a,...a.local,rotation:0}));
    const hit = createHitTester(local, stops);
    return (x,y) => hit(...project(x,y));
  }
  const root = boundsTree(glyphs, 0, glyphs.length);
  const blanks = blankLines(glyphs, anchors, root);
  return (x, y) => {
    for (const band of blanks) {
      const coord = band.vertical ? x : y;
      if (coord >= band.lo && coord <= band.hi) return band.offset;
    }
    return offsetFor(nearest(glyphs, x, y, root), x, y);
  };
}

export function hitGlyph(glyphs, x, y) {
  if (glyphs[0]?.local && glyphs[0].rotation % 90) {
    const local = glyphs.map(g => ({...g.local,source:g}));
    const [u,v] = rotatePoint(-glyphs[0].rotation)(x,y);
    return nearest(local,u,v,null)?.source;
  }
  return nearest(glyphs, x, y, null);
}

export function hitOffset(glyphs, x, y, anchors) {
  if ((!anchors || anchors.length === 0) && !glyphs[0]?.local)
    return offsetFor(hitGlyph(glyphs, x, y), x, y);
  return createHitTester(glyphs, anchors)(x, y);
}
