import { fromBase64 } from "./portable-state.mjs";
import { t } from "./i18n.mjs";
import { validSpacing } from "./frame-spacing.mjs";

// PDFium exposes clip paths in PDF user space. Paragraph fragments have a
// zero-origin MediaBox; the editor uses the top left corner of the CropBox.
export function originalClip(entry, inspection) {
  const chosen=new Set(entry.sources.map(s=>s.index));
  const [left,bottom]=inspection.pageOrigin||[0,0];
  let rect=null;
  for(const o of inspection.objects){
    if(!chosen.has(o.index))continue;
    chosen.delete(o.index);
    for(const clip of o.clipBounds||[]){
      if(!Array.isArray(clip)||clip.length!==4||!clip.every(Number.isFinite))return null;
      const [a,b,c,d]=clip;
      rect=rect?[Math.max(rect[0],a),Math.max(rect[1],b),Math.min(rect[2],c),Math.min(rect[3],d)]:[a,b,c,d];
    }
  }
  if(chosen.size||!rect||rect[2]<=rect[0]||rect[3]<=rect[1])return null;
  return [rect[0]-left,rect[1]-bottom,rect[2]-left,rect[3]-bottom];
}

export function fitEntry(entry,fit) {
  const model=structuredClone(entry.model), scale=fit.scale;
  const x=n=>scale*n+fit.dx, y=n=>scale*n+(1-scale)*model.pageHeight-fit.dy;
  const adjust=(object,keys)=>{for(const k of keys)if(Number.isFinite(object?.[k]))object[k]*=scale;};
  const scaled=new WeakSet();
  const style=s=>{
    if(!s || scaled.has(s))return;
    scaled.add(s);adjust(s,["size","charSpacing","wordSpacing","strokeWidth","baselineShift"]);
  };
  const positioned=new WeakSet();
  function glyph(g) {
    if (!g || positioned.has(g)) return g;
    positioned.add(g);
    for(const k of ["x","originX"])if(Number.isFinite(g[k]))g[k]=x(g[k]);
    for(const k of ["y","baseline"])if(Number.isFinite(g[k]))g[k]=y(g[k]);
    adjust(g,["w","h","advance"]);style(g);style(g.style);
    return g;
  }
  const frame=f=>{
    if(!f || scaled.has(f))return;
    scaled.add(f);
    f.x=x(f.x);f.y=y(f.y);
    f.width=Math.max(1,f.width*scale);
    f.height=Math.max(1,f.height*scale);
  };
  frame(model.frame);style(model);
  for(const r of model.runs||[])style(r);
  adjust(model,["baselineOffset","firstIndent","paragraphGap","gap"]);
  if(Number.isFinite(model.originalBaseline))model.originalBaseline=y(model.originalBaseline);
  // Offsets into text, the reference glyph and horizontal scale are
  // dimensionless. Only widths, font size and positional deltas scale.
  function metrics(layout) {
    if (Array.isArray(layout.wrap) && layout.wrap.length===2)
      layout.wrap=[layout.wrap[0],layout.wrap[1]*scale];
    const h=layout.spacing;
    if (h && validSpacing(h,layout.text?.length))
      layout.spacing=h.map((v,i)=>i===3 || i===4 || (i>=7 && (i-7)%3!==0) ? v*scale : v);
    else delete layout.spacing;
  }
  if(model.originalLayout){
    metrics(model.originalLayout);
    frame(model.originalLayout.frame);
    style(model.originalLayout.settings);
    adjust(model.originalLayout.settings,["baselineOffset","firstIndent","paragraphGap","gap"]);
    for(const g of model.originalLayout.glyphs||[])glyph(g);
  }
  model.fittedInk=true;
  // Keep a complete, current glyph map in the fitted coordinate system.
  // This also lets the PDF writer record line breaks after a clip adjustment.
  const fast=model.fastLayout;
  if(fast?.version===1 && fast.mappingComplete && fast.text===model.text &&
      Array.isArray(fast.glyphs) && Array.isArray(fast.anchors)){
    metrics(fast);
    fast.glyphs.forEach(glyph);
    fast.anchors.forEach(glyph);
  } else delete model.fastLayout;
  return {...entry,model,fragment:fit.fragment,ink:structuredClone(entry.ink||[]).map(glyph)};
}

// Never broaden the existing clip. The replacement is submitted again for
// ordinary validation, even if the only change was a sub-pixel nudge.
export async function fitClippedEdit(entry, inspection, native, confirm, current) {
  if(!entry.sources?.length||!entry.fragment||entry.model.frames||entry.model.tableGrowth)return null;
  const clip=originalClip(entry,inspection);
  if(!clip)return null;
  const fit=await native({command:"fit-ink",bytes:fromBase64(entry.fragment),clip});
  if(!fit.fitted||!current()||!Number.isFinite(fit.scale)||fit.scale<=0||fit.scale>1 ||
        ![fit.dx,fit.dy,fit.maximumShift].every(Number.isFinite) || entry.model.size*fit.scale<.01)return null;
  if(fit.maximumShift>.35||fit.scale<.9999){
    if(!confirm)return null;
    const detail=fit.scale<.9999?
      t("将本段等比缩至 {0}%，使文字完整显示在原裁剪区域内。原页面和其他对象保持不变，可撤销。",[(100*fit.scale).toFixed(1)]):
      t("将本段移动 {0} pt，使文字完整显示在原裁剪区域内。其他对象保持不变，可撤销。",[fit.maximumShift.toFixed(2)]);
    const allow=await confirm("让文字适应原边界",detail,"适应边界并应用");
    if(!current())return null;
    if(!allow)throw Error("已保留草稿，可调整文字位置后再保存");
  }
  return fitEntry(entry,fit);
}
