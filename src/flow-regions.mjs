// Direction-aware local connectivity. Sorting O(n log n), bounded active rows /
// paragraphs; never compare every object pair. Distances are in page points.
const heading =
  /^(?:第[〇零一二三四五六七八九十百千万\d]+[章节篇部分]|[（(]?(?:[一二三四五六七八九十百]+|\d{1,3})[）)、.．](?![0-9]))/u;
const decimalHeading = /^\d{1,3}(?:[.．]\d{1,3}){1,5}[.．]?\s+\p{L}/u;
const item = /^[\s]*[□☐☑✓√·•▪●]/u;
const diamondItem = /^[\s]*[◇◆]/u;

// Some CJK publishers place one 270-degree character per text object, with
// origins stepping DOWN the page. A normally rotated string advances upwards.
// Require repeated source-order evidence before separating the two directions.
export function markVerticalColumns(objects) {
  let column = [], cjk = 0;
  const finish = () => {
    if (column.length >= 3 && cjk >= 2)
      for (const o of column) o.verticalColumn = true;
    column = [];
    cjk = 0;
  };
  for (const o of objects) {
    if (o.type !== "text" || !o.text?.trim()) continue;
    const m = o.matrix;
    if (!(m[1] > 0 && m[2] < 0 && Math.abs(m[0]) < m[1] * 0.01 &&
          Math.abs(m[3]) < -m[2] * 0.01 && o.flowEditable && /^.$/u.test(o.text.trim()))) {
      if (column.length) finish();
      continue;
    }
    const prev = column.at(-1);
    if (prev) {
      const step = prev.matrix[5] - m[5];
      if (Math.abs(prev.matrix[4] - m[4]) > o.size * 0.15 ||
          Math.abs(prev.size - o.size) > o.size * 0.1 ||
          step < o.size * 0.6 || step > o.size * 3)
        finish();
    }
    column.push(o);
    if (/[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u.test(o.text)) cjk++;
  }
  finish();
}

const rtlText = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{1ee00}-\u{1eeff}]/u;
export const isRtl = o => o.flowDirection ? o.flowDirection === "rtl" : rtlText.test(o.text || "");
export function textDirection(o) {
  const m = o.matrix || [1, 0, 0, 1, 0, 0],
    gs = (o.glyphs || []).filter((g) => g.text?.trim());
  const dx = gs.length > 1 ? gs.at(-1).originX - gs[0].originX : 0;
  const dy = gs.length > 1 ? gs.at(-1).baseline - gs[0].baseline : 0;
  const angle = (Math.atan2(-m[1], m[0]) * 180) / Math.PI;
  const quadrant = Math.round(angle / 90) * 90;
  // Orthogonal axes with independent scales are representable by the
  // editor's horizontalScale plus a rotation. Shear is a different transform.
  const scale = Math.hypot(m[0],m[1]) * Math.hypot(m[2],m[3]);
  const orthogonal = scale > 0 && m[0]*m[3] > m[1]*m[2] &&
    Math.abs(m[0]*m[2] + m[1]*m[3]) <= scale * .0002;
  // An explicitly saved paragraph can include independent Latin and number
  // shows. Only the paragraph has a base direction, not each painted glyph.
  const rtl = isRtl(o);
  const vertical =
    o.verticalColumn ||
    o.writingMode === "vertical-rl" ||
    (gs.length > 1 && Math.abs(dy) > Math.abs(dx) * 3 && Math.abs(angle) < 8);
  const angled = !vertical && !rtl && orthogonal && (gs.length > 0 || o.flowGroup != null) &&
    Math.abs(angle - quadrant) > .005;
  const rotation = angled ? Math.round((angle + 360) * 1000) % 360000 / 1000
    : (quadrant + 360) % 360;
  return {
    writingMode: vertical ? "vertical-rl" : "horizontal-tb",
    direction: rtl ? "rtl" : "ltr",
    rotation: vertical && !o.verticalColumn ? 0 : rotation,
    supported:
      rtl ? !vertical && orthogonal && Math.abs(angle) < .005
        : vertical || angled || Math.abs(angle - quadrant) < 3,
  };
}
function project(o, h, d) {
  const [l, b, r, t] = o.bounds,
    corners = [
      [l, h - t],
      [r, h - t],
      [l, h - b],
      [r, h - b],
    ];
  // u advances within a line; v advances between lines.
  const a = (d.rotation * Math.PI) / 180,
    ux = d.writingMode === "vertical-rl" ? 0 : Math.cos(a),
    uy = d.writingMode === "vertical-rl" ? 1 : Math.sin(a);
  const vx = -uy,
    vy = ux,
    us = corners.map(([x, y]) => x * ux + y * uy),
    vs = corners.map(([x, y]) => x * vx + y * vy);
  return {
    o,
    u: Math.min(...us),
    end: Math.max(...us),
    v: Math.min(...vs),
    bottom: Math.max(...vs),
    base:
      o.outlineBase ?? (d.writingMode === "vertical-rl"
        ? -o.matrix[4]
        : o.matrix[4] * vx + (h - o.matrix[5]) * vy),
  };
}
// Some print generators draw a page number backwards, including the two
// matching dashes around it. A short rule with an unlabelled code is not
// the first character of the final body line. Keep all three independently
// selectable so correcting the number leaves the surrounding rules intact.
export function markMarginalOutlines(objects,height) {
  const rule=o=>o?.type==="text" && o.flowEditable && o.glyphs?.length===1 &&
    o.glyphs[0].reviewKey && o.glyphs[0].w>=.55*o.size && o.glyphs[0].h<=.12*o.size;
  for(let i=1;i+1<objects.length;i++) {
    const a=objects[i-1],o=objects[i],b=objects[i+1];
    if(!rule(a)||!rule(b)||o.type!=="text"||!o.flowEditable||!o.glyphs?.length||
       o.glyphs.length>8||!o.glyphs.every(g=>g.reviewKey))continue;
    const l=a.glyphs[0],r=b.glyphs[0],em=o.size;
    if(!(em>0)||l.reviewKey!==r.reviewKey||l.reviewCode!==r.reviewCode||
       Math.abs(l.baseline-r.baseline)>.12*em||Math.abs(l.originX-r.originX)>10*em||
       Math.min(l.baseline,height-l.baseline)>height*.18||
       !o.glyphs.every(g=>Math.abs(g.baseline-l.baseline)<=.3*em))continue;
    const x=a.bounds[0]<b.bounds[0]?a:b, y=x===a?b:a;
    if(o.bounds[0]<x.bounds[2]||o.bounds[2]>y.bounds[0]||
       o.bounds[0]-x.bounds[2]>1.7*em || y.bounds[0]-o.bounds[2]>1.7*em)continue;
    for(const obj of [a,o,b])obj.isolatedMargin=true;
    // Restore visual order only for strictly descending slots of this
    // verified number. Never reorder a general RTL or tagged text run.
    if(!o.verticalMetrics && o.matrix[0]>0 && o.matrix[3]>0 && !o.matrix[1] && !o.matrix[2] &&
       o.glyphs.length>1 && o.glyphs.every((g,j,v)=>!j||v[j-1].originX>g.originX) &&
       o.text.trimEnd()===o.glyphs.map(g=>g.text).join("") && !isRtl(o)){
      o.glyphs=o.glyphs.slice().reverse();
      o.text=o.glyphs.map(g=>g.text).join("");
      o.matrix[4]=o.glyphs[0].originX;
    }
  }
}

