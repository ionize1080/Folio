import { sourceStyles, textHeightScale } from "./flow-style.mjs";
import {applyMatrix,displayGlyphs,frameBoundsOnPage,frameMatrix,inverseMatrix,mapRect,turnDegrees} from "./frame-transform.mjs";
import { paragraphCandidates, mergeCandidates, sameReadingDirection } from "./flow-model.mjs";
import { horizontalRows, textDirection, markVerticalColumns, markMarginalOutlines, isRtl } from "./flow-regions.mjs";
import { rubyConflicts } from "./ruby-anchors.mjs";
import { PageSpatialIndex } from "./page-spatial.mjs";
import { bitmapTextRows } from "./bitmap-text.mjs";
import { markPrintLabels, outlineTableCells } from "./outline-regions.mjs";
import { diagramMarkers } from "./diagram-markers.mjs";

const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const numericLabel = /^[+\-−(]?\p{N}[\p{N}.,'’\s]*[%‰)]?$/u;
export const intersects = (a, b, t = 0) =>
  a[2] > b[0] + t && a[0] < b[2] - t && a[3] > b[1] + t && a[1] < b[3] - t;
export const topBounds = (o, h) => [
  o.bounds[0],
  h - o.bounds[3],
  o.bounds[2],
  h - o.bounds[1],
];
export const frameBounds = (f) => [f.x, f.y, f.x + f.width, f.y + f.height];

// Use real single-line cells as guides. Never inherit source indices,
// embedded glyph subsets, invisible text or the geometry of a merged cell.
function styleBlankCells(entries) {
  if (!entries.some(e => !e.model.sources.length)) return;
  const rows = new Map(), columns = new Map();
  function register(map, key, entry) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(entry);
  }
  for (const e of entries) {
    const {model:m, source:o} = e;
    if (!o || !m.text.trim() || m.rotation || m.writingMode?.startsWith("vertical") ||
        m.styleMappingWarning || !Number.isFinite(m.size) || m.size < 4 ||
        !o.matrix?.every(Number.isFinite) || Math.abs(o.matrix[1]) > .001 ||
        o.matrix[0] <= 0 || o.matrix[3] <= 0 || o.outlineInferred ||
        /symbol|dingbats|math|wingdings/i.test(m.fontName || "")) continue;
    register(rows, e.rowKey, e);
    register(columns, e.columnKey, e);
  }
  for (const list of rows.values()) list.sort((a,b)=>a.model.cell.column-b.model.cell.column);
  for (const list of columns.values()) list.sort((a,b)=>a.model.cell.row-b.model.cell.row);
  function nearest(list, axis, at) {
    if (!list?.length) return;
    let low=0, high=list.length;
    while (low < high) {
      const mid=(low+high)>>>1;
      if (list[mid].model.cell[axis] < at) low=mid+1;
      else high=mid;
    }
    return low && (low===list.length || at-list[low-1].model.cell[axis] <= list[low].model.cell[axis]-at)
      ? list[low-1] : list[low];
  }
  for (const {model:m,rowKey,columnKey} of entries) {
    if (m.sources.length) continue;
    const row=nearest(rows.get(rowKey),"column",m.cell.column);
    const column=nearest(columns.get(columnKey),"row",m.cell.row);
    const guide=row || column;
    if (!guide) continue;
    const {model:g,source:o}=guide, f=m.frame, [left,top,right,bottom]=m.cell.bounds;
    const [x,y,r,b]=g.cell.bounds, size=g.size;
    if ((row && Math.abs(y-top)>1) || Math.abs((b-y)-(bottom-top))>1 ||
        size*1.1>f.height || size*1.5>f.width) continue;
    const base=m.pageHeight-o.matrix[5]-y+top;
    if (base<top+size*.85 || base+size*.22>bottom) continue;
    m.size=size;
    if (g.fontKey && ["standard","system-name"].includes(g.fontResolution)) {
      for (const key of ["font","fontName","fontKey","fontResolution","fontOriginalName","bold","italic"])
        m[key]=g[key];
    }
    if (JSON.stringify(g.cell.fill || null)===JSON.stringify(m.cell.fill || null)) m.color=g.color;
    // Leave enough room to enter a second line or grow the row.
    const end=f.y+f.height;
    f.y=Math.max(f.y,base-size*.85);
    m.baselineOffset=base-f.y;
    f.height=end-f.y;
    const align=column?.model.align || g.align;
    m.align=align;
    if (align==="left") {
      const inset=o.matrix[4]-x;
      if (inset>f.x-left && inset<=Math.min(size*2,(r-x)/4,(right-left)/4)) {
        f.width-=left+inset-f.x;
        f.x=left+inset;
      }
    }
  }
}

// Graph and spreadsheet exports often place each label in a separate clip.
// A single replacement would have to fit their intersection, sometimes just
// a hairline. Compare extents, since raw clips and visible object coordinates
// can have different CropBox origins. Keep certified paragraphs and saved
// ranges intact. An unowned MCID alone is not a paragraph boundary.
function clipGroups(items) {
  if (items.length < 2 || !items.some(o => o.clipBounds?.length) ||
      items.some(o => o.flowGroup != null || o.structureParagraph != null))
    return [items];
  const groups = new Map();
  let left = -Infinity, bottom = -Infinity, right = Infinity, top = Infinity;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const o of items) {
    let a = -Infinity, b = -Infinity, c = Infinity, d = Infinity;
    for (const clip of o.clipBounds || []) {
      if (!clip) return [items];
      a = Math.max(a,clip[0]); b = Math.max(b,clip[1]);
      c = Math.min(c,clip[2]); d = Math.min(d,clip[3]);
    }
    const key = [a,b,c,d].map(x=>Math.round(x*100)).join(",");
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(o);
    left = Math.max(left,a); bottom = Math.max(bottom,b);
    right = Math.min(right,c); top = Math.min(top,d);
    x0 = Math.min(x0,o.bounds[0]); y0 = Math.min(y0,o.bounds[1]);
    x1 = Math.max(x1,o.bounds[2]); y1 = Math.max(y1,o.bounds[3]);
  }
  if (groups.size === 1 || (right > left && top > bottom &&
      right-left >= x1-x0-1 && top-bottom >= y1-y0-1)) return [items];
  return [...groups.values()];
}

function restoreBidiFrame(model, src) {
  const hint = src[0]?.flowFrame;
  if (!hint || model.rotation || model.writingMode !== "horizontal-tb" ||
      !src.every(o => o.flowGroup === src[0].flowGroup && o.flowText === model.text)) return;
  const [pw, ph, x, y, width, height, leading, indent, ox, oy] = hint.values;
  if (Math.abs(model.pageWidth-pw) > .05 || Math.abs(model.pageHeight-ph) > .05 ||
      width < 1 || width > 14400 || height < 1 || height > 14400 ||
      Math.abs(x) > 14400 || Math.abs(y) > 14400 || leading < 1 || leading > 3 ||
      indent < 0 || indent > width || ox < x-model.size || ox > x+width+model.size ||
      oy < y-model.size || oy > y+height+model.size) return;
  if (!src.some(o => o.glyphs?.some(g =>
      Math.abs(g.originX-ox) < .1 && Math.abs(g.baseline-oy) < .1))) return;
  model.frame = { x, y, width, height };
  model.lineHeight = leading;
  model.align = hint.align;
  model.firstIndent = indent;
}

function savedParagraph(src) {
  const first = src[0],
    text = first?.flowText;
  const compact = (s) => s.replace(/\s/g, "");
  if (
    first?.flowGroup == null ||
    typeof text !== "string" ||
    !src.every((o) => o.flowGroup === first.flowGroup && o.flowText === text) ||
    compact(src.map((o) => o.text).join("")) !== compact(text)
  )
    return null;
  const breaks = first.flowSoftBreaks;
  const valid =
    Array.isArray(breaks) &&
    breaks.every((n) => Number.isInteger(n) && n >= 0 && text[n] === "\n") &&
    new Set(breaks).size === breaks.length;
  return { text, softBreaks: valid ? [...breaks] : [] };
}

