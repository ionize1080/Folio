import { sourceStyles } from "./flow-style.mjs";
import { paragraphCandidates, mergeCandidates, sameReadingDirection } from "./flow-model.mjs";
import { horizontalRows, textDirection, markVerticalColumns } from "./flow-regions.mjs";
import { rubyConflicts } from "./ruby-anchors.mjs";
import { PageSpatialIndex } from "./page-spatial.mjs";

const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
export const intersects = (a, b, t = 0) =>
  a[2] > b[0] + t && a[0] < b[2] - t && a[3] > b[1] + t && a[1] < b[3] - t;
export const topBounds = (o, h) => [
  o.bounds[0],
  h - o.bounds[3],
  o.bounds[2],
  h - o.bounds[1],
];
export const frameBounds = (f) => [f.x, f.y, f.x + f.width, f.y + f.height];

function savedParagraph(src) {
  const first = src[0],
    text = first?.flowText;
  const compact = (s) => s.replace(/\s/g, "");
  if (
    first?.flowGroup == null ||
    typeof text !== "string" ||
    !src.every((o) => o.flowGroup === first.flowGroup && o.flowText === text) ||
    compact(src.map((o) => o.text).join("")) !== compact(text)
  )
    return null;
  const breaks = first.flowSoftBreaks;
  const valid =
    Array.isArray(breaks) &&
    breaks.every((n) => Number.isInteger(n) && n >= 0 && text[n] === "\n") &&
    new Set(breaks).size === breaks.length;
  return { text, softBreaks: valid ? [...breaks] : [] };
}

