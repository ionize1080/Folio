import { PDFArray, PDFName, PDFNumber, PDFNull } from "./vendor/pdf-lib.js";
import { childrenMap, localTarget, MODES } from "./model.mjs";

const N = name => PDFName.of(name);

// ISO 32000-2 §12.3.3. In an exchange file, the top-level items are an
// array of independent branches; children use the usual PDF linked list.
export function linkOutlines(nodes, dicts, refs, root, rootRef) {
  const children = childrenMap(nodes);
  // Count is the number of visible descendants if this node were open, not total descendants.
  const visible = new Map();
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i],
      kids = children.get(n.id) || [];
    const count = kids.reduce((v, c) => v + 1 + (c.open ? visible.get(c.id) || 0 : 0), 0);
    visible.set(n.id, count);
    if (count) dicts.get(n.id).set(N("Count"), PDFNumber.of(n.open ? count : -count));
  }
  for (const [parent, kids] of children) {
    if (parent === null && !root) continue;
    const pd = parent === null ? root : dicts.get(parent),
      pr = parent === null ? rootRef : refs.get(parent);
    pd.set(N("First"), refs.get(kids[0].id));
    pd.set(N("Last"), refs.get(kids.at(-1).id));
    kids.forEach((n, i) => {
      const d = dicts.get(n.id);
      d.set(N("Parent"), pr);
      if (i) d.set(N("Prev"), refs.get(kids[i - 1].id));
      if (i + 1 < kids.length) d.set(N("Next"), refs.get(kids[i + 1].id));
    });
  }
  if (!root) return (children.get(null) || []).map(n => refs.get(n.id));
  const rootCount = (children.get(null) || []).reduce(
    (v, n) => v + 1 + (n.open ? visible.get(n.id) : 0),
    0,
  );
  if (rootCount) root.set(N("Count"), PDFNumber.of(rootCount));
  else root.delete(N("Count"));
}

// Indexed page numbers are used only in exchange files and their
// corroborated /N fallbacks, never for ordinary local PDF destinations.
export function indexedView(a, read, pageCount = Infinity) {
  const number = v => v instanceof PDFNumber ? v.asNumber() : NaN;
  if (!(a instanceof PDFArray) || a.size() < 2) return;
  const page = number(read(a.get(0))) + 1, modeKey = read(a.get(1));
  if (!(modeKey instanceof PDFName)) return;
  const mode = modeKey.decodeText();
  if (!Object.hasOwn(MODES, mode) || a.size() > 2 + MODES[mode]) return;
  const args = Array.from({length:MODES[mode]}, (_,i) => {
    const v = i + 2 < a.size() ? read(a.get(i + 2)) : PDFNull;
    return v === PDFNull ? null : number(v);
  });
  const target = {page, mode, args};
  if (localTarget(target, pageCount)) return target;
}
