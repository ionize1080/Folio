// Some print PDFs have unlabelled one-byte fonts. Use only geometry and
// known drawing slots here. The apparent characters carry no language cues.
const eligible = o => o.type === "text" && o.flowEditable && !o.verticalMetrics &&
  o.flowGroup == null && o.structureParagraph == null && o.formScope == null &&
  o.glyphs?.length && o.glyphs.every(g => g.reviewKey) && !o.matrix[1] && !o.matrix[2] &&
  o.matrix[0] > 0 && o.matrix[3] > 0;
const midX = o => (o.bounds[0] + o.bounds[2]) / 2;
const midY = o => (o.bounds[1] + o.bounds[3]) / 2;

export function markPrintLabels(objects, width, height) {
  // A vertical chapter tab often lies <2 em beyond the end of body
  // text. A rule separating a stack of aligned slots from the main page
  // is stronger evidence than proximity to a single body baseline.
  const side = [];
  for (let i = 0; i < objects.length; i++) {
    const a = objects[i];
    if (a.glyphs?.length !== 1 || !eligible(a)) continue;
    const x = midX(a);
    if (x < width * .16 || x > width * .84) side.push(a);
    // Printed chapter headings can have one much taller numeral flanked
    // by two glyphs of the same face. Align their ink centres for row
    // discovery only. Never move their original baselines.
    const b = objects[i+1], c = objects[i+2], em = a.size;
    if (em < 14 || midY(a) < height * .74 || b?.glyphs?.length !== 1 ||
        c?.glyphs?.length !== 1 || !eligible(b) || !eligible(c) ||
        a.glyphs[0].reviewKey !== c.glyphs[0].reviewKey ||
        Math.abs(c.size-em) > em*.03 || b.size < em*1.45 || b.size > em*3 ||
        Math.abs(a.matrix[5]-c.matrix[5]) > em*.08 ||
        Math.abs(midY(a)-midY(b)) > em*.14 || Math.abs(midY(c)-midY(b)) > em*.14 ||
        b.bounds[3]-b.bounds[1] < 1.35*em) continue;
    const left = b.bounds[0]-a.bounds[2], right = c.bounds[0]-b.bounds[2];
    if (Math.min(left, right) >= 0 && Math.max(left, right) <= em*.9 &&
        Math.abs(left-right) < em*.25) b.outlineBase = height-a.matrix[5];
  }
  if (side.length < 3) return;
  const rules = objects.filter(o => o.type === "path" && o.bounds[2]-o.bounds[0] < 2 &&
    o.bounds[3]-o.bounds[1] > 10 && (midX(o) < width*.2 || midX(o) > width*.8));
  if (!rules.length) return;
  for (let i = 2; i < side.length; i++) {
    const a = side[i-2], b = side[i-1], c = side[i], em = a.size;
    const x = midX(a), direction = x < width/2 ? 1 : -1;
    const dy = midY(a)-midY(b), next = midY(b)-midY(c);
    if (Math.abs(midX(b)-x) > em*.2 || Math.abs(midX(c)-x) > em*.2 ||
        Math.abs(b.size-em) > em*.18 || Math.abs(c.size-em) > em*.18 ||
        Math.min(dy,next) < em*.7 || Math.max(dy,next) > em*2.2) continue;
    if (rules.some(o => {
      const dist = (midX(o)-x)*direction;
      return dist > em*.45 && dist < em*2.3 &&
        o.bounds[3] >= a.bounds[3] && o.bounds[1] <= c.bounds[1];
    })) a.isolatedMargin = b.isolatedMargin = c.isolatedMargin = true;
  }
}

// A three-rule table may have no vertical lines for the native grid
// detector to follow. Without a Unicode map, even the labels in its first
// column are opaque. Keep verified pairs of short labels and values in
// their own rows. Rules alone, or two independent text columns, do not
// establish cells. Tags, existing edits and detected cells take priority.
export function outlineTableCells(objects, lines, width, height) {
  const cells = new Set();
  if (!lines.some(r => r.parts[0].o.glyphs?.[0]?.reviewKey)) return cells;
  const edges = objects.filter(o => o.type === "path" && o.bounds[3]-o.bounds[1] <= 2 &&
    o.bounds[2]-o.bounds[0] > width*.35).sort((a,b) => midY(b)-midY(a));
  let from = 0;
  for (let i = 1; i < edges.length; i++) {
    const upper = edges[i-1], lower = edges[i];
    const top = height-midY(upper), bottom = height-midY(lower);
    if (Math.abs(upper.bounds[0]-lower.bounds[0]) > 2 ||
        Math.abs(upper.bounds[2]-lower.bounds[2]) > 2) continue;
    while (from < lines.length && lines[from].base <= top) from++;
    const pairs = [];
    for (let j = from; j < lines.length && lines[j].base < bottom; j++) {
      const row = lines[j];
      if (row.end <= upper.bounds[0] || row.u >= upper.bounds[2]) continue;
      if (row.u < upper.bounds[0]-1 || row.end > upper.bounds[2]+1 ||
          !row.parts.every(p => eligible(p.o))) { pairs.length = 0; break; }
      const last = pairs.at(-1);
      if (last && Math.abs(row.base-last[0].base) < row.size*.23) last.push(row);
      else pairs.push([row]);
    }
    if (pairs.length < 3 || pairs.some(p => p.length !== 2)) continue;
    for (const pair of pairs) pair.sort((a,b) => a.u-b.u);
    const [label,value] = pairs[0], em = label.size;
    const step = pairs[1][0].base-label.base;
    if (step < em*.9 || step > em*2.2 || label.base-top > 2*em ||
        bottom-pairs.at(-1)[0].base > 1.1*em) continue;
    const aligned = pairs.every(([a,b], j) => a.end-a.u < em*6 && b.u-a.end > em*2.2 &&
      Math.abs(a.size-em) < em*.15 && Math.abs(b.size-em) < em*.15 &&
      Math.abs(a.u-label.u) < .45*em && Math.abs(b.u-value.u) < .45*em &&
      (!j || Math.abs(a.base-pairs[j-1][0].base-step) < em*.25));
    if (aligned) for (const [a,b] of pairs) { cells.add(a); cells.add(b); }
  }
  return cells;
}
