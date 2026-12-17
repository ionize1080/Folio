import test from "node:test";
import assert from "node:assert/strict";
import validation from "../flow-validation.cjs";
import { originalClip, fitEntry, fitClippedEdit } from "../src/fit-ink.mjs";
import { pageCandidates } from "../src/flow-page-model.mjs";
import { sourceStyles, textHeightScale } from "../src/flow-style.mjs";
import { editWarnings } from "../src/edit-warnings.mjs";
import { fastLayout } from "../src/fast-layout.mjs";
import { createHitTester, hitOffset, hitGlyph } from "../src/flow-hit-test.mjs";
import { visualCaretMove } from "../src/text-navigation.mjs";
import { textDirection } from "../src/flow-regions.mjs";

const model = {
  text: "Ab", pageWidth: 400, pageHeight: 600,
  frame: {x: 10, y: 30, width: 100, height: 19},
  size: 11, lineHeight: 1.2, align: "left", color: "#222222",
};
const sources = [{index: 1}, {index: 3}];
const inspection = {
  pageOrigin: [-17, 50],
  objects: [
    {index: 1, clipBounds: [[-10, 70, 195, 600], [-14, 62, 200, 627]]},
    {index: 2, clipBounds: [null]},
    {index: 3, clipBounds: [[-18, 80, 120, 622]]},
  ],
};
test("editor size limits include small CTM scales and large type", () => {
  for (const size of [0.00999999, 0.01, 1, 3.95, 150, 300, 1296, 1296.0001])
    assert.equal(validation.validateModel({...model,size}).size,size);
  for (const size of [-1, 0, 0.009, 1297, NaN, Infinity, "12"])
    assert.throws(() => validation.validateModel({...model,size}), /字号/);
});

test("intersect inherited rectangles in PDF user space before subtracting the CropBox", () => {
  assert.deepEqual(originalClip({sources},inspection),[7,30,137,550]);
  for (const index of [2,4])
    assert.equal(originalClip({sources:[...sources,{index}]},inspection),null);
  const other=structuredClone(inspection);
  other.objects[2].clipBounds=[[197,80,220,622]];
  assert.equal(originalClip({sources},other),null);
});

test("fit transforms PDF space, frames, styles and ink exactly once without mutating the draft", () => {
  const style = {size:12, charSpacing:1, strokeWidth:.4, horizontalScale:104};
  const glyph = {text:"A", x:12, y:32, w:6, h:12, baseline:42, originX:10, style};
  const entry={sources, fragment:"AA==", ink:[glyph], model:{
    ...model, originalBaseline:42, baselineOffset:12, runs:[style],
    fastLayout:{glyphs:[glyph]},
    originalLayout:{text:"Ab", frame:model.frame, glyphs:[glyph], settings:style},
  }};
  const before=structuredClone(entry);
  const result=fitEntry(entry,{scale:.5,dx:-3,dy:8,fragment:"AQ=="});
  assert.deepEqual(entry,before);
  assert.deepEqual(result.model.frame,{x:2,y:307,width:50,height:9.5});
  assert.equal(result.model.originalLayout.frame.x,2);
  assert.equal(result.model.originalBaseline,313);
  assert.equal(result.model.baselineOffset,6);
  assert.equal(result.model.size,5.5);
  assert.deepEqual(result.model.runs[0],{size:6,charSpacing:.5,strokeWidth:.2,horizontalScale:104});
  assert.equal(result.model.originalLayout.glyphs[0].style.size,6);
  assert.equal(result.ink[0].baseline,313);
  assert.equal(result.ink[0].originX,2);
  assert.equal(result.ink[0].w,3);
  assert.equal(result.fragment,"AQ==");
  assert(result.model.fittedInk);
  assert(!result.model.fastLayout);
});

