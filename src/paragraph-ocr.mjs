import { transcriptionPlan, transcribedDraft, reviewPunctuation, sourceLineCount } from "./transcribed-text.mjs";
import {turn} from "./page-coordinates.mjs";
import {readingHistory} from "./ocr-proof-history.mjs";
import {t} from "./i18n.mjs";

const paragraphMargin=model=>Math.max(2,Math.min(6,(model.size||10)*0.25));

// An OCR rectangle may include a column label or part of another line.
// Send only intersecting text objects, with their inspected geometry so the
// renderer can detect a different object order in a flattened Form.
export function paragraphSelection(model,result){
  const wanted=new Set(model?.sources?.map(s=>s.index));
  if(!wanted.size||wanted.size>4096)return;
  const selected=[],exclude=[],lineGlyphs=[];
  let left=Infinity,bottom=Infinity,right=-Infinity,top=-Infinity;
  let proofSlots=wanted.size<=8, proofLine=sourceLineCount(model);
  for(const o of result.objects){
    if(!wanted.has(o.index))continue;
    if(o.type!=="text"||o.renderMode>2||!o.bounds?.every(Number.isFinite))return;
    const [x,y,r,t]=o.bounds;
    selected.push([o.index,x,y,r,t]);
    proofSlots &&= o.glyphs?.length===1 && !!o.glyphs[0].reviewKey &&
      !o.verticalMetrics && !o.matrix?.[1] && !o.matrix?.[2] && o.matrix?.[0]>0 && o.matrix[3]>0;
    if (proofLine) {
      if (o.verticalMetrics || o.matrix?.[1] || !(o.matrix?.[0]>0 && o.matrix[3]>0) ||
          !o.glyphs?.length || lineGlyphs.length+o.glyphs.length>proofLine) proofLine=0;
      else lineGlyphs.push(...o.glyphs);
    }
    left=Math.min(left,x);bottom=Math.min(bottom,y);
    right=Math.max(right,r);top=Math.max(top,t);
  }
  if(selected.length!==wanted.size)return;
  if (proofLine) {
    const expected=model.originalLayout.glyphs.filter(g=>!g.synthetic && g.reviewKey);
    lineGlyphs.sort((a,b)=>a.x-b.x);
    if (lineGlyphs.length!==proofLine || !lineGlyphs.every((g,i)=>
        g.reviewKey===expected[i].reviewKey && g.reviewCode===expected[i].reviewCode &&
        Math.abs(g.x-expected[i].x)<.01)) proofLine=0;
  }
  const pad=paragraphMargin(model);
  for(const o of result.objects){
    if(o.type!=="text"||wanted.has(o.index)||o.renderMode>2||!o.bounds?.every(Number.isFinite))continue;
    const [x,y,r,t]=o.bounds;
    if(x>=right+pad||y>=top+pad||r<=left-pad||t<=bottom-pad)continue;
    exclude.push([o.index,x,y,r,t]);
    if(exclude.length>4096)return;
  }
  // For isolated unlabelled characters the page renderer can verify the
  // same object boxes and retry a slot missed by the line detector.
  if(exclude.length||proofSlots||proofLine)return {count:result.objects.length,selected,exclude,
    ...(proofSlots&&{proofSlots:true}),...(proofLine&&{proofLine})};
}

// The OCR renderer sees the PDF's own /Rotate, not any temporary viewer turn.
export function paragraphRegion(model, result) {
  const [w,h]=result.size;
  if (!(w>0 && h>0)) return null;
  const wanted=new Set(model?.sources?.map(s=>s.index));
  if (!wanted.size) return null;
  let left=w,bottom=h,right=0,top=0;
  for (const o of result.objects) {
    if (!wanted.has(o.index) || o.type!=="text" || !o.bounds?.every(Number.isFinite)) continue;
    const [l,b,r,t]=o.bounds;
    left=Math.min(left,l);bottom=Math.min(bottom,b);
    right=Math.max(right,r);top=Math.max(top,t);
  }
  if (left>=right || bottom>=top) return null;
  const extra=paragraphMargin(model);
  const x0=Math.max(0,(left-extra)/w),x1=Math.min(1,(right+extra)/w);
  const y0=Math.max(0,1-(top+extra)/h),y1=Math.min(1,1-(bottom-extra)/h);
  if (x1<=x0 || y1<=y0) return null;
  switch(turn(result.pageRotation||0)) {
    case 0:return [x0,y0,x1-x0,y1-y0];
    case 90:return [1-y1,x0,y1-y0,x1-x0];
    case 180:return [1-x1,1-y1,x1-x0,y1-y0];
    case 270:return [y0,1-x1,y1-y0,x1-x0];
    default:return null;
  }
}

