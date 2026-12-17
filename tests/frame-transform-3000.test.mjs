import assert from "node:assert/strict";
import test from "node:test";
import {frameHandles} from "../src/frame-controls.mjs";
import {fastLayout} from "../src/fast-layout.mjs";
import { validSpacing, recoverSpacing } from "../src/frame-spacing.mjs";
import {alignDrag,guideIndex} from "../src/frame-guides.mjs";
import {
  frameMatrix,applyMatrix,inverseMatrix,frameBoundsOnPage,frameBox,localPoint,
  displayGlyphs,referencePoint,changeFrame,rotatePose,resizePose,framePose,
  setFramePose,pivotNames,
} from "../src/frame-transform.mjs";

const source={frame:{x:104.375,y:151.75,width:142.5,height:40}};
const near=(a,b,t=1e-7)=>assert.ok(Math.abs(a-b)<t,a+" vs "+b);
function match(a,b) {near(a.x,b.x);near(a.y,b.y);}

const metric = ch => ({width:({i:3,F:9,".":3,"1":3,"8":9})[ch]||6,fontKey:"face"});
function placed(old,text,x=[40,46,49.18,55.18]) {
  const settings = {size:12,align:"left",lineHeight:1.4};
  const frame = {x:40,y:40,width:90,height:22};
  const style = {fontKey:"face",size:12};
  return {text,frame,editedFrame:true,fontKey:"face",layoutMode:"preserve",
    ...settings,pageWidth:500,pageHeight:700,
    originalLayout:{text:old,settings,frame,glyphs:[...old].map((ch,i)=>({
      start:i,end:i+1,text:ch,originX:x[i],baseline:51,style,
      x:x[i],y:42,w:metric(ch).width-.4,h:9,
    }))}};
}

test("proportional swaps reverse without losing kerning or moving other columns",()=>{
  for (const text of ["Aixx","Ai x","A.xx"]) {
    const other="AF"+text.slice(2);
    const first=placed(text,other),before=structuredClone(first);
    const made=fastLayout(first,metric);
    const x=made.glyphs.map(g=>g.originX);
    near(x[2],55.18);
    assert.deepEqual(first,before);
    const back=fastLayout(placed(other,text,x),metric);
    back.glyphs.forEach((g,i)=>near(g.originX,before.originalLayout.glyphs[i].originX));
  }
  const digits=fastLayout(placed("A8xx","A1xx",[40,46,55,61]),metric);
  near(digits.glyphs[2].originX,55);
  const table=fastLayout(placed("Aixx","AFxx",[40,46,49,100]),metric);
  near(table.glyphs[2].originX,55);
  near(table.glyphs[3].originX,100);
});

test("a narrow correction keeps the original slot even when the next glyph is kerned",()=>{
  const x=[40,46,54.61,60.64];
  const shortened=fastLayout(placed("A8xx","A1xx",x),metric);
  assert.deepEqual(shortened.glyphs.map(g=>g.originX),x);
  assert.deepEqual(shortened.spacing,[1,4,1,9,12,100,-1]);
  const back=placed("A1xx","A8xx",x);
  back.originalLayout.spacing=shortened.spacing;
  const restored=fastLayout(back,metric);
  assert.deepEqual(restored.glyphs.map(g=>g.originX),x);
  assert.equal(restored.spacing,undefined);
  back.text="Axxx";
  assert.equal(recoverSpacing(back,metric),undefined);
});

test("a supplementary replacement sharing its high surrogate keeps one UTF-16 slot",()=>{
  const m=placed("A𠀀x","A𠀁x",[40,46,52]);
  const glyphs=m.originalLayout.glyphs;
  glyphs[1].end=3;
  glyphs[2].start=3;
  glyphs[2].end=4;
  const measure=ch=>({...metric(ch),width:ch==="𠀁"?3:6});
  const edited=fastLayout(m,measure);
  assert.deepEqual(edited.spacing,[1,4,1,6,12,100,-1,3,3,0]);
  assert.equal(edited.glyphs[1].text,"𠀁");
  assert.equal(edited.glyphs[2].start,3);
});

test("a wider last column reports overset without disturbing earlier columns",()=>{
  const m=placed("AAix","AAFx",[40,46,84,87]);
  m.frame.width=53;
  const out=fastLayout(m,metric);
  assert.deepEqual(out.glyphs.map(g=>g.originX),[40,46,84,93]);
  assert.equal(out.frameOverset,true);
  assert.equal(out.overflow,true);
  m.allowOverflow=true;
  const allowed=fastLayout(m,metric);
  assert.equal(allowed.overflow,false);
  assert.equal(allowed.frameOverset,true);
  const copy=placed("AAFx","AAix",allowed.glyphs.map(g=>g.originX));
  copy.frame.width=53;
  copy.originalLayout.spacing=allowed.spacing;
  const back=fastLayout(copy,metric);
  assert.deepEqual(back.glyphs.map(g=>g.originX),[40,46,84,87]);
  assert.equal(back.frameOverset,false);
});

