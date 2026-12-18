import test from "node:test";
import assert from "node:assert/strict";
import {hasSourceShapes,needsTranscription,transcriptionPlan,transcribedDraft,reviewPunctuation,sourceLineCount} from "../src/transcribed-text.mjs";

import {paragraphSelection,paragraphRegion,reviewRange,paragraphProof,rebaseIssues,paragraphReadings} from "../src/paragraph-ocr.mjs";

import {visualRows,markMarginalOutlines} from "../src/flow-regions.mjs";


test("review jumps use the sorted OCR line order and UTF-16 positions after spacing",()=>{
  const block=(x,y,text,confidence=1,needsReview=false)=>({text,confidence,needsReview,
    quad:[[x,y],[x+10,y],[x+10,y-10],[x,y-10]]});
  const digit=block(42,31,"3",1,true);
  digit.diagnostic={reasons:["glyph-retry"]};
  const {text,issues}=paragraphProof([block(26,60,"test",.6),block(0,60,"𠮷ID"),
    block(74,30,"章"),digit,block(5,31,"第"),block(0,11,"  ")]);
  assert.equal(text,"𠮷ID test\n第3章");
  assert.deepEqual(issues.map(q=>[q.start,q.end,text.slice(q.start,q.end),q.recovered]),
    [[5,9,"test",""],[11,12,"3","3"]]);
  assert.equal(issues[1].quad,digit.quad);
  const inserted="另起一行\n"+text;
  const moved=rebaseIssues(issues,text,inserted,[0,0]);
  assert.deepEqual(moved.map(q=>inserted.slice(q.start,q.end)),["test","3"]);
  assert.equal(moved[0].start,10);
  assert.deepEqual(rebaseIssues(issues,text,"新段落",[0,text.length]),[]);
});

test("review jumps follow replacements, deletions and repeated symbols",()=>{
  const marks=[{start:1,end:2,quad:[]},{start:4,end:6,quad:[]}];
  const ranges=items=>items.map(s=>[s.start,s.end]);
  const next=(s,range)=>ranges(rebaseIssues(marks,"333甲乙丙",s,range));
  assert.deepEqual(next("3333甲乙丙",[0,0]),[[2,3],[5,7]]);
  assert.deepEqual(next("3333甲乙丙",[2,2]),[[1,2],[5,7]]);
  assert.deepEqual(next("33甲乙丙",[0,1]),[[0,1],[3,5]]);
  assert.deepEqual(next("3𠮷3甲乙丙",[1,2]),[[1,3],[5,7]]);
  assert.deepEqual(next("333甲第二项",[4,6]),[[1,2],[4,7]]);
  assert.deepEqual(next("333甲乙",[5,6]),[[1,2],[4,5]]);
  assert.deepEqual(next("333甲",[4,6]),[[1,2],[4,4]]);
});

test("a reverse-painted footer number stays independent of the body and the two marks",()=>{
  const at=(index,text,codes,xs,baseline,rule=false)=>({
    type:"text",flowEditable:true,index,text,size:12,matrix:[12,0,0,12,xs[0],800-baseline],
    bounds:[Math.min(...xs),800-baseline,Math.max(...xs)+(rule?11:5),810-baseline],
    glyphs:codes.map((code,j)=>slot(code,j,{text:text[j],x:xs[j],originX:xs[j],baseline,
      w:rule?11:5,h:rule ? .3 : 10})),
  });
  const items=y=>[
    at(0,"+",[43],[136],y,true),at(1,"123 ",[49,50,51],[120,113,106],y+2),
    at(2,"+",[43],[84],y,true),
  ];
  const footer=items(710);
  markMarginalOutlines(footer,800);
  assert.ok(footer.every(o=>o.isolatedMargin));
  assert.equal(footer[1].text,"321");
  assert.deepEqual(footer[1].glyphs.map(g=>g.reviewCode),[51,50,49]);
  const body=items(450);
  markMarginalOutlines(body,800);
  assert.ok(body.every(o=>!o.isolatedMargin));
  assert.equal(body[1].text,"123 ");
  for(const flags of [{flowDirection:"rtl"},{verticalMetrics:true},{matrix:[0,12,-12,0,120,90]}]){
    const special=items(710);
    Object.assign(special[1],flags);
    markMarginalOutlines(special,800);
    assert.equal(special[1].text,"123 ");
  }
  const different=items(710);
  different[2].glyphs[0].reviewCode=44;
  markMarginalOutlines(different,800);
  assert.ok(different.every(o=>!o.isolatedMargin));
});

