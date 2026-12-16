import test from "node:test";
import assert from "node:assert/strict";
import {frameHandles,resizeFrame,handleCursor} from "../src/frame-controls.mjs";
const box=Object.freeze({x:70,y:120,width:100,height:40});

test("each handle fixes the opposite sides and clamps instead of flipping",()=>{
  assert.equal(new Set(frameHandles).size,8);
  for (const edge of frameHandles) {
    const x=edge.includes("w")?1:-1,y=edge.includes("n")?1:-1;
    const f=resizeFrame(box,edge,x*200,y*200);
    assert.equal(f.width,/[we]/.test(edge)?10:100);
    assert.equal(f.height,/[ns]/.test(edge)?10:40);
    assert.equal(edge.includes("w")?f.x+f.width:f.x,x===1?170:70);
    assert.equal(edge.includes("n")?f.y+f.height:f.y,y===1?160:120);
    assert.deepEqual(resizeFrame(box,edge,0,0),box);
  }
});

test("Shift locks corner proportions and does not alter edge-only resize",()=>{
  const f=resizeFrame(box,"nw",-50,-10,true);
  assert.ok(Math.abs(f.width/f.height-2.5)<1e-8);
  assert.equal(f.x+f.width,170);
  assert.equal(f.y+f.height,160);
  assert.deepEqual(resizeFrame(box,"n",0,-20,true),{...box,y:100,height:60});
  assert.equal(handleCursor("n",90),"ew-resize");
  assert.equal(handleCursor("nw",270),"nesw-resize");
  assert.equal(handleCursor("se",180),"nwse-resize");
});
