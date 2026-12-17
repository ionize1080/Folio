// A frame's original line positions may include kerning, column gaps or
// discretionary line breaks that a font's nominal widths cannot reproduce.
// Keep a bounded list of positional adjustments for one edited slot. This
// contains only metrics and offsets, never the old character or a font path.
const near=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x-y)<.001;
const fixed=v=>Math.round(v*100000)/100000;
const limit=256;
const validOffset=(v,n)=>Number.isInteger(v)&&v>=0&&v<n;
export function validSpacing(h,n){
  if(!Array.isArray(h)||h.length<7||h.length>7+limit*3||(h.length-7)%3||
    h[0]!==1||h[1]!==n||!validOffset(h[2],n)||!h.every(Number.isFinite)||
    h[3]<=0||h[3]>14400||h[4]<=0||h[4]>1296.001||h[5]<=0||h[5]>10000||
    (h[6]!==-1&&(!validOffset(h[6],n)||h[6]===h[2])))return false;
  for(let i=7;i<h.length;i+=3)
    if(!validOffset(h[i],n)||(i>7&&h[i]<=h[i-3])||Math.abs(h[i+1])>28800||Math.abs(h[i+2])>28800)return false;
  return true;
}

function stable(m){
  const o=m.originalLayout;
  return !!((m.editedFrame||m.frameTransform)&&m.layoutMode==="preserve"&&
    !m.cell&&!m.rotation&&!m.writingMode?.startsWith("vertical")&&
    o?.frame&&o.glyphs?.length&&o.text?.length===m.text.length&&
    ["width","height"].every(k=>near(m.frame[k],o.frame[k]))&&
    o.settings?.align===m.align&&["size","lineHeight","firstIndent","charSpacing","wordSpacing"]
      .every(k=>near(m[k]??0,o.settings[k]??0)));
}

function replacement(m){
  const o=m.originalLayout;
  if(o.text===m.text)return;
  let p=0;
  while(p<o.text.length&&o.text.codePointAt(p)===m.text.codePointAt(p))
    p+=o.text.codePointAt(p)>0xffff?2:1;
  const g=o.glyphs.find(row=>row.start===p);
  if(!g||g.synthetic||g.text.length!==g.end-p||o.text.slice(g.end)!==m.text.slice(g.end))return;
  const ch=m.text.slice(p,g.end);
  if(!g.text.trim()||!ch.trim()||Array.from(ch).length!==1||
     !g.style?.fontKey||o.text.slice(p,g.end)!==g.text)return;
  const run=m.runs?.find(r=>r.start<=p&&r.end>p);
  const style={...m,...run};
  // A different explicit face, size, or scale is a new typesetting choice.
  if(style.fontKey!==g.style.fontKey||!near(style.size,g.style.size)||
     !near(style.horizontalScale??100,g.style.horizontalScale??100))return;
  return {g,ch,style};
}

export function recoverSpacing(m,measure){
  const o=m.originalLayout,h=o?.spacing;
  if(!h||!stable(m)||!validSpacing(h,m.text.length))return;
  const edit=replacement(m);
  if(!edit||edit.g.start!==h[2]||!near(h[4],edit.style.size)||!near(h[5],edit.style.horizontalScale??100))return;
  const {g,ch,style}=edit;
  if(h[6]>=0){
    const source=o.glyphs.find(row=>row.start===h[6]);
    if(!source?.style?.fontKey||!source.text.trim())return;
    // Borrow only a face already present in this same paragraph.
    style.fontKey=source.style.fontKey;
    style.latinFontKey=style.cjkFontKey=null;
    style.fontBold=source.style.fontBold;
    style.fontItalic=source.style.fontItalic;
  }
  const test=measure(ch,style);
  if(test.fallback||!near(test.width*h[5]/100,h[3]))return;
  const positions=[];
  let offset=7,dx=0,dy=0;
  const f=m.frame;
  for(const slot of o.glyphs){
    if(offset<h.length&&slot.start===h[offset]){
      dx=h[offset+1];dy=h[offset+2];offset+=3;
    }
    // A hard break has no printed origin. On reopening, its synthetic
    // position is recomputed from the preceding ink and may have changed.
    if(slot.text==="\n"){
      positions.push(null);
      continue;
    }
    const x=slot.originX+dx,y=slot.baseline+dy;
    const pad=Math.max(2,slot.style?.size||m.size);
    if(!Number.isFinite(x+y)||x<f.x-pad||x>f.x+f.width+pad||y<f.y-pad||y>f.y+f.height+pad)return;
    positions.push([x,y]);
  }
  if(offset!==h.length)return;
  return {slot:g.start,style,positions};
}

export function placeRecovered(ref,glyphs,anchors){
  if(!ref||ref.positions.length!==glyphs.length)return false;
  let line=0;
  for(let i=0;i<glyphs.length;i++){
    const g=glyphs[i],prev=glyphs[i-1];
    const [x,y]=ref.positions[i]??(prev&&prev.text!=="\n"
      ?[prev.originX+prev.advance,prev.baseline]:[g.originX,g.baseline]);
    const dx=x-g.originX,dy=y-g.baseline;
    g.x+=dx;g.y+=dy;
    g.originX=x;g.baseline=y;
    if(i&&Math.abs(glyphs[i-1].baseline-y)>g.size*.5)line++;
    g.line=line;
    const caret=anchors[g.start];
    if(caret){caret.x+=dx;caret.y+=dy;}
    if(i===glyphs.length-1&&anchors[g.end]){
      anchors[g.end].x+=dx;anchors[g.end].y+=dy;
    }
  }
  return true;
}

export function spacingHint(m,glyphs,measure){
  if(!stable(m))return;
  const o=m.originalLayout;
  if(o.text===m.text)return o.spacing;
  if(o.glyphs.length!==glyphs.length||glyphs.length>4096)return;
  const edit=replacement(m);
  if(!edit)return;
  const {g}=edit;
  const before={...m,...g.style};
  const metric=measure(g.text,before);
  const width=metric.width*(before.horizontalScale??100)/100;
  if(metric.fallback||!(width>0))return;
  const changed=glyphs.find(x=>x.start===g.start);
  if(!changed)return;
  let face=-1;
  if(changed.fontKey!==metric.fontKey){
    const sibling=glyphs.find(a=>a.start!==g.start&&a.text.trim()&&a.fontKey===metric.fontKey);
    if(!sibling)return;
    face=sibling.start;
  }
  const h=[1,m.text.length,g.start,fixed(width),fixed(before.size),fixed(before.horizontalScale??100),face];
  let dx=0,dy=0;
  for(let i=0;i<glyphs.length;i++){
    const a=o.glyphs[i],b=glyphs[i];
    if(a.start!==b.start||a.end!==b.end)return;
    if(a.text==="\n")continue;
    const x=a.originX-b.originX,y=a.baseline-b.baseline;
    if(Math.abs(x-dx)<.00025&&Math.abs(y-dy)<.00025)continue;
    if(h.length>=7+limit*3)return;
    dx=fixed(x);dy=fixed(y);
    h.push(a.start,dx,dy);
  }
  // A narrow replacement can fit the original slot with no movement.
  // Record the slot width as well so a later expansion does not move it.
  if((h.length>7||face>=0||!near(changed.advance,width))&&validSpacing(h,m.text.length))return h;
}