test("same-size outline digits stay between their source words despite a small baseline shift",()=>{
  const part=(index,base,u,size=10,review=true)=>({
    base,u,end:u+5,o:{index,size,glyphs:[review?{reviewKey:key}:{}]},
  });
  const group=(...items)=>visualRows(items,{direction:"ltr",rotation:0})
    .map(row=>row.parts.map(q=>q.o.index));
  const a=part(0,40,10),b=part(2,40,22);
  assert.deepEqual(group(a,part(1,41.52,16),b),[[0,1,2]]);
  assert.deepEqual(group(a,part(1,38.4,16),b),[[0,1,2]]);
  assert.equal(group(a,part(1,41.5,16,7),b).length,2);
  assert.equal(group(a,part(1,41.5,16,10,false),b).length,2);
  assert.equal(group(a,part(1,43,16),b).length,2);
  assert.equal(group(a,part(1,41.5,95),b).length,2);
  const heading=part(-1,38.6,3,18);
  const digit=part(1,41,16);
  assert.deepEqual(group(heading,a,digit,b),[[-1,0,1,2]]);
  assert.equal(digit.base,41);
  assert.deepEqual(group(a,part(1,42,16),b),[[0,1,2]]);
  assert.equal(group(a,part(4,42,16),b).length,2);
});

test("paragraph OCR excludes only nearby visible objects outside the selection",()=>{
  const objects=[
    {index:0,type:"text",bounds:[10,32,40,44],renderMode:0},
    {index:1,type:"text",bounds:[44,32,53,44],renderMode:0},
    {index:2,type:"text",bounds:[57,32,82,44],renderMode:1},
    {index:3,type:"text",bounds:[10,11,82,20],renderMode:2},
    {index:4,type:"text",bounds:[44,33,50,42],renderMode:3},
    {index:5,type:"path",bounds:[12,33,80,42]},
    {index:6,type:"text",bounds:[83,32,90,44],renderMode:2},
  ];
  const model={size:12,sources:[{index:0},{index:2}]},result={objects,size:[100,100]};
  const expected={count:7,selected:[[0,10,32,40,44],[2,57,32,82,44]],
    exclude:[[1,44,32,53,44],[6,83,32,90,44]]};
  for(const pageRotation of [0,90,180,270]){
    const info={...result,pageRotation};
    assert.deepEqual(paragraphSelection(model,info),expected);
    const region=paragraphRegion(model,info);
    assert.equal(region.length,4);
    assert.ok(region.every(n=>n>=0&&n<=1));
  }
  assert.equal(paragraphSelection({sources:[{index:4}]},result),undefined);
  assert.equal(paragraphSelection({sources:[{index:3}]},result),undefined);
  assert.equal(paragraphSelection({sources:[{index:1},{index:99}]},result),undefined);
  assert.equal(paragraphSelection({sources:[]},result),undefined);
});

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

test("retry a single verified horizontal row, never infer labels from count alone",()=>{
  const glyphs=[12,13,14,15].map((code,i)=>slot(code,i,{y:10,h:10,baseline:19}));
  const model={...raw(glyphs),sources:[{index:0}]};
  const object={index:0,type:"text",bounds:[0,20,40,30],glyphs,matrix:[1,0,.2,1,0,0]};
  assert.equal(paragraphSelection(model,{objects:[object]}).proofLine,4);
  assert.equal(paragraphSelection(model,{objects:[{...object,matrix:[0,1,-1,0,0,0]}]}),undefined);
  for(const invalid of [{direction:"rtl"},{rotation:90},{text:"一\n二"},
      {writingMode:"vertical-rl"},raw([...glyphs,slot(16,0,{baseline:19,h:10})]),
      raw([glyphs[0],{...glyphs[1],baseline:40}]),raw([glyphs[0],{...glyphs[1],reviewKey:null}])])
    assert.equal(sourceLineCount({...model,...invalid}),0);
  const quad=[[0,30],[40,30],[40,20],[0,20]];
  const candidate={text:"第2版)",agreements:3,confidence:.97,needsReview:true,quad};
  const block={text:"第第2版）",quad,confidence:.9};
  const readings=(line={},blocks=[block],base=model)=>paragraphReadings({
    blocks,diagnostics:{lineCandidate:{...candidate,...line}}},base,[0,0,40,40]);
  const only=readings({},[]);
  assert.equal(only.length,1);
  assert.equal(only[0].proof.onlyLine,true);
  assert.equal(only[0].proof.text,"第2版)");
  const [retried,original]=readings();
  assert.equal(retried.proof.text,"第2版)");
  assert.equal(original.proof.text,block.text);
  assert.deepEqual(retried.proof.issues,[{start:0,end:1,quad:[[0,30],[8,20]]}]);
  for(const invalid of [{agreements:1},{confidence:NaN},{confidence:.89},{quad:null},{text:"第2版"},
      {text:"第第版)"},{text:"第\n2版)"},{needsReview:false}])
    assert.equal(readings(invalid).length,1);
  // The detector is already consistent. Never override it with a different digit.
  assert.equal(readings({},[{...block,text:"第1版)"}]).length,1);
  assert.equal(readings({},[block],{...model,direction:"rtl"}).length,1);
  const [changed]=readings({text:"𠀀2版)"},[{...block,text:"𠀀𠀀2版）"}]);
  assert.equal(changed.proof.issues[0].end,2);
  const [number]=readings({text:"2.5"},[{...block,text:"25"}],raw(glyphs.slice(0,3)));
  assert.equal(number.proof.text,"2.5");
  assert.deepEqual([number.proof.issues[0].start,number.proof.issues[0].end],[1,2]);
});

