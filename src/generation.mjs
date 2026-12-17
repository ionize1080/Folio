import { normalizeTitle, duplicatePlan } from "./bookmark-tools.mjs";
import { makeNode, validate, clone } from "./model.mjs";
import { prepareHeadingRule, headingTarget } from "./heading-rules.mjs";
export function pageRange(text, count, parity = "all") {
  const pages = new Set();
  for (const part of text.split(/[,，]/)) {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) throw Error("页码格式：1-5,8,12-20");
    const a = +m[1],
      b = +(m[2] || m[1]);
    if (a < 1 || b > count || a > b) throw Error("页码超出范围");
    for (let p = a; p <= b; p++)
      if (parity === "all" || p % 2 === (parity === "odd" ? 1 : 0))
        pages.add(p);
  }
  return [...pages].sort((a, b) => a - b);
}
export const defaultRules = [
  {
    name: "第 1 层",
    level: 1,
    pattern: "^第[一二三四五六七八九十百零〇0-9]+[章节篇部].*",
    template: "$0",
    bold: true,
    italic: false,
    color: "#263449",
    offset: 16,
    enabled: true,
  },
];
export const industryRules = [
  {
    name: "门类",
    level: 1,
    pattern: "^([A-Z])\\s+(.+?)(?= {2,}|$)",
    template: "$1 $2",
    bold: true,
  },
  {
    name: "大类",
    level: 2,
    pattern: "^(\\d{2})\\s+(.+?)(?= {2,}|$)",
    template: "$1 $2",
    bold: true,
  },
  {
    name: "中类",
    level: 3,
    pattern: "^(\\d{3})\\s+(.+?)(?= {2,}|$)",
    template: "$1 $2",
  },
  {
    name: "小类",
    level: 4,
    pattern: "^(\\d{4})\\s+(.+?)(?= {2,}|$)",
    template: "$1 $2",
  },
].map((r) => ({
  enabled: true,
  italic: false,
  color: "#263449",
  offset: 16,
  ...r,
}));
export function generateRules({
  lines,
  rules,
  pageCount,
  header = 0,
  footer = 0,
  unit = "pt",
  dedupe = true,
  skipConsecutive = false,
  ignoreTitles = "",
  conflict = "first",
  orphan = "skip",
}) {
  if (!Array.isArray(rules) || !rules.length || rules.length > 10000)
    throw Error("请至少添加一个层级（资源上限 10,000 条规则）");
  const active = rules
    .filter((r) => r.enabled)
    .map((r) => {
      if (!Number.isInteger(+r.level) || r.level < 1 || r.level > 10000)
        throw Error("层级必须为正整数（上限 10,000）");
      if (!Number.isFinite(+r.offset) || Math.abs(+r.offset) > 1000)
        throw Error("留白超出范围");
      return prepareHeadingRule(r);
    });
  const nodes = [],
    parents = [],
    diagnostics = [],
    seen = new Map(),
    siblings = new Map(),
    omitted = new Set(String(ignoreTitles).split(/\r?\n/).map(s => normalizeTitle(s).toLowerCase()).filter(Boolean));
  let ignored = 0,
    conflicts = 0,
    orphans = 0;
  for (const l of lines) {
    if (l.top < header || l.bottom > l.height - footer) {
      ignored++;
      if (diagnostics.length < 1000)
        diagnostics.push({
          page: l.page,
          text: l.text,
          reason: "页眉 / 页脚排除",
        });
      continue;
    }
    let wrongStyle = false, wrongPosition = false;
    const matches = [];
    for (const r of active) {
      const m = r.re.exec(l.text);
      if (!m) continue;
      if (r.style && !r.style(l, m)) {
        wrongStyle = true;
        continue;
      }
      if (r.position && !r.position(l)) {
        wrongPosition = true;
        continue;
      }
      matches.push({ r, m });
    }
    if (!matches.length) {
      ignored++;
      if (diagnostics.length < 1000)
        diagnostics.push({ page: l.page, text: l.text, reason: wrongPosition ? "标题位置超出范围" :
          wrongStyle ? "标题样式不匹配" : "未命中规则" });
      continue;
    }
    if (matches.length > 1) {
      conflicts++;
      if (diagnostics.length < 3000) diagnostics.push({
        page: l.page,
        text: l.text,
        reason: "多规则冲突：" + matches.map((x) => x.r.name).join(" / "),
      });
      if (conflict === "skip") continue;
    }
    const { r, m } = matches[0];
    const { needed } = r;
    let level = +r.level;
    if (level > 1 && !parents[level - 2]) {
      orphans++;
      if (diagnostics.length < 3000) diagnostics.push({
        page: l.page,
        text: l.text,
        reason: `缺少第 ${level - 1} 级父项（已跳过）`,
      });
      parents.length = Math.min(parents.length, level - 1);
      if (orphan === "skip") continue;
      level = Math.min(level, parents.length + 1);
    }
    const absent =
      r.titleMode !== "line" &&
      r.titleMode !== "match" &&
      r.requireGroups !== false &&
      needed.find((i) => i > 0 && !m[i]?.trim());
    if (absent) {
      ignored++;
      if (diagnostics.length < 3000)
        diagnostics.push({
          page: l.page,
          text: l.text,
          reason: `标题缺少第 ${absent} 组`,
          groups: m.slice(1),
        });
      continue;
    }
    const parent = level > 1 ? parents[level - 2] : null;
    const ordinal = (siblings.get(parent) || 0) + 1;
    const title = r.format(l, m, ordinal);
    const normalized = normalizeTitle(title);
    if (!title || omitted.has(normalized.toLowerCase())) {
      ignored++;
      if (diagnostics.length < 3000)
        diagnostics.push({ page: l.page, text: l.text, reason: title ? "已排除的标题" : "标题为空" });
      continue;
    }
    const targetIndex = m.indices?.[+r.targetGroup || 0]?.[0] ?? m.index ?? 0;
    const at = l.segments?.find((s) => s.end > targetIndex);
    const point = at?.point || [l.x, l.y];
    const n = makeNode(title, l.page, parent),
      offset = +r.offset * (unit === "mm" ? 72 / 25.4 : 1);
    // dx/dy is the native PDF vector pointing towards the top of the displayed page.
    const anchor = [
      point[0] + (l.upX || 0) * offset,
      point[1] + (l.upY ?? 1) * offset,
    ];
    Object.assign(n.target, headingTarget(r, l, anchor));
    Object.assign(n, {
      open: r.open !== false,
      bold: !!r.bold,
      italic: !!r.italic,
      color: r.color || "#263449",
    });
    n.origin = {
      anchor,
      page: l.page,
      text: l.text,
      source: l.source || "PDF",
      rule: r.name,
      ruleIndex: r.ruleIndex,
      groups: m.slice(1),
      segments: l.segments || [],
      titleSegments: (l.segments || []).filter((s) => {
        const ranges =
          r.titleMode === "line"
            ? [[0, l.text.length]]
            : r.titleMode === "match"
              ? [m.indices[0]]
              : (needed.length ? needed : [0])
                  .map((i) => m.indices[i])
                  .filter(Boolean);
        return ranges.some(([a, b]) => s.start < b && s.end > a);
      }),
    };
    const key = JSON.stringify([
      n.parent,
      normalized,
      n.target.page,
    ]);
    const last = nodes.at(-1);
    const same = skipConsecutive && last && last.parent === n.parent && normalizeTitle(last.title) === normalized;
    if (same || (dedupe && seen.has(key))) {
      ignored++;
      parents.length = level - 1;
      parents[level - 1] = same ? last.id : seen.get(key);
      if (diagnostics.length < 3000)
        diagnostics.push({ page: l.page, text: l.text, reason: same ? "连续重复标题" : "同页重复标题" });
      continue;
    }
    seen.set(key, n.id);
    siblings.set(parent, ordinal);
    parents.length = level - 1;
    parents[level - 1] = n.id;
    nodes.push(n);
    if (diagnostics.length < 3000)
      diagnostics.push({
        page: l.page,
        text: l.text,
        reason: r.name,
        groups: m.slice(1),
        title,
        level,
        x: anchor[0],
        y: anchor[1],
      });
  }
  return {
    nodes: validate(nodes, pageCount),
    diagnostics,
    ignored,
    conflicts,
    orphans,
  };
}
export function insertGenerated(existing, generated, where, selectedId) {
  if (where === "replace") return clone(generated);
  const nodes = clone(existing),
    chunk = clone(generated),
    ref = nodes.find((n) => n.id === selectedId);
  if (where === "prepend") return validate([...chunk, ...nodes]);
  if (!ref || where === "append") return validate([...nodes, ...chunk]);
  let at = nodes.indexOf(ref);
  if (where === "child") at++;
  else if (where === "after") {
    at++;
    const sub = new Set([ref.id]);
    while (at < nodes.length && sub.has(nodes[at].parent)) {
      sub.add(nodes[at].id);
      at++;
    }
  }
  for (const n of chunk)
    if (n.parent === null) n.parent = where === "child" ? ref.id : ref.parent;
  // A long outline can exceed the JavaScript argument limit for splice().
  return validate(nodes.slice(0, at).concat(chunk, nodes.slice(at)));
}