// A marked-content range can cover an entire chart or unruled table. A
// visual column may then skip several cells on every line of the PDF stream.
// Preserve intervening text in its original reading position by exposing
// contiguous selections. Never split a single text show or a saved paragraph.
function splitInterleavedRange(candidate, byIndex, order, h, barriers, depth = 0) {
  if (candidate.sources.length < 2) return [candidate];
  const items = candidate.sources.map(s => byIndex.get(s.index));
  const key = items[0].structureRange != null ? "structureRange" :
    items[0].detachedMarkedRange ? "detachedMarkedRange" : "structureParagraph";
  if (items[0][key] == null || items.some(o => o.flowGroup != null ||
      o[key] !== items[0][key] || !order.has(o.index))) return [candidate];
  items.sort((a, b) => order.get(a.index) - order.get(b.index));
  const successive = (a, b) => order.get(a.index) + 1 === order.get(b.index);
  if (items.every((o, i) => !i || successive(items[i - 1], o))) return [candidate];
  const runs = [[items[0]]];
  for (let i = 1; i < items.length; i++) {
    const a = items[i - 1], b = items[i];
    const size = Math.max(a.size, b.size);
    const separateNumbers = Math.abs(a.matrix[5] - b.matrix[5]) < size * 0.25 &&
      b.bounds[0] - a.bounds[2] > size && numericLabel.test(a.text.trim()) && numericLabel.test(b.text.trim());
    if (!successive(a, b) || separateNumbers) runs.push([]);
    runs.at(-1).push(b);
  }
  // Regrouping a shortened run can expose another gap, e.g. a superscript
  // beside the body of a scientific paragraph. Keep it independently
  // selectable. Bound the passes even on a page with many nested columns.
  if (depth >= 2) return items.flatMap(o => paragraphCandidates([o], h, barriers));
  return runs.flatMap(run => paragraphCandidates(run, h, barriers))
    .flatMap(c => splitInterleavedRange(c, byIndex, order, h, barriers, depth + 1));
}

// Independent map labels can look like consecutive lines, yet be painted
// thousands of text shows apart. If merging them would move an earlier label
// across unrelated ink, keep the runs on either side independently editable.
// Native save still checks the actual replacement ink and all graphic objects.
function splitCrossingLabels(candidate, byIndex, indexForText, h, barriers) {
  if (candidate.sources.length < 2) return [candidate];
  const items = candidate.sources.map(s => byIndex.get(s.index)).sort((a, b) => a.index - b.index);
  const last = items.at(-1).index;
  if (last - items[0].index < items.length ||
      items.some(o => o.flowGroup != null || o.structureParagraph != null || o.structureRange != null))
    return [candidate];
  const selected = new Set(items.map(o => o.index));
  const index = indexForText();
  const cuts = new Set();
  for (const o of items) {
    if (o.index >= last - 1) break;
    for (const other of index.search(topBounds(o, h), .1)) {
      if (o.index < other.index && other.index < last && !selected.has(other.index))
        cuts.add(other.index);
    }
  }
  if (!cuts.size) return [candidate];
  const stops = [...cuts].sort((a,b) => a-b);
  const runs = [[]];
  let cursor = 0;
  for (const o of items) {
    if (stops[cursor] < o.index) {
      runs.push([]);
      while (stops[cursor] < o.index) cursor++;
    }
    runs.at(-1).push(o);
  }
  return runs.flatMap(run => paragraphCandidates(run, h, barriers));
}

// A page-space bounding box grows every time it is rotated and inverted.
// Preserve the independently measured origin. Use the advance to bound the
// logical caret slot, without treating an empty rotated corner as more text.
function localSource(o,inverse,h) {
  const [a,b,c,d,e,f]=o.matrix,[u,v,w,z]=inverse;
  const anchor=applyMatrix(inverse,e,h-f);
  const matrix=[u*a-w*b,z*b-v*a,u*c-w*d,z*d-v*c,anchor.x,h-anchor.y];
  const xScale=Math.hypot(matrix[0],matrix[1]),yScale=textHeightScale(matrix);
  const ratio=xScale/Math.hypot(a,b);
  const size=Math.abs(o.size)*yScale;
  if (!(xScale>.00001 && yScale>.00001 && size>=.009999 && size<1296.1 &&
        matrix.every(Number.isFinite) && Number.isFinite(ratio))) return null;
  const tilt=Math.abs(matrix[0]*matrix[2]+matrix[1]*matrix[3])>.03*xScale*yScale;
  const glyphs=o.glyphs?.map(g=>{
    const {x:originX,y:baseline}=applyMatrix(inverse,g.originX,g.baseline);
    const box=mapRect(inverse,g.x,g.y,g.w,g.h);
    return {...g,originX,baseline,x:box.x,y:box.y,w:box.width,h:box.height};
  });
  if (glyphs && Math.abs(matrix[1])<.0002 && matrix[0]>0) {
    for (let j=0;j<glyphs.length;j++) {
      const g=glyphs[j],next=glyphs[j+1];
      if (g.w<=0||g.h<=0) continue;
      // Bounding a rotated slot in page axes loses its local outline. Keep
      // that outline for obstacles, use the local pen advance for selection.
      const advance=next && Math.abs(next.baseline-g.baseline)<.05
        ? next.originX-g.originX : 0;
      if (advance>0 && advance<2.5*size) {
        g.x=g.originX;
        g.w=advance;
      }
      if (g.h>size*1.45) {
        g.y=g.baseline-size*.85;
        g.h=size;
      }
    }
  }
  return {...o,matrix,size,glyphs,syntheticItalic:tilt,italic:!!o.fontItalic||tilt,
    strokeWidth:(o.strokeWidth||0)*ratio,charSpacing:(o.charSpacing||0)*ratio,
    wordSpacing:(o.wordSpacing||0)*ratio};
}

// Trust neither text nor placement solely because a marked-content property
// exists. Match every source and a measured physical glyph before recovering
// an editable frame. Ordinary PDFs stay on the usual inference path.
function placedParagraphs(objects,w,h) {
  const groups=new Map(),list=[],indices=new Set();
  for (const o of objects) {
    if (o.type!=="text" || o.flowGroup==null || !o.flowFrame?.transform) continue;
    if (!groups.has(o.flowGroup)) groups.set(o.flowGroup,[]);
    groups.get(o.flowGroup).push(o);
  }
  for (const [id,group] of groups) {
    if (group.some(o=>!o.flowEditable || o.formScope!==group[0].formScope) || clipGroups(group).length!==1) continue;
    const saved=savedParagraph(group);
    if (!saved) continue;
    const {values,align,transform}=group[0].flowFrame;
    const [pw,ph,x,y,width,height,lineHeight,firstIndent,ox,oy]=values;
    const {angle,scaleX,scaleY,skew,rotation,writingMode}=transform;
    if (!values.every(Number.isFinite) || Math.abs(pw-w)>.05 || Math.abs(ph-h)>.05 ||
        width<1 || width>14400 || height<1 || height>14400 ||
        Math.abs(x)>14400 || Math.abs(y)>14400 || lineHeight<1 || lineHeight>3 ||
        firstIndent<0 || firstIndent>width || width*scaleX<.99999 || width*scaleX>14400.0001 ||
        height*scaleY<.99999 || height*scaleY>14400.0001 ||
        !group.some(o=>o.glyphs?.some(g=>Math.abs(g.originX-ox)<.1 && Math.abs(g.baseline-oy)<.1))) continue;
    const frame={x,y,width,height};
    const frameTransform={angle,scaleX,scaleY,skew};
    const inverse=inverseMatrix(frameMatrix({frame,frameTransform}));
    const src=group.map(o=>localSource(o,inverse,h));
    if (src.some(o=>!o)) continue;
    const first=src[0],direction=first.flowDirection||"ltr";
    const witness=applyMatrix(inverse,ox,oy);
    if (witness.x<x-2*first.size || witness.x>x+width+2*first.size ||
        witness.y<y-2*first.size || witness.y>y+height+2*first.size) continue;
    if (writingMode==="horizontal-tb" && src.some(o=>{
      const deg=Math.atan2(-o.matrix[1],o.matrix[0])*180/Math.PI;
      return Math.abs(turnDegrees(deg-rotation))>.05;
    })) continue;
    const model=mergeCandidates([{text:saved.text,sources:src.map(o=>({index:o.index,signature:o.signature})),
      frame,rotation,writingMode,lineStarts:[0],size:first.size,direction}],w,h);
    Object.assign(model,{frame,align,lineHeight,firstIndent,softBreaks:saved.softBreaks,
      editedFrame:true,size:first.size});
    if (angle || skew || scaleX!==1 || scaleY!==1) model.frameTransform=frameTransform;
    sourceStyles(model,src);
    if (model.styleMappingWarning || (rotation%90 && !model.originalLayout?.glyphs?.length)) continue;
    if (model.originalLayout && model.frameTransform)
      model.originalLayout.frameTransform={...model.frameTransform};
    if (model.originalLayout && group[0].flowFrame.wrap)
      model.originalLayout.wrap=group[0].flowFrame.wrap;
    if (model.originalLayout && group[0].flowSpacing)
      model.originalLayout.spacing=group[0].flowSpacing;
    if (writingMode==="horizontal-tb") {
      model.originalBaseline=first.glyphs?.[0]?.baseline ?? (h-first.matrix[5]);
      model.baselineOffset=model.originalBaseline-y;
    }
    const warning=src.find(o=>o.structureWarning)?.structureWarning;
    if (warning) model.structureWarning=warning;
    list.push({id:"placed-"+id,model,original:frameBoundsOnPage(model),reason:""});
    for (const o of group) indices.add(o.index);
  }
  return {list,indices};
}