export function suspectEncoding(value) {
  return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ufffd]/u.test(value||"");
}

// Track the OCR box for each doubtful word through the same row and
// spacing decisions as the textarea. Text offsets are UTF-16 throughout.
export function paragraphProof(blocks, boxes) {
  const lines=[];
  for (const block of blocks) {
    const text=block.text?.trim();
    if (!text) continue;
    const xs=block.quad.map(p=>p[0]),ys=block.quad.map(p=>p[1]);
    const x=Math.min(...xs),y=Math.min(...ys),top=Math.max(...ys);
    const center=(y+top)/2,height=Math.max(1,top-y);
    const last=lines.at(-1), part={x,text,block};
    if (last && Math.abs(last.center-center)<.45*Math.min(last.height,height))
      last.parts.push(part);
    else lines.push({center,height,parts:[part]});
  }
  const issues=[];
  let text="";
  for (const {parts} of lines) {
    if (text) text+="\n";
    let previous="";
    for (const part of parts.sort((a,b)=>a.x-b.x)) {
      if (previous && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}（【「『(\[/\-]$/u.test(previous) &&
          !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}）】」』、，。！？,.!?:)\]]/u.test(part.text))
        text+=" ";
      const start=text.length, b=part.block;
      previous=part.text;
      text+=previous;
      boxes?.push({start,end:text.length,quad:b.quad});
      if (b.needsReview || b.confidence<.85)
        issues.push({start,end:text.length,quad:b.quad,recovered:b.diagnostic?.reasons?.includes("glyph-retry") ? previous : ""});
    }
  }
  return {text,issues};
}

export const paragraphText=blocks=>paragraphProof(blocks).text;

// Compare short rows by printed characters. Ignore detector-inserted spaces
// and punctuation widths for navigation only, never for the stored reading.
function lineIssues(first, line, model, pageBox, boxes) {
  const tokens=text=>Array.from(text.matchAll(/\S/gu),m=>({
    start:m.index, end:m.index+m[0].length,
    key:"（）［］，：；！？".includes(m[0]) ? String.fromCharCode(m[0].charCodeAt(0)-0xfee0) : m[0],
  }));
  const whole=[{start:0,end:line.text.length,quad:line.quad}];
  if (first.text.length>1024) return whole;
  const a=tokens(first.text), b=tokens(line.text);
  if (a.length>512 || !b.length || b.length>128) return whole;
  const glyphs=model.originalLayout.glyphs.filter(g=>!g.synthetic && g.reviewKey);
  const located=pageBox?.length===4 && pageBox.every(Number.isFinite) &&
    glyphs.length===b.length && glyphs.every(g=>Number.isFinite(g.x+g.y+g.w+g.h));
  const lengths=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1));
  for(let i=a.length-1;i>=0;i--) for(let j=b.length-1;j>=0;j--) {
    lengths[i][j]=a[i].key===b[j].key ? 1+lengths[i+1][j+1] :
      Math.max(lengths[i+1][j],lengths[i][j+1]);
  }
  function removed(token,j) {
    if (b[j-1]?.key===token.key) return j-1;
    // A short extra detection can be out of reading order, e.g. a stroke
    // of '>' reported after the number. Locate it by its verified position.
    if (located) {
      const box=boxes.find(v=>v.start===token.start && v.end===token.end);
      if (box) {
        const center=box.quad.reduce((x,p)=>x+p[0],0)/box.quad.length-pageBox[0];
        const found=glyphs.findIndex(g=>g.x<=center && g.x+g.w>=center);
        if(found>=0)return found;
      }
    }
    return Math.min(j,b.length-1);
  }
  const marks=new Set();
  let i=0,j=0;
  while(i<a.length || j<b.length) {
    if (i<a.length && j<b.length && a[i].key===b[j].key) { i++; j++; }
    else if (i<a.length && (j===b.length || lengths[i+1][j]>=lengths[i][j+1])) {
      marks.add(removed(a[i++],j));
    } else marks.add(j++);
  }
  const issues=[];
  for(let at=0;at<b.length;at++) {
    if(!marks.has(at))continue;
    const start=at;
    while (marks.has(at+1)) at++;
    const quad=located ? glyphs.slice(start,at+1)
      .flatMap(g=>[[pageBox[0]+g.x,pageBox[3]-g.y],[pageBox[0]+g.x+g.w,pageBox[3]-g.y-g.h]]) : line.quad;
    issues.push({start:b[start].start,end:b[at].end,quad});
  }
  return issues.length ? issues : whole;
}

