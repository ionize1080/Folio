import {localTarget, sectionEnds} from "./bookmark-navigation.mjs";
import {pruneMatches} from "./bookmark-filter.mjs";

// Page flags carry the preview reasons. A difference array keeps overlapping
// sections and thousands of headings on the same page linear after sorting.
export function bookmarkPagePlan(nodes, chosen, count, {
  pages, remove=false, extent="page", review="none", both=false, survey={},
}) {
  const marked=new Uint8Array(count+1),delta=new Int32Array(count+2);
  const titles=new Map(),sections=extent==="section"?sectionEnds(nodes,count):null;
  const next=extent==="next"?new Map():null;
  if(next){
    const starts=new Set(nodes.filter(n=>localTarget(n.target,count)).map(n=>n.target.page));
    let end=count;
    for(const start of [...starts].sort((a,b)=>b-a)){next.set(start,end);end=start-1;}
  }
  const byBookmark=extent!=="none",byReview=!remove&&review!=="none";
  if(byBookmark)for(const n of chosen){
    if(!localTarget(n.target,count))continue;
    const start=n.target.page,stop=sections?.get(n.id)??next?.get(start)??start;
    delta[start]++;
    delta[stop+1]--;
    if(!titles.has(start))titles.set(start,n.title);
  }
  if(byReview){
    const groups=review==="any"?["comments","marks"]:[review];
    for(const key of groups)for(const n of survey[key]||[])
      if(n>=1&&n<=count)marked[n]|=key==="comments"?2:4;
  }
  const range=new Set(pages);
  const output=[],matches=[];
  let covered=0;
  for(let n=1;n<=count;n++){
    covered+=delta[n];
    const hit=covered>0;
    if(hit)marked[n]|=1;
    const match=range.has(n)&&(both&&byBookmark&&byReview?
      hit&&!!(marked[n]&6):!!marked[n]);
    if(match)matches.push({page:n,flags:marked[n],title:titles.get(n)});
    if(match!==remove)output.push(n);
  }
  const kept=new Set(output),drop=new Set(),ancestors=new Set();
  for(let i=nodes.length-1;i>=0;i--){
    const n=nodes[i],t=n.target;
    const point=t&&!t.external&&(!t.actionType||t.actionType==="GoTo")&&Number.isInteger(t.page);
    if(point?!kept.has(t.page):!remove&&!ancestors.has(n.id))drop.add(n.id);
    else ancestors.add(n.parent);
  }
  return {matches,pages:output,nodes:pruneMatches(nodes,drop),removed:drop.size};
}