// A scan of engineering paper can carry thousands of short vector strokes
// on top of the image. Do not create a tab stop for every background square.
// The explicit table tool can still access the complete original detection.
function automaticTables(objects, w, h, tables) {
  if (!tables.some(t => t.rows >= 20 && t.columns >= 20)) return tables;
  let paths = 0, labels = 0, scan = false;
  for (const o of objects) {
    if (o.type === "path") paths++;
    if (o.type === "text" && o.text?.trim()) labels++;
    if (o.type === "image") {
      const [l,b,r,t] = o.bounds;
      const width = Math.max(0,Math.min(w,r)-Math.max(0,l));
      const height = Math.max(0,Math.min(h,t)-Math.max(0,b));
      if (width*height >= w*h*.8) scan = true;
    }
  }
  if (!scan) return tables;
  return tables.filter(t => {
    if (!(t.rows>=20 && t.columns>=20) || t.cells.length<400 ||
        paths < t.cells.length*3 || labels > t.cells.length*.05 || !t.bounds) return true;
    const [x,y,r,b] = t.bounds, pitch = (r-x)/t.columns;
    if (r-x<w*.8 || b-y<h*.8 || pitch<=0 ||
        Math.abs((b-y)/t.rows-pitch)>pitch*.08) return true;
    let squares=0;
    for (const {bounds:[l,u,a,d]} of t.cells) {
      if (Math.abs(a-l-pitch)<pitch*.12 && Math.abs(d-u-pitch)<pitch*.12) squares++;
    }
    return squares < t.cells.length*.85;
  });
}

