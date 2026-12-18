import { clone, depths, descendants, makeNode, localTarget } from "./model.mjs";
import { readingContent } from "./reading-content.mjs";

export { localTarget };

export function scopedBookmarks(nodes,scope,selected,level=0) {
  const chosen = scope==="branch" ? descendants(nodes,selected) : scope==="selected" ? selected : null;
  const d = level ? depths(nodes) : null;
  return nodes.filter(n=>(!chosen || chosen.has(n.id)) && (!d || d.get(n.id)+1===level));
}

// An outline section extends to the next heading of the same or a higher
// level. In an out-of-order tree, find the physical boundary in page order.
export function sectionEnds(nodes,count) {
  const d=depths(nodes), ends=new Map(), stack=[];
  const local=nodes.filter(n=>localTarget(n.target,count))
    .sort((a,b)=>a.target.page-b.target.page || d.get(a.id)-d.get(b.id));
  for(let i=0;i<local.length;) {
    const depth=d.get(local[i].id), page=local[i].target.page;
    while(stack.length && stack.at(-1).depth>=depth) {
      const prev=stack.pop();
      ends.set(prev.id,page-1);
    }
    // Several headings can share a page. Only a later page can bound them.
    while(i<local.length && local[i].target.page===page) {
      const n=local[i++];
      stack.push({id:n.id,depth:d.get(n.id)});
    }
  }
  for(const {id} of stack) ends.set(id,count);
  return ends;
}

export function sectionRanges(nodes,ids,count,whole=true) {
  const ends=whole?sectionEnds(nodes,count):null;
  const spans=nodes.filter(n=>ids.has(n.id)&&localTarget(n.target,count))
    .map(n=>[n.target.page,ends?.get(n.id) || n.target.page]).sort((a,b)=>a[0]-b[0]);
  const ranges=[];
  for(const [start,end] of spans) {
    const prev=ranges.at(-1);
    if (prev && start<=prev[1]+1) prev[1]=Math.max(prev[1],end);
    else ranges.push([start,end]);
  }
  return ranges.map(([p,q])=>p===q?String(p):p+"-"+q).join(",");
}

// Move whole sections, never duplicate or discard a page. Higher-level
// headings bound each group so sorting level 2 cannot move an entire chapter.
export function bookmarkPageOrder(nodes,count,level=1) {
  const d=depths(nodes),groups=new Map(), anchors=new Set([1,count+1]);
  let duplicates=0;
  for(const n of nodes) {
    if (!localTarget(n.target,count)) continue;
    const depth=d.get(n.id)+1;
    if (depth>level) continue;
    anchors.add(n.target.page);
    if (depth!==level) continue;
    if (!groups.has(n.parent)) groups.set(n.parent,[]);
    groups.get(n.parent).push(n);
  }
  const ordered=[...anchors].sort((a,b)=>a-b);
  const stop=new Map(ordered.slice(0,-1).map((start,i)=>[start,ordered[i+1]-1]));
  const taken=new Set(), replacement=new Map();
  for(const group of groups.values()) {
    const parts=[];
    for(const n of group) {
      const start=n.target.page;
      if (taken.has(start)) { duplicates++; continue; }
      taken.add(start);
      parts.push({node:n,start,end:stop.get(start)});
    }
    const slots=parts.map(r=>r.start).sort((a,b)=>a-b);
    for(let i=0; i<slots.length; ++i) replacement.set(slots[i],parts[i]);
  }
  const pages=[],sections=[];
  for(let i=0; i+1<ordered.length; ++i) {
    const s=ordered[i],part=replacement.get(s);
    if(part)sections.push({id:part.node.id,title:part.node.title,start:part.start,end:part.end,at:pages.length+1});
    for(let p=part?.start??s; p<=(part?.end??stop.get(s)); ++p)pages.push(p);
  }
  return {pages,sections,duplicates,moved:pages.filter((p,i)=>p!==i+1).length};
}

