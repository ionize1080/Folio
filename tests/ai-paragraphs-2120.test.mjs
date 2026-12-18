import assert from 'node:assert/strict';
import test from 'node:test';
import {replacePassages, paragraphTools} from '../src/ai-paragraphs.mjs';

function model(text) {
  return {text,pageWidth:440,pageHeight:600,frame:{x:21,y:50,width:308,height:18},
    sources:[{index:0,signature:"source"}],runs:[{start:0,end:text.length,size:13}],softBreaks:[]};
}

test('exact paragraph changes keep UTF-16 offsets, local style and logical wraps',()=>{
  const m={...model("文😀文\n2024"),softBreaks:[4],acceptPaintOrder:true,fastLayout:{old:true},
    runs:[{start:0,end:3,bold:true},{start:3,end:9,color:"#224488"}]};
  const revised=replacePassages(m,[{before:"文",occurrence:2,after:"资料"},{before:"2024",after:"2026"}]);
  assert.equal(revised.text,"文😀资料\n2026");
  assert.deepEqual(revised.softBreaks,[5]);
  assert.deepEqual(revised.runs,[{start:0,end:3,bold:true},{start:3,end:10,color:"#224488"}]);
  assert.equal(revised.acceptPaintOrder,undefined);
  assert.equal(revised.fastLayout,undefined);
  assert.equal(m.text,"文😀文\n2024");
});

test('ambiguous, missing, duplicate, overlapping, empty and split scalar edits are rejected',()=>{
  for(const edits of [
    [{before:"A",after:"Z"}],
    [{before:"A",occurrence:3,after:"B"}],
    [{before:"A",occurrence:2,after:"B"},{before:"A",occurrence:2,after:"Z"}],
    [{before:"AA",after:"B"},{before:"A",occurrence:2,after:"Z"}],
    [{before:"AA",after:" "}],
    [{before:"AA",after:"\ud83d"}],
    [{before:"AA",after:"\0"}],
    [{before:"AA",after:"AA"}],
    [{before:"X",after:"B"}],
  ]) assert.throws(()=>replacePassages(model("AA"),edits));
});

function fixture(state={}) {
  const S={pdf:{},bytes:new Uint8Array([1]),sessionId:"A",info:{pageCount:2,
    pages:[1,2].map(()=>({box:{width:440,height:600}}))},nativeEdits:[],ocr:[]};
  const data={S,rev:1,asked:0,writes:0,checked:0};
  const tool=paragraphTools({
    S,rev:()=>"A/"+data.rev,
    approve:async req=>{ data.asked++; state.onApprove?.(data,req);return !state.deny; },
    inspect:async()=>{state.onInspect?.(data);return {size:[440,600],objects:[]};},
    candidates:()=>["A. 1234","B. 1234","C. 1234"].map((text,i)=>({id:"t.1."+(i+1),model:model(text)})),
    layout:async m=>{
      state.onLayout?.(data);
      return {fragment:"base64",mappingComplete:true,glyphs:[{text:m.text[0],x:22,y:52,w:8,h:12,baseline:62}],...state.layout};
    },
    request:async req=>{data.checked++;assert.equal(req.command,"flow-background");state.onWrite?.(data);},
    apply:async next=>{data.writes++;data.rev++;S.nativeEdits=next;},
  });
  data.read=(args={})=>tool("folio_paragraphs",{page:1,...args},()=>{});
  data.write=(args={})=>tool("folio_replace_text",{page:1,revision:"A/1",
      changes:[{id:"t.1.2",before:"1234",after:"4321"}],...args},()=>{});
  return data;
}

test('reading is paged, bounded and scoped to the document revision',async()=>{
  const app=fixture();
  const first=await app.read({query:"1234",limit:2});
  assert.equal(first.items.length,2);
  assert.equal(first.nextOffset,2);
  assert.deepEqual(Object.keys(first.items[0]).sort(),["bounds","edited","id","text","truncated"]);
  await assert.rejects(app.read({offset:2}));
  assert.equal((await app.read({offset:2,revision:first.revision})).items[0].text,"C. 1234");
  for(const args of [{limit:41},{page:0},{page:1.5},{offset:-1},{query:"a".repeat(201)}])
    await assert.rejects(app.read(args));
  assert.equal(app.writes,0);
});

test('preview validates actual writing without committing and the batch is one transaction',async()=>{
  const app=fixture();
  const result=await app.write();
  assert.equal(result.applied,false);
  assert.equal(app.writes,0);
  assert.equal(app.checked,1);
  const changes=[{id:"t.1.2",before:"1234",after:"4321"},{id:"t.1.2",before:"B.",after:"Z."}];
  const done=await app.write({apply:true,changes});
  assert.equal(app.writes,1);
  assert.equal(done.changes,2);
  assert.equal(done.paragraphs,1);
  assert.equal(done.revision,"A/2");
  assert.equal(result.preview[0].currentId,"t.1.2");
  assert.equal(done.preview[0].id,"t.1.2");
  assert.equal(done.preview[0].currentId,"t.1.1");
  assert.equal(app.S.nativeEdits[0].model.text,"Z. 4321");
  await assert.rejects(app.write({apply:true}));
  assert.equal(app.writes,1);
});

test('declines or changes during every async step leave the document untouched',async()=>{
  for(const state of [{deny:true},{onApprove:d=>d.rev++},{onInspect:d=>d.S.bytes=new Uint8Array(1)},
    {onLayout:d=>d.S.flowDraftDirty=true},{onWrite:d=>d.S.sessionId="other"},
    {onWrite:()=>{throw Error("tagged owner");}},{layout:{frameOverset:true}},{layout:{mappingComplete:false}},
    {layout:{glyphs:[{x:0,y:-50,w:10,h:10}]}}]) {
    const app=fixture(state);
    await assert.rejects(app.write({apply:true}));
    assert.equal(app.writes,0);
  }
});
