import test from "node:test";
import assert from "node:assert/strict";
import {readingItems, headingOrder} from "../src/reading-content.mjs";
import {indexText} from "../src/find-index.mjs";
import {caretRect,hitOffset,pageCandidates} from "../src/flow-page-model.mjs";

test("repair only split RTL clusters inside Folio marked paragraphs",()=>{
  const word={str:"ال",dir:"rtl"}, mark={str:"\u0651ب",dir:"rtl"};
  const open=tag=>({type:"beginMarkedContentProps",tag}), end={type:"endMarkedContent"};
  const raw=[word,open("FolioParagraph"),open("Span"),word,end,mark,end,word];
  const fixed=readingItems(raw);
  assert.deepEqual(fixed.map(x=>x.str),["ال","لا","ب\u0651","ال"]);
  assert.equal(fixed[0],word);
  assert.equal(word.str,"ال");
  assert.equal(readingItems(raw,true).length,raw.length);
});

test("search accounts for decreasing X and preserves adjacent numbers in headings",()=>{
  const run=(str,x)=>({str,dir:"rtl",transform:[1,0,0,1,x,20],width:8,height:12});
  const index=indexText([run("א",68),run("ב",60),run("ג",49),run("ד",41)]);
  assert.equal(index.text,"אב גד");
  assert.deepEqual([...index.offsets],[0,1,1,2,3,4,4,5]);
  const row=["2","0","2","6","السفر","دليل"].map((text,i)=>
    ({left:i*10,right:i*10+10,top:0,bottom:15,text}));
  assert.deepEqual(headingOrder(row).map(f=>f.text),["دليل","السفر","2","0","2","6"]);
  assert.equal(row[0].text,"2");
});

test("RTL layout preserves the authored right edge and logical caret offsets",()=>{
  const source={index:1,type:"text",text:"אב",size:10,flowEditable:true,editable:true,
    signature:"s",fontKey:"f",fontName:"DejaVuSans",matrix:[1,0,0,1,100,700],
    bounds:[100,698,120,708]};
  const [{model}]=pageCandidates([source],600,800);
  assert.equal(model.direction,"rtl");
  assert.equal(model.align,"right");
  assert.equal(model.frame.x+model.frame.width,120);
  const glyphs=[110,100].map((x,i)=>({x,y:93,w:10,h:12,start:i,end:i+1,rtl:true}));
  assert.equal(hitOffset(glyphs,119,98),0);
  assert.equal(hitOffset(glyphs,101,98),2);
  assert.equal(caretRect(glyphs,0,model).x,120);
  assert.equal(caretRect(glyphs,2,model).x,100);
  assert.equal(caretRect([],0,model).x,120);
});
