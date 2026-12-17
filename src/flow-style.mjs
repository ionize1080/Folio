// Height is the perpendicular distance between transformed baselines. A
// synthetic italic shear changes the second axis length, not the font size.
export function textHeightScale([a,b,c,d]){
  if(!b&&a)return Math.abs(d);
  if(!a&&b)return Math.abs(c);
  const baseline=Math.hypot(a,b);
  return baseline ? Math.abs(a/baseline*d-b/baseline*c) : Math.hypot(c,d);
}

// Keep UTF-16 style runs with the same text offsets used by the native input.
function sameRunStyle(a, b) {
  // A PDF can have a separate paint object for every character. Most style
  // values are primitives. Avoid copying and serializing two full runs per
  // adjacent pair on every keystroke. Stroke colours may be arrays.
  for (const k in a) {
    if (k === "start" || k === "end" || a[k] === b[k]) continue;
    if (typeof a[k] !== "object" || typeof b[k] !== "object" ||
        JSON.stringify(a[k]) !== JSON.stringify(b[k])) return false;
  }
  for (const k in b)
    if (b[k] !== undefined && !Object.hasOwn(a, k)) return false;
  return true;
}
// A saved paragraph keeps its logical soft newlines while its PDF objects
// contain physical spaces/wraps. Map only whitespace-equivalent text; every
// non-whitespace scalar must still match in order, including supplementary text.
function logicalOffsets(source, text, cursor) {
  const offsets = new Map();
  let sourceOffset = 0, start = cursor;
  for (const ch of source) {
    if (/\s/u.test(ch)) {
      if (/\s/u.test(text[cursor] || "")) {
        offsets.set(sourceOffset, { start: cursor, end: cursor + 1 });
        cursor++;
      }
    } else {
      while (cursor < text.length && /\s/u.test(text[cursor])) cursor++;
      if (!text.startsWith(ch, cursor)) return null;
      offsets.set(sourceOffset, { start: cursor, end: cursor + ch.length });
      cursor += ch.length;
    }
    sourceOffset += ch.length;
  }
  start = offsets.values().next().value?.start ?? start;
  return { start, end: cursor, offsets };
}
export function sourceStyles(model, objects) {
  const sources = new Set(model.sources.map((s) => s.index));
  let cursor = 0;
  const runs = [],
    glyphs = [];
  const order = new Map(model.sources.map((s, i) => [s.index, i]));
  const src = objects
    .filter((o) => sources.has(o.index))
    .sort((a, b) => order.get(a.index) - order.get(b.index));
  const inferred = src.find(o => o.outlineInferred);
  if (inferred) model.characterWarning = inferred.fontFallback;
  if (src.some(o => o.fontVariantWarning))
    model.characterWarning = "同一字符有多种字形，部分字形无法定位，请核对外观";
  if (src.some(o => o.recoveredCID))
    model.characterWarning = "已用同页相同字体补全字符，请核对文字";
  if (model.direction === "rtl" && model.text.includes("\ufffd"))
    model.characterWarning = "原文有无法识别的字形，请先校对并替换 �";
  const savedParagraph = src.length && src.every(
    (o) => o.flowGroup != null && o.flowText === model.text,
  );
  for (const [index, o] of src.entries()) {
    const text = o.text.replace(/[\r\n]+/g, "");
    if (!text || (o.textSpacingExplicit && !text.trim())) continue;
    while (
      cursor < model.text.length &&
      /\s/.test(model.text[cursor]) &&
      !model.text.startsWith(text, cursor)
    )
      cursor++;
    const mapped = savedParagraph ? logicalOffsets(text, model.text, cursor) : null;
    const start = mapped?.start ?? cursor;
    if (savedParagraph ? !mapped : !model.text.startsWith(text, start)) {
      model.runs = [];
      delete model.fontKey;
      model.fontResolution = "unresolved";
      model.fontOriginalName = "对象样式映射不完整";
      delete model.originalLayout;
      model.styleMappingWarning = "原文对象顺序与文字不一致，请检查字体";
      return model;
    }
    const fill = o.fill || [32, 32, 32];
    const style = {
      fontKey: o.fontKey || null,
      fontName: o.fontName || "内置替代字体",
      fontOriginalName: o.fontOriginalName || o.fontName,
      fontResolution:
        o.fontResolution || (o.fontKey ? "embedded" : "unresolved"),
      fontFallback: o.fontFallback || "",
      size: o.size,
      bold: !!o.bold || o.renderMode === 2,
      italic: !!o.italic,
      syntheticBold: o.renderMode === 2,
      syntheticItalic: !!o.syntheticItalic,
      strokeWidth: o.renderMode === 2 ? o.strokeWidth || 0 : 0,
      strokeColor: o.strokeColor,
      fontBold: !!o.fontBold,
      fontItalic: !!o.fontItalic,
      color:
        "#" +
        fill
          .slice(0, 3)
          .map((v) => Math.round(v).toString(16).padStart(2, "0"))
          .join(""),
      charSpacing: o.charSpacing || 0,
      wordSpacing: o.wordSpacing || 0,
      // PDFium already includes Tz in the text object's first axis. The
      // perpendicular component sets its point size. Applying the raw Tz a
      // second time would progressively stretch text on repeated edits.
      horizontalScale: 100 * Math.hypot(o.matrix[0], o.matrix[1]) /
        Math.max(1e-12,textHeightScale(o.matrix)),
    };
    // A text show can mix two outlines for the same Unicode scalar. Keep
    // the run boundaries on the same logical offsets as the glyph anchors.
    const end = mapped?.end ?? start + text.length;
    const faces = [];
    for (const span of o.fontSpans || []) {
      const at = span.start === 0 ? start :
        mapped ? mapped.offsets.get(span.start)?.start : start + span.start;
      if (!Number.isInteger(at) || at < start || at >= end ||
          (faces.length && at <= faces.at(-1).start)) continue;
      faces.push({ start: at, fontKey: span.fontKey });
    }
    if (!faces.length || faces[0].start !== start)
      faces.unshift({ start, fontKey: style.fontKey });
    let faceIndex = 0;
    // PDFium may omit nonpainting spaces from its glyph list. Keep real
    // anchors and fill only missing whitespace below, rather than dropping
    // the whole object's geometry because a trailing space has no glyph.
    let objectOffset = 0;
    const captured = [];
    let aligned = true;
    for (const g of o.glyphs || []) {
      if (/[\r\n]/.test(g.text)) continue;
      while (
        objectOffset < text.length &&
        text[objectOffset] === " " &&
        g.text !== " "
      )
        objectOffset++;
      if (!text.startsWith(g.text, objectOffset)) {
        aligned = false;
        break;
      }
      const positions = [];
      if (mapped)
        for (let at = objectOffset; at < objectOffset + g.text.length; at++) {
          const position = mapped.offsets.get(at);
          if (position) positions.push(position);
        }
      if (!mapped || positions.length) {
        const from = mapped ? positions[0].start : start + objectOffset;
        const to = mapped ? positions.at(-1).end : start + objectOffset + g.text.length;
        while (faceIndex+1 < faces.length && from >= faces[faceIndex+1].start) faceIndex++;
        captured.push({
          ...g,
          text: mapped ? model.text.slice(from, to) : g.text,
          start: from,
          end: to,
          style: { ...style, fontKey: faces[faceIndex].fontKey },
        });
      }
      objectOffset += g.text.length;
    }
    if (aligned && !text.slice(objectOffset).trim()) {
      glyphs.push(...captured);
      // The reader appends explicit unpainted spaces to the preceding show.
      // Each still has its own Tm. On rotated text the right edge of the
      // preceding ink box is not the origin of the next space.
      if (savedParagraph && o.textSpacingExplicit && text.endsWith(" ")) {
        let j = index + 1;
        for (let at = text.trimEnd().length; at < text.length; at++, j++) {
          const space = src[j], pos = mapped.offsets.get(at)?.start;
          if (text[at] !== " " || !space?.textSpacingExplicit || space.text !== " " ||
              space.flowGroup !== o.flowGroup || space.index !== o.index + j - index ||
              !Array.isArray(space.matrix) || space.matrix.length !== 6 ||
              !Number.isFinite(space.matrix[4]) || !Number.isFinite(space.matrix[5]) ||
              !Number.isFinite(model.pageHeight)) break;
          if (at < objectOffset || pos == null || model.text[pos] !== " ") continue;
          const x = space.matrix[4], baseline = model.pageHeight - space.matrix[5];
          glyphs.push({ text: " ", start: pos, end: pos + 1, originX: x, baseline,
            x, y: baseline, w: 0, h: 0, style: { ...style } });
        }
      }
    }
    for (let i=0; i<faces.length; i++)
      runs.push({ ...style, ...faces[i], end: faces[i+1]?.start ?? end });
    cursor = end;
  }
  model.runs = runs;
  const weights = new Map();
  for (const r of runs) {
    const key = JSON.stringify([
      r.fontKey,
      r.fontName,
      r.size,
      r.bold,
      r.italic,
    ]);
    const entry = weights.get(key) || { run: r, count: 0 };
    entry.count += r.end - r.start;
    weights.set(key, entry);
  }
  const main = [...weights.values()].sort((a, b) => b.count - a.count)[0]?.run;
  if (main) {
    model.fontKey = main.fontKey;
    model.fontName = main.fontName;
    model.fontResolution = main.fontResolution;
    model.fontOriginalName = main.fontOriginalName;
    model.charSpacing = main.charSpacing;
    model.wordSpacing = main.wordSpacing;
    model.bold = main.bold;
    model.italic = main.italic;
  }
  // Explicit spaces before the first ink have no preceding text object
  // to own them. Retain their real text matrices when the saved paragraph
  // and the sequence of space shows agree, including wide tab-like gaps.
  if (savedParagraph && glyphs.length && Number.isFinite(model.pageHeight)) {
    const first=glyphs[0];
    const count=first.start;
    if (count>0 && count<src.length && /^ +$/.test(model.text.slice(0,count)) &&
        src.slice(0,count).every((o,i)=>o.textSpacingExplicit && o.text===" " &&
          o.index===src[0].index+i && o.flowGroup===src[0].flowGroup &&
          Number.isFinite(o.matrix?.[4]) && Number.isFinite(o.matrix?.[5]))) {
      const leading=src.slice(0,count).map((o,i)=>{
        const x=o.matrix[4],baseline=model.pageHeight-o.matrix[5];
        return {text:" ",start:i,end:i+1,originX:x,baseline,x,y:baseline,w:0,h:0,
          style:{...first.style,fontKey:o.fontKey||first.style.fontKey}};
      });
      // Explicit space shows have real text matrices. Include the same
      // geometry in the editable runs and in the original anchors. Otherwise
      // a value such as 99.999999% from an inverse rotation compares against
      // the default 100% and forces the whole paragraph to wrap again.
      if(runs[0]?.start===count) {
        const prefix=[];
        for(const g of leading) {
          const prev=prefix.at(-1);
          if(prev && prev.fontKey===g.style.fontKey)prev.end=g.end;
          else prefix.push({...g.style,start:g.start,end:g.end});
        }
        model.runs=prefix.concat(runs);
      }
      glyphs.unshift(...leading);
    }
  }
  const byOffset = new Map(glyphs.map((g) => [g.start, g]));
  let glyphCursor = 0;
  let position = 0,
    prev = null;
  const complete = [];
  for (const ch of model.text) {
    while (glyphCursor < glyphs.length && glyphs[glyphCursor].start <= position)
      glyphCursor++;
    let g = byOffset.get(position);
    if (!g && (ch === " " || ch === "\n") && prev) {
      const next = glyphs[glyphCursor],
        rtl = model.direction === "rtl",
        sameLine = next && Math.abs(next.baseline - prev.baseline) < 0.5,
        x = rtl ? Math.min(prev.x, sameLine ? next.x + next.w : prev.x) : prev.x + prev.w;
      g = {
        text: ch,
        start: position,
        end: position + 1,
        originX: x,
        baseline: prev.baseline,
        x,
        y: prev.y,
        w: rtl ? prev.x - x : sameLine ? Math.max(0, next.originX - x) : 0,
        h: prev.h,
        style: { ...prev.style },
        synthetic: true,
      };
    }
    if (g && model.direction === "rtl") {
      // The source preview precedes native shaping. Keep the caret for
      // numbers and embedded Latin words on their own leading edge.
      g.rtl = !/[\p{N}\p{Script=Latin}\p{Script=Han}\p{Script=Greek}\p{Script=Cyrillic}]/u.test(ch);
      g.line = prev ? prev.line + Number(Math.abs(prev.baseline-g.baseline) > model.size*.55) : 0;
    }
    if (g) complete.push(g);
    prev = g || prev;
    position += ch.length;
  }
  glyphs.splice(0, glyphs.length, ...complete);
  if (
    glyphs.length &&
    src.every(
      (o) =>
        [0, 2].includes(o.renderMode ?? 0) && (!o.fill || o.fill[3] === 255),
    ) &&
    glyphs.map((g) => g.text).join("") === model.text
  ) {
    model.layoutMode = "preserve";
    model.originalLayout = {
      text: model.text,
      softBreaks: [...(model.softBreaks || [])],
      glyphs,
      frame: { ...model.frame },
      settings: Object.fromEntries(
        [
          "size",
          "align",
          "lineHeight",
          "charSpacing",
          "wordSpacing",
          "bold",
          "italic",
          "syntheticBold",
          "syntheticItalic",
          "strokeWidth",
          "strokeColor",
          "fontBold",
          "fontItalic",
          "horizontalScale",
          "firstIndent",
          "paragraphBefore",
          "paragraphGap",
        ].map((k) => [k, model[k]]),
      ),
    };
  } else if (model.direction === "rtl" && !savedParagraph && src.length === sources.size &&
             src.some(o => o.structureParagraph != null) &&
             src.map(o => o.text).join("").replace(/\s/gu,"") === model.text.replace(/\s/gu,"")) {
    // ActualText clusters can have a reliable string but no independent
    // glyph anchors. Keep the source for tag checks without faking geometry.
    model.taggedSourceText = model.text;
  }
  return model;
}
// Common prefixes alone cannot distinguish deleting the first or last "0" in
// "1000". Use the textarea's replacement range only when the untouched parts
// match both strings. IME and programmatic changes may cover a wider range.
export function textChangeRange(oldText, newText, before, caret) {
  const delta = newText.length - oldText.length;
  const splitsPair = (text, i) =>
    i > 0 && /[\uDC00-\uDFFF]/.test(text[i] || "");
  let start = 0, oldEnd = oldText.length, newEnd = newText.length;
  if (before) {
    let { start: a, end: b } = before;
    if (a === b && delta < 0) {
      // Backspace, Delete and word deletion all end at the first removed unit.
      a = caret;
      b = caret - delta;
    }
    if (
      a >= 0 && a <= b && a <= caret &&
      b <= oldText.length && b + delta === caret &&
      !splitsPair(oldText, a) && !splitsPair(newText, a) &&
      !splitsPair(oldText, b) && !splitsPair(newText, caret) &&
      newText.startsWith(oldText.slice(0, a)) &&
      newText.endsWith(oldText.slice(b))
    ) {
      start = a;
      oldEnd = b;
      newEnd = caret;
    }
  }
  // A paste may replace a large selection with only a small change. Keep the
  // unchanged edges' styles and soft line breaks within the verified bounds.
  const limit = Math.min(oldEnd, newEnd);
  while (start < limit && oldText[start] === newText[start]) start++;
  while (oldEnd > start && newEnd > start && oldText[oldEnd - 1] === newText[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  // The native input uses UTF-16. Even when two emoji share one surrogate,
  // neither a style boundary nor the replacement may bisect a code point.
  if (splitsPair(oldText, start) || splitsPair(newText, start)) start--;
  if (splitsPair(oldText, oldEnd) || splitsPair(newText, newEnd)) {
    oldEnd++;
    newEnd++;
  }
  return { start, oldEnd, newEnd };
}

const styleKeys = [
  "fontKey", "fontName", "fontOriginalName", "fontResolution", "fontFallback",
  "size", "color", "charSpacing", "wordSpacing", "bold", "italic",
  "syntheticBold", "syntheticItalic", "strokeWidth", "strokeColor",
  "fontBold", "fontItalic", "horizontalScale",
  "latinFontKey", "latinFontName", "cjkFontKey", "cjkFontName",
];
const styleFields = new Set(styleKeys);

export function editStyles(runs, oldText, newText, base = {}, change = textChangeRange(oldText, newText)) {
  const { start: a, oldEnd, newEnd } = change,
    delta = newEnd - oldEnd;
  const at = oldEnd > a ? a : Math.max(0, a - 1);
  const out = [];
  function append(source, start, end) {
    if (end <= start) return;
    const last = out.at(-1);
    if (last?.end === start && sameRunStyle(last, source)) last.end = end;
    else out.push({ ...source, start, end });
  }
  for (const r of runs)
    if (r.start < a) append(r, r.start, Math.min(a, r.end));
  if (newEnd > a) {
    const style = runs.find((r) => r.start <= at && r.end > at) ||
      Object.fromEntries(styleKeys.map((k) => [k, base[k]]));
    append(style, a, newEnd);
  }
  for (const r of runs)
    if (r.end > oldEnd)
      append(r, Math.max(oldEnd, r.start) + delta, r.end + delta);
  return out;
}

export function editSoftBreaks(breaks, oldText, newText, change = textChangeRange(oldText, newText)) {
  const { start: a, oldEnd } = change,
    delta = newText.length - oldText.length;
  return (breaks || [])
    .filter((n) => n < a || n >= oldEnd)
    .map((n) => (n < a ? n : n + delta))
    .filter((n) => newText[n] === "\n");
}

// Apply only the explicit selection. A collapsed caret sets the typing style.
export function rangeStyle(model, start, end, patch) {
  if (patch.fontKey || patch.latinFontKey || patch.cjkFontKey)
    patch = { ...patch, fontResolution: "user-selected", fontFallback: "" };
  if (start === end) {
    model.typingStyle = { ...(model.typingStyle || {}), ...patch };
    return;
  }
  if (
    /[\uD800-\uDBFF]/.test(model.text[start - 1] || "") &&
    /[\uDC00-\uDFFF]/.test(model.text[start] || "")
  )
    start--;
  if (
    /[\uD800-\uDBFF]/.test(model.text[end - 1] || "") &&
    /[\uDC00-\uDFFF]/.test(model.text[end] || "")
  )
    end++;
  const runs = model.runs || [], result = [];
  function append(source, start, end, changes) {
    const run = { start, end };
    // Runs often specify only one or two overrides. Copy only style fields
    // present on the source, excluding paragraph metadata and geometry.
    for (const key in source)
      if (styleFields.has(key) && source[key] != null) run[key] = source[key];
    if (changes) Object.assign(run, changes);
    result.push(run);
  }
  function emit(a, b, source) {
    if (b <= a) return;
    if (a < start) append(source, a, Math.min(start, b));
    if (a < end && b > start)
      append(source, Math.max(start, a), Math.min(end, b), patch);
    if (b > end) append(source, Math.max(end, a), b);
  }
  // Extracted runs are in reading order. Visit each exactly once, including
  // gaps for unpainted spaces, instead of finding every interval from the top.
  if (runs.every((r, i) => !i || r.start >= runs[i - 1].end)) {
    let pos = 0;
    for (const r of runs) {
      emit(pos, r.start, model);
      emit(r.start, r.end, r);
      pos = r.end;
    }
    emit(pos, model.text.length, model);
  } else {
    // Preserve first-match precedence for overlapping runs from older drafts.
    const edges = [0, model.text.length, ...runs.flatMap((r) => [r.start, r.end])].sort((a, b) => a - b);
    for (let i = 1; i < edges.length; i++) {
      const a = edges[i - 1], b = edges[i];
      if (a < b) emit(a, b, runs.find((r) => r.start <= a && r.end > a) || model);
    }
  }
  model.runs = result;
}
