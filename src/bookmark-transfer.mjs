import { localTarget, validate } from "./model.mjs";

export const exchangeBudget = 64 * 1024 * 1024;

export function transferPlan(nodes, pageCount, offset = 0, reserved = []) {
  if (!Number.isSafeInteger(offset)) throw Error("页码偏移必须为整数");
  const used = new Map();
  const viewKey = t => JSON.stringify([t.page,t.mode,...t.args]);
  for (const d of reserved) {
    const name = d.name ?? d.named;
    if (!name) continue;
    const key = localTarget(d,pageCount) ? viewKey(d) : null;
    used.set(name,used.has(name) && used.get(name)!==key ? null : key);
  }
  let outside = 0, direct = 0;
  const result = nodes.map(n => {
    const t = n.target;
    if (t.kind === "none") return n;
    const page = t.page + offset;
    if (!Number.isSafeInteger(page) || page < 1 || page > pageCount) {
      outside++;
      return {...n, target:{kind:"none"}};
    }
    const target = {...t, page};
    if (target.named) {
      // Never overwrite an existing destination. Duplicates in this import
      // may share a name only when all view parameters match.
      const key = viewKey(target);
      if (used.has(target.named) && used.get(target.named) !== key) {
        direct++;
        delete target.named;
      } else used.set(target.named, key);
    }
    return {...n, target};
  });
  return {nodes:validate(result, pageCount), outside, direct};
}