test("fitted frames carry the adjusted glyphs, wrap and spacing metrics into a later edit", () => {
  const g={text:"b",start:1,end:2,x:34,y:32,w:7,h:12,baseline:42,originX:34,size:12};
  const a={x:34,y:32,h:12};
  const layout={version:1,text:"Ab",mappingComplete:true,glyphs:[g],anchors:[null,a,a],
    spacing:[1,2,0,7,12,115,1,1,5,-12],wrap:[1,7]};
  const entry={sources,fragment:"AA==",ink:[g],model:{...model,editedFrame:true,
    fastLayout:layout,originalLayout:{frame:model.frame,glyphs:[g],text:"Ab",wrap:[1,7]}}};
  const before=structuredClone(entry);
  const {model:fitted}=fitEntry(entry,{scale:.5,dx:-3,dy:8,fragment:"AQ=="});
  assert.deepEqual(entry,before);
  const fast=fitted.fastLayout;
  assert.deepEqual(fast.spacing,[1,2,0,3.5,6,115,1,1,2.5,-6]);
  assert.deepEqual(fast.wrap,[1,3.5]);
  assert.deepEqual(fitted.originalLayout.wrap,[1,3.5]);
  assert.deepEqual(fast.anchors[2],{x:14,y:308,h:6});
  assert.equal(fast.glyphs[0].originX,14);
  assert.equal(fast.glyphs[0].baseline,313);
  assert.equal(fast.glyphs[0].size,6);
  layout.text="Ax";
  assert.equal(fitEntry(entry,{scale:1,dx:2,dy:1}).model.fastLayout,undefined);
});

test("a changed page or declined resize keeps the original pending edit", async () => {
  const entry={sources,fragment:"AA==",model};
  let current=true, confirmations=0;
  const fit=async req=>{
    assert.deepEqual(req.clip,[7,30,137,550]);
    return {fitted:true,scale:.9,dx:2,dy:3,maximumShift:4,fragment:"AQ=="};
  };
  await assert.rejects(fitClippedEdit(entry,inspection,fit,async()=>false,()=>current),/草稿/);
  assert.equal(await fitClippedEdit(entry,inspection,fit,async()=>{
    current=false; return true;
  },()=>current),null);
  current=true;
  const tiny=await fitClippedEdit(entry,inspection,async()=>({
    fitted:true,scale:1,dx:.09,dy:0,maximumShift:.09,fragment:"AQ==",
  }),async()=>{confirmations++;return false;},()=>current);
  assert.equal(confirmations,0);
  assert.equal(tiny.model.frame.x,10.09);
  assert.equal(entry.model.frame.x,10);
});

function label(index,text,x,y,w,extra={}) {
  return {index,text,type:"text",size:10,flowEditable:true,editable:true,
    signature:String(index),fontKey:"test",fontName:"Regular",
    matrix:[1,0,0,1,x,y],bounds:[x,y-2,x+w,y+8],...extra};
}

test("scanned graph paper is quiet in text mode and still available to the table tool", () => {
  const cells=Array.from({length:400},(_,i)=>{
    const row=Math.floor(i/20), column=i%20, x=column*15, y=row*15;
    return {id:String(i),row,column,bounds:[x,y,x+15,y+15]};
  });
  const tables=[{id:"t",rows:20,columns:20,cells,bounds:[0,0,300,300]}];
  const strokes=Array.from({length:1600},(_,index)=>({type:"path",bounds:[1,1,3,3],index}));
  const objects=[...strokes,{type:"image",bounds:[0,0,300,300],index:1600}];
  const count=(oo,options)=>pageCandidates(oo,300,300,[],tables,options).filter(c=>c.model.cell).length;
  assert.equal(count(objects),0);
  assert.equal(count(objects,{includeGrids:true}),400);
  assert.equal(count(strokes),400);
  assert.equal(count(objects.slice(-10)),400);
  const labels=Array.from({length:31},(_,i)=>label(1700+i,"A",2+i%20*15,289-Math.floor(i/20)*15,6));
  assert.ok(count([...objects,...labels])>320);
});

