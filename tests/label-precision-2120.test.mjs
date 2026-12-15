import { test } from "node:test";
import assert from "node:assert/strict";
import { formatPageLabel, pageLabelPreview, parsePageLabel } from "../src/page-labels.mjs";

test("ISO 32000-2 Table 161 repeats letters with no alias at 313", () => {
  for (const [n, value] of [[1,"A"], [26,"Z"], [27,"AA"], [28,"BB"], [52,"ZZ"], [53,"AAA"], [313,"A".repeat(13)]]) {
    assert.equal(formatPageLabel("A", n), value);
    assert.equal(formatPageLabel("a", n, "Z-"), "Z-" + value.toLowerCase());
    assert.equal(parsePageLabel(value, { alphabetic: true }).value, n);
  }
  assert.notEqual(parsePageLabel("AB", {alphabetic: true}).key, parsePageLabel("BB", {alphabetic: true}).key);
  assert.equal(formatPageLabel("R", 4001), "MMMMI");
  assert.equal(parsePageLabel("mmmmii").value, 4002);
  assert.equal(formatPageLabel("A", 2147483647), "2147483647");
});

test("preview covers a late selected range, preserves prefixes and does not reorder input", () => {
  const ranges = [
    {startPage: 102, style: "", prefix: "Part I", start: 1},
    {startPage: 101, style: "A", prefix: "册-", start: 52},
    {startPage: 1, style: "D", prefix: "", start: 2},
  ];
  assert.deepEqual(pageLabelPreview(ranges, 102, 101, 3), [
    {page:100, label:"101"}, {page:101, label:"册-ZZ"}, {page:102, label:"Part I"},
  ]);
  assert.equal(ranges[0].startPage, 102);
  assert.deepEqual(pageLabelPreview([], 1), [{page:1,label:"1"}]);
});
