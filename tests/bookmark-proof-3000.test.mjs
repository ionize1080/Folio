import test from "node:test";
import assert from "node:assert/strict";
import { proofread, applyCorrections, dictionaries } from "../src/bookmark-proof.mjs";
import { makeNode, validate } from "../src/model.mjs";

const options={language:"en-US"};
const all=async(_tag,words)=>({issues:words.map((_,index)=>({index}))});

test("Title spelling limits itself to the installed dictionary script, skipping identifiers and URLs",async()=>{
  assert.deepEqual(dictionaries(["ja-JP","en-CA","zh-Latn-CN-x-ext","fr-FR","en-US","en-US"],"fr-FR"),
    ["fr-FR","en-US","en-CA"]);
  const node=makeNode("目录Chpater一😀 Chapter Figure1 X2500_Dept Fig_III roman IX PDF FYI MacOS mixedCase ftp://host/dwonload info@example.org chart.pdf John’s Привет",1);
  const {issues}=await proofread([node],options,all);
  assert.deepEqual(issues.map(h=>h.value),["Chpater","Chapter","roman","John’s"]);
  assert.deepEqual((await proofread([node],{...options,capitals:true},all)).issues.map(h=>h.value),
    ["Chpater","Chapter","roman","PDF","FYI","John’s"]);
  assert.deepEqual((await proofread([node],{language:"ru-RU"},all)).issues.map(h=>h.value),["Привет"]);
});

test("Spelling batches unique NFC words and restores the original UTF-16 offsets",async()=>{
  const node=makeNode("😀 Te\u0301st，，更新 / Tést \uFFFD",1);
  const other=makeNode("Unchanged",2,node.id);
  let checked=0;
  const {issues,unique}=await proofread([node,other],options,async(tag,words)=>{
    checked++;
    assert.equal(tag,"en-US");
    assert.deepEqual(words,["Tést","Unchanged"]);
    return {issues:[{index:0,replacement:"Test"}]};
  });
  assert.equal(checked,1);assert.equal(unique,2);
  assert.deepEqual(issues.map(h=>h.value),["Te\u0301st","，，","Tést","\ufffd"]);
  const fixes=new Map(issues.map(h=>[h,h.proposal??"X"]));
  const result=applyCorrections([node,other],issues,fixes);
  assert.equal(result[0].title,"😀 Test，更新 / Test X");
  assert.equal(node.title,"😀 Te\u0301st，，更新 / Tést \uFFFD");
  assert.equal(result[0].target,node.target);
  assert.equal(result[1],other);
  assert.deepEqual(validate(result).map(n=>n.parent),[node.parent,node.id]);
});

test("Typography checks work without a dictionary and never strip intentional ellipses",async()=>{
  const n=makeNode("一  二。。…… / Part  name ...  ",1);
  n.title="   一  二。。…… / Part  name ...  ";
  const {issues}=await proofread([n],{},async()=>assert.fail());
  assert.equal(issues.length,5);
  assert.deepEqual(issues.map(h=>h.proposal),["","","。"," ",""]);
  const fixes=new Map(issues.map(h=>[h,h.proposal]));
  assert.equal(applyCorrections([n],issues,fixes)[0].title,"一二。…… / Part name ...");
  fixes.set(issues[2],null);
  assert.equal(applyCorrections([n],issues,fixes)[0].title,"一二。。…… / Part name ...");
  assert.notEqual(issues[0].key,issues[3].key);
});

test("Stale ranges and blank titles cannot overwrite an existing bookmark",async()=>{
  const n=makeNode("Chpater",1);
  const {issues}=await proofread([n],options,all);
  const changes=new Map([[issues[0],"Chapter"]]);
  assert.throws(()=>applyCorrections([{...n,title:"Changed"}],issues,changes),/书签已更改/);
  assert.throws(()=>applyCorrections([],issues,changes),/书签已更改/);
  assert.throws(()=>applyCorrections([n],[...issues,...issues],changes),/书签已更改/);
  assert.throws(()=>applyCorrections([n],issues,new Map([[issues[0],"  "]])),/不能为空/);
  assert.equal(n.title,"Chpater");
});

test("Long scans can be abandoned between native requests",async()=>{
  const nodes=Array.from({length:1200},(_,i)=>makeNode("word"+String.fromCharCode(97+i%26,97+Math.floor(i/26)%26,97+Math.floor(i/676)),1));
  let active=true,asked=0;
  const result=await proofread(nodes,options,async(_,words)=>{
    asked++;
    assert.equal(words.length,512);
    active=false;
    return {issues:[]};
  },()=>active);
  assert.equal(asked,1);
  assert.equal(result,undefined);
});
