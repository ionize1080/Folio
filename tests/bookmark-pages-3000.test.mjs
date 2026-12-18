import {test} from "node:test";
import assert from "node:assert/strict";
import {makeNode} from "../src/model.mjs";
import {bookmarkPagePlan} from "../src/bookmark-pages.mjs";
import {pagePositions,capturePageView,verifyMovedOutline} from "../src/bookmark-move.mjs";

function fixture(){
  const a=makeNode("City",2),child=makeNode("Port",3,a.id),b=makeNode("River",6),
    c=makeNode("Forest",6),d=makeNode("Shore",8),web=makeNode("Website");
  web.target={kind:"preserve",actionType:"URI",external:true};
  const nodes=[a,child,b,c,d,web],pages=[1,2,3,4,5,6,7,8,9];
  const survey={comments:[2,5,8],marks:[3,5,7],highlights:[7]};
  const plan=(chosen,opts={})=>bookmarkPagePlan(nodes,chosen,9,{survey,pages,...opts});
  return {nodes,plan,a,child,b,c,d,web};
}
test("point deletion removes aliases, promotes retained children and never deletes a remote target",()=>{
  const {nodes,a,child,b,c,d,web,plan}=fixture();
  const result=plan([a,b,c,web],{remove:true,review:"any"});
  assert.deepEqual(result.pages,[1,3,4,5,7,8,9]);
  assert.deepEqual(result.matches.map(x=>x.page),[2,6]);
  assert.deepEqual(result.nodes,[{...child,parent:null},d,web]);
  assert.equal(child.parent,a.id);
  const result2=plan([b],{remove:true});
  assert.equal(result2.removed,2);
  assert.deepEqual(result2.nodes,[a,child,d,web]);
  assert.equal(nodes.length,6);
});
test("section boundaries, exact next heading, overlaps, and review selection",()=>{
  const {plan,a,b,child}=fixture();
  assert.deepEqual(plan([a],{extent:"section"}).pages,[2,3,4,5]);
  assert.deepEqual(plan([a],{extent:"next"}).pages,[2]);
  assert.deepEqual(plan([a,b,child],{extent:"section"}).pages,[2,3,4,5,6,7]);
  assert.deepEqual(plan([a,b],{extent:"section",review:"comments",both:true}).pages,[2,5]);
  assert.deepEqual(plan([a,b],{extent:"page",review:"any"}).pages,[2,3,5,6,7,8]);
  assert.deepEqual(plan([a],{extent:"none",review:"highlights"}).pages,[7]);
  assert.deepEqual(plan([],{extent:"none",review:"marks",pages:[4,5,6]}).pages,[5]);
  assert.equal(plan([a],{review:"comments"}).matches[0].flags,3);
});
test("a deleted viewing anchor follows the next kept page, and the final page falls back",()=>{
  const {nodes,plan,b}=fixture();
  const S={nodes,activeId:b.id,selected:new Set([b.id]),collapsed:new Set(),
    info:{pageCount:9},selectedPages:new Set([1,6,8])};
  const surface={capture:()=>({page:6,ry:.7,sy:32,point:[5,6]})};
  const result=plan([b],{extent:"section",remove:true});
  const view=capturePageView(S,surface,result.nodes,result.pages);
  assert.equal(view.active,-1);assert.deepEqual(view.selected,[]);
  assert.deepEqual(view.selectedPages,[1,6]);assert.equal(view.anchor.page,6);
  assert.equal(view.anchor.ry,0);assert.equal(view.anchor.point,undefined);
  assert.equal(capturePageView(S,surface,[],[1,3,4]).anchor.page,3);
  const positions=pagePositions(result.pages,9);
  const saved=structuredClone(result.nodes);
  for(const n of saved)if(n.target.page)n.target.page=positions[n.target.page];
  verifyMovedOutline(result.nodes,{nodes:saved,pageCount:result.pages.length},positions);
  assert.throws(()=>verifyMovedOutline(result.nodes,{nodes:saved,pageCount:9},positions));
});
test("nested duplicates and matching spans do not expand the selected page set repeatedly",()=>{
  const nodes=Array.from({length:10000},(_,i)=>makeNode("Duplicate "+i,1));
  const plan=bookmarkPagePlan(nodes,nodes,10000,{pages:[1,3,10,10000],extent:"section"});
  assert.deepEqual(plan.pages,[1,3,10,10000]);
  assert.equal(plan.nodes.length,nodes.length);
});