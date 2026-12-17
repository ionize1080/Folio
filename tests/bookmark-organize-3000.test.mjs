import test from "node:test";
import assert from "node:assert/strict";
import { makeNode, validate } from "../src/model.mjs";
import { scopedBookmarks } from "../src/bookmark-navigation.mjs";
import { topicIndex, joinAdjacent, sortOutline, flattenOutline, appendChildTitles } from "../src/bookmark-organize.mjs";
import { PdfEngine } from "../src/pdf-core.mjs";
import { PDFDocument } from "../src/vendor/pdf-lib.js";

const sub = (parent, title, page) => makeNode(title, page, parent.id);
const heading = (title, parent) => ({...makeNode(title, 1, parent?.id), target:{kind:"none"}});
const titles = nodes => nodes.map(n=>n.title);

test("reverse index links to the matching topic, with an independent title, style and destination", async () => {
  const a = heading("Book A"), b = heading("Book B");
  a.italic = true;
  const first = sub(a, "Plate 10", 2), second = sub(b, "Plate 10", 5);
  first.bold = true;
  first.color = "#1256ab";
  first.target = {kind:"dest", named:"Plate A/10", page:2, mode:"XYZ", args:[22, 99.25, null]};
  second.target = {kind:"dest", page:5, mode:"FitR", args:[1, 2, 140, 375]};
  const nodes = [a,first,sub(a,"Plate 2",3),b,second], original = structuredClone(nodes);
  const plan = topicIndex(nodes,nodes,{title:"By topic",locale:"en"});
  const after = plan.apply();
  assert.deepEqual(nodes,original);
  assert.deepEqual(after.slice(0,nodes.length),original);
  assert.equal(plan.groups,2);
  assert.equal(plan.links,3);
  assert.deepEqual(titles(plan.added),["By topic","Plate 2","Book A","Plate 10","Book A","Book B"]);
  const [root, , ,topic,left,right] = plan.added;
  assert.equal(topic.parent,root.id);
  assert.equal(topic.bold,true);
  assert.equal(topic.color,first.color);
  assert.equal(topic.target.kind,"none");
  assert.equal(left.parent,topic.id);
  assert.equal(right.parent,topic.id);
  assert.equal(left.italic,true);
  assert.deepEqual(left.target,first.target);
  assert.notEqual(left.target.args,first.target.args);
  assert.deepEqual(right.target,second.target);
  assert.ok(plan.added.every(n=>n.sourceRef === null));
  const doc = await PDFDocument.create();
  for(let i=0;i<5;i++)doc.addPage([200,500]);
  const engine = new PdfEngine();
  await engine.open(await doc.save());
  const reopened = (await new PdfEngine().open(await engine.save({nodes:after}))).nodes;
  assert.deepEqual(titles(reopened), titles(after));
  assert.equal(reopened.at(-2).target.named,first.target.named);
  assert.deepEqual(reopened.at(-2).target.args,first.target.args);
  assert.equal(reopened.at(-1).target.mode,"FitR");
  assert.deepEqual(reopened.at(-1).target.args,second.target.args);
  assert.equal(reopened.at(-1).target.page,5);
  assert.equal(reopened.at(-1).parent,reopened.at(-3).id);
});

