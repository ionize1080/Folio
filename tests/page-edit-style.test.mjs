import test from "node:test";
import assert from "node:assert/strict";
import { editStyles, editSoftBreaks, rangeStyle, textChangeRange } from "../src/flow-style.mjs";

test("repeated text uses the actual input location for backspace, delete, cut and insertion", () => {
  const runs = [..."1000"].map((_, i) => ({ start: i, end: i + 1, size: 10 + i }));
  for (const before of [{ start: 1, end: 1 }, { start: 2, end: 2 }, { start: 1, end: 2 }]) {
    const change = textChangeRange("1000", "100", before, 1);
    assert.deepEqual(change, { start: 1, oldEnd: 2, newEnd: 1 });
    const edited = editStyles(runs, "1000", "100", {}, change);
    assert.deepEqual(edited.map(r => r.size), [10, 12, 13]);
  }
  const change = textChangeRange("1000", "10000", { start: 1, end: 1 }, 2);
  const edited = editStyles(runs, "1000", "10000", {}, change);
  assert.deepEqual(edited[0], { start: 0, end: 2, size: 10 });
  assert.equal(runs[0].end, 1);
});

test("adjacent soft and hard newlines remain distinct after deleting or inserting a newline", () => {
  const edit = textChangeRange("甲\n\n乙", "甲\n乙", { start: 1, end: 2 }, 1);
  assert.deepEqual(editSoftBreaks([1], "甲\n\n乙", "甲\n乙", edit), []);
  assert.deepEqual(editSoftBreaks([2], "甲\n\n乙", "甲\n乙", edit), [1]);
  const insert = textChangeRange("甲\n乙", "甲\n\n乙", { start: 1, end: 1 }, 2);
  assert.deepEqual(editSoftBreaks([1], "甲\n乙", "甲\n\n乙", insert), [2]);
});

test("stale IME ranges fall back to matching complete Unicode code points", () => {
  const stale = { start: 0, end: 0 };
  assert.deepEqual(textChangeRange("甲😀乙", "甲😁乙", stale, 3), { start: 1, oldEnd: 3, newEnd: 3 });
  assert.deepEqual(textChangeRange("甲😀乙", "甲😁乙", { start: 2, end: 3 }, 3),
    { start: 1, oldEnd: 3, newEnd: 3 });
  assert.deepEqual(textChangeRange("甲😀😀乙", "甲😀乙", { start: 3, end: 3 }, 1),
    { start: 1, oldEnd: 3, newEnd: 1 });
});

test("pasting an amended paragraph keeps styles and soft breaks on unchanged edges", () => {
  const old = "甲\n2022 年", amended = "甲\n2023 年";
  const change = textChangeRange(old, amended, { start: 0, end: old.length }, amended.length);
  assert.deepEqual(change, { start: 5, oldEnd: 6, newEnd: 6 });
  assert.deepEqual(editSoftBreaks([1], old, amended, change), [1]);
  const runs = [{ start: 0, end: 2, bold: true }, { start: 2, end: 6, size: 11 },
    { start: 6, end: 8, color: "#333333" }];
  assert.deepEqual(editStyles(runs, old, amended, {}, change), runs);
});

test("formatting preserves mixed typography, default gaps and first-match precedence in legacy drafts", () => {
  for (const runs of [
    [{ start: 0, end: 3, size: 11 }, { start: 4, end: 6, size: 12 }],
    [{ start: 3, end: 5, size: 12 }, { start: 0, end: 4, size: 11 }],
  ]) {
    const model = { text: "ABCDEF", size: 10, runs };
    rangeStyle(model, 1, 5, { bold: true });
    assert.equal(model.runs[0].start, 0);
    assert.equal(model.runs.at(-1).end, 6);
    model.runs.forEach((r, i) => {
      if (i) assert.equal(r.start, model.runs[i - 1].end);
      assert(r.end > r.start);
      for (let n = r.start; n < r.end; n++) {
        assert.equal(r.size, runs.find(x => x.start <= n && x.end > n)?.size ?? 10);
        assert.equal(!!r.bold, n >= 1 && n < 5);
      }
    });
  }
});

test("dense ordered runs are visited linearly while applying a range format", () => {
  let visits = 0;
  const n = 3000;
  const runs = Array.from({ length: n }, (_, i) => ({
    get start() { visits++; return i; },
    end: i + 1,
    size: (i % 2) + 11,
  }));
  const model = { text: "字".repeat(n), runs };
  rangeStyle(model, 10, n - 10, { italic: true });
  assert(visits < n * 8);
  assert.equal(model.runs.length, n);
  assert.equal(model.runs[10].italic, true);
  assert.equal(model.runs[n - 10].italic, undefined);
});