// A single unlabelled line can alternate between several embedded faces.
// Group only consecutive, similarly sized slots in source order. The
// representative baseline is used for row grouping, never to place ink.
function outlineRows(items) {
  let normalized, start = 0;
  while(start < items.length) {
    const first=items[start];
    if(!first.o.glyphs?.[0]?.reviewKey) { start++; continue; }
    const em=first.o.size;
    let lo=first.base, hi=lo, end=start+1;
    for(;end<items.length;end++) {
      const p=items[end], prev=items[end-1], gap=p.u-prev.end;
      if(!p.o.glyphs?.[0]?.reviewKey || p.o.index!==prev.o.index+1 ||
         Math.abs(p.o.size-em)>em*.03 || gap < -em*.3 || gap>em*1.8 ||
         Math.max(hi,p.base)-Math.min(lo,p.base)>em*.22) break;
      lo=Math.min(lo,p.base);hi=Math.max(hi,p.base);
    }
    if(hi>lo && end-start>1) {
      normalized ||= items.slice();
      const bases=items.slice(start,end).map(p=>p.base).sort((a,b)=>a-b);
      const base=bases[Math.floor(bases.length/2)];
      for(let j=start;j<end;j++) normalized[j]={...items[j],base};
    }
    start=end;
  }
  return normalized||items;
}

