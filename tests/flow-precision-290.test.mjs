import test from "node:test";
import assert from "node:assert/strict";
import { fastLayout } from "../src/fast-layout.mjs";
import {
  caretRect,
  createHitTester,
  hitGlyph,
  hitOffset,
  pageCandidates,
} from "../src/flow-page-model.mjs";

const frame = { x: 20, y: 30, width: 120, height: 100 };
const model = (text, extra) => ({
  text,
  size: 10,
  lineHeight: 1.4,
  align: "left",
  frame,
  ...extra,
});
const measure = (ch, style) => ({ width: style.size, fontKey: style.fontKey });

test("drag index matches exhaustive nearest-ink search, including ties, gutters and astral text", () => {
  const gs = Array.from({ length: 1307 }, (_, i) => ({
    start: i * 2,
    end: i * 2 + 2,
    text: "😀",
    x: (i % 34) * 8.32 + (i % 34 >= 17 ? 50 : 0),
    y: Math.floor(i / 34) * 13.14 + (i % 5 === 0 ? -2 : 0),
    w: i % 11 === 0 ? 0 : 9,
    h: 9,
  }));
  gs[gs.length - 1] = { ...gs[0], start: 9998, end: 10000 };
  const anchors = [];
  for (const g of gs) anchors[g.start] = { x: g.x, y: g.y, h: g.h };
  const hit = createHitTester(gs, anchors);
  assert.equal(hit(0, -2), 0);
  for (let i = 0; i < 1200; i++) {
    const x = ((i * 163.1) % 381) - 25,
      y = ((i * 71.7) % 581) - 25;
    const expected = hitGlyph(gs, x, y);
    assert.equal(
      hit(x, y),
      x > expected.x + expected.w / 2 ? expected.end : expected.start,
    );
  }
});

test("sparse native anchors and empty vertical columns stay clickable without losing mouse position", () => {
  const sparse = { 7: { x: 15, y: 20, h: 12 } };
  assert.equal(createHitTester([], sparse)(350, 22), 7);
  assert.equal(hitGlyph([], 30, 30), null);
  const r = fastLayout(
    model("甲乙\n\n文字", { writingMode: "vertical-rl" }),
    measure,
  );
  const hit = createHitTester(r.glyphs, r.anchors);
  assert.equal(hit(r.anchors[3].x + 2, 95), 3);
  const g = r.glyphs[1];
  assert.equal(hit(g.x + 4, g.y + 8), g.end);
  assert.equal(caretRect(r.glyphs, 1, model("甲乙")).vertical, true);
});

test("rotated glyphs use their reading direction and the full transformed caret segment", () => {
  for (const [rotation, x, y, dx, dy] of [
    [90, 130, 30, 0, 1],
    [180, 140, 120, -1, 0],
    [270, 20, 130, 0, -1],
  ]) {
    const r = fastLayout(model("AB", { rotation }), measure);
    const a = r.anchors[0];
    assert.deepEqual([a.x, a.y], [x, y]);
    const hit = createHitTester(r.glyphs, r.anchors);
    for (const distance of [1, 9]) {
      const px = x + dx * distance + (dx ? 0 : 5);
      const py = y + dy * distance + (dy ? 0 : 5);
      assert.equal(hit(px, py), distance === 1 ? 0 : 1);
      assert.equal(hitOffset(r.glyphs, px, py), hit(px, py));
    }
  }
});

test("lookahead measures brackets, word fragments and tracking in their own font runs", () => {
  const m = model("甲（AB）", {
    runs: [
      { start: 0, end: 2, fontKey: "han" },
      { start: 2, end: 3, fontKey: "latin", charSpacing: 2 },
      { start: 3, end: 4, fontKey: "bold", horizontalScale: 150 },
      { start: 4, end: 5, fontKey: "han" },
    ],
    frame: { ...frame, width: 46 },
  });
  const r = fastLayout(m, (ch, style) => {
    assert.equal(
      style.fontKey,
      ch === "A" ? "latin" : ch === "B" ? "bold" : "han",
    );
    return measure(ch, style);
  });
  assert.equal(r.glyphs[2].line, 1);
  assert.equal(r.glyphs[3].line, 1);
});

function object(index, text, x, y, width) {
  return {
    index,
    signature: String(index),
    type: "text",
    flowEditable: true,
    text,
    size: 10,
    fontKey: "embedded",
    matrix: [1, 0, 0, 1, x, 800 - y],
    bounds: [x, 800 - y - 2, x + width, 800 - y + 8],
  };
}