// Keep the original OCR blocks available. A second reading is only useful
// when the original fails and every printed source code can be assigned
// consistently. The caller still has to confirm the transcription.
export function paragraphReadings(result, model, pageBox) {
  const boxes=result.diagnostics?.lineCandidate ? [] : null;
  const first=paragraphProof(result.blocks,boxes);
  const original={proof:first,punctuation:model && reviewPunctuation(model,first.text)};
  const line=result.diagnostics?.lineCandidate;
  if (!model || !line || line.needsReview!==true || original.punctuation ||
      !Number.isInteger(line.agreements) || line.agreements<2 || line.agreements>3 ||
      !(line.confidence>=.9 && line.confidence<=1) || !sourceLineCount(model) ||
      typeof line.text!=="string" || line.text.length>256 || line.text.includes("\n") ||
      line.text===first.text || !Array.isArray(line.quad) || line.quad.length!==4 ||
      !line.quad.every(p=>Array.isArray(p) && p.length===2 && p.every(Number.isFinite)) ||
      transcriptionPlan(model,first.text).count) return [original];
  const punctuation=reviewPunctuation(model,line.text);
  if (!transcriptionPlan(model,punctuation?.text ?? line.text).count) return [original];

  const proof={text:line.text,issues:lineIssues(first,line,model,pageBox,boxes),line:true};
  if (!first.text) return [{proof:{...proof,onlyLine:true},punctuation}];
  return [{proof,punctuation},original];
}

// Preserve location after typing before a suspect word. A repeated
// character may make a minimal diff ambiguous, so prefer the real edit
// selection when it exactly explains the change. Do not jump to a stale
// match after a paste across several OCR blocks.
export function rebaseIssues(issues, before, after, selection) {
  if (!issues.length || before===after) return issues;
  const delta=after.length-before.length;
  let [left,right]=selection || [0,before.length];
  if (!selection || right+delta<left || !after.startsWith(before.slice(0,left)) ||
      !after.endsWith(before.slice(right))) {
    left=0;
    while (left<before.length && before[left]===after[left]) left++;
    right=before.length;
    while (right>left && right+delta>left && before[right-1]===after[right+delta-1]) right--;
  }
  return issues.flatMap(issue=>{
    const {start,end}=issue;
    if (end<=left) return [issue];
    if (start>=right) return [{...issue,start:start+delta,end:end+delta}];
    if (left<=start && right>=end && (left<start || right>end)) return [];
    const from=Math.min(start,left);
    return [{...issue,start:from,end:Math.max(from,Math.max(end,right)+delta)}];
  });
}

// Use UTF-16 ranges for the textarea, including supplementary glyphs.
// Measure a copy to scroll past soft wrapping without editing the draft or
// disturbing its native undo stack.
export function reviewRange(value,location){
  const lines=value.split("\n");
  const line=Math.min(lines.length-1,Math.max(0,location.line));
  let base=0;
  for(let i=0;i<line;i++)base+=lines[i].length+1;
  const offset=Math.min(lines[line].length,location.offset||0);
  return [base+offset,base+Math.min(lines[line].length,offset+(location.length??lines[line].length))];
}

function selectDifference(input,location){
  const [start,end]=location.start==null ? reviewRange(input.value,location) : [location.start,location.end];
  input.focus({preventScroll:true});
  input.setSelectionRange(start,end);
  centerSelection(input);
}