// A style change creates another PDF text object, not another line or column.
export function visualRows(items, d, gapEm = 2.1) {
  // Inline Latin and CJK fonts can use slightly different baselines on the
  // same printed line. Order these runs together before looking for gutters.
  // Scale down for tiny labels and cap the tolerance below a superscript.
  if(!d.rotation&&d.direction==="ltr"&&d.writingMode!=="vertical-rl")items=outlineRows(items);
  const bands = [];
  for (const item of [...items].sort((a, b) => a.base - b.base)) {
    let band = bands.at(-1);
    const size = item.o.size || 1;
    if (!band || item.base - band.base > Math.min(1, Math.min(size, band.size) * 0.1)) {
      band = { base: item.base, size, items: [] };
      bands.push(band);
    }
    band.size = Math.min(band.size, size);
    band.items.push(item);
  }
  items = bands.flatMap((b) =>
    b.items.sort((a, b) => a.u - b.u || a.o.index - b.o.index),
  );
  const rows = [];
  for (const p of items) {
    const size = p.o.size;
    let row = rows
      .slice(-32)
      .find(
        (r) =>
          !p.o.isolatedMargin && !r.parts[0].o.isolatedMargin &&
          Math.abs(r.base - p.base) <= Math.max(1, size * 0.22) &&
          p.u >= r.end - size * 0.3 &&
          (p.u - r.end <= Math.max(3, size * gapEm) ||
            (p.o.verticalColumn && r.parts.at(-1).o.verticalColumn &&
             r.parts.at(-1).o.matrix[5] - p.o.matrix[5] <= size * 3)),
      );
    if (!row) {
      row = { base: p.base, u: p.u, end: p.end, size, parts: [], d };
      rows.push(row);
    }
    row.parts.push(p);
    row.end = Math.max(row.end, p.end);
    row.size = Math.max(row.size, size);
  }
  return rows.sort((a, b) => a.base - b.base || a.u - b.u);
}
// Before gutters are known, a two-em join can bridge a newspaper column.
// Use sub-em continuity for evidence; paragraph assembly uses established lanes.
export function horizontalRows(objects, h) {
  const d = {
    writingMode: "horizontal-tb",
    direction: "ltr",
    rotation: 0,
    supported: true,
  };
  return visualRows(
    objects
      .filter((o) => {
        if (o.type !== "text" || !o.flowEditable || !o.text?.trim() || !(o.size > 0))
          return false;
        const direction = textDirection(o);
        return direction.rotation === 0 && direction.writingMode === "horizontal-tb";
      })
      .map((o) => project(o, h, d)),
    d,
    0.9,
  );
}

// Some Office reports use 2.5–3 em leading. Learn a repeated local rhythm
// instead of treating the old 2.3 em limit as proof of a paragraph break.
// Only long, unfinished lines supply evidence; headings and sentence endings
// cannot teach us to join unrelated labels merely because they are aligned.
function leadingRhythms(rows) {
  const rhythms = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i],
      s = row.size;
    if (
      row.heading ||
      row.code ||
      item.test(row.text) ||
      diamondItem.test(row.text) ||
      row.end - row.u < s * 12 ||
      /[。！？.!?][”’」』）)]?$/.test(row.text)
    )
      continue;
    for (let j = i + 1; j < Math.min(rows.length, i + 33); j++) {
      const next = rows[j],
        gap = next.base - row.base;
      if (gap > s * 3.2) break;
      if (
        gap < s * 0.65 ||
        next.heading ||
        next.code ||
        next.heavy !== row.heavy ||
        Math.abs(next.size - s) > s * 0.08 ||
        Math.abs(next.u - row.u) > s * 2.2 ||
        Math.min(row.end, next.end) - Math.max(row.u, next.u) < s * 2
      )
        continue;
      let rhythm = rhythms.find(
        (r) =>
          Math.abs(r.size - s) < s * 0.08 &&
          Math.abs(r.left - row.u) < s * 2.2 &&
          Math.abs(r.gap - gap) < Math.max(0.5, s * 0.1),
      );
      if (!rhythm) {
        rhythm = { size: s, left: row.u, gap, count: 0 };
        rhythms.push(rhythm);
      }
      rhythm.count++;
      break;
    }
  }
  return rhythms.filter((r) => r.count >= 2);
}

