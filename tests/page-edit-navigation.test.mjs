import test from "node:test";
import assert from "node:assert/strict";
import { PageSurface } from "../src/viewer.mjs";

function viewer(editor) {
  return Object.assign(Object.create(PageSurface.prototype), {
    s: {page: 1, flowEdit: editor, info: {pageCount: 8}, pdf: {getPage: async () => ({})}},
    past: [{page: 5}], future: [], navigation: 0, boxByPage: new Map(),
    capture() { return {page: this.s.page}; },
    async refresh() {},
  });
}

test("overlapping page jumps finish the draft once and remember only the actual origin", async () => {
  let commits = 0;
  const gate = Promise.withResolvers();
  const v = viewer({page: 1, async finish(save) {
    assert.equal(save, true);
    ++commits;
    await gate.promise;
    v.s.flowEdit = null;
  }});
  const one = v.go("2"), two = v.go("3");
  assert.equal(v.s.page, 1);
  gate.resolve();
  await Promise.all([one, two]);
  assert.equal(commits, 1);
  assert.equal(v.s.page, 3);
  assert.deepEqual(v.past.map(a => a.page), [5, 1]);
});

test("same-page moves keep image edits and rejected commits preserve history for retry", async () => {
  const v = viewer(null);
  let attempts = 0;
  v.s.imageEdit = {page: 1, async finish() {
    if (!attempts++) throw Error("cannot apply");
    v.s.imageEdit = null;
  }};
  await v.go(1, null, false);
  assert.equal(attempts, 0);
  await assert.rejects(v.history(-1), /cannot apply/);
  assert.equal(v.s.page, 1);
  assert.equal(v.past.length, 1);
  assert.equal(v.future.length, 0);
  await v.history(-1);
  assert.equal(v.s.page, 5);
  assert.equal(v.future[0].page, 1);
  assert.equal(attempts, 2);
});