test("topic index handles nested scopes, whole paths, level choices and unsafe actions", () => {
  const root = heading("Volume"), a = sub(root,"Part A",1), b = sub(root,"Part B",2);
  const f = sub(a,"Ｂ 3",3), g = sub(b,"B3",4), h = sub(a,"unresolved",5);
  h.target = {kind:"preserve",external:true,actionType:"GoToR"};
  const j = sub(b,"chain",5);
  j.target.hasNext = true;
  const nodes = [root,a,f,h,b,g,j,makeNode("Cover")];
  const p = topicIndex(nodes,nodes,{loose:true});
  assert.equal(p.links,2);
  assert.equal(p.groups,1);
  assert.equal(p.skipped,3);
  assert.deepEqual(titles(p.added),["Ｂ 3","Part A","Volume","Part B","Volume"]);
  assert.deepEqual(p.added.map(n=>n.target.page),[undefined,undefined,3,undefined,4]);
  assert.equal(topicIndex(nodes,nodes).groups,2);
  assert.equal(topicIndex(nodes,nodes,{loose:true,combine:false}).groups,2);
  assert.deepEqual(titles(topicIndex(nodes,[g],{parentOnly:true}).added),["B3","Part B"]);
  assert.deepEqual(titles(topicIndex(nodes,nodes,{level:2}).added),["Part A","Volume","Part B","Volume"]);
  const branch = scopedBookmarks(nodes,"branch",new Set([b.id]));
  assert.deepEqual(titles(topicIndex(nodes,branch).added),["B3","Part B","Volume"]);
  assert.deepEqual(topicIndex(nodes,[root,h,j],{title:"Avoid empty index"}).apply(),nodes);
  root.title = "  ";
  assert.equal(topicIndex(nodes,nodes).links,0);
  assert.equal(topicIndex(nodes,nodes,{parentOnly:true}).links,2);
});

test("sort keeps unselected slots, whole subtrees, stable ties and non-page anchors", () => {
  const a = makeNode("Exhibit 12",5), b = heading("Map"), c = makeNode("Exhibit 3",2);
  const d = sub(a,"Z",3), e = sub(a,"A",2), f = sub(c,"K",3), g = sub(c,"B",3);
  const nodes = [a,d,e,b,c,f,g];
  const sort = (options, chosen=nodes) => titles(sortOutline(nodes,chosen,{locale:"en",...options}).apply());
  assert.deepEqual(sort({}, [a,c]), titles([c,f,g,b,a,d,e]));
  assert.deepEqual(sort({by:"page",level:1}), titles([c,f,g,b,a,d,e]));
  assert.deepEqual(sort({by:"page",level:1,deeper:true}),titles([c,f,g,b,a,e,d]));
  assert.deepEqual(sort({by:"page",descending:true}), titles(nodes));
  assert.deepEqual(sort({level:2}), titles([a,e,d,b,c,g,f]));
  assert.deepEqual(sort({level:2,descending:true}),titles(nodes));
  assert.equal(d.parent,a.id);
});

test("adjacent merges fold child runs, never bridge an unselected sibling, and protect action chains", () => {
  const a = heading("Group"), b = heading("Group"), c = heading("Group");
  const d = sub(a,"Child",1), e = sub(b,"Child",1), below = sub(e,"Details",2);
  const f = sub(b,"Child",3), g = sub(c,"Child",4);
  g.target.hasNext = true;
  const nodes = [a,d,b,e,below,f,c,g], original = structuredClone(nodes);
  const plan = joinAdjacent(nodes,nodes);
  assert.equal(plan.rows.length,3);
  assert.equal(plan.skipped,2);
  assert.equal(plan.conflicts,0);
  const next = plan.apply();
  assert.deepEqual(titles(next),titles([a,d,below,f,g]));
  assert.equal(next[2].parent,d.id);
  assert.equal(next[3].parent,a.id);
  assert.deepEqual(next.at(-1).target,g.target);
  const approved = joinAdjacent(nodes,nodes,{keepFirst:true});
  assert.equal(approved.conflicts,1);
  assert.deepEqual(titles(approved.apply()),titles([a,d,below,g]));
  assert.deepEqual(joinAdjacent(nodes,[a,c]).apply(),nodes);
  assert.equal(joinAdjacent(nodes,nodes,{level:2}).rows.length,0);
  assert.equal(joinAdjacent(nodes,nodes,{level:1}).rows.length,2);
  assert.deepEqual(nodes,original);
});

test("deep reverse indexes are iterative and keep distinct jump slots even for matching titles", () => {
  const nodes=[heading("Root")];
  for (let i=1;i<=4096;i++)nodes.push(sub(nodes.at(-1),String(i),1));
  const out=topicIndex(nodes,nodes).apply();
  validate(out,1);
  assert.equal(out.length,2*nodes.length);
  assert.equal(out.at(-1).title,"Root");
  assert.equal(out.at(-1).target.page,1);
  const [p] = nodes;
  const both = [p,sub(p,"Topic",2),sub(p,"Topic",7)];
  assert.deepEqual(topicIndex(both,both).added.map(n=>n.target.page),[undefined,2,7]);
});