test("locate count and repeated-letter discrepancies without splitting surrogate pairs",()=>{
  const glyphs=[slot(1,0),slot(2,1),{text:"\n",synthetic:true},slot(3,3),slot(1,4)];
  const source=raw(glyphs);
  const text="𠀀 乙\n𠀁丁";
  const issue=transcriptionPlan(source,text);
  assert.equal(issue.reason,"conflict");
  assert.deepEqual(reviewRange(text,issue.current),[7,8]);
  assert.deepEqual(reviewRange(text,issue.previous),[0,2]);
  const short="𠀀乙\n字";
  const count=transcriptionPlan(source,short);
  assert.deepEqual(count,{reason:"count",line:1,expected:2,actual:1});
  assert.deepEqual(reviewRange(short,count),[4,5]);
  assert.deepEqual(transcriptionPlan(source,"甲乙丙"),{reason:"count",line:0,expectedRows:2,actualRows:1});
  assert.deepEqual(transcriptionPlan(source,"甲乙\n丙甲\n"),{reason:"count",line:2,expectedRows:2,actualRows:3});
});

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

test("OCR punctuation suggestions keep the strict face mapping and UTF-16 offsets",()=>{
  const model=raw([slot(1,0),slot(2,1),slot(3,2),{text:"\n",synthetic:true},slot(1,4),slot(2,5),slot(3,6)]);
  const original="𠀀（，\n𠀀(,";
  const proposed=reviewPunctuation(model, original);
  assert.deepEqual(proposed,{text:"𠀀（，\n𠀀（，",count:2});
  assert.equal(transcriptionPlan(model,original).reason,"conflict");
  assert.equal(transcriptionPlan(model,proposed.text).count,6);
  assert.equal(reviewPunctuation(model,proposed.text),null);
  assert.equal(reviewPunctuation(model,"A（，\nＢ(,"),null);
  assert.equal(reviewPunctuation(model,"１（，\n1(,"),null);
  assert.equal(reviewPunctuation(model,"A（，\nA("),null);
  assert.deepEqual(reviewPunctuation(model,"A（，\nA(,"),{text:"A(,\nA(,",count:2});
  const twoFaces=raw([slot(1,0),slot(1,1,{reviewKey:"a".repeat(32)})]);
  assert.equal(reviewPunctuation(twoFaces,"（("),null);
  const repeated=raw([slot(2,0),slot(2,1),slot(2,2)]);
  assert.deepEqual(reviewPunctuation(repeated,"：:："),{text:"：：：",count:1});
  const paired=raw(Array.from([1,2,3,1,4,3,1,5,3],(code,i)=>slot(code,i)));
  assert.deepEqual(reviewPunctuation(paired,"（甲)（乙)(丙)"),{text:"(甲)(乙)(丙)",count:2});
  assert.deepEqual(reviewPunctuation(paired,"[甲］[乙］［丙］"),{text:"［甲］［乙］［丙］",count:2});
  assert.equal(reviewPunctuation(raw([slot(2,0),slot(2,1),slot(3,2)]),"：::"),null);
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