test("a synthetic hard break cannot change saved spacing or carry a stale caret",()=>{
  const first=placed("Aix\nz","AFx\nz",[40,46,49.18,55.18,40]);
  first.frame.height=40;
  first.originalLayout.glyphs[4].baseline=67.8;
  const out=fastLayout(first,metric);
  const back=placed("AFx\nz","Aix\nz",out.glyphs.map(g=>g.originX));
  back.frame.height=40;
  back.originalLayout.spacing=out.spacing;
  back.originalLayout.glyphs[3].originX=222;
  back.originalLayout.glyphs[4].baseline=67.8;
  const restored=fastLayout(back,metric);
  assert.equal(restored.layoutMode,"原始字位");
  near(restored.glyphs[2].originX,49.18);
  near(restored.anchors[3].x,55.18);
  near(restored.glyphs[4].originX,40);
  near(restored.glyphs[4].baseline,67.8);
});

test("soft wrapping a heading keeps the word spacing when a shorter correction rejoins it",()=>{
  const original="Aix end",wide="AFx end";
  const x=[40,46,49.18,55.18,58.1,64.17,70.19];
  const m=placed(original,wide,x);
  m.frame.width=36.5;
  const out=fastLayout(m,metric);
  assert.equal(out.wrap[0],4);
  near(out.wrap[1],2.92);
  near(out.glyphs[4].originX,40);
  near(out.glyphs[4].baseline,67.8);
  const copy=placed(wide,original,out.glyphs.map(g=>g.originX));
  copy.frame.width=m.frame.width;
  copy.originalLayout.wrap=out.wrap;
  copy.originalLayout.glyphs.forEach((g,i)=>{
    g.y=out.glyphs[i].y;
    g.baseline=out.glyphs[i].baseline;
  });
  const restored=fastLayout(copy,metric);
  assert.equal(restored.wrap,undefined);
  restored.glyphs.forEach((g,i)=>{near(g.originX,x[i]);near(g.baseline,51);});
  // A stale spacing hint cannot pull a hard line into another one.
  copy.originalLayout.wrap=[1,4000];
  near(fastLayout(copy,metric).glyphs[4].baseline,67.8);
});

test("an equal-width correction can recover full positions after a saved wrap without storing text",()=>{
  const before="Aix end",after="AFx end";
  const x=[40,46,49.18,55.18,58.1,64.17,70.19];
  const original=placed(before,after,x);
  original.frame.width=36.5;
  const saved=fastLayout(original,metric);
  assert.ok(validSpacing(saved.spacing,before.length));
  assert.ok(saved.spacing.every(Number.isFinite));
  const copy=placed(after,before,saved.glyphs.map(g=>g.originX));
  copy.frame.width=36.5;
  copy.originalLayout.spacing=saved.spacing;
  copy.originalLayout.glyphs.forEach((g,i)=>{
    g.y=saved.glyphs[i].y;g.baseline=saved.glyphs[i].baseline;
  });
  const corrected=fastLayout(copy,metric);
  assert.equal(corrected.spacing,undefined);
  corrected.glyphs.forEach((g,i)=>{near(g.originX,x[i]);near(g.baseline,51);});
  near(corrected.anchors[4].x,x[4]);
  near(corrected.anchors[4].y,51-12*.85);
  assert.ok(!validSpacing([...saved.spacing,2,1,1],7));
  assert.ok(!validSpacing(saved.spacing,4));
  copy.originalLayout.spacing=[...saved.spacing.slice(0,7),0,25000,0];
  assert.ok(fastLayout(copy,metric).glyphs.every(g=>g.originX<200));
  copy.originalLayout.spacing=saved.spacing;
  copy.frame={...copy.frame,width:150};
  assert.notEqual(fastLayout(copy,metric).layoutMode,"原始字位");
});

test("alignment guides are zoom independent and Shift never moves a locked axis",()=>{
  const index=guideIndex([{x:70,y:30,width:110,height:21},{x:70,y:70,width:70,height:20}],600,800);
  const f={x:40,y:50,width:80,height:24};
  const snapped=alignDrag(index,f,{x:29,y:2},2);
  assert.equal(snapped.x,30);
  assert.equal(snapped.y,1);
  assert.deepEqual(snapped.vertical,{pos:70,from:30,to:90});
  assert.equal(alignDrag(index,f,{x:29,y:2},4).x,29);
  const middle=alignDrag(index,f,{x:221,y:337},2);
  assert.equal(middle.x,220);
  assert.equal(middle.y,338);
  assert.equal(alignDrag(index,f,{x:30,y:0},1,true).y,0);
});

