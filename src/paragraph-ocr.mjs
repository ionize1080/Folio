import { transcriptionPlan, transcribedDraft, reviewPunctuation } from "./transcribed-text.mjs";
import {turn} from "./page-coordinates.mjs";
import {t} from "./i18n.mjs";

const paragraphMargin=model=>Math.max(2,Math.min(6,(model.size||10)*0.25));

// An OCR rectangle may include a column label or part of another line.
// Send only intersecting text objects, with their inspected geometry so the
// renderer can detect a different object order in a flattened Form.
export function paragraphSelection(model,result){
  const wanted=new Set(model?.sources?.map(s=>s.index));
  if(!wanted.size||wanted.size>4096)return;
  const selected=[],exclude=[];
  let left=Infinity,bottom=Infinity,right=-Infinity,top=-Infinity;
  let proofSlots=wanted.size<=8;
  for(const o of result.objects){
    if(!wanted.has(o.index))continue;
    if(o.type!=="text"||o.renderMode>2||!o.bounds?.every(Number.isFinite))return;
    const [x,y,r,t]=o.bounds;
    selected.push([o.index,x,y,r,t]);
    proofSlots &&= o.glyphs?.length===1 && !!o.glyphs[0].reviewKey &&
      !o.verticalMetrics && !o.matrix?.[1] && !o.matrix?.[2] && o.matrix?.[0]>0 && o.matrix[3]>0;
    left=Math.min(left,x);bottom=Math.min(bottom,y);
    right=Math.max(right,r);top=Math.max(top,t);
  }
  if(selected.length!==wanted.size)return;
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
  if(exclude.length||proofSlots)return {count:result.objects.length,selected,exclude,...(proofSlots&&{proofSlots:true})};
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

export function paragraphText(blocks) {
  const lines=[];
  for (const b of blocks) {
    const text=b.text?.trim();
    if (!text) continue;
    const xs=b.quad.map(p=>p[0]),ys=b.quad.map(p=>p[1]);
    const x=Math.min(...xs),y=Math.min(...ys),top=Math.max(...ys);
    const center=(y+top)/2,height=Math.max(1,top-y);
    const last=lines.at(-1);
    if (last && Math.abs(last.center-center)<.45*Math.min(last.height,height))
      last.parts.push({x,text});
    else lines.push({center,height,parts:[{x,text}]});
  }
  return lines.map(line=>line.parts.sort((a,b)=>a.x-b.x).map(p=>p.text)
    .reduce((s,next)=>{
      if (!s) return next;
      const tight=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}（【「『(\[/\-]$/u.test(s) ||
        /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}）】」』、，。！？,.!?:)\]]/u.test(next);
      return s+(tight?"":" ")+next;
    },"")).join("\n");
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
  const [start,end]=reviewRange(input.value,location);
  input.focus({preventScroll:true});
  input.setSelectionRange(start,end);
  const probe=input.cloneNode(false);
  probe.removeAttribute("id");
  probe.tabIndex=-1;
  probe.setAttribute("aria-hidden","true");
  probe.style.cssText="position:absolute;visibility:hidden;min-height:0;height:1px;max-height:none;";
  probe.style.width=input.offsetWidth+"px";
  probe.value=input.value.slice(0,start);
  input.after(probe);
  input.scrollTop=probe.scrollHeight-input.clientHeight/2;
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
    const x=img.offsetLeft+img.clientLeft+padX+ink.x*w;
    const y=img.offsetTop+img.clientTop+(img.clientHeight-h)/2+ink.y*h;
    Object.assign(marker.style,{left:(x-2)+"px",top:(y-2)+"px",
      width:(4+ink.w*w)+"px",height:(4+ink.h*h)+"px"});
    marker.hidden=false;
    if(scroll&&viewport.classList.contains("expanded")){
      viewport.scrollTop=y+ink.h*h/2-viewport.clientHeight/2;
      viewport.scrollLeft=x+Math.min(ink.w*w,viewport.clientWidth*.8)/2-viewport.clientWidth/2;
    }
  }
  const enlarge=on=>{
    viewport.classList.toggle("expanded",on);
    viewport.tabIndex=on?0:-1;
    zoom.setAttribute("aria-pressed",String(on));
    zoom.textContent=t(on?"适合选区":"放大原图");
    if(!on)viewport.scrollTop=viewport.scrollLeft=0;
    draw(true);
  };
  zoom.onclick=()=>enlarge(!viewport.classList.contains("expanded"));
  img.onload=()=>draw(true);
  img.src="data:image/png;base64,"+pic;
  if(result.diagnostics?.excludedTextObjects)
    figure.querySelector("figcaption span").textContent=t("已排除相邻文字");
  if(!review?.pageBox||!result.regionQuad?.length)return ()=>{};
  new ResizeObserver(()=>draw()).observe(img);
  const [left,,,top]=review.pageBox;
  const xs=result.regionQuad.map(q=>q[0]),ys=result.regionQuad.map(q=>q[1]);
  const x0=Math.min(...xs)-left,y0=top-Math.max(...ys);
  const width=Math.max(...xs)-left-x0,height=top-Math.min(...ys)-y0;
  return location=>{
    ink=null;
    marker.hidden=true;
    if(!location||!(width>0&&height>0))return;
    let line=0;
    const glyphs=[];
    for(const g of review.model.originalLayout?.glyphs||[]){
      if(g.text==="\n")line++;
      else if(line===location.line&&!g.synthetic)glyphs.push(g);
    }
    const chosen=location.glyphIndex==null?glyphs:[glyphs[location.glyphIndex]];
    if(!chosen.length||chosen.some(g=>!g||!Number.isFinite(g.x+g.y+g.w+g.h)))return;
    const x=Math.min(...chosen.map(g=>g.x)),y=Math.min(...chosen.map(g=>g.y));
    ink={x:(x-x0)/width,y:(y-y0)/height,
      w:(Math.max(...chosen.map(g=>g.x+g.w))-x)/width,h:(Math.max(...chosen.map(g=>g.y+g.h))-y)/height};
    if(img.naturalHeight>viewport.clientHeight*1.5)enlarge(true);
    else draw(true);
  };
}

export function reviewParagraph({modal,closeModal}, result, apply, review=null) {
  const lines=result.blocks.filter(b=>b.text?.trim());
  const uncertain=lines.filter(b=>b.needsReview || b.confidence<.85).length;
  const value=paragraphText(lines);
  const punctuation=review && reviewPunctuation(review.model,value);
  modal("核对段落文字",
    '<div class="paragraph-ocr"><figure><figcaption><span>原页选区</span>'+
    '<button type="button" id="paragraph-zoom" aria-pressed="false">放大原图</button></figcaption>'+
    '<div class="paragraph-original"><img alt="原页选区"><span class="proof-mark" aria-hidden="true" hidden></span></div></figure>'+
    '<label>识别文字<textarea id="paragraph-text" rows="5" maxlength="32768" dir="auto"></textarea></label>'+
    '<p class="hint" role="status"></p>'+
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
  const input=area.querySelector("textarea");
  input.value=punctuation?.text ?? value;
  area.querySelector(".hint").textContent=(!lines.length
    ? t("未识别出文字，可对照原图输入。")
    : uncertain ? t("有 {0} 处建议核对。",[uncertain]) : t("请核对识别结果。"))+
    " "+t("替换后可继续编辑或撤销。");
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
  input.addEventListener("input",update);
  update();
  input.focus();
  input.setSelectionRange(0,0);
  input.scrollTop=0;
}