test("blank cells inherit text insets and baseline without claiming a neighbour's glyphs", () => {
  const left = label(0,"ABC",40,500,25,{size:12,fill:[28,51,79,255],fontResolution:"standard"});
  const columns = [{id:"a",bounds:[30,66,200,132],row:0,column:0},
    {id:"b",bounds:[200,66,370,132],row:0,column:1}];
  const table = {id:"t",rows:1,columns:2,cells:columns,bounds:[30,66,370,132]};
  const blank = (o) => pageCandidates([o],400,600,[],[table]).find(c=>c.id==="b").model;
  const m=blank(left);
  assert.equal(m.size,12);
  assert.equal(m.fontKey,"test");
  assert.equal(m.frame.x,210);
  assert.equal(m.frame.y + m.baselineOffset,100);
  assert.equal(m.color,"#1c334f");
  assert.deepEqual(m.sources,[]);
  assert.deepEqual(m.runs,[]);
  assert.equal(m.originalLayout,undefined);
  assert.equal(blank({...left,fontResolution:"embedded"}).fontKey,undefined);
  assert.equal(blank({...left,fontName:"Symbol"}).size,10);
});

test("mixed Latin and Chinese baselines stay in reading order without an invented gutter", () => {
  const objects = [];
  for (let r=0; r<5; r++) {
    const base=500-16*r;
    for (const [text,x,width,offset] of [
      ["每个字有",30,40,0], ["K",73,7,.283], ["位信息码和",83,50,0],
      ["R",136,7,.283], ["位校验码",146,40,0],
    ]) objects.push(label(objects.length,text,x,base+offset,width,
      {structureOwner:1,structureParagraph:1}));
  }
  const models = pageCandidates(objects,240,620).map(c=>c.model);
  assert.equal(models.length,1);
  assert.deepEqual(models[0].sources.map(s=>s.index), objects.map(o=>o.index));
  assert.equal(models[0].text.replace(/\s/g,""),"每个字有K位信息码和R位校验码".repeat(5));
});

test("sub-point diagram labels keep their size inside a valid editing frame", () => {
  const dot = label(0, ".", 42, 500, .09, {size: .35, bounds: [42,500,42.09,500.07]});
  const m = pageCandidates([dot],400,600)[0].model;
  assert.equal(m.size,.35);
  assert.equal(m.frame.x,42);
  assert.equal(m.frame.width,1);
  assert.doesNotThrow(() => validation.validateModel(m));
});

test("a label drawn over a previous line keeps its paint order without splitting unrelated prose", () => {
  const layout = (x, saved = false) => {
    const metadata = saved ? {flowGroup: 1, flowText: "One\nTwo"} : {};
    const objects = [
      label(0, "One", 40, 500, 32, metadata),
      label(1, "Key", x, 500, 25, {flowEditable: false, editable: false}),
      label(2, "Two", 40, 487, 32, metadata),
    ];
    return pageCandidates(objects,400,600).map(c => c.model.sources.map(s => s.index));
  };
  assert.deepEqual(layout(50), [[0], [2]]);
  assert.deepEqual(layout(220), [[0, 2]]);
  assert.deepEqual(layout(50,true), [[0, 2]]);
});

test("glyph variants in a single PDF text show survive UTF-16 styling and logical breaks", () => {
  for (const saved of [false, true]) {
    const text="A𑀑 AA", logical=saved?"A𑀑\nAA":text;
    const o=label(0,text,10,530,28,{
      fontSpans:[{start:0,fontKey:"base"},{start:4,fontKey:"caps"},{start:5,fontKey:"base"}],
      glyphs:Array.from(text,(ch,i)=>({text:ch,x:10+6*i,y:60,w:6,h:10,originX:10+6*i,baseline:70})),
      ...(saved?{flowText:logical,flowGroup:10}:{}),
    });
    const m=sourceStyles({...model,text:logical,sources:[{index:0}]},[o]);
    assert.deepEqual(m.runs.map(r=>[r.start,r.end,r.fontKey]),[[0,4,"base"],[4,5,"caps"],[5,6,"base"]]);
    assert.equal(m.originalLayout.glyphs.map(g=>g.text).join(""),logical);
    assert.deepEqual(m.originalLayout.glyphs.map(g=>g.style.fontKey),["base","base","base","caps","base"]);
  }
});

