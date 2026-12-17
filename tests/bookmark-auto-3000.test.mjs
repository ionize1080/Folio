import { test } from "node:test";
import assert from "node:assert/strict";
import { createHeadingScan, selectHeadings, detectHeadings, headingNodes } from "../src/auto-headings.mjs";
import { depths } from "../src/model.mjs";

function line(text,top,size=18,page=1,attrs={}){
  const x=50,y=815-top;
  return {
    text,page,left:x,right:x+Math.min(462,[...text].reduce((w,c)=>w+(/\p{Script=Han}/u.test(c)?1:.65)*size,0)),
    width:612,height:815,top,bottom:top+size,x,y,upX:0,upY:1,
    segments:[{text,size,bold:size>12,point:[x,y],start:0,end:text.length}],
    ...attrs,
  };
}
const body=page=>Array.from({length:12},(_,i)=>line("These are the ordinary words in a line of the main body of text.",440+16*i,11,page));
const levels=nodes=>[...depths(nodes).values()].map(h=>h+1);

test("detect Chinese and decimal hierarchies and keep full-width typography",()=>{
  const lines=["第一章　总论","第一节 情况","一、概况","（一）说明","1、临时安排","（1）检查"].map((s,i)=>line(s,100+i*48,24-i));
  const {items}=detectHeadings([...lines,...body(1)]);
  assert.deepEqual(items.map(it=>it.text),["第一章 总论","第一节 情况","一、概况","（一）说明","1、临时安排","（1）检查"]);
  assert.deepEqual(levels(headingNodes(items)),[1,2,3,4,5,6]);
  const numeric=["1 Overview","1.1 Tools","1.1.1 Settings","1.2 Other","2 Text","2.1 Times"].map((s,i)=>line(s,99+i*44,18));
  const numericItems=detectHeadings([...numeric,...body(1)]).items;
  assert.deepEqual(levels(headingNodes(numericItems)),[1,2,3,2,1,2]);
  assert.deepEqual(levels(headingNodes(detectHeadings([...numeric,...body(1)],{depth:2}).items)),[1,2,2,2,1,2]);
});

test("scan once, rerank and keep page furniture and TOC leaders out of the outline",()=>{
  const scan=createHeadingScan();
  for(let p=1;p<5;p++){
    scan.addPage([line("USER GUIDE "+p,24,18,p),line("Chapter "+p+" Work",120,24,p),
      line("2.1 Section . . . . . 54",210,16,p),line("Figure 2 Sample",255,17,p),
      ...body(p),line("Printed copy "+p,756,17,p)]);
  }
  const data=scan.finish();
  const strict=selectHeadings(data,{sensitivity:"strict"});
  assert.equal(strict.bodySize,11);
  assert.deepEqual(strict.items.map(it=>it.text),[1,2,3,4].map(p=>"Chapter "+p+" Work"));
  assert.ok(selectHeadings(data,{sensitivity:"broad",skipMargins:false}).items.length>strict.items.length);
  assert.deepEqual(selectHeadings(data,{sensitivity:"strict"}),strict);
});

test("excluding a section promotes its children and preserves every jump coordinate",()=>{
  const lines=["Chapter 1 Methods","1.1 Alpha","Chapter 2 Results","2.1 Beta"].map((s,i)=>line(s,108+i*56,i%2?17:22));
  const {items}=detectHeadings([...lines,...body(1)]);
  assert.equal(items.length,4);
  items[2].skip=true;
  items[3].title="2.1 Rewritten";
  assert.deepEqual(levels(headingNodes(items)),[1,2,1]);
  const result=headingNodes(items,{zoomMode:"FitH",offset:12});
  assert.equal(result[2].title,items[3].title);
  assert.deepEqual(result[2].target.args,[lines[3].y+12]);
  assert.equal(result[2].target.mode,"FitH");
  assert.deepEqual(headingNodes(items,{zoomMode:"Fit"})[0].target.args,[]);
  assert.throws(()=>headingNodes(items,{zoomMode:"fixed"}));
  assert.throws(()=>headingNodes(items,{offset:Infinity}));
  assert.throws(()=>headingNodes(items,{pageCount:0}));
  items[0].level=0;
  assert.throws(()=>headingNodes(items));
});

test("use OCR confidence and the rotated page axis to position FitH destinations",()=>{
  const ocr=(text,t,confidence)=>line(text,t,25,1,{source:"OCR",upX:-1,upY:0,
    segments:[{text,top:t,bottom:t+25,confidence,point:[420,170]}]});
  const lines=[ocr("Chapter 1 Good",122,.965),ocr("Chapter 2 Low",232,.3),...body(1)];
  const {items}=detectHeadings(lines);
  assert.equal(items.length,1);
  const [n]=headingNodes(items,{zoomMode:"FitH",offset:20});
  assert.equal(n.origin.source,"OCR");
  assert.equal(n.target.mode,"FitV");
  assert.deepEqual(n.target.args,[400]);
  assert.deepEqual(headingNodes(items)[0].target.args,[404,170,null]);
});

test("only join adjacent aligned rows, never cross pages or consume a second section",()=>{
  const a=line("Chapter 1 A longer heading",100,22);
  const b=line("with a subtitle",126,22);
  const c=line("Chapter 2 Follow-up",151,22);
  const items=[a,b,c,...body(1)];
  const joined=detectHeadings(items).items;
  assert.equal(joined[0].text,a.text+" "+b.text);
  assert.equal(joined[0].wrapped,true);
  assert.equal(joined[1].text,c.text);
  assert.equal(detectHeadings(items,{join:false}).items[0].text,a.text);
  assert.equal(detectHeadings([a,{...b,page:2},...body(2)]).items[0].text,a.text);
  const line1=line("第一章 可持续发展的基本要求与",123,24);
  const line2=line("现状分析",149,24);
  assert.equal(detectHeadings([line1,line2,...body(1)]).items[0].text,line1.text+line2.text);
});