test("frame-only resize and content scaling share an anchor but change different dimensions",()=>{
  const free=resizePose(source,"se",75,14,false,false);
  assert.deepEqual(free.frame,{...source.frame,width:217.5,height:54});
  assert.equal(free.frameTransform,undefined);
  const bound=resizePose(source,"se",75,14,true,false);
  assert.equal(bound.frame.width,source.frame.width);
  assert.equal(bound.frame.height,source.frame.height);
  assert.deepEqual(frameBox(bound),free.frame);
  near(bound.frameTransform.scaleX,217.5/142.5);
  near(bound.frameTransform.scaleY,54/40);
  const more=resizePose(bound,"e",87,30,false,false);
  near(frameBox(more).width,304.5);
  near(more.frameTransform.scaleX,bound.frameTransform.scaleX);
  match(referencePoint(bound,"nw"),referencePoint(more,"nw"));
});

test("the selected reference point survives numeric transforms and a round trip",()=>{
  for (const pin of pivotNames) {
    const p=referencePoint(source,pin);
    const t=changeFrame(source,{angle:25.7,skew:-12,scaleX:1.75,scaleY:.65},pin);
    match(p,referencePoint(t,pin));
    const m=frameMatrix(t), inverse=inverseMatrix(m);
    for (const [x,y] of [[0,0],[100.5,105.6],[812,509],[-40,60]]) {
      const pixel=applyMatrix(m,x,y);
      match(localPoint(t,pixel),{x,y});
      match(applyMatrix(inverse,pixel.x,pixel.y),{x,y});
    }
    const bounds=frameBoundsOnPage(t);
    for (const corner of ["nw","ne","se","sw"]) {
      const v=referencePoint(t,corner);
      assert.ok(v.x>=bounds.x-1e-5&&v.x<=bounds.x+bounds.width+1e-5);
      assert.ok(v.y>=bounds.y-1e-5&&v.y<=bounds.y+bounds.height+1e-5);
    }
    const restored=changeFrame(t,{angle:0,skew:0,scaleX:1,scaleY:1},pin);
    match(restored.frame,source.frame);
    assert.equal(restored.frameTransform,undefined);
    const mutable=framePose(t);
    setFramePose(mutable,restored);
    assert.ok(!("frameTransform" in mutable));
    assert.equal(t.frameTransform.angle,25.7);
  }
});

test("all grips resize in local axes and Ctrl preserves proportions after rotating and skewing",()=>{
  for(const angle of [0,37,90,157,-25,270]) for (const skew of [0,14]) {
    const base=changeFrame(source,{angle,skew,scaleX:1.2,scaleY:.7});
    for(const linked of [false,true]) for (const [i,edge] of frameHandles.entries()) {
      const opposite=frameHandles[(i+4)%8],fixed=referencePoint(base,opposite);
      for(const proportional of [true,false]) {
        const result=resizePose(base,edge,13,-5,linked,proportional);
        match(referencePoint(result,opposite),fixed);
        if (proportional) {
          const box=frameBox(result);
          near(box.width/box.height,142.5*1.2/28);
        } else if (edge.length===2) {
          const old=referencePoint(base,edge);
          match(referencePoint(result,edge),{x:old.x+13,y:old.y-5});
        }
        if (linked) near(result.frame.width,source.frame.width);
        else near(result.frameTransform.scaleY,base.frameTransform.scaleY);
      }
    }
  }
});

test("rotation uses the shortest arc, snaps to 15 degrees, and transforms all four ink corners",()=>{
  const c=referencePoint(source),start={x:c.x,y:c.y-20},to={x:c.x+15,y:c.y-11};
  const r=rotatePose(source,start,to,"c",true);
  assert.equal(r.frameTransform.angle,60);
  const quarter=rotatePose(source,start,{x:c.x+20,y:c.y});
  assert.equal(quarter.frameTransform.angle,90);
  const [g]=displayGlyphs(quarter,[{x:c.x-3,y:c.y+4,w:22,h:8,originX:c.x,baseline:c.y}]);
  near(g.x,c.x-12);near(g.y,c.y-3);near(g.w,8);near(g.h,22);
  near(g.originX,c.x);near(g.baseline,c.y);
});

test("invalid measurements do not insert NaN and a crossed edge cannot reverse ink",()=>{
  assert.deepEqual(changeFrame(source,{x:NaN}),framePose(source));
  const limited=resizePose(source,"nw",1000000,1000000,true,true);
  const box=frameBox(limited);
  assert.ok(box.width>=1 && box.height>=1);
  match(referencePoint(limited,"se"),referencePoint(source,"se"));
});
