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

// Limit each selected branch relative to its own root. Ancestors outside
// those branches stay where they were. The original preorder is unchanged.
export function flattenOutline(nodes, {roots=null, levels=1}={}){
  if(!Number.isInteger(levels)||levels<1)throw Error("书签层级无效");
  const path=[],rows=[],result=[];
  let start=-1;
  for(const node of nodes){
    while(path.length&&path.at(-1).id!==node.parent)path.pop();
    if(path.length<=start)start=-1;
    if(start<0&&(!roots||roots.has(node.id)))start=path.length;
    if(start>=0&&path.length>=start+levels){
      const depth=start+levels;
      const parent=path[depth-1].parent;
      result.push({...node,parent});
      rows.push({node,from:path.length+1,to:depth});
    }else result.push(node);
    path.push(node);
  }
  return {rows,apply:()=>validate(result)};
}

// In branch mode each title contributes to just one ancestor. Direct mode
// uses the original child titles even if those children are also edited.
// Retain branches that would otherwise orphan a protected action.
export function appendChildTitles(nodes,chosen,{
  level=0,deeper=false,separator=" ",branch=false,remove=false,
}={}){
  if(typeof separator!=="string"||separator.length>256||/[\0\r\n]/.test(separator))
    throw Error("分隔符无效");
  const include=eligible(nodes,chosen,level,deeper);
  const owner=new Map(),groups=new Map(),rows=[],titles=new Map(),removed=new Map();
  let skipped=0,protectedCount=0,links=0;
  for(const node of nodes){
    const group=owner.get(node.parent);
    if(group&&node.title.trim())group.children.push(node);
    if(branch&&group)owner.set(node.id,group);
    else if(include(node)){
      const next={node,children:[]};
      groups.set(node.id,next);owner.set(node.id,next);
    }
  }
  for(const {node,children} of groups.values()){
    if(!children.length)continue;
    let length=node.title.length;
    for(const child of children)length+=child.title.length+(length?separator.length:0);
    if(length>32768){skipped++;continue;}
    const after=[node,...children].map(n=>n.title).filter(Boolean).join(separator);
    rows.push({node,after,count:children.length});
    titles.set(node.id,after);
    if(remove)for(const child of children)removed.set(child.id,node.id);
  }
  if(remove){
    // Keep complex actions, their ancestor chains and any descendant we
    // did not include. A parent modified in direct mode remains visible.
    const retained=new Set();
    for(let i=nodes.length-1;i>=0;i--){
      const n=nodes[i];
      if(removed.has(n.id)){
        if(destinationKey(n)!==null&&!retained.has(n.id)&&!titles.has(n.id)){
          if(n.target.kind!=="none")links++;
          continue;
        }
        removed.delete(n.id);protectedCount++;
      }
      retained.add(n.parent);
    }
  }
  return {rows,skipped,removed,links,protectedCount,apply:()=>{
    const result=[];
    for(const n of nodes)if(!removed.has(n.id)){
      result.push(titles.has(n.id)?{...n,title:titles.get(n.id)}:n);
    }
    return validate(result);
  }};
}
