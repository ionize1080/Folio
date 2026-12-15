import {test} from "node:test";
import assert from "node:assert/strict";
import {PDFDocument,PDFName} from "../src/vendor/pdf-lib.js";
import {PdfEngine} from "../src/pdf-core.mjs";
import {reviewTools} from "../src/ai-review.mjs";
import {draftRow,replyNote,pageNote,removeComment} from "../src/review-model.mjs";
import tools from "../integrations/chatbox/tool-schema.cjs";
import profile from "../integrations/chatbox/profile.cjs";

const box={x:20,y:50,width:300,height:500};
const note=(page,text)=>pageNote(page,box,text,[.25,.6],0);
const name=PDFName.of;
async function fixture(){
  const d=await PDFDocument.create();
  for(let p=1;p<=3;p++)d.addPage([400,600]).setCropBox(20,50,300,500);
  const initial=new PdfEngine(), engine=new PdfEngine();
  await initial.open(await d.save());
  const bytes=await initial.save({nodes:[],annotations:[
    note(1,"first"),note(2,"Review ORCHID"),note(2,"文".repeat(1200))
  ]});
  await engine.open(bytes);
  const S={bytes,sessionId:"PDF1",pdf:{},info:{pageCount:3,pages:[{box},{box},{box}]},
    annotations:[note(2,"Review draft"),note(3,"third")]};
  const state={S,engine,n:0,allowed:true,approvals:[],calls:0};
  const review=reviewTools({S,rev:()=>"v"+state.n,rotation:()=>90,
    approve:async request=>{state.approvals.push(request);state.onApprove?.();return state.allowed;},
    read:async cursor=>{state.calls++;state.onRead?.();return engine.comments(cursor);},
    apply:annotations=>{S.annotations=annotations;state.n++;}});
  state.read=(args={})=>review("folio_review",args,()=>{});
  state.write=(items,revision="v0")=>review("folio_review_add",{items,revision},()=>{});
  return state;
}
test("review locates PDF and draft comments across bounded cursors without leaking other pages",async()=>{
  const {read}=await fixture();
  let a=await read({page:2,limit:1});
  assert.equal(a.rows[0].id,"p:2:0");assert.equal(a.next,"p:2:1");
  a=await read({page:2,limit:1,cursor:a.next,revision:a.revision});
  assert.equal(a.rows[0].text.length,800);assert.ok(a.rows[0].truncated);
  assert.equal((await read({id:a.rows[0].id})).rows[0].text.length,1200);
  a=await read({page:2,limit:1,cursor:a.next,revision:a.revision});
  assert.equal(a.rows[0].text,"Review draft");assert.equal(a.next,null);
  assert.deepEqual((await read({query:"revIEW",author:"folio"})).rows.map(r=>r.draft),[false,true]);
  assert.equal((await read({page:3})).rows.length,1);
  for(const args of [{page:0},{page:4},{limit:0},{cursor:"d:-1"},{cursor:"p:2:1",page:1},{id:"p:1:88"}])
    await assert.rejects(read(args));
});
test("one revision adds two replies and a rotated note with real /IRT relations across a save",async()=>{
  const {S,read,write,engine,approvals}=await fixture();
  const {rows}=await read({query:"review"});
  const result=await write([{replyTo:rows[0].id,text:"one"},{replyTo:rows[1].id,text:"two"},
    {page:2,text:"three",position:[.25,.6]}]);
  assert.equal(result.revision,"v1");assert.equal(result.applied,3);
  assert.equal(approvals.length,2);assert.equal(approvals[1].items.length,3);
  assert.deepEqual(S.annotations.at(-1).rect,[191,166,209,184]);
  assert.equal((await read({id:result.ids[1]})).rows[0].reply,true);
  const doc=new PdfEngine();
  await doc.open(await engine.save({nodes:[],annotations:S.annotations}));
  const found=doc.comments().rows;
  assert.equal(found.length,8);
  const ref=text=>found.find(x=>x.text===text);
  assert.equal(ref("one").parent,ref("Review ORCHID").ref);
  assert.equal(ref("two").parent,ref("Review draft").ref);
  assert.equal(ref("three").parent,null);
});
test("invalid, cancelled and stale batches leave no partial annotations",async()=>{
  const state=await fixture(),{S,read,write}=state;
  const ok={page:1,text:"accepted"};
  for(const item of [{page:1,text:" "},{replyTo:"d:missing",text:"wrong"},
    {...ok,position:[3,1]},{...ok,replyTo:"p:1:0"},{...ok,text:"A".repeat(1601)}])
    await assert.rejects(write([ok,item]));
  await assert.rejects(write(Array(21).fill(ok)));
  assert.equal(state.approvals.length,0);
  state.allowed=false;
  await assert.rejects(write([ok]),/取消/);
  await assert.rejects(read(),/取消/);
  assert.equal(state.calls,0);
  state.allowed=true;state.onRead=()=>{S.bytes=S.bytes.slice();};
  await assert.rejects(write([{replyTo:"p:1:0",text:"reply"}]),/已更新/);
  state.onApprove=()=>{S.flowDraftDirty=true;};
  await assert.rejects(write([ok]),/页面编辑/);
  S.flowDraftDirty=false;
  state.onApprove=()=>state.n++;
  await assert.rejects(write([ok]),/已更新/);
  await assert.rejects(read({revision:"v0"}),/已更新/);
  assert.equal(S.annotations.length,2);
});
test("duplicate imported ids need not prevent ordinary saves; detached children retain their text",async()=>{
  const {engine}=await fixture();
  const parent=note(1,"parent"),child=replyNote(draftRow(parent),box,"child");
  const grandchild=replyNote(draftRow(child),box,"child 2");
  const rest=removeComment([parent,child,grandchild],parent.id);
  assert.equal(rest[0].text,"child");assert.equal(rest[0].replyTo,undefined);
  assert.equal(rest[1].replyTo.draftId,child.id);
  const annotations=[parent,{...parent,text:"duplicate"}];
  const doc=new PdfEngine();
  await doc.open(await engine.save({nodes:[],annotations}));
  const list=doc.pages[0].node.lookup(name("Annots"));
  const nm=i=>list.lookup(i).lookup(name("NM")).decodeText();
  assert.notEqual(nm(1),nm(2));
  await assert.rejects(engine.save({nodes:[],annotations:[...annotations,child]}),/原批注/);
});
test("a unique review parent survives reordering, never an altered text",async()=>{
  const {engine}=await fixture();
  const parent=engine.comments().rows[1];
  const reply=replyNote(parent,box,"verified");
  const list=engine.pages[1].node.lookup(name("Annots"));
  const a=list.get(0),b=list.get(1);
  list.set(0,b);list.set(1,a);
  const doc=new PdfEngine();
  await doc.open(await engine.save({nodes:[],annotations:[reply]}));
  const rows=doc.comments().rows;
  assert.equal(rows.at(-1).parent,rows.find(r=>r.text===parent.text).ref);
  list.lookup(1).delete(name("Contents"));
  await assert.rejects(engine.save({nodes:[],annotations:[reply]}),/原批注/);
});
test("comment MCP capabilities are typed and transient connection settings are never exported",()=>{
  const [r,w]=["folio_review","folio_review_add"].map(n=>tools.find(t=>t.name===n));
  assert.equal(r.annotations.readOnlyHint,true);assert.equal(w.annotations.readOnlyHint,false);
  assert.ok(w.inputSchema.required.includes("revision"));assert.ok(r.outputSchema.required.includes("rows"));
  const settings={mcp:{servers:[{id:"mine"},{id:"folio-pdf",env:{FOLIO_MCP_TOKEN:"temporary"}}]}};
  assert.deepEqual(profile.migrateSettings(settings).mcp.servers,[{id:"mine"}]);
  assert.equal(settings.mcp.servers.length,2);
});
