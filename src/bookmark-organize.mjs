import { childrenMap, depths, flattenChildren, localTarget, makeNode, validate } from "./model.mjs";
import { normalizeTitle } from "./bookmark-tools.mjs";

const byTitle = (ignoreCase, locale) => {
  const collator = new Intl.Collator(locale, {
    numeric: true, sensitivity: ignoreCase ? "accent" : "variant",
  });
  return (a, b) => collator.compare(a.title, b.title);
};
const simple = n => n.target.kind !== "none" && !n.target.hasNext && localTarget(n.target);
const idsOf = chosen => new Set(chosen.map(n => n.id));

function copyHeading(source, parent) {
  const n = makeNode(source.title, 1, parent);
  n.target = {kind: "none"};
  n.bold = !!source.bold;
  n.italic = !!source.italic;
  n.color = source.color;
  return n;
}

// Chapter / Topic → Topic / Chapter. Each final entry lands on its original
// topic, even when two occurrences have exactly the same display text. Never
// reuse a sourceRef: the original outline and any private actions stay intact.
export function topicIndex(nodes, chosen, {
  title = "", level = 0, combine = true, loose = false, alphabetical = true,
  locale, parentOnly = false,
} = {}) {
  const ids = idsOf(chosen), paths = [], groups = new Map(), children = new Map();
  const index = title.trim() ? makeNode(title.trim()) : null;
  if (index) index.target = {kind: "none"};
  let count = 0, links = 0, skipped = 0;
  function add(node) {
    if (nodes.length + ++count > 200000) throw Error("书签数量无效（最多 200,000 条）");
    if (!children.has(node.parent)) children.set(node.parent, []);
    children.get(node.parent).push(node);
    return node;
  }
  if (index) add(index);
  const root = index?.id ?? null;
  for (const [pos, n] of nodes.entries()) {
    while (paths.length && paths.at(-1).id !== n.parent) paths.pop();
    paths.push(n);
    const use = level ? paths.length === level : nodes[pos + 1]?.parent !== n.id;
    if (!use || !ids.has(n.id)) continue;
    const last = parentOnly ? paths.length - 2 : 0;
    if (paths.length < 2 || !simple(n) || !n.title.trim()) { skipped++; continue; }
    // Check the path before creating headings, so a nameless ancestor
    // never leaves an empty group or a link with no visible name.
    let valid = true;
    for (let i = paths.length - 2; i >= last; --i) {
      if (!paths[i].title.trim()) { valid = false; break; }
    }
    if (!valid) { skipped++; continue; }
    const key = combine ? normalizeTitle(n.title, loose) : n.id;
    if (!groups.has(key)) groups.set(key, add(copyHeading(n, root)));
    let parent = groups.get(key);
    for (let i = paths.length - 2; i >= last; --i)
      parent = add(copyHeading(paths[i], parent.id));
    const t = n.target;
    parent.target = {kind:"dest", page:t.page, mode:t.mode, args:[...t.args]};
    if (t.named && t.named.length <= 1024 && t.named.trim() && !/[\0-\x1f]/.test(t.named))
      parent.target.named = t.named;
    links++;
  }
  if (alphabetical && links) children.get(root).sort(byTitle(false, locale));
  const added = links ? flattenChildren(children) : [];
  return {added, links, groups:groups.size, skipped,
    apply: () => validate([...nodes, ...added])};
}

function eligible(nodes, chosen, level, deeper) {
  const ids = idsOf(chosen);
  if (!level) return n => ids.has(n.id);
  const d = depths(nodes);
  return n => ids.has(n.id) && (deeper ? d.get(n.id) + 1 >= level : d.get(n.id) + 1 === level);
}

// Only permute selected sibling slots. Group headings without a local
// destination stay anchored when sorting by page. Subtrees move together.
export function sortOutline(nodes, chosen, {
  level = 0, deeper = false, by = "title", descending = false, ignoreCase = false, locale,
} = {}) {
  const include = eligible(nodes, chosen, level, deeper);
  const compare = by === "page" ? (a, b) => a.target.page - b.target.page : byTitle(ignoreCase, locale);
  const tree = childrenMap(nodes), rows = [];
  let skipped = 0;
  for (const siblings of tree.values()) {
    const slots = [];
    for (const [i, node] of siblings.entries()) {
      if (!include(node)) continue;
      if (by === "page" && !localTarget(node.target)) { skipped++; continue; }
      slots.push({i, node});
    }
    if (slots.length < 2) continue;
    const sorted = slots.slice().sort((a,b) => descending ? compare(b.node,a.node) : compare(a.node,b.node));
    for (const [k, {node, i}] of sorted.entries()) {
      const at = slots[k].i;
      if (i === at) continue;
      siblings[at] = node;
      rows.push({node, from:i + 1, to:at + 1});
    }
  }
  return {rows, skipped, apply: () => validate(flattenChildren(tree))};
}

function destinationKey(node) {
  const t = node.target;
  if (t.kind === "none") return "";
  if (!simple(node)) return null;
  return JSON.stringify([t.page, t.mode, t.args, t.named ?? null]);
}

// Look only at the preceding sibling under the retained parent. This also
// joins adjacent children exposed by a parent merge, without flattening a
// branch. Unselected siblings are barriers, including in a filtered scope.
export function joinAdjacent(nodes, chosen, {
  level = 0, deeper = false, loose = false, keepFirst = false,
} = {}) {
  const include = eligible(nodes, chosen, level, deeper);
  const previous = new Map(), retained = new Map(), result = [], rows = [];
  let skipped = 0, conflicts = 0;
  for (const source of nodes) {
    const parent = retained.get(source.parent) ?? source.parent;
    const node = parent === source.parent ? source : {...source, parent};
    const last = previous.get(parent);
    if (last && include(node) && include(last) && node.title.trim() &&
        normalizeTitle(node.title, loose) === normalizeTitle(last.title, loose)) {
      const a = destinationKey(last), b = destinationKey(node);
      if (a !== null && b !== null && (a === b || keepFirst)) {
        if (a !== b) conflicts++;
        retained.set(node.id, last.id);
        rows.push({node, kept:last, changedTarget:a !== b});
        continue;
      }
      skipped++;
    }
    previous.set(parent, node);
    result.push(node);
  }
  return {rows, conflicts, skipped, apply: () => validate(result)};
}
