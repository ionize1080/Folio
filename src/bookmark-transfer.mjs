import { localTarget, validate } from "./model.mjs";

export const exchangeBudget = 64 * 1024 * 1024;

function uniqueLabels(labels, count) {
  const index=new Map();
  for (let i=0;i<count;i++) {
    const value=labels ? labels[i] : String(i+1);
    if (typeof value!=="string" || !value.trim()) continue;
    const name=value.normalize("NFC");
    index.set(name,index.has(name) ? -1 : i+1);
  }
  return index;
}

// Exact, case-sensitive matching. Front matter numbered "i" and a later
// section numbered "I" are not interchangeable. A repeat at either end
// cannot safely identify a unique page in a different edition.
export function bookmarkPageMap(source,count,dest,total) {
  if (!(Number.isSafeInteger(count) && Number.isSafeInteger(total)) ||
      Math.min(count,total)<1 || Math.max(count,total)>500000 ||
      (source!==null && (!Array.isArray(source) || source.length!==count)) ||
      (dest!=null && (!Array.isArray(dest) || dest.length!==total))) return null;
  const from=uniqueLabels(source,count), to=uniqueLabels(dest,total);
  const mapping=new Int32Array(count);
  for (let i=0;i<count;i++) {
    const label=source ? source[i] : String(i+1);
    if (typeof label!=="string" || !label.trim()) continue;
    const key=label.normalize("NFC");
    mapping[i]=from.get(key)===-1 ? -1 : (to.get(key) ?? 0);
  }
  return mapping;
}

// Each subtree is contiguous in preorder. The prefix counts also work
// when a branch crosses a preview page or only warnings are displayed.
export function importSelection(nodes) {
  const n=nodes.length, enabled=new Uint8Array(n).fill(1);
  const ends=new Uint32Array(n), counts=new Uint32Array(n+1), parents=new Map();
  for (let i=0;i<n;i++) parents.set(nodes[i].id,i);
  for (let i=n-1;i>=0;i--) {
    ends[i]=Math.max(ends[i],i+1);
    const parent=parents.get(nodes[i].parent);
    if (parent!==undefined) ends[parent]=Math.max(ends[parent],ends[i]);
  }
  const refresh=()=>{ for(let i=0;i<n;i++) counts[i+1]=counts[i]+enabled[i]; };
  refresh();
  return {
    enabled,
    get count(){return counts[n];},
    branch(i){return ends[i]-i;},
    state(i){
      const selected=counts[ends[i]]-counts[i];
      return !selected ? "none" : selected===ends[i]-i ? "all" : "some";
    },
    setAll(on){enabled.fill(+!!on);refresh();},
    setRows(indices,on){for (const i of indices) enabled[i]=+!!on;refresh();},
    set(i,on){enabled.fill(+!!on,i,ends[i]);refresh();},
  };
}

export function selectedBranches(nodes,enabled) {
  if (!enabled) return nodes;
  const parents=new Map(),keep=[];
  for(let i=0;i<nodes.length;i++){
    const node=nodes[i], parent=parents.get(node.parent) ?? null;
    parents.set(node.id,enabled[i] ? node.id : parent);
    if(enabled[i])keep.push(parent===node.parent ? node : {...node,parent});
  }
  return keep;
}

export function transferPlan(nodes, pageCount, offset = 0, reserved = [], {mapping,enabled,overrides} = {}) {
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
  const result = nodes.map((n,i) => {
    const include = !enabled || enabled[i];
    const t = n.target;
    const manual=overrides?.has(i);
    if (t.kind === "none" && !manual) return n;
    const page = manual ? overrides.get(i) : mapping ? mapping[t.page-1] : t.page + offset;
    if (manual && (!Number.isSafeInteger(page) || page<1 || page>pageCount))
      throw Error("目标页码无效");
    if (!Number.isSafeInteger(page) || page < 1 || page > pageCount) {
      if (include) outside++;
      return {...n, target:{kind:"none"}};
    }
    // Assigning a page to a heading or an unsupported action creates a
    // new local destination. Never copy an external action into the file.
    const target = t.kind==="none" ?
      {kind:"dest",page,mode:"XYZ",args:[null,null,null]} : {...t, page};
    if (target.named) {
      // Never overwrite an existing destination. Duplicates in this import
      // may share a name only when all view parameters match.
      const key = viewKey(target);
      if (used.has(target.named) && used.get(target.named) !== key) {
        if (include) direct++;
        delete target.named;
      } else if (include) used.set(target.named, key);
    }
    return {...n, target};
  });
  return {nodes:validate(result, pageCount), outside, direct};
}
