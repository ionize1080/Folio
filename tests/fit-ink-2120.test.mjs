import test from "node:test";
import assert from "node:assert/strict";
import validation from "../flow-validation.cjs";
import { originalClip, fitEntry, fitClippedEdit } from "../src/fit-ink.mjs";
import { pageCandidates } from "../src/flow-page-model.mjs";
import { editWarnings } from "../src/edit-warnings.mjs";
import { fastLayout } from "../src/fast-layout.mjs";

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
