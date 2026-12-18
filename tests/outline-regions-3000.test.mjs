import test from "node:test";
import assert from "node:assert/strict";
import {pageCandidates} from "../src/flow-page-model.mjs";
import {paragraphSelection} from "../src/paragraph-ocr.mjs";
import {markPrintLabels} from "../src/outline-regions.mjs";

const slot=(index,x,base,w=9,size=10,face="a",height=size*.9)=>({
  type:"text",index,signature:"src-"+index,flowEditable:true,renderMode:0,
  text:"!",size,fontName:"Print",fontResolution:"unresolved",
  matrix:[1,0,0,1,x,base],bounds:[x,base-1,x+w,base-1+height],
  glyphs:[{originX:x,baseline:800-base,x,y:801-base-height,w,h:height,
    reviewKey:face.repeat(32),reviewCode:33,text:"!"}],
});
const rule=(index,...bounds)=>({index,type:"path",bounds,matrix:[1,0,0,1,0,0]});
const select=objects=>pageCandidates(objects,560,800).map(e=>e.model);
const sources=objects=>select(objects).map(m=>m.sources.map(s=>s.index));

test("mixed-size print title keeps its large centre slot and real baseline",()=>{
  const objects=[slot(0,378,647,20,22),slot(1,408,635,28,57,"b",43),slot(2,446,647,20,22)];
  const original=structuredClone(objects);
  const [title,...others]=select(objects);
  assert.equal(others.length,0);
  assert.deepEqual(title.sources.map(s=>s.index),[0,1,2]);
  assert.ok(title.frame.y<=800-objects[1].bounds[3]);
  const ink=title.originalLayout.glyphs.filter(g=>!g.synthetic);
  assert.deepEqual(ink.map(g=>g.baseline),[153,165,153]);
  assert.ok(paragraphSelection(title,{objects}).proofSlots);
  assert.deepEqual(objects,original);
  for (const change of [
    a=>a[1].matrix[1]=1, a=>a[1].bounds[3]+=30,
    a=>a[2].glyphs[0].reviewKey="c".repeat(32), a=>a[2].structureParagraph=1,
    a=>a[1].glyphs[0].reviewKey=null, a=>a[2].bounds[0]+=50,
  ]) {
    const copy=structuredClone(objects);change(copy);
    markPrintLabels(copy,560,800);
    assert.equal(copy[1].outlineBase,undefined);
  }
  objects[1].glyphs[0].reviewKey=null;
  assert.equal(paragraphSelection(title,{objects}),undefined);
});

test("only a ruled margin stack separates a close chapter tab from body ink",()=>{
  const cells=[slot(0,501,100),slot(1,503,86,5),slot(2,501,72)];
  const body=slot(3,72,100,414);
  const line=rule(4,494,68,495,116);
  const a=[...cells,body,line];
  assert.deepEqual(sources(a).find(s=>s.includes(3)),[3]);
  for(const objects of [[...cells,body],[...cells,body,rule(4,512,68,513,116)],
      [...cells,body,rule(4,494,92,495,116)],[cells[0],cells[1],body,line]]){
    markPrintLabels(objects,560,800);
    assert.ok(objects.every(o=>!o.isolatedMargin));
  }
});

test("a ruled table with three aligned label and value pairs stays editable by row",()=>{
  const rows=[110,94,78].flatMap((base,j)=>[
    slot(j*3,105,base,6),slot(j*3+1,114,base,9),slot(j*3+2,171,base,254),
  ]);
  const top=rule(9,66,121,477,122), bottom=rule(10,66,70,477,71);
  assert.deepEqual(sources([...rows,top,bottom]),[[0,1],[2],[3,4],[5],[6,7],[8]]);
  for(const controls of [[...rows,top],[...rows,bottom],[...rows.slice(0,6),top,bottom]]){
    assert.ok(sources(controls).some(ids=>ids.includes(0)&&ids.includes(3)));
  }
});
