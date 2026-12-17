import test from "node:test";
import assert from "node:assert/strict";
import {hasSourceShapes,needsTranscription,transcriptionPlan,transcribedDraft} from "../src/transcribed-text.mjs";

const key="5".repeat(32),restored="b".repeat(32);
const slot=(code,i,overrides={})=>({
  start:i,end:i+1,text:String.fromCodePoint(code),reviewCode:code,reviewKey:key,
  style:{fontResolution:"unresolved",fontName:"Subset"},x:10*i,originX:10*i,w:8,...overrides,
});
const raw=glyphs=>({
  text:glyphs.map(g=>g.text).join(""),originalLayout:{glyphs},runs:[{fontResolution:"unresolved"}],
  fontName:"Subset",charSpacing:47,wordSpacing:-2,horizontalScale:84,
});
const accept=async(cmd,payload)=>{
  assert.equal(cmd,"font-label-outlines");
  assert.equal(payload.faces.length,1);
  return {keys:[restored]};
};

test("OCR review checks one-to-one assignments across lines and separately per face",()=>{
  const model=raw([slot(1,0),slot(2,1),{text:"\n",synthetic:true},slot(1,3)]);
  assert.ok(hasSourceShapes(model)&&needsTranscription(model));
  assert.equal(transcriptionPlan(model,"明年明").reason,"count");
  assert.equal(transcriptionPlan(model,"明\n年明").reason,"count");
  assert.equal(transcriptionPlan(model,"明年\n天").reason,"conflict");
  assert.equal(transcriptionPlan(model,"明明\n明").reason,"conflict");
  assert.equal(transcriptionPlan(model,"明年\n\u0301").reason,"count");
  assert.deepEqual(transcriptionPlan(model,"明年\n明").faces,[{key,pairs:[[1,"明"],[2,"年"]]}]);
  const other=raw([slot(1,0),slot(1,1,{reviewKey:"a".repeat(32)})]);
  assert.equal(transcriptionPlan(other,"明年").faces.length,2);
});

test("verified characters use UTF-16 selection offsets, including repeated whitespace and soft breaks",async()=>{
  const model=raw([slot(1,0),slot(2,1),{text:"\n",synthetic:true},slot(1,3)]);
  const draft=await transcribedDraft(model,"𠀀  文\n𠀀",true,accept);
  assert.deepEqual(draft.originalLayout.glyphs.map(g=>[g.start,g.end]),[[0,2],[2,3],[3,4],[4,5],[5,6],[6,8]]);
  assert.deepEqual(draft.originalLayout.glyphs.slice(1,3).map(g=>[g.x,g.w]),[[8,1],[9,1]]);
  assert.deepEqual(draft.softBreaks,[5]);
  assert.deepEqual(draft.lineStarts,[0,6]);
  assert.equal(draft.fontKey,restored);
  assert.equal(draft.runs.length,1);
  assert.equal(draft.runs[0].end,8);
  assert.ok(!hasSourceShapes(draft)&&!needsTranscription(draft));
  assert.equal(model.originalLayout.glyphs[0].reviewKey,key);
});

test("review preserves previously known characters and never relabels a different word silently",async()=>{
  const known={start:0,end:1,text:"A",style:{fontKey:"d".repeat(32),fontResolution:"embedded"}};
  const model=raw([known,slot(2,1)]);
  await assert.rejects(transcribedDraft(model,"B文",true,accept),/逐字/);
  const draft=await transcribedDraft(model,"A文",true,accept);
  assert.equal(draft.runs[0].fontKey,known.style.fontKey);
  assert.equal(draft.runs[1].fontKey,restored);
  await assert.rejects(transcribedDraft(model,"A文",true,async()=>({keys:[""]})),/原字形/);
  await assert.rejects(transcribedDraft(model,"\x92",false),/异常字符/);
});

test("a chosen substitute clears the previous font, glyphs and PDF-specific spacing",async()=>{
  const m=raw([slot(1,0),slot(1,1)]);
  const draft=await transcribedDraft({...m,typingStyle:{},fastLayout:{},cjkFontKey:key},"第一页\n正文",false);
  assert.equal(draft.text,"第一页\n正文");
  assert.deepEqual(draft.lineStarts,[0,4]);
  assert.deepEqual(draft.runs,[]);
  assert.equal(draft.layoutMode,"reflow");
  assert.equal(draft.fontResolution,"user-selected");
  assert.deepEqual([draft.charSpacing,draft.wordSpacing,draft.horizontalScale],[0,0,100]);
  for(const k of ["typingStyle","fastLayout","originalLayout","cjkFontKey"])assert.ok(!(k in draft));
});