function centerSelection(input){
  if (!input.isConnected || !input.clientHeight || input.scrollHeight<=input.clientHeight) return;
  const probe=input.cloneNode(false);
  probe.removeAttribute("id");
  probe.tabIndex=-1;
  probe.setAttribute("aria-hidden","true");
  probe.style.cssText="position:absolute;visibility:hidden;min-height:0;height:1px;max-height:none;";
  probe.style.width=(input.clientWidth+input.clientLeft*2)+"px";
  probe.style.overflow="hidden";
  input.after(probe);
  probe.value=input.value.slice(0,input.selectionStart);
  const first=probe.scrollHeight-parseFloat(getComputedStyle(input).lineHeight);
  probe.value=input.value.slice(0,input.selectionEnd);
  const last=probe.scrollHeight;
  input.scrollTop=Math.min(first,(first+last-input.clientHeight)/2);
  probe.remove();
}

function previewTools(area,result,review){
  const img=area.querySelector("img"),pic=result.diagnostics?.paragraphPreview;
  const figure=img.closest("figure"),zoom=figure.querySelector("button"),viewport=img.parentElement;
  if(!pic){figure.hidden=true;return ()=>{};}
  const marker=figure.querySelector(".proof-mark");
  let ink=null;
  // Account for the crop box, padding and letterboxing in the preview.
  // These coordinates never enter the PDF or its paragraph layout.
  function draw(scroll=false){
    marker.hidden=true;
    if(!ink||!img.naturalWidth||!img.clientHeight)return;
    const css=getComputedStyle(img),padX=parseFloat(css.paddingLeft),padY=parseFloat(css.paddingTop);
    const ratio=Math.min((img.clientWidth-2*padX)/img.naturalWidth,
      (img.clientHeight-2*padY)/img.naturalHeight);
    const w=img.naturalWidth*ratio,h=img.naturalHeight*ratio;
    if(!(w>0&&h>0))return;
    const x=img.offsetLeft+img.clientLeft+(img.clientWidth-w)/2+ink.x*w;
    const y=img.offsetTop+img.clientTop+(img.clientHeight-h)/2+ink.y*h;
    Object.assign(marker.style,{left:(x-2)+"px",top:(y-2)+"px",
      width:(4+ink.w*w)+"px",height:(4+ink.h*h)+"px"});
    marker.hidden=false;
    if(scroll&&viewport.classList.contains("expanded")){
      viewport.scrollTop=y+ink.h*h/2-viewport.clientHeight/2;
      viewport.scrollLeft=x+Math.min(ink.w*w,viewport.clientWidth*.8)/2-viewport.clientWidth/2;
    }
  }
  let explicitZoom=null;
  const enlarge=(on,fitLine=false)=>{
    viewport.classList.toggle("fit-line",fitLine);
    viewport.classList.toggle("expanded",on||fitLine);
    viewport.tabIndex=on||fitLine?0:-1;
    zoom.setAttribute("aria-pressed",String(on));
    zoom.textContent=t(on?"适合选区":"放大原图");
    if(!on&&!fitLine)viewport.scrollTop=viewport.scrollLeft=0;
    draw(true);
  };
  zoom.onclick=()=>{
    explicitZoom=zoom.getAttribute("aria-pressed")!=="true";
    enlarge(explicitZoom);
  };
  img.onload=()=>draw(true);
  img.src="data:image/png;base64,"+pic;
  if(result.diagnostics?.excludedTextObjects)
    figure.querySelector("figcaption span").textContent=t("已排除相邻文字");
  if(!result.regionQuad?.length)return ()=>{};
  const resize=new ResizeObserver(()=>draw(true));
  resize.observe(viewport);
  resize.observe(img);
  const xs=result.regionQuad.map(q=>q[0]),ys=result.regionQuad.map(q=>q[1]);
  const left=Math.min(...xs),top=Math.max(...ys);
  const width=Math.max(...xs)-left,height=top-Math.min(...ys);
  return (location,zoomIn=true)=>{
    ink=null;
    marker.hidden=true;
    if(!location||!(width>0&&height>0))return;
    let points=location.quad;
    if(!points) {
      if(!review?.pageBox)return;
      const [l,,,t]=review.pageBox;
      let line=0;
      const glyphs=[];
      for(const g of review.model.originalLayout?.glyphs||[]){
        if(g.text==="\n")line++;
        else if(line===location.line&&!g.synthetic)glyphs.push(g);
      }
      const chosen=location.glyphIndex==null?glyphs:[glyphs[location.glyphIndex]];
      if(!chosen.length||chosen.some(g=>!g||!Number.isFinite(g.x+g.y+g.w+g.h)))return;
      points=chosen.flatMap(g=>[[g.x+l,t-g.y],[g.x+l+g.w,t-g.y-g.h]]);
    }
    const u=points.map(p=>(p[0]-left)/width),v=points.map(p=>(top-p[1])/height);
    const x=Math.max(0,Math.min(...u)),y=Math.max(0,Math.min(...v));
    ink={x,y,w:Math.min(1,Math.max(...u))-x,h:Math.min(1,Math.max(...v))-y};
    if(!(ink.w>0 && ink.h>0)){ink=null;return;}
    // A long OCR line should be legible in its entirety. Reserve the
    // natural-size crop for an individual glyph or a manual zoom.
    if(zoomIn && explicitZoom==null && img.naturalHeight>viewport.clientHeight*1.5) {
      if(ink.w>.4) enlarge(false,true);
      else enlarge(true);
    } else draw(true);
  };
}