test("tagged saved paragraph restores verified logical text before geometry sorting", () => {
  const text = "first\n words on next line";
  const src = [
    object(36, "first", 345, 100, 34),
    object(37, " words", 379, 100, 50),
    object(38, "on next line", 215, 116, 76),
  ].map((o) => ({
    ...o,
    structureParagraph: 12,
    flowGroup: 320,
    flowText: text,
    flowSoftBreaks: [5],
  }));
  const [p] = pageCandidates(src, 600, 800);
  assert.equal(p.model.text, text);
  assert.deepEqual(
    p.model.sources.map((s) => s.index),
    [36, 37, 38],
  );
  assert.deepEqual(p.model.softBreaks, [5]);
  assert.equal(p.model.styleMappingWarning, undefined);
  src[1].text = " replacement";
  assert.notEqual(pageCandidates(src, 600, 800)[0].model.text, text);
});

test("tags and table boxes cannot force opposite reading directions into one editor", () => {
  const src = [object(0, "ABC", 50, 100, 40), object(1, "DEF", 100, 110, 40)];
  src[1].matrix = [0, -1, 1, 0, 100, 690];
  for (const o of src) o.structureParagraph = 42;
  for (const cells of [[], [{ id: "c", bounds: [40, 80, 150, 130] }]]) {
    const result = pageCandidates(src, 600, 800, [], [{ id: "table", cells }]);
    assert.equal(result.length, 2);
    assert.deepEqual(result.map((c) => c.model.rotation).sort(), [0, 90]);
    assert(result.every((c) => !c.model.cell));
  }
});

test("single-glyph CJK columns advance down, independent of the glyph rotation", () => {
  const src = [..."天地玄黄"].map((text, i) => {
    const y = 100 + i * 15;
    return {
      ...object(i, text, 80, y, 10),
      matrix: [0, 1, -1, 0, 80, 800 - y],
      glyphs: [
        { text, x: 72, y: y - 10, w: 10, h: 10, originX: 80, baseline: y },
      ],
    };
  });
  const [p] = pageCandidates(src, 600, 800);
  assert.equal(p.model.writingMode, "vertical-rl");
  assert.equal(p.model.text, "天地玄黄");
  const r = fastLayout(p.model, measure);
  const hit = createHitTester(r.glyphs, r.anchors);
  for (const [i, g] of r.glyphs.entries()) {
    assert.equal(g.rotation, 270);
    assert.deepEqual([g.originX, g.baseline], [80, 100 + i * 15]);
    assert.equal(hit(g.x + 5, g.y + 1), i);
    assert.equal(hit(g.x + 5, g.y + 9), i + 1);
  }
  assert.equal(
    pageCandidates([...src].reverse(), 600, 800)[0].model.writingMode,
    "horizontal-tb",
  );
});

test("splitting a PDF ligature by substitution or selection styling never stacks letters", () => {
  const source = object(0, "fix", 35, 70, 48);
  source.glyphs = [...source.text].map((text, i) => {
    const x = i < 2 ? 35 : 46;
    return { text, x, y: 62, w: 8, h: 10, originX: x, baseline: 70 };
  });
  const m = pageCandidates([source], 600, 800)[0].model;
  const original = fastLayout(m, measure);
  assert.deepEqual(
    original.glyphs.map((g) => g.originX),
    [35, 35, 46],
  );
  for (const change of [
    { text: "iix" },
    {
      text: "fia",
      runs: [
        { ...m.runs[0], end: 1, color: "#bf2600" },
        { ...m.runs[0], start: 1 },
      ],
    },
    {
      runs: [
        { ...m.runs[0], end: 1, color: "#bf2600" },
        { ...m.runs[0], start: 1 },
      ],
    },
  ]) {
    const r = fastLayout({ ...m, ...change }, measure);
    assert(r.glyphs[1].originX > r.glyphs[0].originX);
  }
});

test("synthetic word gaps between PDF subsets do not invalidate anchored geometry", () => {
  const src = [object(0, "A", 30, 50, 8), object(1, "BC", 42, 50, 16)];
  src[0].fontKey = "small-caps";
  for (const o of src)
    o.glyphs = [...o.text].map((text, i) => ({
      text,
      x: o.matrix[4] + i * 8,
      y: 42,
      w: 8,
      h: 10,
      originX: o.matrix[4] + i * 8,
      baseline: 50,
    }));
  const m = pageCandidates(src, 600, 800)[0].model;
  assert.equal(m.text, "A BC");
  assert.equal(fastLayout(m, measure).layoutMode, "原始字位");
  assert.equal(
    fastLayout({ ...m, layoutMode: "reflow" }, measure).layoutMode,
    "快速排版",
  );
});