function allocate(value,used,next) {
  const base=value.replace(/[\u0000-\u001f]+/g," ").replace(/\s+/g," ").trim().normalize("NFC").slice(0,220)
    .replace(/[\ud800-\udbff]$/,"") || "Destination";
  let name=base,i=next.get(base)||2;
  while (used.has(name)) name=base+" ("+(i++)+")";
  used.add(name);
  next.set(base,i);
  return name;
}
export function targetPlan(nodes,chosen,operation,inventory=[],prefix="") {
  const used=new Set(inventory.map(item=>item.name.normalize("NFC"))),next=new Map();
  for(const n of nodes) if(n.target?.named)used.add(n.target.named.normalize("NFC"));
  const changes=new Map(), rows=[];
  let skipped=0;
  for (const n of chosen) {
    const t=n.target;
    let target;
    if(operation==="clear") {
      // An unresolved /Dest or /A still exists in the source dictionary.
      // Explicitly clearing it is useful even when there is no page to show.
      if(t.kind==="none") { skipped++; continue; }
      target={kind:"none"};
    } else {
      if (!localTarget(t) || t.hasNext || (operation==="name" && t.named)
          || (operation==="direct" && !t.named && t.kind==="dest")) { skipped++; continue; }
      if(!["name","direct"].includes(operation))throw Error("未知目标转换");
      target={kind:"dest",page:t.page,mode:t.mode,args:[...t.args]};
      if(operation==="name") target.named=allocate(prefix+n.title,used,next);
    }
    changes.set(n.id,target);
    rows.push({id:n.id,title:n.title,page:t.page,before:t.named||t.actionType||t.mode||t.label||"—",after:target.named||target.mode||"—"});
  }
  return {rows,skipped,apply:()=>nodes.map(n=>changes.has(n.id)?{...n,target:changes.get(n.id)}:n)};
}

export function fromDestinations(inventory,count) {
  const collator=new Intl.Collator(undefined,{numeric:true});
  return inventory.filter(t=>localTarget(t,count) && t.name?.trim())
    .sort((a,b)=>a.page-b.page || collator.compare(a.name,b.name))
    .map(t=>({...makeNode(t.name,t.page), target:{kind:"dest",page:t.page,mode:t.mode,args:[...t.args]}}));
}

const leading=/^\s*(?:(?:第[零〇一二三四五六七八九十百千万两\d]+[编卷篇章节部回])|(?:[（(][一二三四五六七八九十百千\d]+[)）])|(?:[一二三四五六七八九十百千]+[、．.])|(?:\d{1,5}(?:[.．]\d{1,5}){0,11}(?![\d.．]\d)(?:[.)、．）]|(?=\s))))\s*/u;
export function headingPlan(nodes,chosen,op,separator=" ",strip=true) {
  const targetIds=new Set(chosen.map(n=>n.id)), counters=new Map(), paths=new Map();
  const changes=new Map(),rows=[];
  for (const n of nodes) {
    const num=(counters.get(n.parent)||0)+1;
    counters.set(n.parent,num);
    const parent=paths.get(n.parent);
    const path=parent?parent+"."+num:String(num);
    if(path.length>1024)throw Error("书签层级过深，无法生成编号");
    paths.set(n.id,path);
    if(!targetIds.has(n.id))continue;
    const body=strip || op==="strip"?n.title.replace(leading,""):n.title;
    const title=op==="strip"?body:path+separator+body;
    if (title.trim() && n.title!==title) {
      changes.set(n.id,title);
      rows.push({id:n.id,title:n.title,after:title,page:n.target.page});
    }
  }
  return {rows,skipped:chosen.length-changes.size,
    apply:()=>nodes.map(n=>changes.has(n.id)?{...n,title:changes.get(n.id)}:n)};
}