test("saved explicit spaces use their own rotated matrices without borrowing a neighbour's origin", () => {
  const text = "A  B";
  const objects = ["A  ", " ", " ", "B"].map((s,i) =>
    label(i,s,20+i*8,510+i*6,8,{flowText:text,flowGroup:7,textSpacingExplicit:true,
      matrix:[.8,.6,-.6,.8,20+i*8,510+i*6],
      glyphs:s.trim()?[{text:s.trim(),originX:20+i*8,baseline:90-i*6,x:19+i*8,y:78-i*6,w:12,h:10}]:[]}));
  const get = () => sourceStyles({...model,text,sources:objects.map(({index})=>({index}))},
    objects).originalLayout.glyphs;
  assert.deepEqual(get().map(g=>[g.originX,g.baseline]),[[20,90],[28,84],[36,78],[44,72]]);
  objects[2].flowGroup=8;
  assert.equal(get()[2].synthetic,true);
});

test("leading space runs retain the effective scale and a wide first gap after inverse rotation", () => {
  for(const scale of [.99999998987,1.000000056,1.125]){
    const text="  Ab";
    const objects=[" "," ","A","b"].map((s,i)=>{
      const x=[20,26,42,51][i];
      return label(i,s,x,540,7,{flowGroup:3,flowText:text,textSpacingExplicit:true,
        matrix:[scale,0,0,1,x,540],glyphs:s.trim()?[{text:s,originX:x,baseline:60,x,y:52,w:6,h:9}]:[]});
    });
    const m=sourceStyles({...model,text,size:10,frame:{x:20,y:45,width:46,height:19},
      sources:objects.map(({index})=>({index}))},objects);
    assert.equal(m.runs[0].start,0);
    assert.equal(m.runs[0].end,2);
    assert.equal(m.runs[0].horizontalScale,m.originalLayout.glyphs[0].style.horizontalScale);
    const result=fastLayout(m,()=>({width:6,fontKey:"test"}));
    assert.deepEqual(result.glyphs.map(g=>g.originX),[20,26,42,51]);
  }
});

test("rotated italic shear does not grow type on every edit, including a separate Tz",()=>{
  for(const scale of [.72,1,1.25])for(const angle of [0,.26,Math.PI/2,Math.PI]){
    const c=Math.cos(angle),s=Math.sin(angle);
    for(const shear of [0,.22,-.35]){
      const matrix=[scale*c,scale*s,c*shear-s,s*shear+c,50,500];
      assert.ok(Math.abs(textHeightScale(matrix)-1)<1e-10);
      const o=label(0,"Text",50,500,20,{matrix,italic:true,syntheticItalic:true});
      const item=sourceStyles({...model,text:"Text",sources:[{index:0}]},[o]);
      assert.ok(Math.abs(item.runs[0].horizontalScale-100*scale)<1e-9);
    }
  }
  const item=pageCandidates([label(0,"Book",50,500,20,{matrix:[1,0,.22,1,50,500],
    italic:true,syntheticItalic:true})],340,610)[0].model;
  assert.equal(item.size,10);
  assert.equal(item.runs[0].horizontalScale,100);
});

