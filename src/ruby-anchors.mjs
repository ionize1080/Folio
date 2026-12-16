// Separate pronunciation labels must remain over their original Han character.
// Keep these geometric limits in sync with native/ruby_anchors.py.
const han = /[\u3400-\u9fff\u{20000}-\u{3134f}]/u;
const latin = /^[A-Za-z\u00c0-\u024f\u0300-\u036f\u02c7\u02c9-\u02cb\s]+$/u;
const mathFace = /^(?:[A-Z]{6}\+)?(?:CMMI\d+|KaTeX_Math-(?:Bold)?Italic|LatinModernMath|CambriaMath)(?:-Identity-H)?$/i;
const face = o => o.labelFont || o.fontOriginalName || o.fontName;
const emSize = o => (o.size || 0) * Math.hypot(o.matrix?.[2] || 0, o.matrix?.[3] ?? 1);

function separateRow(label, objects, em) {
  const font = face(label), text = label.text.trim();
  if (!font || !em || !/^[A-Za-z]$/.test(text)) return false;
  const [left,bottom] = label.bounds;
  if (mathFace.test(font) && objects.some(o => {
    if (o === label || o.type !== "text" || !o.bounds) return false;
    const [,y,right] = o.bounds, gap = left-right;
    return gap >= -.25*em && gap <= .35*em && Math.abs(y-bottom) <= .65*em &&
      emSize(o) > em*1.05 && /[A-Za-z0-9Α-Ωα-ω)\]]$/u.test(o.text?.trim() || "");
  })) return true;
  if (!/^[A-Z]$/.test(text)) return false;
  const headings = new Set();
  for (const o of objects) {
    if (o.type !== "text" || !o.bounds || Math.abs(o.bounds[1]-bottom) > .12*em) continue;
    const name = o.text?.trim() || "";
    if (face(o) === font && Math.abs(emSize(o)-em) <= .05*em && /^[A-Z]{1,4}$/.test(name))
      headings.add(name);
  }
  return headings.size >= 4 && [...headings].some(s => s.length > 1);
}
export function rubyAnchors(objects, ids, height) {
  const bases = objects
    .filter((o) => ids.has(o.index))
    .flatMap((o) =>
      (o.glyphs || []).map((g) => ({
        ...g,
        em:
          (o.size || 0) * Math.hypot(o.matrix?.[2] || 0, o.matrix?.[3] ?? 1) ||
          Math.max(g.w, g.h),
      })),
    )
    .filter((g) => han.test(g.text || "") && g.w >= 2 && g.em >= 7);
  const anchors = [];
  if (!bases.length) return anchors;
  for (const o of objects) {
    const text = o.text?.trim();
    if (
      o.type !== "text" ||
      ids.has(o.index) ||
      !text ||
      text.length > 12 ||
      !latin.test(text)
    )
      continue;
    const [x0, bottom, x1, top] = o.bounds,
      y0 = height - top,
      y1 = height - bottom;
    const width = x1 - x0,
      h = y1 - y0,
      center = (x0 + x1) / 2;
    if (h < 2.5 || width <= 0) continue;
    const labelEm = emSize(o);
    const matches = bases.filter(
      (g) =>
        labelEm < g.em * 0.95 &&
        h <= g.em * 0.85 &&
        width <= g.em * 2.5 &&
        y1 <= g.y + 0.5 &&
        y1 >= g.y - g.em * 0.8 &&
        Math.abs(center - (g.x + g.w / 2)) <= g.em * 0.6,
    );
    matches.sort(
      (a, b) =>
        Math.abs(center - a.x - a.w / 2) - Math.abs(center - b.x - b.w / 2),
    );
    if (matches.length && !separateRow(o, objects, labelEm))
      anchors.push({
        annotation: o.index,
        bounds: [x0, y0, x1, y1],
        glyph: matches[0],
      });
  }
  return anchors;
}

