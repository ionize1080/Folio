// Review a transcription separately from editing the printed words. Outline
// slots are evidence of shapes only and must not become searchable characters.
const scalar=/^[^\p{C}\p{M}\p{Z}]$/u;
export const hasSourceShapes=model=>!!model?.originalLayout?.glyphs?.some(g=>g.reviewKey);
export const needsTranscription=model=>model?.fontResolution==="unresolved"||
  model?.runs?.some(r=>r.fontResolution==="unresolved"&&!r.fontKey);

function splitRows(glyphs){
  const lines=[[]];
  for(const glyph of glyphs){
    if(glyph.text==="\n")lines.push([]);
    else lines.at(-1).push(glyph);
  }
  return lines;
}

const printedGlyphs=row=>row.filter(g=>!g.synthetic&&!(!g.reviewKey&&/^\s$/u.test(g.text)));

// Only ask for a second reading of a horizontal row with a verifiable
// number of printed, unlabelled glyphs. Whitespace is not a shape.
export function sourceLineCount(model) {
  if (!hasSourceShapes(model) || model.rotation || model.direction==="rtl" ||
      model.writingMode?.startsWith("vertical") || model.text?.includes("\n")) return 0;
  const glyphs=printedGlyphs(model.originalLayout.glyphs);
  if (glyphs.length<2 || glyphs.length>128) return 0;
  const first=glyphs[0];
  if (!glyphs.every((g,i)=>g.reviewKey && Number.isInteger(g.reviewCode) &&
      Number.isFinite(g.x) && g.w>0 && g.h>0 && (!i || g.x>glyphs[i-1].x) &&
      Math.abs(g.baseline-first.baseline)<=.55*Math.max(first.h,g.h))) return 0;
  return glyphs.length;
}

// OCR can alternate between '(' and '（' for exactly the same printed
// glyph. Only reconcile observed punctuation variants of the same code
// in the same source face. Never normalize a user's edits or the rest of
// the string (in particular identifiers, digits and mathematical symbols).
export function reviewPunctuation(model, text) {
  if (!hasSourceShapes(model) || !/[（）［］，：；！？]/u.test(text) ||
      transcriptionPlan(model, text).reason !== "conflict") return null;
  const lines = splitRows(model.originalLayout.glyphs);
  const labels = text.split("\n");
  if (lines.length !== labels.length) return null;
  const slots = new Map();
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const printed = printedGlyphs(lines[i]);
    let at = 0;
    for (const ch of labels[i]) {
      if (!/\s/u.test(ch)) {
        const g = printed[at++];
        if (g?.reviewKey && Number.isInteger(g.reviewCode)) {
          const id = g.reviewKey + "/" + g.reviewCode;
          if (!slots.has(id)) slots.set(id, []);
          slots.get(id).push({ch, offset});
        }
      }
      offset += ch.length;
    }
    if (at !== printed.length) return null;
    offset++;
  }
  const replacements = [];
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
  // A consistently recognised closing parenthesis is stronger evidence
  // than a split vote among opening ones. Keep an already consistent
  // code untouched, including when its partner is in another font.
  const brackets = new Map();
  for (const variants of ["(（)）", "[［]］"]) {
    const [left,,right] = variants;
    const [lo,lw,ro,rw] = [...variants].map(ch => text.split(ch).length - 1);
    if (lo+lw !== ro+rw || !lo && !lw) continue;
    const wide = !lo || !lw ? !!lw : !ro || !rw ? !!rw :
      lw+rw === lo+ro ? cjk : lw+rw > lo+ro;
    brackets.set(left,wide);
    brackets.set(right,wide);
  }
  for (const uses of slots.values()) {
    const variants = new Set(uses.map(v => v.ch));
    if (variants.size < 2) continue;
    const narrow = [...variants].find(c => "()[],:;!?".includes(c));
    if (!narrow || variants.size !== 2) return null;
    const wide = String.fromCharCode(narrow.charCodeAt(0) + 0xfee0);
    if (!variants.has(wide)) return null;
    const n = uses.filter(v => v.ch === wide).length;
    const preferWide = brackets.get(narrow) ?? (2*n === uses.length ? cjk : 2*n > uses.length);
    const preferred = preferWide ? wide : narrow;
    for (const item of uses) {
      if (item.ch !== preferred) replacements.push({offset:item.offset, ch:preferred});
    }
  }
  if (!replacements.length) return null;
  // Offsets are UTF-16 positions. The permitted replacements are all BMP.
  const units = text.split("");
  for (const {offset, ch} of replacements) units[offset] = ch;
  const corrected = units.join("");
  if (!transcriptionPlan(model, corrected).faces) return null;
  return {text:corrected, count:replacements.length};
}

