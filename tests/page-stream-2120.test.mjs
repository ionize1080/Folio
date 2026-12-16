import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { PDFDocument, PDFName } from "../src/vendor/pdf-lib.js";
import { PdfEngine } from "../src/pdf-core.mjs";
import { buildExportSnapshot, rememberPageContent } from "../src/export-snapshot.mjs";
import { resolvePageInput } from "../src/page-labels.mjs";
import { immutableEdits } from "../src/edit-assets.mjs";

test("page numbers, numeric labels, and case-sensitive roman labels remain distinct", () => {
  const labels = ["ii", "II", "1", "2", "R-5", "=Back"];
  assert.equal(resolvePageInput("1", labels), 1);
  assert.equal(resolvePageInput("=1", labels), 3);
  assert.equal(resolvePageInput("= 2 ", labels), 4);
  assert.equal(resolvePageInput("II", labels), 2);
  assert.equal(resolvePageInput("ii", labels), 1);
  assert.equal(resolvePageInput(" r-5 ", labels), 5);
  assert.equal(resolvePageInput("=Back", labels), 6);
  assert.equal(resolvePageInput(" ", labels), null);
  assert.equal(resolvePageInput("x", null), null);
  assert.equal(resolvePageInput("=9", labels), null);
});

test("only live native validation can bind a stream to the exact immutable preview", async () => {
  const edits = immutableEdits([{page: 1, type: "flow"}]);
  const patch = {page: 1, data: "cQpRCg=="};
  let calls = 0;
  const pdf = { getData: async () => { calls++; return new Uint8Array([1]); } };
  const s = {pdf, nativeEdits: edits, ocr: [], nodes: [], rotation: {}, annotations: []};
  const build = (allow = true) => buildExportSnapshot(s, {}, {capture(){},assert(){}}, allow);
  assert.equal(rememberPageContent(pdf, [...edits], patch), false);
  assert.equal(rememberPageContent(pdf, edits, {...patch, page: 2}), false);
  assert.equal(rememberPageContent(pdf, edits, patch), true);
  const a = await build();
  assert.equal(a.contentPatch, patch);
  assert.equal((await build()).contentRevision, a.contentRevision);
  assert.equal(calls, 0);
  assert.deepEqual([...(await build(false)).contentBytes], [1]);
  s.ocr = [{page: 1}];
  assert.equal((await build()).contentPatch, undefined);
  s.ocr = [];
  s.nativeEdits = immutableEdits([{...edits[0],contentPatch:patch}]);
  assert.equal((await build()).contentPatch, undefined);
  assert.equal(calls, 1);
});

test("page stream reuse checks source, ref and revision across edits, switching pages and undo", async () => {
  const doc = await PDFDocument.create();
  const N = PDFName.of;
  function draw(x) { return "q " + x + " 0 30 50 re f Q\n"; }
  for (const n of [1, 2]) {
    const pg = doc.addPage([200, 200]);
    pg.node.set(N("Contents"), doc.context.register(doc.context.flateStream(draw(n))));
  }
  const source = await doc.save({useObjectStreams:false});
  const engine = new PdfEngine();
  await engine.open(source);
  const digest = async bytes => Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
  const sourceHash = await digest(source);
  function stream(page, x) {
    const ref = engine.pages[page-1].ref;
    return {page, pages:2, ref:[ref.objectNumber,ref.generationNumber], sourceHash, data:btoa(draw(x))};
  }
  const basic = {incrementalResult:true, nodes:[], showBookmarks:false};
  const one = stream(1, 5);
  for (const change of [{page:2}, {ref:[999,0]}, {pages:1}, {sourceHash:"stale"}, {data:""}]) {
    const result = await engine.save({...basic,contentRevision:"a",contentPatch:{...one,...change}});
    assert.equal(result.needsContent,true);
    assert.equal(engine.pendingSave,null);
  }
  let file = source;
  for (const [id, patch, expected] of [
    ["a",one,[5,2]], ["b",stream(1,7),[7,2]], ["b",stream(1,7),[7,2]],
    ["c",stream(2,9),[1,9]], ["a",one,[5,2]], [null,null,[1,2]],
  ]) {
    const saved = await engine.save({...basic, contentRevision:id, contentPatch:patch, baseHash:await digest(file)});
    file = saved.append ? Buffer.concat([file,saved.bytes]) : saved.bytes;
    assert.deepEqual([...engine.pendingCopy()], [...file]);
    engine.commitSave({sha256:await digest(file)});
    const reopened = await PDFDocument.load(file);
    assert.deepEqual(reopened.getPages().map(p => {
      const s = p.node.lookup(N("Contents"));
      return inflateSync(s.getContents()).toString();
    }), expected.map(draw));
  }
});