export function pageCandidates(objects, w, h, regions = [], tables = [], {includeGrids=false} = {}) {
  if (!includeGrids) tables = automaticTables(objects,w,h,tables);
  const bitmapRows = bitmapTextRows(objects, w, h);
  const placed=placedParagraphs(objects,w,h);
  // PDF font size is in text space; Office PDFs often use 280pt with a 0.05 CTM.
  // Baseline / grouping thresholds must use its effective page-space size.
  objects = objects.map((o) => {
    if (o.type !== "text") return o;
    // A negative Tf reverses both axes of the text rendering matrix.
    // Keep the same glyph origins, and express its sign as a half-turn
    // before grouping. The native source and its signature stay unchanged.
    const negative = o.size < 0, matrix = o.matrix.slice();
    if (negative) for (let k = 0; k < 4; k++) matrix[k] = -matrix[k];
    if (!o.verticalMetrics && o.glyphs?.length && !matrix[1] && !matrix[2]) {
      matrix[4] = isRtl(o)
        ? o.glyphs.reduce((x,g) => Math.min(x,g.originX), o.glyphs[0].originX)
        : o.glyphs[0].originX;
      matrix[5] = h - o.glyphs[0].baseline;
    }
    return {
      ...o, matrix,
      flowEditable: o.bitmapText || placed.indices.has(o.index) ? false : o.flowEditable,
      size: Math.abs(o.size) * textHeightScale(matrix),
      ...(negative && {charSpacing: -(o.charSpacing || 0), wordSpacing: -(o.wordSpacing || 0)}),
    };
  });
  const objectByIndex = new Map(objects.map((o) => [o.index, o]));
  const accents = new Map();
  for (const o of objects) {
    const base = o.rtlBase == null ? null : objectByIndex.get(o.rtlBase);
    if (base?.flowEditable && base.rtlMark === o.index && o.flowEditable) {
      o.matrix[5] = base.matrix[5];
      accents.set(o.index, base);
    }
  }
  for (const index of diagramMarkers(objects)) objectByIndex.get(index).flowEditable=false;
  markMarginalOutlines(objects,h);
  markPrintLabels(objects,w,h);
  markVerticalColumns(objects);
  const sortedObstacles = objects
    .map((o) => ({ o, b: topBounds(o, h) }))
    .sort((a, b) => a.b[1] - b.b[1]);
  let lineObstacles;
  // Establish gutters from reconstructed lines, never from style fragments.
  // Repeated full lines crossing a proposed cut disprove a page-wide column.
  // A raised accent overlapping the letter by more than the normal
  // side bearing would otherwise supply a false, single-glyph column.
  const lines = horizontalRows(accents.size ? objects.filter(o => !accents.has(o.index)) : objects, h);
  const outlineCells = outlineTableCells(objects, lines, w, h);
  const rowByIndex = new Map(
    lines.flatMap((row) => row.parts.map((p) => [p.o.index, row])),
  );
  for (const [index, base] of accents) rowByIndex.set(index, rowByIndex.get(base.index));
  // A gutter elsewhere on the page can begin halfway through a paragraph.
  // If every physical row in one contiguous tagged segment overlaps the
  // same x interval, keep one lane across that boundary. Real side-by-side
  // columns do not share such an interval.
  const taggedLanes = new Map();
  for (const o of objects) {
    if (o.structureParagraph == null || !o.flowEditable || !o.text?.trim()) continue;
    // A dot leader can sit several spaces after the end of the label.
    // Keep it in the paragraph, but do not infer a separate column from it.
    if (/^[.·…‥。．\s]{3,}$/u.test(o.text)) continue;
    const row = rowByIndex.get(o.index);
    const left = row?.u ?? o.bounds[0], right = row?.end ?? o.bounds[2];
    const lane = taggedLanes.get(o.structureParagraph) ?? {left, right};
    lane.left = Math.max(lane.left, left);
    lane.right = Math.min(lane.right, right);
    taggedLanes.set(o.structureParagraph, lane);
  }
  const lanes = [];
  for (const o of lines.filter(
    (o) => o.end - o.u > w * 0.14 && o.end - o.u < w * 0.48,
  )) {
    let lane = lanes.find((l) => Math.abs(l.x - o.u) < o.size * 2.5);
    if (!lane) {
      lane = { x: o.u, left: [], right: [], rows: [] };
      lanes.push(lane);
    }
    lane.left.push(o.u);
    lane.right.push(o.end);
    lane.rows.push(o);
  }
  const median = (a) => [...a].sort((a, b) => a - b)[Math.floor(a.length / 2)];
  const strong = lanes
    .filter((l) => l.left.length >= 3)
    .sort((a, b) => a.x - b.x);
  const cuts = strong.slice(1).flatMap((right, i) => {
    // Evidence is local to simultaneous body rows. Three spanning title lines
    // above a two-column article cannot erase its gutter.
    // Inline formula/style fragments can create several nested lanes inside
    // the left column. They must not hide the real body lane merely because
    // the closest fragment has fewer simultaneous rows than the whole column.
    const possible = strong.slice(0, i + 1).flatMap((left) => {
      const edge = median(left.right);
      if (edge >= median(right.left)) return [];
      const paired = left.rows.filter((a) =>
        right.rows.some(
          (b) =>
            Math.abs(a.base - b.base) <=
              Math.max(1, Math.min(a.size, b.size) * 0.3) &&
            b.u - a.end >= Math.max(3, Math.min(a.size, b.size) * 0.8),
        ),
      );
      return paired.length >= 3 ? [{ edge, paired }] : [];
    });
    if (!possible.length) return [];
    const nearestEdge = Math.max(...possible.map((p) => p.edge));
    const tolerance = Math.max(3, median(right.rows.map((r) => r.size)) * 0.8);
    const { edge, paired } = possible
      .filter((p) => nearestEdge - p.edge <= tolerance)
      .sort((a, b) => b.paired.length - a.paired.length || b.edge - a.edge)[0];
    const x = (edge + median(right.left)) / 2;
    return [
      {
        x,
        top: Math.min(...paired.map((r) => r.base - r.size * 2)),
        bottom: Math.max(...paired.map((r) => r.base + r.size * 2)),
      },
    ];
  });
  const cellObjects = new Map();
  const allCells = tables.flatMap((t) =>
    t.cells.map((c) => ({ ...c, tableId: t.id })),
  );
  const cellIndex = new PageSpatialIndex(allCells,c=>c.bounds);
  // A reflowed title can extend into a detected table. Never split a
  // verified saved paragraph between the title and the cell below it.
  const crossCell = new Set();
  if (allCells.length) {
    const savedGroups = new Map();
    for (const o of objects) {
      if (o.flowGroup == null || !o.flowEditable || o.type !== "text") continue;
      if (!savedGroups.has(o.flowGroup)) savedGroups.set(o.flowGroup, []);
      savedGroups.get(o.flowGroup).push(o);
    }
    for (const [key, group] of savedGroups) {
      if (group.length < 2) continue;
      const cells = new Set(group.map(o => {
        const [x0, y0, x1, y1] = topBounds(o, h);
        const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
        return cellIndex.search([x, y, x, y])[0]?.id;
      }));
      if (cells.size > 1 && savedParagraph(group.sort((a,b) => a.index - b.index)))
        crossCell.add(key);
    }
  }
  // Keep those saved groups out of both ownership and grid evidence.
  // A caption that wraps into a cell must not disqualify its real contents.
  const textObjects = objects.filter(o=>o.type==='text'&&o.text?.trim()&&!crossCell.has(o.flowGroup));
  let textIndex;
  const indexForText = () => textIndex ??= new PageSpatialIndex(textObjects, o => topBounds(o,h));
  // A detector rectangle is not proof of a cell. Multiple separated columns
  // on several baselines are an unsafe grid: expose the original row elements.
  const unsafe = new Set();
  const splitCells = new Set();
  const tagSegment = o => o.structureParagraph != null ? 'p' + o.structureParagraph :
    o.structureRange != null ? 'r' + o.structureRange : '';
  let markedOrder;
  function sourceOrder() {
    if (!markedOrder) {
      markedOrder = new Map();
      for (const o of objects) {
        if (o.type !== "text" || o.text?.trim() || o.omittedTaggedInk)
          markedOrder.set(o.index, markedOrder.size);
      }
    }
    return markedOrder;
  }
  // A single PDF text object may paint several cells. Ownership is the whole
  // object: assigning it by its centre would hide its left-hand glyphs and
  // remove neighbouring cells on save. Keep that object as an original row.
  for (const o of textObjects) {
    const b = topBounds(o, h);
    const touched = cellIndex.search(b,1);
    if (touched.length > 1) for (const c of touched) unsafe.add(c.id);
  }
  for (const cell of allCells) {
    const overlapping = indexForText().search(cell.bounds);
    // Match the centre-based ownership test below, including punctuation
    // inside the one-point inset used only for row and grid evidence.
    const owners = overlapping.filter(o => {
      const b = topBounds(o, h);
      const x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2;
      return intersects(cell.bounds, [x, y, x, y]);
    });
    if (owners.length > 1) {
      // A geometrical cell may contain several tagged paragraphs, links
      // and independently attributed spans. Keep every logical range
      // selectable rather than discovering the overlap at save time.
      if (owners.some(o => tagSegment(o) !== tagSegment(owners[0]) ||
          o.flowGroup !== owners[0].flowGroup || o.tagEditProtection) || clipGroups(owners).length > 1)
        splitCells.add(cell.id);
      // A chart grid can be detected as a table. Two sets of tick labels
      // separated in the paint stream cannot be rewritten as one cell.
      if (owners.some(o => o.structureRange != null || o.detachedMarkedRange)) {
        const order = sourceOrder();
        const ranks = owners.filter(o => order.has(o.index)).map(o => order.get(o.index));
        if (ranks.some((rank, i) => i && rank !== ranks[i - 1] + 1)) splitCells.add(cell.id);
      }
      const first = textDirection(owners[0]);
      if (owners.some(o => o.formScope!==owners[0].formScope || !sameReadingDirection(textDirection(o), first))) {
        unsafe.add(cell.id);
        continue;
      }
    }
    const src = overlapping.filter(o => intersects(topBounds(o, h), cell.bounds, 1));
    const rows = horizontalRows(src, h);
    const multi = rows.filter((row, i) =>
      rows.some(
        (other, j) =>
          i !== j &&
          Math.abs(row.base - other.base) < Math.max(1, row.size * 0.25) &&
          Math.max(row.u, other.u) - Math.min(row.end, other.end) > row.size,
      ),
    );
    if (new Set(multi.map((row) => Math.round(row.base / 2))).size >= 2)
      unsafe.add(cell.id);
  }
  const cellList = allCells.filter(
    (c) =>
      !unsafe.has(c.id) && !splitCells.has(c.id) &&
      c.bounds[2] - c.bounds[0] >= 2 &&
      c.bounds[3] - c.bounds[1] >= 2,
  );
  const groups = new Map();
  const paragraphRight = new Map();
  const indexedRegions = regions.map((r, i) => ({ ...r, i }));
  const smallestFirst = [...indexedRegions].sort((a, b) => area(a.bounds) - area(b.bounds));
  const allowedCells=new Set(cellList.map(c=>c.id));
  for (const o of objects.filter((o) => o.type === "text" && o.flowEditable)) {
    const b = topBounds(accents.get(o.index) ?? o, h),
      x = (b[0] + b[2]) / 2,
      y = (b[1] + b[3]) / 2;
    const cell = cellIndex.search([x,y,x,y])[0];
    // A predefined vertical CMap already defines its own pen and advances.
    // Adjacent columns may use different W2 metrics or paint patterns.
    if (o.verticalMetrics && o.flowGroup == null && o.structureParagraph == null) {
      groups.set("vertical:" + o.index, [o]);
      continue;
    }
    if (cell && allowedCells.has(cell.id) && !crossCell.has(o.flowGroup)) {
      if (!cellObjects.has(cell.id)) cellObjects.set(cell.id, []);
      cellObjects.get(cell.id).push(o);
      continue;
    }
    if (o.flowGroup != null) {
      const key = `folio:${o.flowGroup}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
      continue;
    }
    if (cell && unsafe.has(cell.id)) {
      // A bad grid can still contain a verified, continuous paragraph.
      // Do not split its marked content at arbitrary physical baselines.
      const lane = taggedLanes.get(o.structureParagraph);
      const connected = lane && lane.left <= lane.right + 2;
      const row = connected ? "paragraph" : Math.round(o.matrix[5] / Math.max(1,o.size*.3));
      const key = `uncertain:${cell.id}:${o.formScope??""}:${tagSegment(o)}:${row}`;
      if (!groups.has(key)) groups.set(key, []);
      o.structureWarning = connected ? "表格边界不确定，按文档中的段落标签编辑" : "表格网格不确定，按原始行编辑";
      groups.get(key).push(o);
      continue;
    }
    let r = smallestFirst.find(
        (r) =>
          x >= r.bounds[0] &&
          x <= r.bounds[2] &&
          y >= r.bounds[1] &&
          y <= r.bounds[3],
      );
    if (!r && /^[·•▪●「『（(【“‘\s]+$/.test(o.text))
      r = indexedRegions.find(
          (r) =>
            r.kind === "text" &&
            y >= r.bounds[1] - 2 &&
            y <= r.bounds[3] + 2 &&
            r.bounds[0] - b[2] >= -o.size &&
            r.bounds[0] - b[2] < o.size * 3,
        );
    // In tables, no vertical aggregation across rows or cells.
    const physicalRow = rowByIndex.get(o.index);
    if (!cell && r?.kind !== "table" && outlineCells.has(physicalRow)) {
      const key = "outline-cell:" + physicalRow.parts[0].o.index;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
      continue;
    }
    const rowLeft = physicalRow?.u ?? b[0],
      rowRight = physicalRow?.end ?? b[2];
    const activeCuts = cuts.filter((c) => y >= c.top && y <= c.bottom);
    const lane = taggedLanes.get(o.structureParagraph);
    // A tagged paragraph may share a cell with a label or a second
    // paragraph. An unrelated page gutter must not split its punctuation
    // by the vertical centre of each glyph. Keep the cell in the group key.
    const column = lane && cell && splitCells.has(cell.id) && lane.left <= lane.right + 2
      ? "cell"
      : lane && !cell && r?.kind !== "table" && lane.left <= lane.right + 2
      ? (lane.column ??= activeCuts.filter((c) => x > c.x).length)
      : activeCuts.some(
      (c) => rowLeft < c.x - 2 && rowRight > c.x + 2,
    )
      ? "span"
      : activeCuts.filter((c) => x > c.x).length;
    if (o.structureOwner != null && o.structureParagraph != null && r?.kind !== "table") {
      // Separate editable segments can share a paragraph's measured column
      // width while keeping an intervening footnote and its own MCID intact.
      o.paragraphLane = `${o.structureOwner}:${column}`;
      paragraphRight.set(o.paragraphLane,
        Math.max(paragraphRight.get(o.paragraphLane) ?? 0, o.bounds[2]));
    }
    const key =
      (o.structureParagraph != null && r?.kind !== "table"
        ? `tag:${o.structureParagraph}`
        : r?.kind === "table"
        ? `${r.i}:${r.kind === "table" ? Math.round(o.matrix[5] / 3) : ""}`
        : "geometry") +
      ":" +
      column + ":" + (o.formScope??"") + ":" + tagSegment(o) +
      (cell && splitCells.has(cell.id) ? ":cell:" + cell.id : "");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }
  const barriers = objects.filter((o) => o.type === "path");
  let ruleIndex;
  function splitTaggedRules(group) {
    if (group.length < 2 || !barriers.length || group[0].structureParagraph == null ||
        group.some(o => o.flowGroup != null)) return [group];
    // A tagged paragraph may span visually separate fields. A producer
    // can paint the separating rule before the entire text object.
    const parts = [[group[0]]];
    for (let i = 1; i < group.length; i++) {
      const a = group[i - 1], b = group[i];
      const above = rowByIndex.get(a.index), below = rowByIndex.get(b.index);
      const size = Math.max(a.size, b.size);
      if (above && below && above !== below && a.matrix[5] - b.matrix[5] > 2 * size) {
        const left = Math.max(above.u, below.u), right = Math.min(above.end, below.end);
        const bottom = b.bounds[3] + size * .3, top = a.bounds[1] - size * .3;
        if (right - left > size && top > bottom) {
          ruleIndex ??= new PageSpatialIndex(barriers, o => o.bounds);
          if (ruleIndex.search([left, bottom, right, top]).some(({bounds: [x,y,r,t]}) =>
            r - x >= size * 3 && t - y <= size * .25 && y >= bottom && t <= top &&
            x <= left + size * .4 && r >= right - size * .4)) parts.push([]);
        }
      }
      parts.at(-1).push(b);
    }
    return parts;
  }
  function contiguousMarkedRuns(c) {
    return splitInterleavedRange(c, objectByIndex, sourceOrder(), h, barriers);
  }
  let candidates = [...groups.values()].flatMap(clipGroups).flatMap(splitTaggedRules).flatMap((g) => {
    const cs = paragraphCandidates(g, h, barriers);
    if (g[0].structureRange != null && g[0].flowGroup == null) {
      return cs.flatMap(contiguousMarkedRuns);
    }
    if (!cs.length || cs.some(c => !sameReadingDirection(c, cs[0]))) return cs;
    // A tag can survive editing even when its physical lines have rewrapped.
    // Verified saved text and source order take precedence over X/Y sorting:
    // a short first line can start entirely to the right of its continuation.
    if (g[0].flowGroup != null) {
      const src = [...g].sort((a, b) => a.index - b.index);
      const saved = savedParagraph(src);
      if (saved) {
        return [{
          ...cs[0],
          ...mergeCandidates(cs, w, h),
          text: saved.text,
          hardLineBreaks: true,
          lineStarts: [0],
          savedSoftBreaks: saved.softBreaks,
          sources: src.map((o) => ({ index: o.index, signature: o.signature })),
        }];
      }
    }
    if (cs.length > 1 && g[0].structureParagraph != null && g.every(o => o.structureParagraph === g[0].structureParagraph)) {
      // The native tag-tree owner certifies one logical paragraph. Keep its
      // physical lines as soft wraps even when per-glyph ink boxes vary.
      const merged = mergeCandidates(cs, w, h);
      return [{ ...cs[0], ...merged, lineStarts: [0, ...Array.from(merged.text.matchAll(/\n/g), m => m.index + 1)], hardLineBreaks: false }];
    }
    return cs;
  });
  // Tagged paragraphs can include a different language or a footnote
  // between two runs in the same visual column. Keep the intervening text
  // in place even when all three fragments share the same block owner.
  candidates = candidates.flatMap(c => {
    const first = objectByIndex.get(c.sources[0]?.index);
    if ((first?.structureParagraph != null || first?.detachedMarkedRange) && first.flowGroup == null)
      return contiguousMarkedRuns(c);
    return splitCrossingLabels(c, objectByIndex, indexForText, h, barriers);
  });
  // An unlabelled space can have an advance and a review code but no
  // painted area. Do not offer an empty OCR target. Preserve such slots
  // inside a real paragraph, where they still affect following positions.
  candidates = candidates.filter(c => !c.sources.length || !c.sources.every(s => {
    const o = objectByIndex.get(s.index);
    return o?.glyphs?.[0]?.reviewKey && (o.bounds[2] <= o.bounds[0] || o.bounds[3] <= o.bounds[1]);
  }));
  // Native deletion now preserves advances inside shared BT groups; never merge columns by BT identity.
  candidates = candidates.map((c, i) => {
    const cs = [c];
    const m = mergeCandidates(cs, w, h);
    // Geometry supplies physical wraps; only persisted logical metadata proves
    // which newlines were soft before saving. Legacy files stay conservative.
    if (Array.isArray(c.savedSoftBreaks)) m.softBreaks = [...c.savedSoftBreaks];
    const src = m.sources
      .map((s) => objectByIndex.get(s.index))
      .filter(Boolean);
    const lineAxis = m.writingMode?.startsWith("vertical") ? 4 : 5;
    const bases = [
      ...new Set(src.map((o) => Math.round(o.matrix[lineAxis] * 10) / 10)),
    ].sort((a, b) => b - a);
    const gaps = bases
      .slice(1)
      .map((b, i) => bases[i] - b)
      .filter((v) => v > m.size * 0.65 && v < m.size * 3)
      .sort((a, b) => a - b);
    m.size = src[0].size;
    m.lineHeight = gaps.length
      ? Math.max(1, Math.min(3, gaps[Math.floor(gaps.length / 2)] / m.size))
      : 1.4;
    const fill = src.find((o) => o.fill)?.fill;
    if (fill)
      m.color =
        "#" +
        fill
          .slice(0, 3)
          .map((v) => Math.round(v).toString(16).padStart(2, "0"))
          .join("");
    m.text = cs.length === 1 ? cs[0].text : m.text;
    m.engine = "story";
    m.schema = 2;
    const selected = new Set(m.sources.map((s) => s.index));
    let reason = "";
    const original = { ...m.frame };
    const firstBase = Math.max(...src.map((o) => o.matrix[5]));
    const lastBase = Math.min(...src.map((o) => o.matrix[5]));
    const originX = Math.min(...src.map((o) => o.matrix[4]));
    const rtl = m.direction === "rtl";
    const right = Math.max(...src.map((o) => rtl ? o.bounds[2] : paragraphRight.get(o.paragraphLane) ?? o.bounds[2]));
    m.frame.x = Math.max(0, originX);
    // A diagram's dot or tick can be smaller than one point. Maintain the
    // source anchor and font size while meeting the editor's frame minimum.
    m.frame.width = Math.max(1, Math.min(
      w - m.frame.x,
      Math.max(m.size * 2, right - m.frame.x),
    ));
    // Story uses a line box, while PDF bounds describe ink only.
    m.frame.y = Math.max(0, h - firstBase - m.size * (m.lineHeight / 2 + 0.3));
    m.frame.height = Math.max(
      10,
      firstBase - lastBase + m.size * m.lineHeight + 1,
    );
    // PDF ink ends at the final outline, not at a text-box boundary. Leave a
    // small amount of measured free space for single-line corrections so a
    // wider letter doesn't wrap a whole word. Do this only when inferring the
    // initial frame; keep table widths and any subsequent user sizing exact.
    const numeric = src.length === 1 && numericLabel.test(m.text.trim());
    if (
      bases.length === 1 && !m.rotation && !m.writingMode?.startsWith("vertical") &&
      m.align === "left" && !m.text.includes("\n") && (numeric || /\p{L}/u.test(m.text)) &&
      right <= Math.max(...src.map(o => o.bounds[2])) + 0.1 &&
      !src.some(o => o.cell || o.flowGroup != null ||
        o.structureOwner != null || o.structureParagraph != null)
    ) {
      const edge = m.frame.x + m.frame.width;
      // A clipped label may still have room for a wider glyph. Intersect
      // every run's clip before testing the empty strip for neighbours.
      // Tabular digits need only a small allowance for side bearings.
      const clipped = !numeric && src.some(o => o.clipBounds?.length);
      const room = Math.min(m.size * (numeric ? 0.3 : 1),
        Math.max(clipped ? m.size * 0.65 : 0, m.frame.width * 0.12));
      let limit = Math.min(w - 2, edge + room);
      let top=m.frame.y, bottom=top+m.frame.height;
      for (const o of src) for (const clip of o.clipBounds || []) {
        if (!Array.isArray(clip) || clip.length !== 4 || !clip.every(Number.isFinite) ||
            clip[0] > m.frame.x || clip[1] >= clip[3]) { limit = edge; break; }
        limit = Math.min(limit, clip[2]);
        top=Math.max(top,h-clip[3]);
        bottom=Math.min(bottom,h-clip[1]);
      }
      if (limit > edge && bottom > top) {
        lineObstacles ||= new PageSpatialIndex(objects, o => topBounds(o, h));
        const strip = [edge - 0.1, top, limit + 2, bottom];
        for (const o of lineObstacles.search(strip)) {
          if (!selected.has(o.index) && !emptyTextInk(o)) limit = Math.min(limit, o.bounds[0] - 2);
        }
        for (const cell of cellIndex.search(strip)) limit = Math.min(limit, cell.bounds[0] - 2);
        if (limit > edge) m.frame.width = limit - m.frame.x;
      }
    }
    if (rtl && !m.rotation && !m.writingMode?.startsWith("vertical")) {
      // The first logical glyph sits on the right. Keep that edge fixed,
      // and only lend the editor verified empty space to the left.
      const left = Math.min(originX, ...src.map(o => o.bounds[0]));
      let limit = Math.max(0,left - Math.max(m.size * 2, (right-left) * .3));
      const strip = [limit, h-firstBase-m.size*.7, left, h-lastBase+m.size*.2];
      lineObstacles ||= new PageSpatialIndex(objects, o => topBounds(o, h));
      for (const o of lineObstacles.search(strip)) {
        if (!selected.has(o.index) && !emptyTextInk(o)) limit = Math.max(limit,o.bounds[2]+1);
      }
      for (const o of src) for (const clip of o.clipBounds || [])
        if (clip) limit = Math.max(limit,clip[0]);
      m.frame.x = Math.max(0, Math.min(left,limit));
      m.frame.width = Math.max(1, Math.min(w,right) - m.frame.x);
    }
    m.firstIndent = rtl ? 0 : Math.max(
      0,
      Math.min(
        ...src
          .filter((o) => Math.abs(o.matrix[5] - firstBase) < 1)
          .map((o) => o.matrix[4]),
      ) - m.frame.x,
    );
    // Give typing room down to the next paragraph, rule, figure or page edge.
    const x0 = m.frame.x,
      x1 = x0 + m.frame.width,
      top = m.frame.y;
    let bottom = Math.min(
      h - 12,
      top + Math.max(m.frame.height, m.size * m.lineHeight),
    );
    let limit = h - 12;
    let lo = 0,
      hi = sortedObstacles.length;
    const threshold = h - lastBase + m.size * 0.18;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sortedObstacles[mid].b[1] < threshold) lo = mid + 1;
      else hi = mid;
    }
    for (let j = lo; j < sortedObstacles.length; j++) {
      const { o, b } = sortedObstacles[j];
      if (b[1] >= limit) break;
      if (selected.has(o.index) || b[2] <= x0 + 1 || b[0] >= x1 - 1) continue;
      limit = Math.min(limit, b[1] + m.size * 0.55);
      break;
    }
    bottom = Math.max(bottom, Math.min(limit, top + m.frame.height + m.size));
    m.frame.height = Math.max(10, Math.min(limit - top, bottom - top));
    if (m.writingMode?.startsWith("vertical") || m.rotation) {
      m.frame = {
        ...c.frame,
        width: Math.max(1, m.size * 2, c.frame.width),
        height: Math.max(1, m.size * 2, c.frame.height),
      };
    }
    if (src.length && src.every(o=>o.verticalMetrics) &&
        src.every(o=>Math.abs(o.matrix[4]-src[0].matrix[4])<.01 && Math.abs(o.size-m.size)<.01)) {
      const ordered = [...src].sort((a,b)=>a.index-b.index);
      const left = Math.min(...src.map(o=>o.bounds[0]));
      const top = h-Math.max(...src.map(o=>o.bounds[3]));
      const end = h-Math.min(...src.map(o=>o.bounds[1]));
      const margin = Math.max(1, ...src.map(o=>(o.strokeWidth || 0)/2));
      m.frame = {
        x:left-margin, y:top-margin,
        width:Math.max(...src.map(o=>o.bounds[2]))-left+2*margin,
        height:end-top+2*margin,
      };
      Object.assign(original,m.frame);
      m.firstIndent = 0;
      m.verticalSource = {
        x:ordered[0].matrix[4], y:h-ordered[0].matrix[5],
        values:Object.assign({},...ordered.map(o=>o.verticalMetrics.values)),
        default:ordered[0].verticalMetrics.default,
      };
    }
    // A display numeral or initial can rise above the line box computed
    // from the first run. Include existing ink in the inferred frame,
    // without shifting the baseline or taking space from the next line.
    if (!m.rotation && !m.writingMode?.startsWith("vertical") &&
        src.some(o => o.size > m.size*1.4)) {
      const top = Math.max(0, h-Math.max(...src.map(o => o.bounds[3])));
      if (top < m.frame.y) {
        m.frame.height += m.frame.y-top;
        m.frame.y = top;
      }
    }
    restoreBidiFrame(m, src);
    sourceStyles(m, src);
    if (m.rotation % 90 && !m.originalLayout?.glyphs?.length)
      m.directionSupported = false;
    if (src[0].verticalColumn && m.originalLayout) {
      const gs = m.originalLayout.glyphs;
      for (let i = 1; i + 1 < gs.length; i++) {
        const g = gs[i];
        if (!g.synthetic || g.text !== " ") continue;
        const a = gs[i - 1], b = gs[i + 1];
        const baseline = (a.baseline + b.baseline) / 2;
        // sourceStyles interpolates missing spaces along a horizontal line.
        // These unpainted slots instead lie between two vertical origins.
        Object.assign(g, { x: a.x, y: baseline - m.size, w: 0, h: m.size,
          originX: a.originX, baseline });
      }
    }
    const warning = src.find(o => o.structureWarning)?.structureWarning;
    if (warning) m.structureWarning = warning;
    if (!m.writingMode?.startsWith("vertical"))
      m.originalBaseline = h - firstBase;
    m.baselineOffset =
      m.originalBaseline != null ? m.originalBaseline - m.frame.y : undefined;
    return { id: "page-paragraph-" + i, model: m, original, reason };
  });
  const cellStyles = [];
  for (const cell of cellList) {
    const occupants = [...(cellObjects.get(cell.id) || [])].sort(
      (a, b) => a.index - b.index,
    );
    // A spreadsheet can leave a separate blank text show in the original
    // cell after a paragraph edit. It must not invalidate the saved reading
    // order or become part of the next edit. Require exact ownership of all
    // nonblank text and a complete match against the stored paragraph.
    const group = occupants.find(o => o.text?.trim())?.flowGroup;
    let src = occupants;
    if (group != null && occupants.some(o => o.flowGroup !== group) &&
        occupants.every(o => o.flowGroup === group || /^\s+$/u.test(o.text))) {
      const owned = occupants.filter(o => o.flowGroup === group);
      if (savedParagraph(owned)) src = owned;
    }
    if (
      src.length === 0 &&
      indexForText().search(cell.bounds, 1).some(
        (o) => o.type === "text" && intersects(topBounds(o, h), cell.bounds, 1),
      )
    )
      continue;
    const parts = paragraphCandidates(src, h);
    let m = parts.length
      ? mergeCandidates(parts, w, h)
      : {
          text: "",
          sources: [],
          pageWidth: w,
          pageHeight: h,
          size: 10,
          lineHeight: 1.2,
          paragraphGap: 0,
          columns: 1,
          gap: 0,
          align: "left",
          color: "#202020",
          font: "sans",
        };
    const saved = savedParagraph(src);
    if (saved) {
      m.text = saved.text;
      m.softBreaks = saved.softBreaks;
      m.lineStarts = [0];
      m.sources = src.map((o) => ({ index: o.index, signature: o.signature }));
    }
    const [x, y, r, b] = cell.bounds,
      pad = Math.min(2, (r - x) / 10, (b - y) / 10);
    m.frame = {
      x: x + pad,
      y: y + pad,
      width: r - x - pad * 2,
      height: b - y - pad * 2,
    };
    m.lineHeight = 1.15;
    m.firstIndent = 0;
    m.engine = "story";
    m.schema = 3;
    if (src.length) {
      const left = Math.min(...src.map((o) => o.bounds[0])),
        right = Math.max(...src.map((o) => o.bounds[2]));
      const centerError = Math.abs((left + right) / 2 - (x + r) / 2);
      m.align =
        centerError < Math.max(2, (r - x) * 0.12)
          ? "center"
          : Math.abs(right - r) < 3 && left - x > 8
            ? "right"
            : "left";
      const firstBase = Math.max(...src.map((o) => o.matrix[5]));
      m.frame.y = Math.max(
        y + pad,
        Math.min(
          b - Math.min(11, b - y - pad),
          h - firstBase - m.size * (m.lineHeight / 2 + 0.3),
        ),
      );
      m.frame.height = Math.max(1, b - m.frame.y - pad);
    }
    m.cell = { ...cell };
    const fill = src.find((o) => o.fill)?.fill;
    if (fill)
      m.color =
        "#" +
        fill
          .slice(0, 3)
          .map((v) => Math.round(v).toString(16).padStart(2, "0"))
          .join("");
    sourceStyles(m, src);
    cellStyles.push({
      model: m, source: src.length===1 ? src[0] : null,
      rowKey: cell.tableId + ":" + cell.row,
      columnKey: cell.tableId + ":" + cell.column,
    });
    candidates.push({
      id: cell.id,
      model: m,
      original: { x, y, width: r - x, height: b - y },
      reason: "",
    });
  }
  styleBlankCells(cellStyles);
  candidates.push(...bitmapRows,...placed.list);
  return candidates.sort((a, b) =>
    a.model.writingMode?.startsWith("vertical") &&
    a.model.writingMode === b.model.writingMode
      ? (a.model.writingMode === "vertical-rl" ? -1 : 1) *
          (a.original.x - b.original.x) || a.original.y - b.original.y
      : a.original.y - b.original.y || a.original.x - b.original.x,
  );
}

// Vertical spatial buckets limit each obstacle query to nearby glyphs on dense pages.
export function flowConflicts(
  model,
  objects,
  edits,
  page,
  ownId,
  glyphs = null,
) {
  const ids = new Set(model.sources.map((s) => s.index)),
    conflicts = rubyConflicts(model, objects, glyphs);
  const inkBox = (g) => [g.x, g.y + g.h * 0.13, g.x + g.w, g.y + g.h * 0.87];
  const ink = (glyphs || [])
    .filter((g) => g.w > 0.05)
    .map(inkBox)
    .sort((a, b) => a[1] - b[1]);
  const bucketHeight = 24,
    buckets = new Map();
  for (const g of ink)
    for (
      let y = Math.floor(g[1] / bucketHeight);
      y <= Math.floor(g[3] / bucketHeight);
      y++
    ) {
      if (!buckets.has(y)) buckets.set(y, []);
      buckets.get(y).push(g);
    }
  // Chart grid lines and underlines often intersect the source text. Compare
  // each hit, not the paragraph bounds, so new crossings are still reported.
  const original=model.originalLayout;
  const sourceInk = original && displayGlyphs(original, original.glyphs)?.filter(
    (g) => g.w > 0.05 && g.h > 0.05,
  );
  let priorInk;
  const key = (box) => box.map((v) => Math.round(v * 1000)).join(",");
  const retained = (g) => {
    if (!sourceInk?.length) return false;
    priorInk ??= new Set(sourceInk.filter((s) => !s.synthetic).map((s) => key(inkBox(s))));
    return priorInk.has(key(g));
  };
  const touches = (box, ignoreRetained = false) => {
    if (!glyphs) return intersects(frameBounds(frameBoundsOnPage(model)), box, 1);
    for (
      let y = Math.floor(box[1] / bucketHeight);
      y <= Math.floor(box[3] / bucketHeight);
      y++
    )
      if ((buckets.get(y) || []).some((g) =>
        intersects(g, box, 0.65) && (!ignoreRetained || !retained(g))))
        return true;
    return false;
  };
  const removed = new Set(
    edits
      .filter((e) => e.page === page && e.type === "flow")
      .flatMap((e) => (e.sources || []).map((s) => s.index)),
  );
  for (const e of edits.filter((e) => e.page === page && e.id !== ownId)) {
    if (e.index != null && ids.has(e.index))
      conflicts.push({
        kind: "source",
        bounds: frameBounds(frameBoundsOnPage(model)),
        message: "这段文字已有对象修改，请先撤销该对象修改",
      });
    if (e.type === "flow" && e.model) {
      // Frame overlap is harmless. Persisted ink geometry is the authoritative obstacle.
      const boxes = e.ink?.map((g) => [
        g.x,
        g.y + g.h * 0.13,
        g.x + g.w,
        g.y + g.h * 0.87,
      ]) || [frameBounds(frameBoundsOnPage(e.model))];
      const b = boxes.find((box) => touches(box));
      if (b)
        conflicts.push({
          kind: "text",
          bounds: b,
          message: "文字与已编辑段落发生遮挡",
        });
    }
  }
  const firstSource = Math.min(...ids),
    lastSource = Math.max(...ids);
  const originalInkBox = sourceInk?.length
    ? [
        Math.min(...sourceInk.map((g) => g.x)),
        Math.min(...sourceInk.map((g) => g.y)),
        Math.max(...sourceInk.map((g) => g.x + g.w)),
        Math.max(...sourceInk.map((g) => g.y + g.h)),
      ]
    : null;
  const inside = (g, b) =>
    g.x >= b[0] - 0.5 &&
    g.y >= b[1] - 0.5 &&
    g.x + g.w <= b[2] + 0.5 &&
    g.y + g.h <= b[3] + 0.5;
  for (const o of objects) {
    if (ids.has(o.index) || removed.has(o.index)) continue;
    const box = topBounds(o, model.pageHeight);
    // Text already painted over background artwork must remain editable.
    // Require source paint order and full containment of the original ink;
    // Unknown, truncated or text-bearing Forms remain obstacles.
    const artwork =
      o.type === "image" ||
      (o.type === "form" &&
        o.nestedContent?.text === 0 &&
        o.nestedContent.truncated === false);
    const backgroundImage =
      artwork &&
      ids.size > 0 &&
      o.index < firstSource &&
      sourceInk?.length &&
      sourceInk.every(
        (g) =>
          g.x >= box[0] - 0.5 &&
          g.y >= box[1] - 0.5 &&
          g.x + g.w <= box[2] + 0.5 &&
          g.y + g.h <= box[3] + 0.5,
      );
    // A text-free watermark after every source remains after the replacement.
    // Existing overlap may be retained only within the old ink envelope;
    // entering a new region, interleaved Forms and unknown content still warn.
    const retainedWatermark =
      o.type === "form" &&
      artwork &&
      o.index > lastSource &&
      originalInkBox &&
      glyphs?.length &&
      sourceInk.some((g) =>
        intersects([g.x, g.y, g.x + g.w, g.y + g.h], box, 0.5),
      ) &&
      glyphs
        .filter((g) => g.w > 0.05 && g.h > 0.05)
        .every((g) => inside(g, originalInkBox));
    if (o.type === "text" && o.text?.trim() && touches(box))
      conflicts.push({
        kind: "text",
        bounds: box,
        message: "文字与邻近正文发生遮挡，可接续段落或调整字号",
      });
    if (
      ["image", "form"].includes(o.type) &&
      !backgroundImage &&
      !retainedWatermark &&
      touches(box)
    )
      conflicts.push({
        kind: "image",
        bounds: box,
        message: "文字进入图片或复合对象区域",
      });
    if (
      o.type === "path" &&
      Math.min(box[2] - box[0], box[3] - box[1]) < 3 &&
      touches(
        [box[0] - 0.5, box[1] - 0.5, box[2] + 0.5, box[3] + 0.5],
        ids.size > 0 && Number.isInteger(o.index) &&
          (o.index < firstSource || o.index > lastSource),
      )
    )
      conflicts.push({
        kind: "rule",
        bounds: box,
        message: "文字跨过表格边框或分隔线",
      });
  }
  return conflicts;
}
export function checkFlowConflicts(...args) {
  const c = flowConflicts(...args);
  if (c.length) throw Error(c[0].message);
}
function emptyTextInk(object) {
  // Word PDFs retain positioned space-only text objects with zero ink bounds.
  // They are semantic content, but cannot obstruct expansion into blank space.
  // Unknown text and custom space glyphs with painted bounds remain obstacles.
  const b = object.bounds;
  return (
    object.type === "text" &&
    typeof object.text === "string" &&
    /^\s+$/u.test(object.text) &&
    b?.length === 4 &&
    b.every(Number.isFinite) &&
    (Math.abs(b[2] - b[0]) <= 0.01 || Math.abs(b[3] - b[1]) <= 0.01) &&
    (object.glyphs || []).every((g) => !(g.w > 0.01 && g.h > 0.01))
  );
}
export function growthLimit(model, objects, edits, page, ownId) {
  const f = model.frame;
  if (model.cell) return Math.max(f.height, model.cell.bounds[3] - 2 - f.y);
  const ids = new Set(model.sources.map((s) => s.index));
  const removed = new Set(
    edits
      .filter((e) => e.page === page && e.type === "flow")
      .flatMap((e) => (e.sources || []).map((s) => s.index)),
  );
  let bottom = model.pageHeight - 8;
  const consider = (b) => {
    if (
      b[0] < f.x + f.width - 1 &&
      b[2] > f.x + 1 &&
      b[1] >= f.y + f.height - 1
    )
      bottom = Math.min(bottom, b[1] + model.size * 0.08);
  };
  for (const o of objects)
    if (
      !ids.has(o.index) &&
      !removed.has(o.index) &&
      !emptyTextInk(o) &&
      (["text", "image", "form"].includes(o.type) ||
        (o.type === "path" &&
          Math.min(o.bounds[2] - o.bounds[0], o.bounds[3] - o.bounds[1]) < 3))
    )
      consider(topBounds(o, model.pageHeight));
  for (const e of edits)
    if (e.page === page && e.id !== ownId && e.model) {
      if (e.ink?.length)
        e.ink.forEach((g) => consider([g.x, g.y, g.x + g.w, g.y + g.h]));
      else consider(frameBounds(frameBoundsOnPage(e.model)));
    }
  return Math.max(f.height, Math.min(model.pageHeight - f.y, bottom - f.y));
}

export { createHitTester, hitGlyph, hitOffset } from "./flow-hit-test.mjs";

export function caretRect(glyphs, offset, model) {
  const next = glyphs.find((g) => g.start >= offset);
  const glyph = next?.start === offset ? next : glyphs.findLast((g) => g.end <= offset);
  if (glyph) {
    // Ink bounds describe a dot's paint, not the line's insertion caret.
    // Use the local font size and baseline, preserving genuine small text.
    const size =
      glyph.size ||
      model.runs?.find((r) => r.start <= glyph.start && r.end > glyph.start)
        ?.size ||
      model.size;
    if (glyph.vertical) {
      const after = (glyph !== next) !== (glyph.rotation === 270 && !glyph.topDown);
      return {
        x: glyph.x + (glyph.w - size) / 2,
        y: after ? glyph.y + glyph.h : glyph.y,
        w: size,
        h: size,
        vertical: true,
        line: glyph.line,
      };
    }
    const baseline = glyph.baseline ?? glyph.y + glyph.h;
    const reversed = glyph.rotation === 180;
    return {
      x: (glyph === next) !== (reversed || !!glyph.rtl) ? glyph.x : glyph.x + glyph.w,
      y: baseline - size * (reversed ? 0.15 : 0.85),
      h: size,
      line: glyph.line,
    };
  }
  return {
    x: model.frame.x + (model.direction === "rtl" ? model.frame.width : 0),
    y: model.frame.y,
    h: model.size * model.lineHeight,
    line: 0,
  };
}

export function horizontalLimit(model, objects, edits, page, ownId) {
  const f = model.frame,
    ids = new Set(model.sources.map((s) => s.index));
  let right = model.pageWidth - 8;
  const removed = new Set(
    edits
      .filter((e) => e.page === page && e.type === "flow")
      .flatMap((e) => (e.sources || []).map((s) => s.index)),
  );
  const consider = (b) => {
    if (
      b[1] < f.y + f.height - 1 &&
      b[3] > f.y + 1 &&
      b[0] >= f.x + f.width - 1
    )
      right = Math.min(right, b[0] - 2);
  };
  for (const o of objects)
    if (!ids.has(o.index) && !removed.has(o.index) && !emptyTextInk(o))
      consider(topBounds(o, model.pageHeight));
  for (const e of edits)
    if (e.page === page && e.id !== ownId && e.model)
      consider(frameBounds(frameBoundsOnPage(e.model)));
  return Math.max(f.width, right - f.x);
}
export function suggestGrowth(model, objects, regions, edits, page, id) {
  if (model.cell)
    return { direction: "down", reason: "单元格沿列宽换行，增加整行高度" };
  if (model.columns > 1)
    return { direction: "down", reason: "保留既有多栏宽度" };
  if (model.align === "right" || model.align === "center")
    return {
      direction: "fixed",
      reason: "保留原有居中或右对齐锚点，可手动选择扩展",
    };
  const f = model.frame,
    region = regions.find(
      (r) =>
        /title|heading/i.test(r.kind) && intersects(frameBounds(f), r.bounds),
    );
  const oneLine =
    !model.text.includes("\n") &&
    f.height < model.size * model.lineHeight * 2.1;
  const space = horizontalLimit(model, objects, edits, page, id) - f.width;
  if (
    oneLine &&
    space > model.size * 3 &&
    (region || model.text.length < 55) &&
    !/^\s*[\d.,%+-]+\s*$/.test(model.text)
  )
    return {
      direction: "right",
      reason: region
        ? "本地版式识别为标题，右侧留白充足"
        : "单行短文本，右侧留白充足",
    };
  return { direction: "down", reason: "保留当前段落宽度与阅读栏" };
}