export function connectedParagraphs(objects, h, barriers = objects) {
  const buckets = new Map();
  const separators = new Map();
  for (const o of objects) {
    if (o.type === "text" && o.flowEditable && /^[ \u00a0\u3000]{1,8}$/u.test(o.text))
      separators.set(o.index, o.text);
    if (
      o.type !== "text" ||
      !o.flowEditable ||
      !o.text?.trim() ||
      !o.bounds?.every(Number.isFinite) ||
      !o.matrix?.every(Number.isFinite) ||
      !(o.size > 0)
    )
      continue;
    const d = textDirection(o), part = project(o, h, d);
    // Extensible delimiters and large operators can span several baselines.
    // Their origin can be at the top of the ink. A bracket for the next
    // equation must never become a soft-wrapped line in the preceding one.
    const displaySymbol = o.flowGroup == null && o.structureParagraph == null &&
      d.writingMode === "horizontal-tb" && part.bottom - part.v > o.size * 1.55 &&
      /^\S$/u.test(o.text.trim()) &&
      (o.outlineInferred || /^(?:[\p{Ps}\p{Pe}∫-∳∏∐∑√∣∥|])$/u.test(o.text.trim()) ||
        /(?:CMEX|LMEX|MathExt|Size[1-4](?:-|$))/i.test(o.fontName || ""));
    const key = displaySymbol ? "display:" + o.index : JSON.stringify(d);
    if (!buckets.has(key)) buckets.set(key, { d, items: [] });
    buckets.get(key).items.push(part);
  }
  const rules = barriers
    .filter(
      (o) =>
        o.type === "path" &&
        o.bounds?.every(Number.isFinite) &&
        o.bounds[3] - o.bounds[1] < 2,
    )
    .map((o) => ({ ...o, y: h - o.bounds[3] }))
    .sort((a, b) => a.y - b.y);
  const barrier = (last, row, s, d) => {
    if (d.rotation || d.writingMode !== "horizontal-tb") return false;
    let lo = 0,
      hi = rules.length;
    while (lo < hi) {
      let mid = (lo + hi) >> 1;
      if (rules[mid].y <= last.base) lo = mid + 1;
      else hi = mid;
    }
    for (
      let i = lo;
      i < Math.min(rules.length, lo + 64) && rules[i].y < row.base;
      i++
    ) {
      const b = rules[i].bounds;
      // Link underlines sit directly below the previous baseline. They are
      // inline decoration, not a separator between this line and the next.
      if (rules[i].y - last.base <= s * 0.3 &&
          b[0] >= last.u - s * 0.2 && b[2] <= last.end + s * 0.2) continue;
      if (b[2] - b[0] > s * 2 && b[0] < row.end && b[2] > row.u) return true;
    }
    return false;
  };
  const output = [];
  for (const { d, items } of buckets.values()) {
    // A separately drawn combining mark belongs just after its verified
    // base in logical order, even above the ordinary line's ink bounds.
    const pairs = new Map();
    if (d.direction === "rtl") {
      const ids = new Set(items.map(p => p.o.index));
      for (const p of items)
        if (p.o.rtlBase != null && ids.has(p.o.rtlBase)) pairs.set(p.o.rtlBase, p);
    }
    const rows = visualRows(pairs.size ? items.filter(p => !pairs.has(p.o.rtlBase)) : items, d);
    const paragraphs = [];
    for (const row of rows) {
      row.parts.sort((a, b) => (d.direction === "rtl" ? b.end - a.end : a.u - b.u) ||
        a.o.index - b.o.index);
      if (pairs.size) row.parts = row.parts.flatMap(p => pairs.has(p.o.index)
        ? [p,pairs.get(p.o.index)] : [p]);
      row.text = row.parts
        .map((p) => p.o.text)
        .join("")
        .trim();
      const letters = row.parts.reduce((n, p) => n + p.o.text.trim().length, 0);
      row.code =
        row.parts.reduce(
          (n, p) =>
            n +
            (/Mono|Courier|Consolas|CMTT/i.test(p.o.fontName || "")
              ? p.o.text.trim().length
              : 0),
          0,
        ) >
        letters * 0.8;
      row.heavy =
        row.parts.reduce(
          (n, p) => n + (p.o.bold ? p.o.text.trim().length : 0),
          0,
        ) >
        letters * 0.8;
      // LaTeX section titles often use small capitals at the body font size.
      // Their size, weight and baseline gap alone look like an ordinary line.
      // Keep the title separate so editing it cannot reflow the following body.
      row.smallCaps =
        row.parts.reduce(
          (n, p) =>
            n +
            (/SmallCaps?|Caps(?:\d|[-_\s]|$)/i.test(p.o.fontName || "")
              ? p.o.text.trim().length
              : 0),
          0,
        ) >
        letters * 0.8;
      row.heading =
        heading.test(row.text) ||
        (decimalHeading.test(row.text) &&
          row.text.length <= 80 && row.end - row.u <= row.size * 24 &&
          !/[.!?。！？][”’」』）)]?$/.test(row.text)) ||
        (row.smallCaps &&
          row.text.length <= 120 &&
          !/[.!?。！？]$/.test(row.text));
    }
    const rhythms = leadingRhythms(rows);
    const margins = [];
    for (const row of rows) {
      if (row.heading || row.code || row.end - row.u < row.size * 12) continue;
      let margin = margins.find(
        (m) =>
          Math.abs(m.size - row.size) < row.size * 0.08 &&
          Math.abs(m.left - row.u) < row.size * 0.3 &&
          m.heavy === row.heavy,
      );
      if (!margin) {
        margin = { left: row.u, size: row.size, heavy: row.heavy, count: 0 };
        margins.push(margin);
      }
      margin.count++;
    }
    for (const row of rows) {
      const firstLineIndent = margins.some(
        (m) =>
          m.count >= 2 &&
          m.heavy === row.heavy &&
          Math.abs(m.size - row.size) < row.size * 0.08 &&
          row.u - m.left >= row.size * 1.2 &&
          row.u - m.left <= row.size * 3,
      );
      let parent = null;
      if (
        !row.parts[0].o.isolatedMargin &&
        !item.test(row.text) &&
        !diamondItem.test(row.text) &&
        (!row.heading || row.smallCaps) &&
        d.supported
      ) {
        for (const p of paragraphs.slice(-32).reverse()) {
          const last = p.rows.at(-1),
            gap = row.base - last.base,
            s = Math.max(row.size, last.size);
          const wideLeading = rhythms.some(
            (r) =>
              Math.abs(r.size - s) < s * 0.08 &&
              Math.abs(r.left - p.u) < s * 2.2 &&
              Math.abs(r.gap - gap) < Math.max(0.5, s * 0.15),
          );
          if (
            last.parts[0].o.isolatedMargin ||
            gap <= s * 0.65 ||
            (gap > s * 2.3 && !wideLeading) ||
            Math.abs(row.size - last.size) > s * 0.25
          )
            continue;
          if (
            item.test(last.text) ||
            ((row.heading || last.heading) &&
              !(row.smallCaps && last.smallCaps))
          )
            continue;
          if (row.code !== last.code || row.heavy !== last.heavy) continue;
          // After a flush-left continuation, a fresh 1–3 em indent is strong
          // paragraph evidence. Do not join it merely because baselines match.
          // The first indented line followed by a flush-left row still joins.
          if (
            !row.code &&
            (firstLineIndent ||
              (p.rows.length >= 2 &&
                Math.abs(last.u - p.u) < s * 0.4 &&
                row.u - p.u >= s * 1.2 &&
                row.u - p.u <= s * 3)) &&
            /[\u3400-\u9fff]/u.test(row.text) &&
            /[。！？.!?][”’」』）)]?$/.test(last.text)
          )
            continue;
          if (
            !row.code &&
            ((/[:：]$/.test(last.text) &&
              last.end - last.u < Math.max(16 * s, (row.end - row.u) * 0.8)) ||
              (row.heavy && last.text.length < 32 && row.text.length < 32))
          )
            continue;
          // A short title and the following paragraph may use identical
          // metrics, while numbered glyph slots hide both weight and text.
          if (firstLineIndent && p.rows.length === 1 && Math.abs(last.u-row.u) < .35*s &&
              last.end-last.u < (row.end-row.u)*.55 &&
              last.parts.every(q => q.o.glyphs?.[0]?.reviewKey) &&
              row.parts.every(q => q.o.glyphs?.[0]?.reviewKey)) continue;
          // A short preceding line is a boundary, not a bridge to a wider block.
          if (
            !row.code &&
            last.end - last.u < Math.min(8 * s, (row.end - row.u) * 0.65)
          )
            continue;
          if (Math.abs(p.u - row.u) > s * 2.2 || last.end < p.end - s * 2)
            continue;
          if (p.gap && Math.abs(gap - p.gap) > s * 0.45) continue;
          if (barrier(last, row, s, d)) continue;
          parent = p;
          break;
        }
      }
      if (!parent) {
        parent = { rows: [], u: row.u, end: row.end, gap: 0 };
        paragraphs.push(parent);
      }
      if (parent.rows.length) parent.gap = row.base - parent.rows.at(-1).base;
      parent.rows.push(row);
      parent.u = Math.min(parent.u, row.u);
      parent.end = Math.max(parent.end, row.end);
    }
    for (const p of paragraphs) {
      const src = p.rows.flatMap((r) => r.parts.map((p) => p.o));
      let text = "",
        lineStarts = [];
      for (const row of p.rows) {
        if (text) text += "\n";
        lineStarts.push(text.length);
        row.parts.forEach((p, i) => {
          const prev = row.parts[i - 1];
          const separator = prev && (prev.o.index + 2 === p.o.index ||
            (d.direction === "rtl" && p.o.index + 2 === prev.o.index)) &&
            separators.get(Math.min(prev.o.index, p.o.index) + 1);
          if (separator && !/\s$/u.test(text) && !/^\s/u.test(p.o.text)) {
            // A blank Tj between two styled parts of the same line is
            // stronger evidence than a gap or a punctuation heuristic.
            text += separator;
          } else if (prev && p.o.verticalColumn && prev.o.verticalColumn) {
            // Thin Latin glyphs have large side bearings in a full-em cell.
            // Only a missing physical slot supplies evidence of a space.
            if (prev.o.matrix[5] - p.o.matrix[5] > p.o.size * 1.8)
              text += " ";
          } else if (
            prev &&
            !(
              prev.o.textSpacingExplicit &&
              p.o.textSpacingExplicit &&
              p.o.index === prev.o.index + 1
            ) &&
            p.u - prev.end > p.o.size * 0.2 &&
            /[\p{Script=Latin}\p{N})\],;:]$/u.test(text) &&
            /^[\p{Script=Latin}\p{N}(]/u.test(p.o.text)
          )
            text += " ";
          text += p.o.text.replace(/[\r\n]+/g, "");
        });
      }
      const bounds = src.reduce(
        (b, o) => [
          Math.min(b[0], o.bounds[0]),
          Math.min(b[1], o.bounds[1]),
          Math.max(b[2], o.bounds[2]),
          Math.max(b[3], o.bounds[3]),
        ],
        [Infinity, Infinity, -Infinity, -Infinity],
      );
      output.push({
        id: "paragraph-" + output.length,
        text,
        lineStarts,
        hardLineBreaks: !!src[0].verticalColumn || p.rows.every((r) => r.code),
        ...d,
        sources: src.map((o) => ({ index: o.index, signature: o.signature })),
        bounds,
        size: src[0].size,
        frame: {
          x: bounds[0],
          y: h - bounds[3],
          width: Math.max(10, bounds[2] - bounds[0] + 1),
          height: Math.max(10, bounds[3] - bounds[1] + src[0].size * 0.5),
        },
      });
    }
  }
  return output.sort((a, b) =>
    a.writingMode === "vertical-rl" && b.writingMode === "vertical-rl"
      ? b.frame.x - a.frame.x || a.frame.y - b.frame.y
      : a.frame.y - b.frame.y || a.frame.x - b.frame.x,
  );
}