test("a single marked range with interleaved numeric columns keeps independent edit targets", () => {
  const objects = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      objects.push(label(objects.length, String(2000 + row * 10 + col), 40 + col * 55,
        500 - row * 14, 24, {structureRange: 0, textGroup: 2}));
    }
  }
  const models = pageCandidates(objects, 340, 610).map(c => c.model);
  assert.deepEqual(models.map(m => m.text).sort(), objects.map(o => o.text));
  assert.deepEqual(models.flatMap(m => m.sources.map(s => s.index)).sort((a,b) => a-b),
    objects.map(o => o.index));
  const prose = [label(0, "First line", 50, 500, 70, {structureRange: 1}),
    label(1, "   ", 121, 500, 5, {structureRange: 1}),
    label(2, "second line", 50, 486, 76, {structureRange: 1})];
  assert.equal(pageCandidates(prose, 340, 610).length, 1);
});

test("intervening marked content keeps its place between same-owner fragments", () => {
  const part = {structureParagraph: 0, structureOwner: 7};
  const objects = [
    label(0,"Earlier text",40,500,69,part),
    label(1,"؛",265,500,4,{structureParagraph:1,structureOwner:7}),
    label(2,"Later text",40,486,61,part),
  ];
  assert.deepEqual(pageCandidates(objects,340,610).map(c=>c.model.text).sort(),
    ["Earlier text","Later text","؛"]);
  objects[1].text=" ";
  const prose=pageCandidates(objects,340,610).map(c=>c.model);
  assert.equal(prose.length,1);
  assert.deepEqual(prose[0].sources.map(s=>s.index),[0,2]);
});

test("marked rows stay independent around chart rules and omitted printed ink", () => {
  for (const tag of [{structureRange:4},{detachedMarkedRange:true},{structureParagraph:2}]) {
    const a = label(0,"Earlier line",40,500,69,tag);
    const b = label(2,"following line",40,486,80,tag);
    const omitted = label(1,"", 40, 493, 50, {omittedTaggedInk:true, flowEditable:false});
    const rule = {type:"path", index:1, bounds:[36,493,155,494]};
    for (const between of [omitted, rule]) {
      const parts = pageCandidates([a,between,b],340,610).map(c=>c.model);
      assert.deepEqual(parts.map(m=>m.sources.map(s=>s.index)), [[0],[2]]);
    }
  }
});

test("a prepainted rule separates fields even when one tag owns both", () => {
  const tag = {structureParagraph:1};
  const rule = {type:"path",index:0,bounds:[25,473,157,474]};
  const lines = [label(1,"First field",40,500,62,tag),label(2,"Second field",40,440,73,tag)];
  assert.deepEqual(pageCandidates([rule,...lines],340,610).map(c=>c.model.text),
    ["First field","Second field"]);
  const underline = {...rule,bounds:[36,496,105,497]};
  assert.equal(pageCandidates([underline,...lines],340,610).length,1);
});

test("independent whitespace in a table does not reorder a saved paragraph", () => {
  const saved = {flowGroup: 4, flowText: "Peninsular Holdings\nLimited", flowSoftBreaks: [19]};
  const objects = [
    label(0, "Peninsular ", 40, 500, 54, saved),
    label(1, "Holdings", 149, 500, 44, saved),
    label(2, "Limited", 40, 486, 39, saved),
    label(3, " ", 100, 486, 4),
  ];
  const cell = {id: "cell", bounds: [30, 88, 215, 124], row: 0, column: 0};
  const table = {id: "t", rows: 1, columns: 1, bounds: cell.bounds, cells: [cell]};
  const models = pageCandidates(objects, 300, 600, [], [table]).map(c => c.model);
  assert.equal(models.length, 1);
  assert.equal(models[0].cell.id, cell.id);
  assert.equal(models[0].text, saved.flowText);
  assert.deepEqual(models[0].sources.map(s => s.index), [0, 1, 2]);
  assert.deepEqual(models[0].softBreaks, [19]);
  objects[3].text = "X";
  const updated = pageCandidates(objects, 300, 600, [], [table]).map(c => c.model);
  assert.equal(updated.filter(m => m.sources.some(s => s.index === 3)).length, 1);
});

