import {test} from "node:test";
import assert from "node:assert/strict";
import {History,makeNode,move} from "../src/model.mjs";
import {draggedSections,pagePositions,verifyMovedOutline} from "../src/bookmark-move.mjs";

test("drag moves only the selected chapters even with unrelated sections out of order",()=>{
  const a=makeNode("A",2),child=makeNode("Sub",3,a.id),b=makeNode("B",5),
    c=makeNode("C",8),d=makeNode("D",10);
  const nodes=[a,child,c,b,d];
  const plan=(chosen,target,where)=>draggedSections(nodes,new Set(chosen),target.id,where,12);
  assert.deepEqual(plan([a.id,child.id],d,"before").pages,[1,5,6,7,8,9,2,3,4,10,11,12]);
  assert.deepEqual(plan([d.id,a.id],c,"after").pages,[1,5,6,7,8,9,2,3,4,10,11,12]);
  assert.deepEqual(plan([a.id,c.id],d,"after").pages,[1,5,6,7,10,11,12,2,3,4,8,9]);
  assert.equal(plan([d.id],c,"after").moved,0);
  assert.equal(plan([child.id],d,"before"),null);
  assert.equal(plan([a.id],d,"inside"),null);
  assert.equal(plan([a.id],child,"before"),null);
  child.target.page=8;
  assert.equal(plan([c.id],d,"after"),null);
  assert.equal(plan([a.id],b,"before"),null);
  child.target.page=2;
  assert.ok(plan([a.id],d,"before"));
});
test("nested chapters respect their parent and shared page boundaries",()=>{
  const a=makeNode("A",1),b=makeNode("B",3,a.id),c=makeNode("C",6,a.id),
    d=makeNode("D",9),nodes=[a,b,c,d];
  const plan=()=>draggedSections(nodes,new Set([c.id]),b.id,"before",10);
  assert.deepEqual(plan().pages,[1,2,6,7,8,3,4,5,9,10]);
  b.target.page=1;
  assert.equal(plan(),null);
  b.target.page=3;
  c.target.page=3;
  assert.equal(plan(),null);
  c.target.page=10;
  assert.equal(plan(),null);
  c.target.page=6;c.target.hasNext=true;
  assert.equal(plan(),null);
  c.target.hasNext=false;c.target.external=true;
  assert.equal(plan(),null);
});
test("moving a set of nonadjacent sections agrees with outline movement",()=>{
  for(let k=1;k<64;k++){
    const nodes=Array.from({length:7},(_,i)=>makeNode("Section "+i,i*2+2));
    const chosen=new Set(nodes.filter((_,i)=>k>>i&1).map(n=>n.id));
    for(const target of nodes)if(!chosen.has(target.id))for(const where of ["before","after"]){
      const plan=draggedSections(nodes,chosen,target.id,where,15);
      const expected=move(nodes,chosen,target.id,where);
      assert.deepEqual(plan.pages,[1,...expected.flatMap(n=>[n.target.page,n.target.page+1])]);
      const positions=pagePositions(plan.pages);
      const info={pageCount:15,nodes:expected.map(n=>makeNode(n.title,positions[n.target.page]))};
      verifyMovedOutline(expected,info,positions);
      info.nodes[0].target.page=1;
      assert.throws(()=>verifyMovedOutline(expected,info,positions));
    }
  }
  for(const invalid of [[1,1],[0,1],[1,3],[1,2.5]])assert.throws(()=>pagePositions(invalid));
});
test("history stores immutable PDF transitions by reference and budgets shared bytes once",()=>{
  const history=new History(20,64000,3600);
  const bytes=new Uint8Array(2048),first={bytes,view:{}},next={bytes,view:{}};
  const record=pageRevision=>({ocr:[],nativeEdits:[],pageRevision});
  history.push(record(first));history.push(record(next));
  assert.equal(history.past.length,2);
  assert.ok(history.past[0].json.length<50);
  const other={bytes:new Uint8Array(2048),view:{}};
  assert.equal(history.undo(record(other)).pageRevision,next);
  assert.equal(history.redo(record(next)).pageRevision,other);
  history.push(record(other));
  assert.equal(history.past.length,1);
  assert.equal(history.undo(record()).pageRevision.bytes,other.bytes);
});