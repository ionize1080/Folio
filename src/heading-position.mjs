// Distances are measured from the displayed page edges. extractLines has
// already applied the CropBox, rotation and UserUnit at viewport scale 1.
const specified=v=>v!=null&&String(v).trim()!=="";
const edges=["left","right","top","bottom"];
const units=["pt","mm","%"];
const scaleFor=(unit,edge,line)=>unit==="mm"?25.4/72:unit==="%"?
  100/(edge==="left"||edge==="right"?line.width:line.height):1;

function firstRow(line) {
  const cut=line.breaks?.[0];
  if(cut==null)return line;
  let right=-Infinity,bottom=-Infinity;
  for(const item of line.segments||[]){
    if(item.start>=cut)break;
    right=Math.max(right,item.right);
    bottom=Math.max(bottom,item.bottom);
  }
  return {...line,right:Number.isFinite(right)?right:line.right,
    bottom:Number.isFinite(bottom)?bottom:line.bottom};
}
export function pageInsets(line) {
  const {left,top,right,bottom,width,height}=firstRow(line);
  return {left,top,right:width-right,bottom:height-bottom};
}

export function insetFilter(rule){
  const {insetMin,insetMax,insetEdge="left",insetUnit="pt"}=rule;
  if(!specified(insetMin)&&!specified(insetMax))return null;
  const low=specified(insetMin)?Number(insetMin):-Infinity;
  const high=specified(insetMax)?Number(insetMax):Infinity;
  if(!edges.includes(insetEdge)||!units.includes(insetUnit)||
     (specified(insetMin)&&!Number.isFinite(low))||
     (specified(insetMax)&&!Number.isFinite(high))||low>high)
    throw Error("请检查标题位置范围，最小值不能超过最大值");
  return line=>{
    const v=pageInsets(line)[insetEdge]*scaleFor(insetUnit,insetEdge,line);
    return Number.isFinite(v)&&v>=low-1e-4&&v<=high+1e-4;
  };
}

export function sampleInset(sample,rule){
  const insetEdge=rule.insetEdge||"left",insetUnit=rule.insetUnit||"pt";
  const value=sample.insets[insetEdge],scale=scaleFor(insetUnit,insetEdge,sample);
  if(!Number.isFinite(value*scale))throw Error("无法测量选区的页边距");
  // Round outwards so the chosen sample always lies within the interval.
  return {insetEdge,insetUnit,insetMin:Math.floor((value-2)*scale*100)/100,
          insetMax:Math.ceil((value+2)*scale*100)/100};
}

// Keep the intended hierarchy for drafts. When scanning, collapse only
// groups whose entire set of alternatives has been switched off.
export function ruleLevels(rules){
  let group=0;
  return rules.map((r,i)=>{
    if(i===0||!r.sameLevel)group++;
    return group;
  });
}
export function enabledHeadingRules(rules){
  const levels=ruleLevels(rules);
  let previous=0,level=0;
  const active=[];
  rules.forEach((r,i)=>{
    if(!r.enabled)return;
    if(levels[i]!==previous)level++;
    previous=levels[i];
    active.push({...r,ruleIndex:i,level});
  });
  return active;
}

// The geometric test distinguishes repeated headings. Text agreement
// prevents sampling a nearby unrelated run when the two PDF readers use
// different text segmentation or the text comes from an OCR overlay.
const compact=s=>String(s??"").normalize("NFKC").replace(/[\s\u00ad\u200b]/gu,"");
export function headingFromSelection(lines,text,viewPoint){
  const needle=compact(text);
  if(!needle||!viewPoint?.every(Number.isFinite))return null;
  const [x,y]=viewPoint;
  let best=null,distance=Infinity;
  for(const line of lines){
    const full=compact(line.text);
    if(!full||(!full.includes(needle)&&!needle.startsWith(full)))continue;
    for(const r of line.segments||[]){
      const token=compact(r.text);
      if(!r.font||!token||!Number.isFinite(r.size)||r.size<=0)continue;
      if(!token.includes(needle)&&!needle.startsWith(token)&&
          !compact(line.text.slice(r.start)).includes(needle))continue;
      const dx=Math.max(r.left-x,0,x-r.right);
      const dy=Math.max(r.top-y,0,y-r.bottom);
      if(dx>Math.max(2,r.size*.4)||dy>Math.max(3,r.size*.45))continue;
      const d=dx+dy+Math.abs(y-r.top)*.025+(token.includes(needle)||needle.startsWith(token)?0:.5);
      if(!(d<distance))continue;
      distance=d;
      best={font:r.font,size:Math.round(r.size*100)/100,bold:r.bold,italic:r.italic,
        color:r.color,text:text.trim().slice(0,240),page:line.page,width:line.width,
        height:line.height,insets:pageInsets(line)};
    }
  }
  return best;
}
