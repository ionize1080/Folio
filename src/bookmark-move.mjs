import { descendants, depths, localTarget } from "./model.mjs";
import { sectionEnds } from "./bookmark-navigation.mjs";

// Only the selected siblings move. Re-sorting the whole outline would also
// change independent chapters whose page targets were already out of order.
export function draggedSections(nodes,ids,targetId,where,count) {
  if(!["before","after"].includes(where)||!targetId||!ids.size)return null;
  const branch=descendants(nodes,ids);
  const moving=nodes.filter(n=>ids.has(n.id)&&!branch.has(n.parent));
  const target=nodes.find(n=>n.id===targetId);
  if(!moving.length||!target||branch.has(targetId)||
      moving.some(n=>n.parent!==target.parent))return null;
  const positions=depths(nodes),level=positions.get(targetId);
  const unique=new Map(),end=sectionEnds(nodes,count);
  for(const n of nodes)if(positions.get(n.id)<=level&&localTarget(n.target,count))
    unique.set(n.target.page,(unique.get(n.target.page)||0)+1);
  for(const n of [...moving,target])if(!localTarget(n.target,count)||n.target.hasNext||
      unique.get(n.target.page)!==1)return null;
  const parent=nodes.find(n=>n.id===target.parent);
  if(parent&&localTarget(parent.target,count)&&[...moving,target].some(n=>
    n.target.page<parent.target.page||n.target.page>end.get(parent.id)))return null;
  const at=where==="before"?target.target.page:end.get(targetId)+1;
  const picked=new Uint8Array(count+1),chunk=[];
  for(const n of moving) {
    for(let i=n.target.page;i<=end.get(n.id);i++){
      if(picked[i])return null;
      picked[i]=1;
      chunk.push(i);
    }
  }
  // A child pointing to a page in another chapter should not silently be
  // separated from its parent by the drag.
  for(const n of nodes)if(localTarget(n.target,count)&&branch.has(n.id)!==!!picked[n.target.page])return null;
  const pages=[];
  for(let i=1;i<=count+1;i++){
    if(i===at)for(const p of chunk)pages.push(p);
    if(i<=count&&!picked[i])pages.push(i);
  }
  if(pages.length!==count)return null;
  return {pages,moved:pages.filter((n,i)=>n!==i+1).length,sections:moving.length};
}

export function pagePositions(pages,total=pages.length) {
  const map=new Uint32Array(total+1);
  for(let i=0;i<pages.length;i++){
    const page=pages[i];
    if(!Number.isInteger(page)||page<1||page>total||map[page])throw Error("排序必须包含全部页面且不能重复");
    map[page]=i+1;
  }
  return map;
}

export function capturePageView(S,surface,nodes=S.nodes,pages=null) {
  const map=pages?pagePositions(pages,S.info.pageCount):null;
  const remap=n=>map?map[n]:n;
  const anchor=surface.capture()||{page:S.page,zoom:S.zoom,layout:surface.layout,viewRotation:surface.viewRotation,rx:0,ry:0,sx:0,sy:0};
  const selected=[],collapsed=[];
  for(const [i,n]of nodes.entries()){
    if(S.selected.has(n.id))selected.push(i);
    if(S.collapsed.has(n.id))collapsed.push(i);
  }
  const page=remap(anchor.page);
  const next=page?{...anchor,page}:{...anchor,page:(pages.findIndex(n=>n>anchor.page)+1)||pages.length,
    ry:0,sy:0,point:undefined};
  return {anchor:next,selected,collapsed,
    active:nodes.findIndex(n=>n.id===S.activeId),start:nodes.findIndex(n=>n.id===S.anchor),
    cover:surface.cover,gaps:surface.gaps,selectedPages:[...S.selectedPages].map(remap).filter(Boolean)};
}

export function restorePageSelection(S,surface,view){
  const ids=list=>new Set(list.map(i=>S.nodes[i]?.id).filter(Boolean));
  S.selected=ids(view.selected);
  S.collapsed=ids(view.collapsed);
  S.activeId=S.nodes[view.active]?.id||null;
  S.anchor=S.nodes[view.start]?.id||null;
  S.selectedPages=new Set(view.selectedPages);
  surface.cover=view.cover;
  surface.gaps=view.gaps;
}

export function verifyMovedOutline(nodes,info,positions){
  if(nodes.length!==info.nodes.length||info.pageCount!==positions.reduce((n,v)=>n+Number(v>0),0))
    throw Error("排页后的页数或书签数不符");
  const byId=new Map();
  for(let i=0;i<nodes.length;i++){
    const source=nodes[i],saved=info.nodes[i];
    if(source.title!==saved.title||saved.parent!==(byId.get(source.parent)??null)||
       localTarget(source.target)&&positions[source.target.page]!==saved.target.page)
      throw Error("排页后书签目标校验失败");
    byId.set(source.id,saved.id);
  }
}
