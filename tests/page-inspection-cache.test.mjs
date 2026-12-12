import test from 'node:test';
import assert from 'node:assert/strict';
import {createPageInspectionCache} from '../src/page-inspection-cache.mjs';
test('page edit inspection shares pending work without sharing mutable evidence',async()=>{
  let calls=0;const source=new Uint8Array([1]);
  const read=createPageInspectionCache(async()=>{calls++;return {objects:[{text:'source'}]};});
  const [a,b,warm]=await Promise.all([read(source,1),read(source,1),read.warm(source,1)]);
  assert.equal(warm,undefined);
  a.objects[0].text='edited';assert.equal(b.objects[0].text,'source');assert.equal((await read(source,1)).objects[0].text,'source');assert.equal(calls,1);
  await read(new Uint8Array([2]),1);assert.equal(calls,2);
});
test('failed page inspections retry and bounded cache evicts old pages',async()=>{
  let fail=true,calls=0;const source={};const read=createPageInspectionCache(async(_,p)=>{calls++;if(fail)throw Error('retry');return p;},2);
  await assert.rejects(read(source,1));fail=false;assert.equal(await read(source,1),1);
  await read(source,2);await read(source,3);await read(source,1);assert.equal(calls,5);
});

test("artwork reuses full evidence without exposing text, fonts or mutable matrices", async () => {
  const source = new Uint8Array([1]), calls = [];
  const read = createPageInspectionCache(async (_, page, kind) => {
    calls.push([page, kind]);
    return {
      pageOrigin: [12, 23], pageRotation: 90, fonts: ["large font"],
      objects: [
        {type:"text", index:0, glyphs:[{}]},
        {type:"path", index:1},
        {type:"image", index:2, signature:"original", matrix:[1,0,0,1,45,66]},
      ],
    };
  });
  const [, images, graphics] = await Promise.all([
    read.warm(source, 1), read.artwork(source, 1), read.artwork(source, 1, true),
  ]);
  assert.deepEqual(calls, [[1,"full"]]);
  assert.deepEqual(graphics.objects.map(o=>o.index), [1,2]);
  assert.equal(images.objects.length, 1);
  assert.equal(images.objects[0].signature, "original");
  assert.equal(images.pageRotation, 90);
  assert.equal("fonts" in images, false);
  images.objects[0].matrix[4] = 0;
  graphics.pageOrigin[0] = -1;
  const fresh = await read(source, 1);
  assert.equal(fresh.objects[2].matrix[4], 45);
  assert.equal(fresh.pageOrigin[0], 12);
  read.release(source);
  await read.artwork(source, 1);
  await read.artwork(source, 1, true);
  await read.artwork(source, 1);
  await read(source, 1);
  assert.deepEqual(calls.map(c=>c[1]), ["full", "images", "graphics", "full"]);
});

test("a failed full inspection still allows image editing", async () => {
  const source = {}, calls = [];
  const read = createPageInspectionCache(async (_, page, kind) => {
    calls.push(kind);
    if (kind === "full") throw Error("bad font");
    return {objects:[{type:"image",index:4}]};
  });
  const [, art] = await Promise.all([
    assert.rejects(read.warm(source, 1), /bad font/), read.artwork(source, 1),
  ]);
  assert.equal(art.objects[0].index, 4);
  assert.deepEqual(calls, ["full", "images"]);
});
