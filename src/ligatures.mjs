// Preserve a verified source ligature while retaining every logical caret offset.
const pairs = [
  ["ffi", "\ufb03"],
  ["ffl", "\ufb04"],
  ["ff", "\ufb00"],
  ["fi", "\ufb01"],
  ["fl", "\ufb02"],
  ["st", "\ufb06"],
];
export const ligatureCoverage = new Set(
  pairs.map(([, scalar]) => scalar.codePointAt(0)),
);
const fields = [
  "fontKey",
  "size",
  "scale",
  "color",
  "rotation",
  "bold",
  "italic",
  "fontBold",
  "fontItalic",
  "strokeWidth",
];
export function sourceLigature(glyphs, index, coverage) {
  const first = glyphs[index];
  for (const [text, scalar] of pairs) {
    const group = glyphs.slice(index, index + text.length);
    if (
      group.length !== text.length ||
      group.map((g) => g.text).join("") !== text ||
      !coverage?.has(scalar.codePointAt(0))
    )
      continue;
    if (
      group.some(
        (g, i) =>
          g.synthetic ||
          fields.some((k) => g[k] !== first[k]) ||
          Math.abs(g.originX - first.originX) > 0.001 ||
          Math.abs(g.baseline - first.baseline) > 0.001 ||
          (i && group[i - 1].end !== g.start),
      )
    )
      continue;
    // A PDF ToUnicode entry may contain the ligature followed by the original
    // C1 code. Preserve its logical offset without painting an extra glyph.
    const suffix = glyphs[index + group.length];
    const trailingCode = suffix && /^[\x80-\x9f]$/.test(suffix.text) &&
      !suffix.synthetic && suffix.start === group.at(-1).end &&
      fields.every(k => suffix[k] === first[k]) &&
      Math.abs(suffix.originX - first.originX) <= 0.001 &&
      Math.abs(suffix.baseline - first.baseline) <= 0.001;
    return { text: scalar, count: group.length + (trailingCode ? 1 : 0) };
  }
  return { text: first.text, count: 1 };
}

// A local edit can move a source ligature to another offset or line. Only
// retain complete clusters in the unchanged prefix/suffix and the same face.
export function reflowLigatures(model, measure) {
  const source = model.originalLayout?.glyphs, old = model.originalLayout?.text;
  const metrics = new Map();
  if (!source?.length || !old || model.writingMode?.startsWith("vertical"))
    return metrics;
  const text = model.text, delta = text.length - old.length;
  let prefix = 0, suffix = old.length;
  while (prefix < old.length && old[prefix] === text[prefix]) prefix++;
  while (suffix > prefix && suffix + delta > prefix &&
         old[suffix - 1] === text[suffix + delta - 1]) suffix--;
  const runs = model.runs || [];
  let ri = 0;
  const styleAt = (pos) => {
    while (ri < runs.length && runs[ri].end <= pos) ri++;
    return runs[ri]?.start <= pos ? { ...model, ...runs[ri] } : model;
  };
  for (let i = 0; i+1 < source.length; i++) {
    const first = source[i];
    if ((first.text !== "f" && first.text !== "s") ||
        Math.abs(first.originX - source[i+1].originX) > 0.001) continue;
    const inherited = source.slice(i,i+4).map(g => ({...g,...g.style}));
    const cluster = sourceLigature(inherited, 0, ligatureCoverage);
    if (cluster.count < 2) continue;
    const group = inherited.slice(0,cluster.count);
    const shift = first.start >= suffix ? delta : 0;
    if ((first.start < suffix && group.at(-1).end > prefix) ||
        group.some(g => text.slice(g.start+shift,g.end+shift) !== g.text)) continue;
    const style = styleAt(first.start+shift);
    if ((style.latinFontKey || style.fontKey) !== inherited[0].fontKey ||
        group.some(g => {
          const other = styleAt(g.start+shift);
          return other !== style && ["fontKey","latinFontKey","size","color","bold",
            "italic","strokeWidth","charSpacing","horizontalScale"].some(k => style[k] !== other[k]);
        })) continue;
    const measured = measure(cluster.text,style);
    if (measured.fallback || (measured.sourceKey ?? measured.fontKey) !== inherited[0].fontKey)
      continue;
    group.forEach((g,index) => metrics.set(g.start+shift,{
      ...measured, width: index ? 0 : measured.width,
      continuation: index > 0, clusterAdvance: index === group.length-1 ? measured.width : 0,
      clusterEnd: index === group.length-1,
    }));
    i += cluster.count - 1;
  }
  return metrics;
}