function proofNavigation(area,input,proof,punctuation,focusPreview) {
  const status=area.querySelector(".hint"), jumps=area.querySelector(".proof-jumps");
  const prev=area.querySelector("#paragraph-back"), next=area.querySelector("#paragraph-next");
  const count=jumps.querySelector("span");
  let index=-1, issues=proof.issues, value=input.value, selection;
  function refresh(){
    const n=issues.length;
    jumps.hidden=!n;
    prev.hidden=n<2;
    count.hidden=n<2;
    count.textContent=index<0 ? "" : (index+1)+" / "+n;
    next.textContent=n===1?t("对照原图"):t("下一处");
    status.textContent=(!proof.text ? t("未识别出文字，可对照原图输入。")
      : !n ? t("请核对识别结果。")
      : proof.onlyLine ? t("分块未识别出文字，请核对整行识别结果。")
      : proof.line && n===1 ? t("两种识别结果不同，请对照原图。")
      : n===1 && issues[0].recovered ? t("请核对单独识别出的“{0}”。",[issues[0].recovered])
      : t("有 {0} 处建议核对。",[n]))+" "+t("替换后可继续编辑或撤销。");
  }
  if (!issues.length) return refresh;
  function jump(step){
    if (!issues.length || input.disabled) return;
    index=(index<0 ? (step>0?0:issues.length-1) : (index+step+issues.length)%issues.length);
    const issue=issues[index];
    selectDifference(input,issue);
    focusPreview(issue);
    refresh();
  }
  area.addEventListener("keydown",e=>{
    if (input.hidden || input.disabled || e.key!=="F7" || e.altKey || e.ctrlKey || e.metaKey || e.isComposing || !issues.length) return;
    e.preventDefault();
    e.stopPropagation();
    jump(e.shiftKey?-1:1);
  });
  input.addEventListener("beforeinput",e=>{
    value=input.value;
    let left=input.selectionStart, right=input.selectionEnd;
    if (left===right && e.inputType==="deleteContentBackward") left=Math.max(0,left-1);
    if (left===right && e.inputType==="deleteContentForward") right=Math.min(input.value.length,right+1);
    selection=[left,right];
  });
  input.addEventListener("input",()=>{
    const current=issues[index];
    issues=input.value===proof.text || input.value===punctuation?.text ? proof.issues :
      rebaseIssues(issues,value,input.value,selection);
    index=current ? issues.findIndex(q=>q.quad===current.quad) : -1;
    value=input.value;
    selection=null;
    focusPreview(null);
    refresh();
  });
  return ()=>{
    prev.onclick=()=>jump(-1);
    next.onclick=()=>jump(1);
    refresh();
    if (issues.length===1) focusPreview(issues[0],false);
  };
}