test("flatten all or selected branches in preorder, retaining external actions and unselected branches",()=>{
  const a=heading("Root"),b=sub(a,"B",1),c=sub(b,"C",2),d=sub(c,"D",6);
  const e=sub(a,"E",4),f=sub(e,"F",3),g=heading("More"),h=sub(g,"H",4);
  d.target={kind:"preserve",external:true,actionType:"URI",hasNext:true};
  d.sourceRef="source-8";
  const nodes=[a,b,c,d,e,f,g,h],original=structuredClone(nodes);
  const plan=flattenOutline(nodes);
  assert.equal(plan.rows.length,6);
  const flat=plan.apply();
  assert.deepEqual(flat,nodes.map(n=>({...n,parent:null})));
  assert.deepEqual(flattenOutline(nodes,{levels:2}).apply().map(n=>n.parent),
    [null,a.id,a.id,a.id,a.id,a.id,null,g.id]);
  assert.deepEqual(flattenOutline(nodes,{roots:new Set([b.id,c.id])}).apply().map(n=>n.parent),
    [null,a.id,a.id,a.id,a.id,e.id,null,g.id]);
  assert.deepEqual(flattenOutline(nodes,{roots:new Set([e.id])}).apply().map(n=>n.parent),
    [null,a.id,b.id,c.id,a.id,a.id,null,g.id]);
  assert.equal(flattenOutline(nodes,{roots:new Set()}).rows.length,0);
  assert.throws(()=>flattenOutline(nodes,{levels:0}));
  assert.deepEqual(nodes,original);
});

test("append child titles in tree order, distinguish direct and branch scopes, and protect action chains",()=>{
  const a=heading("A"),b=sub(a,"B",1),c=sub(b,"C",2),d=sub(c,"D",6),e=sub(a,"E",3);
  const g=heading("Another"),h=sub(g,"H",4);
  const nodes=[a,b,c,d,e,g,h];
  const direct=appendChildTitles(nodes,nodes,{separator:" · "});
  assert.deepEqual(titles(direct.apply()),["A · B · E","B · C","C · D","D","E","Another · H","H"]);
  const branch=appendChildTitles(nodes,[b],{branch:true,separator:"",remove:true});
  assert.deepEqual(titles(branch.apply()),["A","BCD","E","Another","H"]);
  assert.equal(branch.removed.get(d.id),b.id);
  const level=appendChildTitles(nodes,nodes,{level:1,branch:true,remove:true});
  assert.deepEqual(titles(level.apply()),["A B C D E","Another H"]);
  assert.equal(level.links,5);
  d.target={kind:"preserve",hasNext:true,page:6,mode:"Fit",args:[]};
  d.sourceRef="ref-chain";
  h.target={kind:"preserve",external:true,actionType:"URI"};
  const before=structuredClone(nodes);
  const protectedPlan=appendChildTitles(nodes,nodes,{branch:true,remove:true});
  assert.equal(protectedPlan.protectedCount,4);
  assert.deepEqual(titles(protectedPlan.apply()),["A B C D E","B","C","D","Another H","H"]);
  assert.deepEqual(protectedPlan.apply()[3],d);
  assert.deepEqual(nodes,before);
  assert.throws(()=>appendChildTitles(nodes,nodes,{separator:"\0"}));
});

test("append plans skip long titles atomically and flatten deep branches without recursion",()=>{
  const a=heading("A".repeat(32767)),b=sub(a,"B",2);
  const p=appendChildTitles([a,b],[a],{remove:true});
  assert.equal(p.skipped,1);
  assert.deepEqual(p.apply(),[a,b]);
  const nodes=[heading("Root")];
  for(let i=0;i<12000;i++)nodes.push(sub(nodes.at(-1),"X",1));
  const merged=appendChildTitles(nodes,nodes,{branch:true,remove:true});
  assert.equal(merged.apply().length,1);
  assert.equal(merged.apply()[0].title.length,24004);
  assert.ok(flattenOutline(nodes).apply().every(n=>n.parent===null));
});