export function pageCandidates(objects, w, h, regions = [], tables = []) {
  // PDF font size is in text space; Office PDFs often use 280pt with a 0.05 CTM.
  // Baseline / grouping thresholds must use its effective page-space size.
  objects = objects.map((o) =>
    o.type === "text"
      ? {
          ...o,
          size: o.size * Math.hypot(o.matrix[2], o.matrix[3]),
          matrix:
            o.glyphs?.length && !o.matrix[1] && !o.matrix[2]
              ? [
                  ...o.matrix.slice(0, 4),
                  o.glyphs[0].originX,
                  h - o.glyphs[0].baseline,
                ]
              : o.matrix,
        }
      : o,
  );
  markVerticalColumns(objects);
  const objectByIndex = new Map(objects.map((o) => [o.index, o]));
  const sortedObstacles = objects
    .map((o) => ({ o, b: topBounds(o, h) }))
    .sort((a, b) => a.b[1] - b.b[1]);
  // Establish gutters from reconstructed lines, never from style fragments.
  // Repeated full lines crossing a proposed cut disprove a page-wide column.
  const lines = horizontalRows(objects, h);
  const rowByIndex = new Map(
    lines.flatMap((row) => row.parts.map((p) => [p.o.index, row])),
  );
  const lanes = [];
  for (const o of lines.filter(
    (o) => o.end - o.u > w * 0.14 && o.end - o.u < w * 0.48,
  )) {
    let lane = lanes.find((l) => Math.abs(l.x - o.u) < o.size * 2.5);
    if (!lane) {
      lane = { x: o.u, left: [], right: [], rows: [] };
      lanes.push(lane);
    }
    lane.left.push(o.u);
    lane.right.push(o.end);
    lane.rows.push(o);
  }
  const median = (a) => [...a].sort((a, b) => a - b)[Math.floor(a.length / 2)];
  const strong = lanes
    .filter((l) => l.left.length >= 3)
    .sort((a, b) => a.x - b.x);
  const cuts = strong.slice(1).flatMap((right, i) => {
    // Evidence is local to simultaneous body rows. Three spanning title lines
    // above a two-column article cannot erase its gutter.
    // Inline formula/style fragments can create several nested lanes inside
    // the left column. They must not hide the real body lane merely because
    // the closest fragment has fewer simultaneous rows than the whole column.
    const possible = strong.slice(0, i + 1).flatMap((left) => {
      const edge = median(left.right);
      if (edge >= median(right.left)) return [];
      const paired = left.rows.filter((a) =>
        right.rows.some(
          (b) =>
            Math.abs(a.base - b.base) <=
              Math.max(1, Math.min(a.size, b.size) * 0.3) &&
            b.u - a.end >= Math.max(3, Math.min(a.size, b.size) * 0.8),
        ),
      );
      return paired.length >= 3 ? [{ edge, paired }] : [];
    });
    if (!possible.length) return [];
    const nearestEdge = Math.max(...possible.map((p) => p.edge));
    const tolerance = Math.max(3, median(right.rows.map((r) => r.size)) * 0.8);
    const { edge, paired } = possible
      .filter((p) => nearestEdge - p.edge <= tolerance)
      .sort((a, b) => b.paired.length - a.paired.length || b.edge - a.edge)[0];
    const x = (edge + median(right.left)) / 2;
    return [
      {
        x,
        top: Math.min(...paired.map((r) => r.base - r.size * 2)),
        bottom: Math.max(...paired.map((r) => r.base + r.size * 2)),
      },
    ];
  });
  const cellObjects = new Map();
  const allCells = tables.flatMap((t) =>
    t.cells.map((c) => ({ ...c, tableId: t.id })),
  );
  const cellIndex = new PageSpatialIndex(allCells,c=>c.bounds);
  const textObjects = objects.filter(o=>o.type==='text'&&o.text?.trim());
  const textIndex = allCells.length ? new PageSpatialIndex(textObjects,o=>topBounds(o,h)) : null;
  // A detector rectangle is not proof of a cell. Multiple separated columns
  // on several baselines are an unsafe grid: expose the original row elements.
  const unsafe = new Set();
  // A single PDF text object may paint several cells. Ownership is the whole
  // object: assigning it by its centre would hide its left-hand glyphs and
  // remove neighbouring cells on save. Keep that object as an original row.
  for (const o of textObjects) {
    const b = topBounds(o, h);
    const touched = cellIndex.search(b,1);
    if (touched.length > 1) for (const c of touched) unsafe.add(c.id);
  }
  for (const cell of allCells) {
    const overlapping = textIndex.search(cell.bounds);
    // Match the centre-based ownership test below, including punctuation
    // inside the one-point inset used only for row and grid evidence.
    const owners = overlapping.filter(o => {
      const b = topBounds(o, h);
      const x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2;
      return intersects(cell.bounds, [x, y, x, y]);
    });
    if (owners.length > 1) {
      const first = textDirection(owners[0]);
      if (owners.some(o => !sameReadingDirection(textDirection(o), first))) {
        unsafe.add(cell.id);
        continue;
      }
    }
    const src = overlapping.filter(o => intersects(topBounds(o, h), cell.bounds, 1));
    const rows = horizontalRows(src, h);
    const multi = rows.filter((row, i) =>
      rows.some(
        (other, j) =>
          i !== j &&
          Math.abs(row.base - other.base) < Math.max(1, row.size * 0.25) &&
          Math.max(row.u, other.u) - Math.min(row.end, other.end) > row.size,
      ),
    );
    if (new Set(multi.map((row) => Math.round(row.base / 2))).size >= 2)
      unsafe.add(cell.id);
  }
  const cellList = allCells.filter(
    (c) =>
      !unsafe.has(c.id) &&
      c.bounds[2] - c.bounds[0] >= 2 &&
      c.bounds[3] - c.bounds[1] >= 2,
  );
  const groups = new Map();
  const paragraphRight = new Map();
  const indexedRegions = regions.map((r, i) => ({ ...r, i }));
  const smallestFirst = [...indexedRegions].sort((a, b) => area(a.bounds) - area(b.bounds));
  const allowedCells=new Set(cellList.map(c=>c.id));
  for (const o of objects.filter((o) => o.type === "text" && o.flowEditable)) {
    const b = topBounds(o, h),
      x = (b[0] + b[2]) / 2,
      y = (b[1] + b[3]) / 2;
    const cell = cellIndex.search([x,y,x,y])[0];
    if (cell && allowedCells.has(cell.id)) {
      if (!cellObjects.has(cell.id)) cellObjects.set(cell.id, []);
      cellObjects.get(cell.id).push(o);
      continue;
    }
    if (o.flowGroup != null) {
      const key = `folio:${o.flowGroup}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
      continue;
    }
    if (cell && unsafe.has(cell.id)) {
      const key = `uncertain:${cell.id}:${Math.round(o.matrix[5] / Math.max(1, o.size * 0.3))}`;
      if (!groups.has(key)) groups.set(key, []);
      o.structureWarning = "表格网格不确定，按原始行编辑";
      groups.get(key).push(o);
      continue;
    }
    let r = smallestFirst.find(
        (r) =>
          x >= r.bounds[0] &&
          x <= r.bounds[2] &&
          y >= r.bounds[1] &&
          y <= r.bounds[3],
      );
    if (!r && /^[·•▪●「『（(【“‘\s]+$/.test(o.text))
      r = indexedRegions.find(
          (r) =>
            r.kind === "text" &&
            y >= r.bounds[1] - 2 &&
            y <= r.bounds[3] + 2 &&
            r.bounds[0] - b[2] >= -o.size &&
            r.bounds[0] - b[2] < o.size * 3,
        );
    // In tables, no vertical aggregation across rows or cells.
    const physicalRow = rowByIndex.get(o.index);
    const rowLeft = physicalRow?.u ?? b[0],
      rowRight = physicalRow?.end ?? b[2];
    const activeCuts = cuts.filter((c) => y >= c.top && y <= c.bottom);
    const column = activeCuts.some(
      (c) => rowLeft < c.x - 2 && rowRight > c.x + 2,
    )
      ? "span"
      : activeCuts.filter((c) => x > c.x).length;
    if (o.structureOwner != null && o.structureParagraph != null && r?.kind !== "table") {
      // Separate editable segments can share a paragraph's measured column
      // width while keeping an intervening footnote and its own MCID intact.
      o.paragraphLane = `${o.structureOwner}:${column}`;
      paragraphRight.set(o.paragraphLane,
        Math.max(paragraphRight.get(o.paragraphLane) ?? 0, o.bounds[2]));
    }
    const key =
      (o.structureParagraph != null && r?.kind !== "table"
        ? `tag:${o.structureParagraph}`
        : r?.kind === "table"
        ? `${r.i}:${r.kind === "table" ? Math.round(o.matrix[5] / 3) : ""}`
        : "geometry") +
      ":" +
      column;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }
  const barriers = objects.filter((o) => o.type === "path");
  let candidates = [...groups.values()].flatMap((g) => {
    const cs = paragraphCandidates(g, h, barriers);
    if (!cs.length || cs.some(c => !sameReadingDirection(c, cs[0]))) return cs;
    // A tag can survive editing even when its physical lines have rewrapped.
    // Verified saved text and source order take precedence over X/Y sorting:
    // a short first line can start entirely to the right of its continuation.
    if (g[0].flowGroup != null) {
      const src = [...g].sort((a, b) => a.index - b.index);
      const saved = savedParagraph(src);
      if (saved) {
        return [{
          ...cs[0],
          ...mergeCandidates(cs, w, h),
          text: saved.text,
          hardLineBreaks: true,
          lineStarts: [0],
          savedSoftBreaks: saved.softBreaks,
          sources: src.map((o) => ({ index: o.index, signature: o.signature })),
        }];
      }
    }
    if (cs.length > 1 && g[0].structureParagraph != null && g.every(o => o.structureParagraph === g[0].structureParagraph)) {
      // The native tag-tree owner certifies one logical paragraph. Keep its
      // physical lines as soft wraps even when per-glyph ink boxes vary.
      const merged = mergeCandidates(cs, w, h);
      return [{ ...cs[0], ...merged, lineStarts: [0, ...Array.from(merged.text.matchAll(/\n/g), m => m.index + 1)], hardLineBreaks: false }];
    }
    return cs;
  });
  // Native deletion now preserves advances inside shared BT groups; never merge columns by BT identity.
  candidates = candidates.map((c, i) => {
    const cs = [c];
    const m = mergeCandidates(cs, w, h);
    // Geometry supplies physical wraps; only persisted logical metadata proves
    // which newlines were soft before saving. Legacy files stay conservative.
    if (Array.isArray(c.savedSoftBreaks)) m.softBreaks = [...c.savedSoftBreaks];
    const selectedIndices = new Set(m.sources.map((s) => s.index));
    const src = m.sources
      .map((s) => objectByIndex.get(s.index))
      .filter(Boolean);
    const lineAxis = m.writingMode?.startsWith("vertical") ? 4 : 5;
    const bases = [
      ...new Set(src.map((o) => Math.round(o.matrix[lineAxis] * 10) / 10)),
    ].sort((a, b) => b - a);
    const gaps = bases
      .slice(1)
      .map((b, i) => bases[i] - b)
      .filter((v) => v > m.size * 0.65 && v < m.size * 3)
      .sort((a, b) => a - b);
    m.size = src[0].size;
    m.lineHeight = gaps.length
      ? Math.max(1, Math.min(3, gaps[Math.floor(gaps.length / 2)] / m.size))
      : 1.4;
    const fill = src.find((o) => o.fill)?.fill;
    if (fill)
      m.color =
        "#" +
        fill
          .slice(0, 3)
          .map((v) => Math.round(v).toString(16).padStart(2, "0"))
          .join("");
    m.text = cs.length === 1 ? cs[0].text : m.text;
    m.engine = "story";
    m.schema = 2;
    const selected = new Set(m.sources.map((s) => s.index));
    let reason = "";
    const original = { ...m.frame };
    const firstBase = Math.max(...src.map((o) => o.matrix[5]));
    const lastBase = Math.min(...src.map((o) => o.matrix[5]));
    const originX = Math.min(...src.map((o) => o.matrix[4]));
    const right = Math.max(...src.map((o) => paragraphRight.get(o.paragraphLane) ?? o.bounds[2]));
    m.frame.x = Math.max(0, originX);
    m.frame.width = Math.min(
      w - m.frame.x,
      Math.max(m.size * 2, right - m.frame.x),
    );
    // Story uses a line box, while PDF bounds describe ink only.
    m.frame.y = Math.max(0, h - firstBase - m.size * (m.lineHeight / 2 + 0.3));
    m.frame.height = Math.max(
      10,
      firstBase - lastBase + m.size * m.lineHeight + 1,
    );
    m.firstIndent = Math.max(
      0,
      Math.min(
        ...src
          .filter((o) => Math.abs(o.matrix[5] - firstBase) < 1)
          .map((o) => o.matrix[4]),
      ) - m.frame.x,
    );
    // Give typing room down to the next paragraph, rule, figure or page edge.
    const x0 = m.frame.x,
      x1 = x0 + m.frame.width,
      top = m.frame.y;
    let bottom = Math.min(
      h - 12,
      top + Math.max(m.frame.height, m.size * m.lineHeight),
    );
    let limit = h - 12;
    let lo = 0,
      hi = sortedObstacles.length;
    const threshold = h - lastBase + m.size * 0.18;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sortedObstacles[mid].b[1] < threshold) lo = mid + 1;
      else hi = mid;
    }
    for (let j = lo; j < sortedObstacles.length; j++) {
      const { o, b } = sortedObstacles[j];
      if (b[1] >= limit) break;
      if (selected.has(o.index) || b[2] <= x0 + 1 || b[0] >= x1 - 1) continue;
      limit = Math.min(limit, b[1] + m.size * 0.55);
      break;
    }
    bottom = Math.max(bottom, Math.min(limit, top + m.frame.height + m.size));
    m.frame.height = Math.max(10, Math.min(limit - top, bottom - top));
    if (m.writingMode?.startsWith("vertical") || m.rotation) {
      m.frame = {
        ...c.frame,
        width: Math.max(m.size * 2, c.frame.width),
        height: Math.max(m.size * 2, c.frame.height),
      };
    }
    sourceStyles(m, src);
    if (src[0].verticalColumn && m.originalLayout) {
      const gs = m.originalLayout.glyphs;
      for (let i = 1; i + 1 < gs.length; i++) {
        const g = gs[i];
        if (!g.synthetic || g.text !== " ") continue;
        const a = gs[i - 1], b = gs[i + 1];
        const baseline = (a.baseline + b.baseline) / 2;
        // sourceStyles interpolates missing spaces along a horizontal line.
        // These unpainted slots instead lie between two vertical origins.
        Object.assign(g, { x: a.x, y: baseline - m.size, w: 0, h: m.size,
          originX: a.originX, baseline });
      }
    }
    if (src.some((o) => o.structureWarning))
      m.structureWarning = "表格网格不确定，按原始行编辑";
    if (!m.writingMode?.startsWith("vertical"))
      m.originalBaseline = h - firstBase;
    m.baselineOffset =
      m.originalBaseline != null ? m.originalBaseline - m.frame.y : undefined;
    return { id: "page-paragraph-" + i, model: m, original, reason };
  });
  for (const cell of cellList) {
    const src = [...(cellObjects.get(cell.id) || [])].sort(
      (a, b) => a.index - b.index,
    );
    if (
      src.length === 0 &&
      objects.some(
        (o) => o.type === "text" && intersects(topBounds(o, h), cell.bounds, 1),
      )
    )
      continue;
    const parts = paragraphCandidates(src, h);
    let m = parts.length
      ? mergeCandidates(parts, w, h)
      : {
          text: "",
          sources: [],
          pageWidth: w,
          pageHeight: h,
          size: 10,
          lineHeight: 1.2,
          paragraphGap: 0,
          columns: 1,
          gap: 0,
          align: "left",
          color: "#202020",
          font: "sans",
        };
    const saved = savedParagraph(src);
    if (saved) {
      m.text = saved.text;
      m.softBreaks = saved.softBreaks;
      m.lineStarts = [0];
      m.sources = src.map((o) => ({ index: o.index, signature: o.signature }));
    }
    const [x, y, r, b] = cell.bounds,
      pad = Math.min(2, (r - x) / 10, (b - y) / 10);
    m.frame = {
      x: x + pad,
      y: y + pad,
      width: r - x - pad * 2,
      height: b - y - pad * 2,
    };
    m.lineHeight = 1.15;
    m.firstIndent = 0;
    m.engine = "story";
    m.schema = 3;
    if (src.length) {
      const left = Math.min(...src.map((o) => o.bounds[0])),
        right = Math.max(...src.map((o) => o.bounds[2]));
      const centerError = Math.abs((left + right) / 2 - (x + r) / 2);
      m.align =
        centerError < Math.max(2, (r - x) * 0.12)
          ? "center"
          : Math.abs(right - r) < 3 && left - x > 8
            ? "right"
            : "left";
      const firstBase = Math.max(...src.map((o) => o.matrix[5]));
      m.frame.y = Math.max(
        y + pad,
        Math.min(
          b - Math.min(11, b - y - pad),
          h - firstBase - m.size * (m.lineHeight / 2 + 0.3),
        ),
      );
      m.frame.height = Math.max(1, b - m.frame.y - pad);
    }
    m.cell = { ...cell };
    const fill = src.find((o) => o.fill)?.fill;
    if (fill)
      m.color =
        "#" +
        fill
          .slice(0, 3)
          .map((v) => Math.round(v).toString(16).padStart(2, "0"))
          .join("");
    sourceStyles(m, src);
    candidates.push({
      id: cell.id,
      model: m,
      original: { x, y, width: r - x, height: b - y },
      reason: "",
    });
  }
  return candidates.sort((a, b) =>
    a.model.writingMode?.startsWith("vertical") &&
    a.model.writingMode === b.model.writingMode
      ? (a.model.writingMode === "vertical-rl" ? -1 : 1) *
          (a.original.x - b.original.x) || a.original.y - b.original.y
      : a.original.y - b.original.y || a.original.x - b.original.x,
  );
}

// Vertical spatial buckets limit each obstacle query to nearby glyphs on dense pages.
export function flowConflicts(
  model,
  objects,
  edits,
  page,
  ownId,
  glyphs = null,
) {
  const ids = new Set(model.sources.map((s) => s.index)),
    conflicts = rubyConflicts(model, objects, glyphs);
  const ink = (glyphs || [])
    .filter((g) => g.w > 0.05)
    .map((g) => [g.x, g.y + g.h * 0.13, g.x + g.w, g.y + g.h * 0.87])
    .sort((a, b) => a[1] - b[1]);
  const bucketHeight = 24,
    buckets = new Map();
  for (const g of ink)
    for (
      let y = Math.floor(g[1] / bucketHeight);
      y <= Math.floor(g[3] / bucketHeight);
      y++
    ) {
      if (!buckets.has(y)) buckets.set(y, []);
      buckets.get(y).push(g);
    }
  const touches = (box) => {
    if (!glyphs) return intersects(frameBounds(model.frame), box, 1);
    for (
      let y = Math.floor(box[1] / bucketHeight);
      y <= Math.floor(box[3] / bucketHeight);
      y++
    )
      if ((buckets.get(y) || []).some((g) => intersects(g, box, 0.65)))
        return true;
    return false;
  };
  const removed = new Set(
    edits
      .filter((e) => e.page === page && e.type === "flow")
      .flatMap((e) => (e.sources || []).map((s) => s.index)),
  );
  for (const e of edits.filter((e) => e.page === page && e.id !== ownId)) {
    if (e.index != null && ids.has(e.index))
      conflicts.push({
        kind: "source",
        bounds: frameBounds(model.frame),
        message: "这段文字已有对象修改，请先撤销该对象修改",
      });
    if (e.type === "flow" && e.model) {
      // Frame overlap is harmless. Persisted ink geometry is the authoritative obstacle.
      const boxes = e.ink?.map((g) => [
        g.x,
        g.y + g.h * 0.13,
        g.x + g.w,
        g.y + g.h * 0.87,
      ]) || [frameBounds(e.model.frame)];
      const b = boxes.find(touches);
      if (b)
        conflicts.push({
          kind: "text",
          bounds: b,
          message: "文字与已编辑段落发生遮挡",
        });
    }
  }
  const sourceInk = model.originalLayout?.glyphs?.filter(
    (g) => g.w > 0.05 && g.h > 0.05,
  );
  const firstSource = Math.min(...ids),
    lastSource = Math.max(...ids);
  const originalInkBox = sourceInk?.length
    ? [
        Math.min(...sourceInk.map((g) => g.x)),
        Math.min(...sourceInk.map((g) => g.y)),
        Math.max(...sourceInk.map((g) => g.x + g.w)),
        Math.max(...sourceInk.map((g) => g.y + g.h)),
      ]
    : null;
  const inside = (g, b) =>
    g.x >= b[0] - 0.5 &&
    g.y >= b[1] - 0.5 &&
    g.x + g.w <= b[2] + 0.5 &&
    g.y + g.h <= b[3] + 0.5;
  for (const o of objects) {
    if (ids.has(o.index) || removed.has(o.index)) continue;
    const box = topBounds(o, model.pageHeight);
    // Text already painted over background artwork must remain editable.
    // Require source paint order and full containment of the original ink;
    // Unknown, truncated or text-bearing Forms remain obstacles.
    const artwork =
      o.type === "image" ||
      (o.type === "form" &&
        o.nestedContent?.text === 0 &&
        o.nestedContent.truncated === false);
    const backgroundImage =
      artwork &&
      ids.size > 0 &&
      o.index < firstSource &&
      sourceInk?.length &&
      sourceInk.every(
        (g) =>
          g.x >= box[0] - 0.5 &&
          g.y >= box[1] - 0.5 &&
          g.x + g.w <= box[2] + 0.5 &&
          g.y + g.h <= box[3] + 0.5,
      );
    // A text-free watermark after every source remains after the replacement.
    // Existing overlap may be retained only within the old ink envelope;
    // entering a new region, interleaved Forms and unknown content still warn.
    const retainedWatermark =
      o.type === "form" &&
      artwork &&
      o.index > lastSource &&
      originalInkBox &&
      glyphs?.length &&
      sourceInk.some((g) =>
        intersects([g.x, g.y, g.x + g.w, g.y + g.h], box, 0.5),
      ) &&
      glyphs
        .filter((g) => g.w > 0.05 && g.h > 0.05)
        .every((g) => inside(g, originalInkBox));
    if (o.type === "text" && o.text?.trim() && touches(box))
      conflicts.push({
        kind: "text",
        bounds: box,
        message: "文字与邻近正文发生遮挡，可接续段落或调整字号",
      });
    if (
      ["image", "form"].includes(o.type) &&
      !backgroundImage &&
      !retainedWatermark &&
      touches(box)
    )
      conflicts.push({
        kind: "image",
        bounds: box,
        message: "文字进入图片或复合对象区域",
      });
    if (
      o.type === "path" &&
      Math.min(box[2] - box[0], box[3] - box[1]) < 3 &&
      touches([box[0] - 0.5, box[1] - 0.5, box[2] + 0.5, box[3] + 0.5])
    )
      conflicts.push({
        kind: "rule",
        bounds: box,
        message: "文字跨过表格边框或分隔线",
      });
  }
  return conflicts;
}
export function checkFlowConflicts(...args) {
  const c = flowConflicts(...args);
  if (c.length) throw Error(c[0].message);
}
function emptyTextInk(object) {
  // Word PDFs retain positioned space-only text objects with zero ink bounds.
  // They are semantic content, but cannot obstruct expansion into blank space.
  // Unknown text and custom space glyphs with painted bounds remain obstacles.
  const b = object.bounds;
  return (
    object.type === "text" &&
    typeof object.text === "string" &&
    /^\s+$/u.test(object.text) &&
    b?.length === 4 &&
    b.every(Number.isFinite) &&
    (Math.abs(b[2] - b[0]) <= 0.01 || Math.abs(b[3] - b[1]) <= 0.01) &&
    (object.glyphs || []).every((g) => !(g.w > 0.01 && g.h > 0.01))
  );
}
export function growthLimit(model, objects, edits, page, ownId) {
  const f = model.frame;
  if (model.cell) return Math.max(f.height, model.cell.bounds[3] - 2 - f.y);
  const ids = new Set(model.sources.map((s) => s.index));
  const removed = new Set(
    edits
      .filter((e) => e.page === page && e.type === "flow")
      .flatMap((e) => (e.sources || []).map((s) => s.index)),
  );
  let bottom = model.pageHeight - 8;
  const consider = (b) => {
    if (
      b[0] < f.x + f.width - 1 &&
      b[2] > f.x + 1 &&
      b[1] >= f.y + f.height - 1
    )
      bottom = Math.min(bottom, b[1] + model.size * 0.08);
  };
  for (const o of objects)
    if (
      !ids.has(o.index) &&
      !removed.has(o.index) &&
      !emptyTextInk(o) &&
      (["text", "image", "form"].includes(o.type) ||
        (o.type === "path" &&
          Math.min(o.bounds[2] - o.bounds[0], o.bounds[3] - o.bounds[1]) < 3))
    )
      consider(topBounds(o, model.pageHeight));
  for (const e of edits)
    if (e.page === page && e.id !== ownId && e.model) {
      if (e.ink?.length)
        e.ink.forEach((g) => consider([g.x, g.y, g.x + g.w, g.y + g.h]));
      else consider(frameBounds(e.model.frame));
    }
  return Math.max(f.height, Math.min(model.pageHeight - f.y, bottom - f.y));
}

export { createHitTester, hitGlyph, hitOffset } from "./flow-hit-test.mjs";

export function caretRect(glyphs, offset, model) {
  const next = glyphs.find((g) => g.start >= offset);
  const glyph = next?.start === offset ? next : glyphs.findLast((g) => g.end <= offset);
  if (glyph) {
    // Ink bounds describe a dot's paint, not the line's insertion caret.
    // Use the local font size and baseline, preserving genuine small text.
    const size =
      glyph.size ||
      model.runs?.find((r) => r.start <= glyph.start && r.end > glyph.start)
        ?.size ||
      model.size;
    if (glyph.vertical) {
      const after = (glyph !== next) !== (glyph.rotation === 270 && !glyph.topDown);
      return {
        x: glyph.x + (glyph.w - size) / 2,
        y: after ? glyph.y + glyph.h : glyph.y,
        w: size,
        h: size,
        vertical: true,
        line: glyph.line,
      };
    }
    const baseline = glyph.baseline ?? glyph.y + glyph.h;
    const reversed = glyph.rotation === 180;
    return {
      x: (glyph === next) !== reversed ? glyph.x : glyph.x + glyph.w,
      y: baseline - size * (reversed ? 0.15 : 0.85),
      h: size,
      line: glyph.line,
    };
  }
  return {
    x: model.frame.x,
    y: model.frame.y,
    h: model.size * model.lineHeight,
    line: 0,
  };
}

export function horizontalLimit(model, objects, edits, page, ownId) {
  const f = model.frame,
    ids = new Set(model.sources.map((s) => s.index));
  let right = model.pageWidth - 8;
  const removed = new Set(
    edits
      .filter((e) => e.page === page && e.type === "flow")
      .flatMap((e) => (e.sources || []).map((s) => s.index)),
  );
  const consider = (b) => {
    if (
      b[1] < f.y + f.height - 1 &&
      b[3] > f.y + 1 &&
      b[0] >= f.x + f.width - 1
    )
      right = Math.min(right, b[0] - 2);
  };
  for (const o of objects)
    if (!ids.has(o.index) && !removed.has(o.index) && !emptyTextInk(o))
      consider(topBounds(o, model.pageHeight));
  for (const e of edits)
    if (e.page === page && e.id !== ownId && e.model)
      consider(frameBounds(e.model.frame));
  return Math.max(f.width, right - f.x);
}
export function suggestGrowth(model, objects, regions, edits, page, id) {
  if (model.cell)
    return { direction: "down", reason: "单元格沿列宽换行，增加整行高度" };
  if (model.columns > 1)
    return { direction: "down", reason: "保留既有多栏宽度" };
  if (model.align === "right" || model.align === "center")
    return {
      direction: "fixed",
      reason: "保留原有居中或右对齐锚点，可手动选择扩展",
    };
  const f = model.frame,
    region = regions.find(
      (r) =>
        /title|heading/i.test(r.kind) && intersects(frameBounds(f), r.bounds),
    );
  const oneLine =
    !model.text.includes("\n") &&
    f.height < model.size * model.lineHeight * 2.1;
  const space = horizontalLimit(model, objects, edits, page, id) - f.width;
  if (
    oneLine &&
    space > model.size * 3 &&
    (region || model.text.length < 55) &&
    !/^\s*[\d.,%+-]+\s*$/.test(model.text)
  )
    return {
      direction: "right",
      reason: region
        ? "本地版式识别为标题，右侧留白充足"
        : "单行短文本，右侧留白充足",
    };
  return { direction: "down", reason: "保留当前段落宽度与阅读栏" };
}
