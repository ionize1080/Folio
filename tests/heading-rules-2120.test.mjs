import assert from "node:assert/strict";
import test from "node:test";
import { generateRules, insertGenerated, defaultRules } from "../src/generation.mjs";
import { applyBatch, makeNode } from "../src/model.mjs";
import { extractLines } from "../src/text-lines.mjs";
import { appendLine } from "../src/line-geometry.mjs";

const base = { ...defaultRules[0], name:"Primary", pattern:".+", offset:10 };
function line(text, page=1, more={}) {
  return {text, top:20, bottom:38, height:790, x:35, y:732, page, ...more};
}
function generate(lines, options, extras={}) {
  return generateRules({lines, rules:[{...base,...options}], pageCount:4,...extras});
}
test("style filters apply to the captured range, support subset prefixes and absolute tolerance", () => {
  const left={start:0,end:4,font:"Times",size:17.8,color:"#0072cd",italic:true,bold:false,point:[10,648]},
    right={start:4,end:15,font:"AAAAAA+Guide-Bold",size:18.25,color:"#0072cd",italic:false,bold:true,point:[68,648]};
  const l=line("1.  Quick START",1,{segments:[left,right]});
  const options={matchFont:"Minor;guide-bold",matchSize:18,matchInk:true,matchColor:"#0072CD",
    matchItalic:"no",matchBold:"yes",pattern:"Quick (start)",template:"$1",ignoreCase:true,targetGroup:1};
  const [n]=generate([l],options).nodes;
  assert.equal(n.title,"START");
  assert.deepEqual(n.target.args,[68,658,null]);
  assert.deepEqual(n.origin.titleSegments,[right]);
  assert.equal(generate([l],{...options,pattern:".+",template:"$0",styleScope:"all"}).nodes.length,0);
  assert.equal(generate([l],{...options,pattern:".+",template:"$0",styleScope:"any"}).nodes.length,1);
  for(const extra of [{matchSize:18.51},{sizeTolerance:0},{matchColor:"#0072c0"},{matchItalic:"yes"},{ignoreCase:false}])
    assert.equal(generate([l],{...options,...extra}).nodes.length,0);
  assert.equal(generate([line("Quick Start")],options).nodes.length,0);
  assert.throws(()=>generate([l],{...options,sizeTolerance:-1}));
});

test("title formatting preserves genuine hyphens, captured strings and Unicode graphemes", () => {
  const l=appendLine(line("1.4.2 CO-OP INTER-"),line("NATIONAL PDF AND IOS",1,{top:42,bottom:60}));
  l.label="xxiv";
  const opts={stripNumber:true,joinHyphens:true,titleCase:"title",caseExceptions:"PDF and iOS",prefix:"{n}. ",suffix:" / {label} ({page})"};
  assert.equal(generate([l],opts).nodes[0].title,"1. Co-Op International PDF and iOS / xxiv (1)");
  assert.equal(generate([line("（三）成果与展望")],opts).nodes[0].title,"1. 成果与展望 / 1 (1)");
  assert.equal(generate([line("第十四章 成果与展望")],{stripNumber:true}).nodes[0].title,"成果与展望");
  assert.equal(generate([line("2026 Q4")],{stripNumber:true}).nodes[0].title,"2026 Q4");
  assert.equal(generate([line("A   B🌌👩‍🏫test")],{titleLimit:5}).nodes[0].title,"A B🌌👩‍🏫");
  assert.equal(generate([line("X  .+  Y")],{titleFind:".+",titleReplace:"$1",keepSpaces:true}).nodes[0].title,"X  $1  Y");
  assert.equal(generate([line("Appendix 24")],{titleFind:"Appendix (\\d+)",titleRegex:true,titleReplace:"A$1"}).nodes[0].title,"A24");
  assert.equal(generate([line("source {page}")],{template:"$0 [{page}]"}).nodes[0].title,"source {page} [1]");
  assert.throws(()=>generate([l],{titleLimit:-1}));
  const edited=makeNode("PDF AND IOS");
  assert.equal(applyBatch([edited],new Set([edited.id]),{op:"case",caseMode:"title",exceptions:"PDF and iOS"},1)[0].title,"PDF and iOS");
});

test("ordinal, open state and exact view destinations survive level and page changes", () => {
  const rules=[{...base,pattern:"^H (.+)",template:"{n} $1",zoomMode:"FitH",open:false},
    {...base,level:2,pattern:"^S (.+)",template:"$1",zoomMode:"fixed",zoomPercent:175}];
  const {nodes}=generateRules({rules,pageCount:4,ignoreTitles:"other\nFOOT NOTE",skipConsecutive:true,lines:[
    line("H Start"),line("S Notes"),line("S Footnote"),line("S Notes",2),
    line("H End",3,{upX:-.5,upY:0}),line("S Notes",3),line("S Other",3),line("S Done",4),
  ]});
  assert.deepEqual(nodes.map(n=>n.title),["1 Start","Notes","2 End","Notes","Done"]);
  assert.equal(nodes[0].open,false);
  assert.equal(nodes[2].target.mode,"FitV");
  assert.deepEqual(nodes[2].target.args,[30]);
  assert.equal(nodes[0].target.mode,"FitH");
  assert.deepEqual(nodes[0].target.args,[742]);
  assert.deepEqual(nodes[1].target.args,[35,742,1.75]);
  assert.equal(nodes[3].parent,nodes[2].id);
  const existing=[makeNode("Original")];
  const prepended=insertGenerated(existing,nodes,"prepend");
  assert.equal(prepended.at(-1).id,existing[0].id);
  assert.equal(existing.length,1);
  assert.throws(()=>generate([line("Hello")],{zoomMode:"fixed",zoomPercent:7000}));
});

test("vertical heading fragments group down the column, columns read right to left",async()=>{
  const pdf={getPage:async()=>({userUnit:2,getViewport:()=>({width:400,height:400,
    convertToViewportPoint:(x,y)=>[x*2,400-y*2], convertToPdfPoint:(x,y)=>[x/2,(400-y)/2]})})};
  const glyph=(x,y,str)=>({str,vertical:true,font:"Guide",width:20,height:20,transform:[0,-20,20,0,x,y]});
  const ll=await extractLines(pdf,1,0,{styledRuns:[glyph(20,180,"第"),glyph(20,160,"二"),glyph(80,180,"第"),glyph(80,160,"一")]});
  assert.deepEqual(ll.map(l=>l.text),["第一","第二"]);
  assert.deepEqual(ll.map(l=>l.segments[0].point),[[80,180],[20,180]]);
  const generated=generate(ll,{matchSize:40,zoomMode:"Fit"});
  assert.equal(generated.nodes.length,2);
  assert.deepEqual(generated.nodes[0].target.args,[]);
  assert.deepEqual(generated.nodes[0].origin.anchor,[80,185]);
});