export function reviewParagraph({modal,closeModal}, result, apply, review=null) {
  const readings=paragraphReadings(result,review?.model,review?.pageBox);
  let {proof,punctuation}=readings[0], value=proof.text;
  modal("核对段落文字",
    '<div class="paragraph-ocr"><figure><figcaption><span>原页选区</span>'+
    '<button type="button" id="paragraph-zoom" aria-pressed="false">放大原图</button></figcaption>'+
    '<div class="paragraph-original"><img alt="原页选区"><span class="proof-mark" aria-hidden="true" hidden></span></div></figure>'+
    (readings.length===2 ? '<div class="proof-sources" role="group" aria-label="识别方式">'+
      '<button type="button" id="paragraph-line" aria-pressed="true">整行识别</button>'+
      '<button type="button" id="paragraph-blocks" aria-pressed="false">分块识别</button></div>' : '')+
    '<label for="paragraph-text">识别文字<textarea id="paragraph-text" rows="5" maxlength="32768" dir="auto"></textarea></label>'+
    '<div class="proof-status"><p class="hint" role="status"></p><div class="proof-jumps" hidden>'+
    '<button type="button" id="paragraph-back" title="上一处（Shift+F7）" aria-keyshortcuts="Shift+F7">上一处</button>'+
    '<span aria-live="polite"></span><button type="button" id="paragraph-next" title="定位核对处（F7）" aria-keyshortcuts="F7">下一处</button></div></div>'+
    (review?'<div class="transcription-choice"><label hidden><input type="checkbox" id="paragraph-shapes">沿用核对后的原字形</label><p aria-live="polite"></p>'+
      '<button type="button" id="paragraph-widths" hidden></button> <button type="button" id="paragraph-difference" hidden></button> <button type="button" id="paragraph-previous" hidden></button></div>':'')+
    '</div>',[
      {text:"取消",run:closeModal},
      {text:"替换段落",id:"paragraph-apply",primary:true,run:async()=>{
        const text=input.value;
        if (!text.trim()||button.disabled) return;
        let draft;
        if(review){
          input.disabled=button.disabled=shapes.disabled=true;
          try{
            draft=await transcribedDraft(review.model,text,shapes.checked,review.request);
          }catch(e){
            if(!area.isConnected||!area.closest("dialog")?.open)return;
            info.textContent=t("原字形无法重建，可取消勾选并使用内置字体。")+" "+e.message;
            return;
          }finally{
            input.disabled=button.disabled=shapes.disabled=false;
          }
          if(!area.isConnected||!area.closest("dialog")?.open)return;
        }
        closeModal();
        return apply(text,draft);
      }},
    ]);
  const area=document.querySelector("#modal .paragraph-ocr");
  area.classList.toggle("compare-rows",!!result.diagnostics?.paragraphPreview &&
    (value.split("\n").length>=4 || value.length>120));
  const focusPreview=previewTools(area,result,review);
  let input=area.querySelector("textarea");
  const resize=new ResizeObserver(()=>{
    if (input.selectionEnd>input.selectionStart) centerSelection(input);
  });
  if (value && !area.classList.contains("compare-rows")) {
    const rows=value.split("\n").reduce((n,line)=>n+Math.max(1,Math.ceil(line.length/25)),0);
    input.rows=Math.max(2,Math.min(5,rows+1));
  }
  const button=document.querySelector("#paragraph-apply");
  const shapes=area.querySelector("#paragraph-shapes");
  const widths=area.querySelector("#paragraph-widths");
  const info=area.querySelector(".transcription-choice p");
  const update=()=>{
    button.disabled=!input.value.trim()||input.value.length>32768;
    if(!review)return;
    const plan=transcriptionPlan(review.model,input.value);
    shapes.parentElement.hidden=!plan.count;
    // Typing different words is an edit by default. Reusing the source
    // shapes after a manual OCR correction requires a fresh, explicit choice.
    const corrected=!!punctuation && input.value===punctuation.text;
    widths.hidden=!punctuation || (!corrected && input.value!==value);
    if(!widths.hidden){
      widths.textContent=corrected?t("还原识别标点"):t("统一标点宽度");
      widths.onclick=()=>{
        if (input.disabled) return;
        const start=input.selectionStart,end=input.selectionEnd;
        const scroll=input.scrollTop;
        input.value=corrected?value:punctuation.text;
        input.setSelectionRange(start,end);
        input.scrollTop=scroll;
        update();
      };
    }
    shapes.checked=!!plan.count&&(input.value===value||corrected);
    let message=plan.count?t("已对齐 {0} 个原字形。仅校对识别结果时勾选，修改原文请在下一步编辑。",[plan.count]):
      plan.reason==="count"?t("行数或字数与原形不符，请核对漏字和多字。"):
      plan.reason==="conflict"?t("相同字形与识别文字无法一一对应，请核对重复字。"):
      t("原字体缺少可用的文字映射。");
    if(plan.expectedRows!=null)message=t("原图有 {0} 行，当前有 {1} 行，请核对换行。",[plan.expectedRows,plan.actualRows]);
    if(plan.expected!=null)message=t("第 {0} 行有 {1} 个字形，当前有 {2} 个非空白字符。",[plan.line+1,plan.expected,plan.actual]);
    if(corrected)message=t("已按原字形统一 {0} 处标点的全半角。",[punctuation.count])+" "+message;
    const locate=area.querySelector("#paragraph-difference");
    const previous=area.querySelector("#paragraph-previous");
    locate.hidden=plan.line==null;
    previous.hidden=!plan.previous;
    function location(where){
      if(where.offset==null)return where;
      const [start]=reviewRange(input.value,where);
      const prefix=input.value.slice(0,start).split("\n").at(-1);
      return {...where,glyphIndex:Array.from(prefix.replace(/\s/gu,"")).length};
    }
    const show=where=>{
      selectDifference(input,where);
      focusPreview(where);
    };
    focusPreview(null);
    if(!locate.hidden){
      const target=location(plan.current||plan);
      locate.textContent=plan.current?t("定位第 {0} 行第 {1} 字",[target.line+1,target.glyphIndex+1]):
        t("定位第 {0} 行",[target.line+1]);
      locate.onclick=()=>show(target);
    }
    if(plan.previous){
      const target=location(plan.previous);
      previous.textContent=t("对照第 {0} 行第 {1} 字",[target.line+1,target.glyphIndex+1]);
      previous.onclick=()=>show(target);
    }
    const explain=()=>{
      info.textContent=message+(shapes.checked?"":" "+t("将使用内置替代字体，可继续调整。"));
      button.textContent=t(shapes.checked?"使用原字形":"使用内置字体");
    };
    shapes.onchange=explain;
    explain();
  };
  // Each reading owns a native textarea. Switching readings keeps the
  // draft, caret, undo stack and review positions in the other one.
  const buttons=area.querySelectorAll(".proof-sources button");
  const trackHistory=readings.length===2 ? readingHistory(area,()=>input) : null;
  let active;
  function activate(reading) {
    if (input.disabled || active===reading) return;
    if (active) {
      active.checked=shapes.checked;
      active.scroll=input.scrollTop;
      input.hidden=true;
      input.removeAttribute("id");
    }
    active=reading;
    ({input,proof,punctuation}=reading);
    value=proof.text;
    input.hidden=false;
    input.id="paragraph-text";
    buttons.forEach((b,i)=>b.setAttribute("aria-pressed",String(readings[i]===reading)));
    update();
    if (reading.checked!=null && !shapes.parentElement.hidden) {
      shapes.checked=reading.checked;
      shapes.onchange();
    }
    reading.navigation();
    input.focus({preventScroll:true});
    input.scrollTop=reading.scroll??0;
  }
  readings.forEach((reading,i)=>{
    const field=reading.input=i ? input.cloneNode(false) : input;
    if (i) {
      field.hidden=true;
      field.removeAttribute("id");
      input.after(field);
    }
    field.value=reading.punctuation?.text ?? reading.proof.text;
    field.setSelectionRange(0,0);
    trackHistory?.(field);
    field.addEventListener("input",update);
    resize.observe(field);
    reading.navigation=proofNavigation(area,field,reading.proof,reading.punctuation,focusPreview);
    if(buttons[i])buttons[i].onclick=()=>activate(reading);
  });
  activate(readings[0]);
}