// Never align by string length alone across rows. Require an unambiguous
// one-to-one mapping in each face, including repeated occurrences. One bad
// line must not shift every glyph on the page by a character.
export function transcriptionPlan(model,text){
  if(!hasSourceShapes(model))return {reason:"no-face"};
  const lines=splitRows(model.originalLayout.glyphs);
  const labels=text.split("\n");
  let line=0;
  const failure=(reason,details={})=>({
    reason,
    line:Math.min(line,labels.length-1),
    ...details,
  });
  if(lines.length!==labels.length){
    while(line<Math.min(lines.length,labels.length)){
      const expected=printedGlyphs(lines[line]).length;
      const actual=Array.from(labels[line]).filter(x=>!/\s/u.test(x)).length;
      if(expected!==actual)break;
      line++;
    }
    return failure("count",{expectedRows:lines.length,actualRows:labels.length});
  }
  const faces=new Map(),rows=[];
  let count=0;
  for(;line<lines.length;line++){
    const tokens=Array.from(labels[line]),printed=printedGlyphs(lines[line]);
    const actual=tokens.filter(x=>!/\s$/u.test(x)).length;
    if(printed.length!==actual)return failure("count",{expected:printed.length,actual});
    let at=0;
    const row=[];
    for(let j=0;j<tokens.length;j++){
      const ch=tokens[j];
      if(ch===" "||ch==="\u3000"){
        const prev=printed[at-1],next=printed[at];
        if(!prev||!next)return failure("count");
        const gap=next.originX-prev.x-prev.w;
        if(!(gap>=0))return failure("count");
        let end=j+1;
        while(tokens[end]===" "||tokens[end]==="\u3000")end++;
        const w=gap/(end-j);
        for(let k=j;k<end;k++){
          const x=prev.x+prev.w+(k-j)*w;
          row.push({ch:tokens[k],source:{...prev,x,originX:x,w,synthetic:true},space:true});
        }
        j=end-1;
        continue;
      }
      const g=printed[at++];
      if(!g||!scalar.test(ch))return failure("count");
      if(!g.reviewKey){
        if(g.text!==ch||!g.style?.fontKey)return failure("unmapped");
        row.push({ch,source:g});
        continue;
      }
      const key=g.reviewKey,code=g.reviewCode;
      if(!faces.has(key))faces.set(key,{index:faces.size,key,slots:new Map(),codes:new Map()});
      const face=faces.get(key);
      if((face.slots.has(code)&&face.slots.get(code)!==ch)||
         (face.codes.has(ch)&&face.codes.get(ch)!==code)){
        // Only scan for the first occurrence on a conflict. Input offsets
        // are UTF-16 even when the conflicting glyph is supplementary.
        const current={line,offset:tokens.slice(0,j).join("").length,length:ch.length};
        let previous;
        for(let i=0;i<=line&&!previous;i++){
          let offset=0;
          for(const item of rows[i]||row){
            if(item.face===face.index&&(item.source.reviewCode===code||item.ch===ch)){
              previous={line:i,offset,length:item.ch.length};
              break;
            }
            offset+=item.ch.length;
          }
        }
        return failure("conflict",{current,previous});
      }
      face.slots.set(code,ch);face.codes.set(ch,code);
      row.push({ch,source:g,face:face.index});count++;
    }
    if(!row.length)return failure("count");
    rows.push(row);
  }
  if(!count||faces.size>128)return failure("unmapped");
  return {count,rows,faces:[...faces.values()].map(({key,slots})=>({key,pairs:[...slots]}))};
}

function plainDraft(model,text){
  // The original character codes may have used very large or negative
  // PDF text spacing to compensate for arbitrary glyph advances. Never
  // carry those font-specific adjustments into a different typeface.
  const draft={...model,text,runs:[],layoutMode:"reflow",softBreaks:[],lineStarts:[0],
    charSpacing:0,wordSpacing:0,horizontalScale:100,
    fontKey:null,fontName:"内置替代字体",fontResolution:"user-selected",fontFallback:""};
  for(const k of ["fontOriginalName","originalLayout","latinFontKey","cjkFontKey","fastLayout",
    "characterWarning","styleMappingWarning","typingStyle","reviewedShapes"])delete draft[k];
  for(let i=0;i<text.length;i++)if(text[i]==="\n")draft.lineStarts.push(i+1);
  return draft;
}

export async function transcribedDraft(model,text,keepShapes,request){
  if(!text.trim()||/[\0-\x08\x0b-\x1f\x7f-\x9f]/u.test(text))throw Error("请核对识别文字中的异常字符");
  if(!keepShapes)return plainDraft(model,text);
  const plan=transcriptionPlan(model,text);
  if(!plan.faces)throw Error("文字无法逐字对应原字形，请核对或改用内置字体");
  const {keys}=await request("font-label-outlines",{faces:plan.faces});
  if(!Array.isArray(keys)||keys.length!==plan.faces.length||keys.some(k=>!/^[0-9a-f]{32}$/.test(k)))
    throw Error("无法读取原字形，请改用内置字体");
  const glyphs=[],runs=[],softBreaks=[],lineStarts=[0];
  let pos=0,previous;
  function emit(source,ch,style){
    const glyph={...source,start:pos,end:pos+ch.length,style,text:ch};
    delete glyph.reviewKey;delete glyph.reviewCode;
    glyphs.push(glyph);
    const signature=JSON.stringify(style);
    if(previous===signature)runs.at(-1).end=glyph.end;
    else runs.push({...style,start:pos,end:glyph.end});
    previous=signature;
    pos=glyph.end;
  }
  for(const row of plan.rows){
    if(glyphs.length){
      const last=glyphs.at(-1);
      softBreaks.push(pos);
      emit({...last,x:last.x+last.w,originX:last.x+last.w,w:0,synthetic:true},"\n",last.style);
      lineStarts.push(pos);
    }
    for(const {ch,face,source,space} of row){
      const style=space?glyphs.at(-1).style:face==null?source.style:{
        ...source.style,fontKey:keys[face],fontResolution:"embedded",fontFallback:"",
      };
      emit(source,ch,style);
    }
  }
  const first=runs[0];
  const draft={...model,text,softBreaks,lineStarts,runs,reviewedShapes:true,fontKey:first.fontKey,
    fontName:first.fontName,fontOriginalName:first.fontOriginalName,fontResolution:first.fontResolution,
    fontFallback:"",originalLayout:{...model.originalLayout,glyphs,text,softBreaks:softBreaks.slice()}};
  delete draft.fastLayout;delete draft.typingStyle;
  return draft;
}
