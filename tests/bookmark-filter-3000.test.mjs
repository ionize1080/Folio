import test from "node:test";
import assert from "node:assert/strict";
import {makeNode,validate} from "../src/model.mjs";
import {filterBookmarks,filterRecord,pruneMatches} from "../src/bookmark-filter.mjs";

const node=(id,parent=null,target={kind:"dest",page:1,mode:"Fit",args:[]})=>
  ({...makeNode(id,1,parent),id,target});
const nodes=[
  node("a"),
  {...node("A1","a"),bold:true,color:"#AABBCC"},
  {...node("A11","A1",{kind:"dest",mode:"XYZ",page:3,named:"summary",args:[0,100,null]}),italic:true,bold:true},
  {...node("A12","A1",{kind:"none"}),italic:true},
  node("A2","a",{kind:"preserve",actionType:"GoTo",hasNext:true,mode:"FitH",args:[null],page:7}),
  node("B",null,{kind:"preserve",actionType:"URI",uri:"https://example.org/",external:true}),
  node("C",null,{kind:"preserve",actionType:"GoToR",remote:{file:"abc.pdf"},external:true}),
  node("D",null,{kind:"preserve",actionType:"JavaScript"}),
  node("E",null,{kind:"preserve",actionType:"GoTo"}),
  node("F",null,{kind:"preserve",actionType:"Named"}),
];
function match(options,text="") {
  const snapshot=nodes.map(n=>filterRecord(n,options));
  const result=filterBookmarks(snapshot,text,options);
  assert.deepEqual(result,filterBookmarks(nodes,text,options));
  return result.matches;
}

test("combine destination, display and level filters without exposing private action data",()=>{
  assert.deepEqual(match({levels:"１、３–４",children:"leaf",style:"bold"}),["A11"]);
  assert.deepEqual(match({color:"abc",levels:"2",children:"parent",style:"bold-only",regex:true},"^a\\d$"),["A1"]);
  assert.deepEqual(match({style:"both",action:"named",view:"XYZ",page:"3"}),["A11"]);
  assert.deepEqual(match({action:"local"}),["a","A1","A11","A2"]);
  assert.deepEqual(match({action:"direct"}),["a","A1","A2"]);
  assert.deepEqual(match({style:"italic-only",action:"none"}),["A12"]);
  assert.deepEqual(match({style:"italic"}),["A11","A12"]);
  assert.deepEqual(match({action:"chain"}),["A2"]);
  assert.deepEqual(match({action:"unresolved"}),["E"]);
  assert.deepEqual(match({action:"URI"}),["B"]);
  assert.deepEqual(match({action:"file"}),["C"]);
  assert.deepEqual(match({action:"JavaScript"}),["D"]);
  assert.deepEqual(match({action:"other"}),["F"]);
  assert.deepEqual(match({action:"any",levels:"3"}),["A11"]);
  assert.deepEqual(match({style:"__proto__"}),[]);
  assert.deepEqual(match({view:"toString"}),[]);
  for (const row of nodes.map(n=>filterRecord(n,{action:"any"}))) {
    assert(!("uri" in row.target || "remote" in row.target || "raw" in row));
  }
  for (const levels of ["0","NaN","4-2","2.5","200001","1,,3","-9","1-2-3"]) {
    assert.throws(()=>match({levels}),/层级/);
  }
  for (const color of ["#fafaaa10","#12","red","#12345","rgb(0,0,0)"]) {
    assert.throws(()=>match({color}),/颜色/);
  }
});

test("nested selections delete each match once and keep unrelated actions and titles intact",()=>{
  const original=structuredClone(nodes);
  const {visible,matches}=filterBookmarks(nodes,"",{levels:"2,3",style:"bold"});
  assert.deepEqual(matches,["A1","A11"]);
  assert.deepEqual(visible,["A1","A11","a"]);
  const keep=validate(pruneMatches(nodes,new Set(matches)),7);
  assert.deepEqual(keep.slice(0,3).map(n=>[n.id,n.parent]),[["a",null],["A12","a"],["A2","a"]]);
  const branch=validate(pruneMatches(nodes,new Set(matches),true),7);
  assert.deepEqual(branch.map(n=>n.id),["a","A2","B","C","D","E","F"]);
  assert.equal(branch.find(n=>n.id==="B").target,nodes[5].target);
  assert.deepEqual(nodes,original);
  const roots=pruneMatches(nodes,new Set(["a","A1"]));
  assert.equal(roots[0].parent,null);
  assert.deepEqual(pruneMatches(nodes,new Set(nodes.map(n=>n.id)),true),[]);
});

test("deep untrusted outlines use iterative ancestor paths and reparenting",()=>{
  const data=Array.from({length:12000},(_,i)=>({id:i+1,parent:i||null,title:"T"+i}));
  const {matches,visible}=filterBookmarks(data,"",{levels:"12000",children:"leaf"});
  assert.deepEqual(matches,[12000]);assert.equal(visible.length,12000);
  const parents=filterBookmarks(data,"",{levels:"1-11999"}).matches;
  assert.deepEqual(pruneMatches(data,new Set(parents)),[{id:12000,parent:null,title:"T11999"}]);
});