export function rubyConflicts(model, objects, glyphs) {
  if (!glyphs) return [];
  const ids = new Set(model.sources.map((s) => s.index));
  return rubyAnchors(objects, ids, model.pageHeight)
    .filter(
      ({ glyph: old }) =>
        !glyphs.some(
          (g) =>
            (g.text ?? model.text.slice(g.start, g.end)) === old.text &&
            Math.abs(g.originX - old.originX) <= 0.75 &&
            Math.abs(g.baseline - old.baseline) <= 0.75,
        ),
    )
    .map((a) => ({
      kind: "annotation",
      bounds: a.bounds,
      message: `“${a.glyph.text}”上方有独立注音，本次排版会使注音错位；请保留该字原位，草稿已保留`,
    }));
}

// A label can use its own subset font and non-standard character codes. Only
// translate the original paint if both text runs can be identified uniquely.
export function rubyResolution(entry, objects, candidates, edits, prior) {
  const {model, ink = [], page} = entry;
  const ids = new Set(entry.sources.map(s => s.index));
  const labels = [];
  for (const {annotation, glyph} of rubyAnchors(objects, ids, model.pageHeight)) {
    const targets = ink.filter(g => (g.text ?? model.text.slice(g.start,g.end)) === glyph.text);
    if (targets.some(g => Math.abs(g.originX-glyph.originX) <= .75 &&
                          Math.abs(g.baseline-glyph.baseline) <= .75)) continue;
    const label = objects.find(o => o.index === annotation);
    if (!label?.signature) continue;
    const decision = {base:glyph.text,index:annotation,signature:label.signature,action:"keep"};
    const dx = targets[0]?.originX-glyph.originX;
    if (!entry.ruby && targets.length === 1 && Math.abs(dx) <= 2*glyph.em &&
        Math.abs(targets[0].baseline-glyph.baseline) <= .75 && !model.cell &&
        label.styleEditable && !label.clipBounds?.length && !label.formScope &&
        !label.tagEditProtection && label.renderMode === 0 &&
        candidates.some(c => !c.reason && !c.model.cell && c.model.sources.length === 1 &&
          c.model.sources[0].index === annotation) &&
        !edits.some(e => e !== entry && e.page === page && (e.index === annotation ||
          e.sources?.some(s => s.index === annotation) ||
          e.ruby?.labels.some(a => a.index === annotation)))) {
      decision.action = "follow";
      decision.dx = dx;
    } else {
      const previous = prior?.ruby?.labels.find(a => a.index === annotation && a.signature === label.signature);
      if (Number.isFinite(previous?.dx)) decision.dx = previous.dx;
    }
    labels.push(decision);
  }
  return labels.length ? {text:model.text,labels} : null;
}

export function movedRubyCandidate(candidate, edits) {
  const {model,original} = candidate;
  if (model.sources.length !== 1 || model.cell) return candidate;
  const [source] = model.sources;
  for (const edit of edits) {
    const label = edit.ruby?.labels.find(a => Number.isFinite(a.dx) &&
      a.index === source.index && a.signature === source.signature);
    if (label) {
      const move = f => ({...f,x:f.x+label.dx});
      return {...candidate,original:move(original),model:{...model,frame:move(model.frame)}};
    }
  }
  return candidate;
}

// The backdrop temporarily omits the paragraph being edited. Keep the
// pronunciation marks at their last committed positions during that time.
export function rubyBackdrop(prior, objects, edits) {
  if (!prior?.ruby) return [];
  const result = [];
  for (const {index,signature,dx} of prior.ruby.labels) {
    if (!Number.isFinite(dx) || edits.some(e => e.page === prior.page &&
      (e.index === index || e.sources?.some(s => s.index === index)))) continue;
    const source = objects.find(o => o.index === index && o.signature === signature);
    if (!source?.matrix) continue;
    const matrix = source.matrix.slice();
    matrix[4] += dx;
    result.push({page:prior.page,type:"text",index,signature,matrix,objectStyle:{}});
  }
  return result;
}