test("tabular figures allow different digit bearings within the source clip and neighbour", () => {
  const edge = (clip, next) => {
    const objects = [label(0,"89,321",40,500,29,{structureRange:1,clipBounds:[clip]})];
    if (next) objects.push({type:"path",index:1,bounds:[next,485,next+1,510]});
    const {frame} = pageCandidates(objects, 340, 610)[0].model;
    return frame.x + frame.width;
  };
  assert.equal(edge([10,300,320,585]),72);
  assert.equal(edge([10,300,70,585]),70);
  assert.equal(edge([10,300,320,585],72),70);
  assert.equal(edge(null),69);
});

test("a marked table heading with two disjoint clips keeps both cells", () => {
  const objects = [
    label(0,"National",40,500,44,{structureRange:5, clipBounds:[[35,470,88,520]]}),
    label(1,"defense",40,486,38,{structureRange:5, clipBounds:[[35,470,88,520]]}),
    label(2,"Public",94,500,29,{structureRange:5, clipBounds:[[89,470,132,520]]}),
    label(3,"works",94,486,25,{structureRange:5, clipBounds:[[89,470,132,520]]}),
  ];
  const groups = pageCandidates(objects, 340, 610).map(c => c.model.sources.map(s => s.index));
  assert.deepEqual(groups, [[0,1],[2,3]]);
});

test("neighbouring chart labels with independent clips keep separate edit targets", () => {
  const objects = [
    label(0,"first line",50,500,68,{clipBounds:[[0,0,320,580],[48,497,122,510]]}),
    label(1,"second line",50,487,68,{clipBounds:[[0,0,320,580],[48,484,122,497.01]]}),
    label(2,"third line",50,474,68,{clipBounds:[[0,0,320,580],[48,471,122,484.01]]}),
  ];
  const tables = [{id:"t",cells:[{id:"c",row:0,column:0,bounds:[38,86,132,142]}]}];
  for (const grid of [[],tables]) {
    const models=pageCandidates(objects,400,600,[],grid).map(c=>c.model);
    assert.deepEqual(models.map(m=>m.sources.map(s=>s.index)),[[0],[1],[2]]);
    for(const m of models) assert(originalClip(m,{objects}));
  }
  const common = objects.map((o,i)=>({...o,clipBounds:[[40+i,460,130,520]]}));
  assert.equal(pageCandidates(common,400,600,[],tables).length,1);
});

test("an uncertain grid keeps a continuous tagged paragraph and its dot leader", () => {
  const objects = [
    label(0,"A very long caption that wraps",45,500,180,{structureParagraph:0}),
    label(1,"to a second line",45,487,76,{structureParagraph:0}),
    label(2,"................",140,487,85,{structureParagraph:0}),
    label(3,"2",262,487,6,{structureParagraph:1}),
    label(4,"Independent",45,460,90),
    label(5,"Value",262,460,36),
    label(6,"Separate",45,446,90),
    label(7,"Result",262,446,36),
  ];
  const table=[{id:"t",cells:[{id:"cell",row:0,column:0,bounds:[40,82,329,168]}]}];
  const models=pageCandidates(objects,400,600,[],table).map(c=>c.model);
  const first=models.find(m=>m.sources.some(s=>s.index===0));
  assert.deepEqual(first.sources.map(s=>s.index),[0,1,2]);
  assert.equal(models.find(m=>m.text==="2").sources.length,1);
  assert.deepEqual(models.flatMap(m=>m.sources.map(s=>s.index)).sort(),objects.map(o=>o.index));
});

test("suggested text from matched outlines is marked for review", () => {
  const [c]=pageCandidates([label(0,"Late",30,465,32,{outlineInferred:true,fontFallback:"Check the text"})],400,600);
  assert.equal(c.model.characterWarning,"Check the text");
  assert.deepEqual(editWarnings(c.model,{}).messages,["Check the text"]);
});

