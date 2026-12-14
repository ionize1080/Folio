import test from "node:test";
import assert from "node:assert/strict";
import { bookmarkSplitGroups } from "../src/document-assembly-ui.mjs";
import { navigationMatches } from "../src/command-palette.mjs";
import { isStandardsReadAction } from "../src/standards-controls.mjs";

test("bookmarkSplitGroups builds chapter ranges with front matter and ignores child nodes", () => {
  const nodes = [
    { id: "1", parentId: null, title: "Chapter 1", target: { page: 3 } },
    { id: "1a", parentId: "1", title: "Section 1.1", target: { page: 4 } },
    { id: "2", parentId: null, title: "Chapter 2", target: { page: 6 } },
    { id: "2dup", parentId: null, title: "Chapter 2 Duplicate Start", target: { page: 6 } },
    { id: "3", parentId: null, title: "Chapter 3", target: { page: 9 } },
    { id: "bad", parentId: null, title: "External", target: { kind: "raw" } },
  ];
  const groups = bookmarkSplitGroups(nodes, 10);
  assert.deepEqual(
    groups.map((g) => ({ title: g.title, pages: g.pages })),
    [
      { title: "front-matter", pages: [1, 2] },
      { title: "Chapter 1", pages: [3, 4, 5] },
      { title: "Chapter 2", pages: [6, 7, 8] },
      { title: "Chapter 3", pages: [9, 10] },
    ],
  );
});

test("navigationMatches resolves :label logical page labels without colliding with command search", () => {
  const labels = ["i", "ii", "iii", "1", "2", "App-A"];
  const nodes = [{ id: "n1", title: "Appendix", target: { page: 6 } }];
  assert.deepEqual(navigationMatches(":iii", nodes, 6, 60, labels), [{ page: 3, label: "iii" }]);
  assert.deepEqual(navigationMatches(":app-a", nodes, 6, 60, labels), [{ page: 6, label: "App-A" }]);
  assert.equal(navigationMatches("iii", nodes, 6, 60, labels), null);
  assert.deepEqual(navigationMatches("4", nodes, 6, 60, labels), [{ page: 4 }]);
  assert.equal(navigationMatches("#appendix", nodes, 6, 60, labels).length, 1);
});

test("isStandardsReadAction distinguishes read-only inspectors from save-copy writers", () => {
  for (const a of ["page-labels", "viewer-preferences", "attachments", "annotations-report", "signatures"]) {
    assert.equal(isStandardsReadAction(a), true);
  }
  for (const a of ["redact", "flatten", "encrypt", "compress"]) {
    assert.equal(isStandardsReadAction(a), false);
  }
});