// Explicit page targets. A group is useful even with no extra child content,
// so it jumps to the first referenced item, retaining its exact coordinates.
export function groupedEntries(entries,groupBy="none") {
  const rows=[],groups=new Map();
  for(const entry of entries) {
    const key=groupBy==="none"?"":String(entry[groupBy]??"").trim();
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(entry);
  }
  for(const [key,items] of groups) {
    let parent=null;
    if(key) {
      const source=groupBy==="pageLabel"&&items[0].subtype==="Link"&&Number.isInteger(items[0].page);
      const root=makeNode(key,source?items[0].page:items[0].target.page);
      if(!source)root.target=clone(items[0].target);
      root.bold=true;
      parent=root.id;rows.push(root);
    }
    for(const e of items) {
      const node=makeNode(e.title,e.target.page,parent);
      node.target=clone(e.target);
      if(/^#[a-f0-9]{6}$/i.test(e.color))node.color=e.color;
      rows.push(node);
    }
  }
  return rows;
}


export async function structureHeadings(pdf,pages,isCurrent=()=>true,progress=()=>{}) {
  const bookmarks=[],byLevel=[];
  for(let i=0;i<pages.length;i++) {
    if(!isCurrent())return [];
    const number=pages[i],page=await pdf.getPage(number);
    progress(i+1,pages.length);
    const structure=await page.getStructTree();
    if(!structure)continue;
    const headings=[],stack=[structure];
    while(stack.length) {
      const current=stack.pop();
      if(!current)continue;
      if (/^H(?:[1-9]\d?)?$/.test(current.role||"")) {
        headings.push(current);
      } else {
        const kids=current.children||[];
        for(let j=kids.length-1;j>=0;--j)stack.push(kids[j]);
      }
    }
    if(!headings.length)continue;
    const content=await readingContent(page,true);
    const spans=new Map(), active=[];
    for(const item of content.items) {
      if(item.type==="beginMarkedContentProps" || item.type==="beginMarkedContent") {
        active.push(item.id);
      } else if(item.type==="endMarkedContent") {
        active.pop();
      } else if(item.str) {
        for(const id of active)if(id) {
          if(!spans.has(id))spans.set(id,[]);
          spans.get(id).push(item);
        }
      }
    }
    for(const h of headings) {
      const found=new Set(),pending=[h];
      while(pending.length) {
        const v=pending.pop();
        if(v?.id && spans.has(v.id))for(const run of spans.get(v.id))found.add(run);
        const kids=v?.children||[];
        for(let j=kids.length-1;j>=0;--j)pending.push(kids[j]);
      }
      const runs=Array.from(found);
      const title=(runs.map(s=>s.str+(s.hasEOL?" ":"")).join("").trim() || h.alt || h.title || "").replace(/\s+/gu," ").trim();
      if(!title)continue;
      const level=Number(h.role.slice(1))||1;
      while(byLevel.length && byLevel.at(-1).level>=level)byLevel.pop();
      const n=makeNode(title,number,byLevel.at(-1)?.id??null);
      const run=runs.find(s=>s.str.trim() && s.transform);
      if(run)n.target.args=[run.transform[4],run.transform[5]+Math.abs(run.height||0)+5,null];
      n.bold=level===1;
      byLevel.push({level,id:n.id});
      bookmarks.push(n);
      if(bookmarks.length>200000)throw Error("书签数量无效（最多 200,000 条）");
    }
  }
  return bookmarks;
}

export function defaultBookmark(n,settings,point,zoom) {
  if(settings.bookmarkStyle) {
    n.color=settings.bookmarkColor;
    n.bold=settings.bookmarkBold;
    n.italic=settings.bookmarkItalic;
  }
  const mode=settings.bookmarkZoom||"inherit";
  if(["Fit","FitH","FitV","FitB"].includes(mode)) {
    n.target.mode=mode;
    n.target.args=mode==="FitH"?[point[1]]:mode==="FitV"?[point[0]]:[];
  } else n.target.args=[...point,mode==="actual"?1:mode==="current" && Number.isFinite(zoom) && zoom>0?zoom:null];
  return n;
}


// Detach only the optional outline association. Keep /StructTreeRoot,
// parent/child references, destination objects and actions intact.
export function plainBookmarks(nodes,chosen,includeTags=false){
  const changed=new Set(),rows=[];
  let skipped=0;
  for(const n of chosen){
    const s=n.structure,t=n.target;
    if(!s||s.detached||!s.tag||(!includeTags&&s.tag!=="Document"))continue;
    if(!localTarget(t)||t.hasNext||s.linkedView||!n.sourceRef){
      skipped++;continue;
    }
    changed.add(n.id);
    rows.push({title:n.title,page:t.page,tag:s.tag});
  }
  return {rows,skipped,apply:()=>nodes.map(n=>changed.has(n.id)?
    {...n,structure:{...n.structure,detached:true}}:n)};
}
