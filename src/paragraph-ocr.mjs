import { transcriptionPlan, transcribedDraft } from "./transcribed-text.mjs";
import {turn} from "./page-coordinates.mjs";
import {t} from "./i18n.mjs";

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
  const extra=Math.max(2,Math.min(6,(model.size||10)*0.25));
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

export function reviewParagraph({modal,closeModal}, result, apply, review=null) {
  const lines=result.blocks.filter(b=>b.text?.trim());
  const uncertain=lines.filter(b=>b.needsReview || b.confidence<.85).length;
  const value=paragraphText(lines);
  modal("核对段落文字",
    '<div class="paragraph-ocr"><figure><figcaption>原页选区</figcaption>'+
    '<img alt="原页选区" hidden></figure>'+
    '<label>识别文字<textarea id="paragraph-text" rows="5" maxlength="32768" dir="auto"></textarea></label>'+
    '<p class="hint" role="status"></p>'+
    (review?'<div class="transcription-choice"><label hidden><input type="checkbox" id="paragraph-shapes">沿用核对后的原字形</label><p aria-live="polite"></p></div>':'')+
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
  const img=area.querySelector("img"), pic=result.diagnostics?.paragraphPreview;
  if (pic) { img.src="data:image/png;base64,"+pic;img.hidden=false; }
  else img.closest("figure").hidden=true;
  const input=area.querySelector("textarea");
  input.value=value;
  area.querySelector(".hint").textContent=(!lines.length
    ? t("未识别出文字，可对照原图输入。")
    : uncertain ? t("有 {0} 处建议核对。",[uncertain]) : t("请核对识别结果。"))+
    " "+t("替换后可继续编辑或撤销。");
  const button=document.querySelector("#paragraph-apply");
  const shapes=area.querySelector("#paragraph-shapes");
  const info=area.querySelector(".transcription-choice p");
  const update=()=>{
    button.disabled=!input.value.trim()||input.value.length>32768;
    if(!review)return;
    const plan=transcriptionPlan(review.model,input.value);
    shapes.parentElement.hidden=!plan.count;
    // Typing different words is an edit by default. Reusing the source
    // shapes after a manual OCR correction requires a fresh, explicit choice.
    shapes.checked=!!plan.count&&input.value===value;
    const message=plan.count?t("已对齐 {0} 个原字形。仅校对识别结果时勾选，修改原文请在下一步编辑。",[plan.count]):
      plan.reason==="count"?t("行数或字数与原形不符，请核对漏字和多字。"):
      plan.reason==="conflict"?t("相同字形与识别文字无法一一对应，请核对重复字。"):
      t("原字体缺少可用的文字映射。");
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
}
