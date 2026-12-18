import { depths, validate } from "./model.mjs";

// Only explicit local views can be replayed in another document. A portable
// heading has no action. Retain the distinction between null and zero in XYZ.
export function pairData({nodes,skipped=0,bad=0}) {
  validate(nodes);
  const levels=depths(nodes);
  let named=0,characters=0;
  const items=nodes.map(n=>{
    const t=n.target;
    if (t.named) named++;
    characters+=n.title.length;
    const flags=(n.open===false?0:4)|(n.bold?2:0)|(n.italic?1:0);
    const view=t.kind==="dest"&&!t.hasNext&&!t.external ? [t.page,t.mode,t.args] : [null,null,[]];
    return [levels.get(n.id),n.title,...view,flags,n.color];
  });
  return {items,named,skipped,bad,characters};
}

export function pairPreview(data,pages,offset,existing,position) {
  if (!Number.isSafeInteger(offset)) throw Error("页码偏移必须为整数");
  let outside=0;
  const items=data.items.map(item=>{
    const source=item[2];
    if (source===null) return item;
    const page=source+offset;
    if (page<1 || page>pages || !Number.isSafeInteger(page)) {
      outside++;
      return [item[0],item[1],null,null,[],item[5],item[6]];
    }
    return offset ? [item[0],item[1],page,...item.slice(3)] : item;
  });
  const tooMany=items.length+(position==="replace"?0:existing)>200000;
  return {items,tooMany,outside,warning:!!(outside||data.bad||data.skipped)};
}