test("negative Tf and half-turn matrices compose before measuring tracking", () => {
  const o = {type:"text",index:0,signature:"o",flowEditable:true,editable:true,
    text:"Ab",fontKey:"f",fontName:"F",size:-5,matrix:[-2,0,0,-2,35,400],
    bounds:[35,398,48,409], charSpacing:-1.2, wordSpacing:-.2};
  const m=pageCandidates([o],400,600)[0].model;
  assert.equal(m.rotation,0);
  assert.equal(m.size,10);
  assert.equal(m.charSpacing,1.2);
  assert.equal(m.wordSpacing,.2);
  assert.equal(o.matrix[0],-2);
});

for (const rotation of [17.5, 56.31, 141.5, 230, 323.13]) {
  test("slanted labels retain angle, scale, selection and caret after moving " + rotation + "°", () => {
    const theta = rotation*Math.PI/180, c = Math.cos(theta), s = Math.sin(theta);
    const at = (u,v) => [110+c*u-s*v,240+s*u+c*v];
    const matrix = [.9*c,-.9*s,s,c,110,360];
    const glyphs = Array.from("Ab",(text,i) => {
      const [originX,baseline] = at(i*13,0);
      return {text,originX,baseline,x:originX-2,y:baseline-5,w:6,h:10};
    });
    const src = label(1,"Ab",110,360,23,{matrix,horizontalScale:75,glyphs});
    const m = pageCandidates([src],400,600)[0].model;
    assert.equal(m.rotation,rotation);
    assert(m.directionSupported);
    assert(Math.abs(m.runs[0].horizontalScale-90)<.001);
    m.frame.x+=15;
    m.frame.y-=7;
    const result = fastLayout(m,()=>({width:9,fontKey:"test"}));
    const hit = createHitTester(result.glyphs,result.anchors);
    for (const [i,g] of result.glyphs.entries()) {
      assert.equal(g.rotation, rotation);
      assert(Math.abs(g.originX-glyphs[i].originX-15)<.001);
      assert(Math.abs(g.baseline-glyphs[i].baseline+7)<.001);
      const [x,y] = at(i*13+2,-3);
      assert.equal(hit(x+15,y-7),i);
      assert.equal(hitGlyph(result.glyphs,x+15,y-7),g);
      const [right,bottom] = at(i*13+7,-3);
      assert.equal(hitOffset(result.glyphs,right+15,bottom-7),i+1);
      assert.equal(result.anchors[i].rotation,rotation);
    }
    assert.equal(visualCaretMove({...result,model:m,start:1,end:1,key:"End"}).end,2);
    assert.equal(visualCaretMove({...result,model:m,start:1,end:1,key:"Home"}).end,0);
    assert.equal(textDirection({...src,matrix:[1,1,0,1,0,0]}).supported,false);
    assert.equal(textDirection({...src,matrix:[1,1,1,-1,0,0]}).supported,false);
  });
}

for (const rotation of [90,180,270]) {
  test("formatting keeps source glyph anchors at "+rotation+" degrees", () => {
    const swap=rotation!==180;
    const frame={x:40,y:105,width:swap?21:96,height:swap?96:21};
    const pos=t=>rotation===90?[50,105+t]:rotation===180?[136-t,116]:[51,201-t];
    const glyphs=[..."Ab"].map((text,start)=>{
      const [originX,baseline]=pos([7,24][start]);
      return {text,start,end:start+1,style:{fontKey:"a",size:11},
        x:originX-3,y:baseline-3,w:6,h:6,originX,baseline};
    });
    const m={...model,frame,rotation,fontKey:"a",bold:true,
      originalLayout:{frame,glyphs,text:model.text,settings:model}};
    const result=fastLayout(m,()=>({width:6,fontKey:"a"}));
    assert.deepEqual(result.glyphs.map(g=>[g.originX,g.baseline]),[pos(7),pos(24)]);
    assert(result.glyphs.every(g=>g.bold&&g.rotation===rotation));
  });
}
