import { caseFormatter } from "./title-case.mjs";
import { insetFilter } from "./heading-position.mjs";

const cleanFont = s => String(s ?? "").trim().replace(/^[A-Z]{6}\+/, "").normalize("NFKC").toLowerCase();
const splitFonts = s => String(s ?? "").split(/[;\n；]+/u).map(cleanFont).filter(Boolean);
const specific = v => v === "yes" || v === "no";
const numbered = /^(?:(?:第[零〇一二三四五六七八九十百千万两\d]+[篇编部章节卷])|[（(][零〇一二三四五六七八九十百千万两\d]+[)）]|(?:\d+(?:[.．]\d+)+|\d{1,3})(?=\s)|(?:\d+(?:[.．]\d+)*|[一二三四五六七八九十百]+|[IVXLCDM]+|[A-Za-z])[.．、:：)）](?!\d))[\s.:：、．]*/u;
const escapePattern = s => s.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");

export function usesHeadingStyle(r) {
  return !!(splitFonts(r.matchFont).length || Number(r.matchSize) || r.matchInk ||
    specific(r.matchBold) || specific(r.matchItalic));
}

function styleTest(r) {
  if (!usesHeadingStyle(r)) return null;
  const fonts = new Set(splitFonts(r.matchFont));
  const size = Number(r.matchSize || 0), tolerance = Number(r.sizeTolerance ?? 0.25);
  if (!(size >= 0 && size <= 32768 && tolerance >= 0 && tolerance <= 32768))
    throw Error("字号或字号容差无效");
  const ink = String(r.matchColor || "#000000").toLowerCase();
  if (r.matchInk && !/^#[\da-f]{6}$/.test(ink)) throw Error("文字颜色无效");
  const test = s => (!fonts.size || fonts.has(cleanFont(s.font))) &&
    (!size || (s.size && Math.abs(s.size - size) <= tolerance + 1e-4)) &&
    (!r.matchInk || s.color?.toLowerCase() === ink) &&
    (!specific(r.matchBold) || s.bold === (r.matchBold === "yes")) &&
    (!specific(r.matchItalic) || s.italic === (r.matchItalic === "yes"));
  return (line, match) => {
    const [a, b] = match.indices[0];
    const spans = (line.segments || []).filter(s => s.start < Math.max(a + 1, b) && s.end > a);
    if (!spans.length) return false;
    if (r.styleScope === "all") return spans.every(test);
    if (r.styleScope === "any") return spans.some(test);
    return test(spans[0]);
  };
}

function capture(line, match, index, joinHyphens) {
  if (!joinHyphens || !line.breaks?.length || !match.indices[index])
    return match[index] || "";
  const [start, end] = match.indices[index];
  let value = match[index];
  // Only remove a word break introduced by the cross-line join, never a
  // genuine hyphen or a spaced dash within the source line.
  for (let i = line.breaks.length - 1; i >= 0; i--) {
    const at = line.breaks[i] - start;
    if (at <= 0 || start + at >= end) continue;
    if (/\p{L}[-‐\u00ad]\s*$/u.test(value.slice(0, at)) && /^\s*\p{L}/u.test(value.slice(at))) {
      value = value.slice(0, at).replace(/[-‐\u00ad]\s*$/u, "") + value.slice(at).trimStart();
    }
  }
  return value;
}

export function prepareHeadingRule(r) {
  const re = new RegExp(r.pattern || "^.+$", r.ignoreCase ? "diu" : "du");
  const needed = [...(r.template || "$0").matchAll(/\$(\d+)/g)].map(x => +x[1]);
  const style = styleTest(r);
  const replace = r.titleFind ? new RegExp(r.titleRegex ? r.titleFind : escapePattern(r.titleFind),
    r.ignoreCase ? "giu" : "gu") : null;
  const changeCase = r.titleCase && r.titleCase !== "keep" ? caseFormatter(r.titleCase, r.caseExceptions) : null;
  const limit = Number(r.titleLimit || 0);
  if (!Number.isInteger(limit) || limit < 0 || limit > 32768) throw Error("标题字数上限无效");
  const segmenter = limit && new Intl.Segmenter(undefined, { granularity: "grapheme" });
  if (r.zoomMode === "fixed" && !(Number(r.zoomPercent) >= 8.33 && Number(r.zoomPercent) <= 6400))
    throw Error("缩放比例应为 8.33%–6400%");
  const format = (line, match, index) => {
    const subst = value => value.replace(/\{(page|label|n)\}/g, (_, key) =>
      String(key === "page" ? line.page : key === "label" ? line.label || line.page : index));
    let title;
    if (r.titleMode === "line") {
      title = capture(line, { 0: line.text, indices: [[0, line.text.length]] }, 0, r.joinHyphens);
    } else if (r.titleMode === "match") {
      title = capture(line, match, 0, r.joinHyphens);
    } else {
      title = (r.template || "$0").replace(/\$(\d+)|\{(?:page|label|n)\}/g, (token, group) =>
        group == null ? subst(token) : capture(line, match, +group, r.joinHyphens));
    }
    title = title.trim();
    if (r.stripNumber) title = title.replace(numbered, "");
    if (replace) title = title.replace(replace, r.titleRegex ? r.titleReplace || "" : () => r.titleReplace || "");
    if (!title.trim()) return "";
    if (changeCase) title = changeCase(title);
    title = (subst(r.prefix || "") + title + subst(r.suffix || "")).trim();
    if (!r.keepSpaces) title = title.replace(/\s+/gu, " ");
    if (limit && title.length > limit) {
      let count = 0;
      for (const part of segmenter.segment(title)) {
        if (count++ === limit) return title.slice(0, part.index).trimEnd();
      }
    }
    return title;
  };
  return { ...r, re, style, needed, format, position: insetFilter(r) };
}

export function headingTarget(rule, line, point) {
  if (rule.zoomMode === "Fit") return { mode: "Fit", args: [] };
  if (rule.zoomMode === "FitH") {
    return Math.abs(line.upX || 0) > Math.abs(line.upY ?? 1)
      ? { mode: "FitV", args: [point[0]] }
      : { mode: "FitH", args: [point[1]] };
  }
  return { mode: "XYZ", args: [...point, rule.zoomMode === "fixed" ? Number(rule.zoomPercent) / 100 : null] };
}
