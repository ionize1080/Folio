import { sourceStyles } from "./flow-style.mjs";

// In some older books an entire alphabet is stored as numbered image masks
// with no Unicode mapping. Use ink boxes, not the 0.1 pt text-space size.
// Keep each physical line independent so an OCR correction is local.
const median = values => values.sort((a,b) => a-b)[Math.floor(values.length/2)];

export function bitmapTextRows(objects, w, h) {
  const masks = objects.filter(o => o.type === "text" && o.bitmapText &&
    o.flowEditable && o.bounds?.length === 4 && o.bounds.every(Number.isFinite));
  if (!masks.length) return [];
  const groups = new Map();
  for (const o of masks) {
    const key = JSON.stringify([o.formScope, o.structureOwner, o.structureParagraph,
      o.structureRange, o.structureSegment, o.textGroup]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }
  const hits = [];
  for (const parts of groups.values()) {
    const heights = parts.map(o => o.bounds[3] - o.bounds[1]).filter(d => d > 1);
    const em = Math.max(2, median(heights) || 10);
    const bands = [];
    const base = o => o.matrix?.[5] ?? o.bounds[3];
    for (const o of parts.sort((a,b) => base(b)-base(a))) {
      const last = bands.at(-1);
      if (last && Math.abs(base(o) - last.y) < em * .59) last.items.push(o);
      else bands.push({y:base(o),items:[o]});
    }
    for (const {items} of bands) {
      let line;
      for (const o of items.sort((a,b) => a.bounds[0]-b.bounds[0])) {
        const [l,b,r,t] = o.bounds;
        if (!line || l > line.right + em * 2.2) {
          line = {items:[], left:l,right:r,bottom:b,top:t,em};
          hits.push(line);
        }
        line.items.push(o);
        line.right = Math.max(r,line.right);
        line.bottom = Math.min(b,line.bottom);
        line.top = Math.max(t,line.top);
      }
    }
  }
  return hits.map(({left,right,bottom,top,items,em}) => {
    const x = Math.max(0,left), y = Math.max(0,h-top);
    const width = Math.max(1,Math.min(w,right)-x);
    const height = Math.max(1,Math.min(h,h-bottom)-y);
    const size = Math.max(2, Math.min(1296, em * 1.04, height * 1.1));
    const src = items.sort((a,b) => a.index-b.index);
    const sources = src.map(o => ({index:o.index,signature:o.signature}));
    const maskBoxes = src.flatMap(o => o.glyphs || [])
      .filter(g => g.w > .1 && g.h > .1)
      .sort((a,b) => a.x-b.x)
      .map(g => [g.x,g.y,g.w,g.h]);
    const frame = {x,y,width:Math.max(1,Math.min(w-x,width+size*.28)),
      height:Math.max(1,Math.min(h-y,Math.max(size*1.35,height)))};
    const fill = src[0].fill?.slice(0,3);
    const color = fill?.length === 3 ?
      "#" + fill.map(c=>Math.round(c).toString(16).padStart(2,"0")).join("") : "#000000";
    const model = {engine:"story", schema:2, text:"", requiresOCR:true, maskBoxes, frame, sources,
      pageWidth:w, pageHeight:h, size, lineHeight:1.1, paragraphGap:0, columns:1,
      gap:18, align:"left", font:"sans", color, bold:false, italic:false,
      writingMode:"horizontal-tb",direction:"ltr",rotation:0,directionSupported:true};
    return {id:"bitmap-" + src[0].index, model, original:{x,y,width,height}, reason:""};
  });
}

export function reviewedBitmapText(original, value, face, recognized = "") {
  const text = value.trim();
  if (!text) throw Error("请输入识别文字");
  const model = {...original, text};
  delete model.requiresOCR;
  delete model.maskBoxes;
  const raw = recognized.trim();
  if (face?.glyphs?.length && face.fontKey && !raw.includes("\n") &&
      raw.replace(/\s/gu,"") === face.glyphs.map(g=>g.text).join("") &&
      text.length === raw.length && Array.from(text).length === Array.from(raw).length) {
    // Use the same original-layout path as embedded fonts. A replacement
    // that has no matching source glyph uses the usual font fallback.
    model.text = raw;
    model.size = face.size;
    model.originalBaseline = face.baseline;
    model.baselineOffset = face.baseline-model.frame.y;
    sourceStyles(model,[{
      index:model.sources[0].index, text:raw, glyphs:face.glyphs,
      fontKey:face.fontKey, fontName:"Folio Mask", fontResolution:"embedded",
      matrix:[1,0,0,1,0,0], size:face.size, fill:[0,0,0,255],
    }]);
    if (model.originalLayout) {
      const runs = [];
      for (const glyph of model.originalLayout.glyphs) {
        const same = text.slice(glyph.start,glyph.end) === glyph.text;
        const key = same && glyph.fontKey || face.fontKey;
        glyph.style.fontKey = key;
        if (runs.at(-1)?.fontKey === key) runs.at(-1).end = glyph.end;
        else runs.push({...glyph.style,start:glyph.start,end:glyph.end});
      }
      model.runs = runs;
    }
    model.text = text;
    return model;
  }
  const width = Array.from(text).reduce((n,c) =>
    n + (/\s/u.test(c) ? .27 : /[\u0020-\u007e]/u.test(c) ? .54 : 1), 0);
  if (!text.includes("\n") && width > 0) {
    model.size = Math.max(model.size * .65, Math.min(model.size, model.frame.width / width));
  }
  return model;
}
