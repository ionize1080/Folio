import test from "node:test";
import assert from "node:assert/strict";
import { aiDockWidth } from "../src/ai-resize.mjs";

test("AI sidebar follows narrow windows and leaves a usable document column", () => {
  assert.equal(aiDockWidth(800, null).width, 360);
  assert.equal(aiDockWidth(1250, null).width, 480);
  for (const viewport of [780,799,800,900,960,1024,1250,1440,1920]) {
    const {width,max}=aiDockWidth(viewport, 9999);
    assert.equal(width,max);
    assert.ok(viewport-Math.ceil(viewport*.2)-max>=200);
    assert.ok(viewport-aiDockWidth(viewport,9999,true).width>=400);
  }
});

test("AI sidebar limits custom widths only while space is constrained", () => {
  assert.equal(aiDockWidth(1440, 660).width, 660);
  assert.equal(aiDockWidth(800, 660).width, 440);
  assert.equal(aiDockWidth(800, 660, true).width, 400);
  assert.equal(aiDockWidth(1440, 660).width, 660);
  assert.equal(aiDockWidth(1440, 100).width, 280);
  assert.equal(aiDockWidth(800, NaN).width, 360);
  assert.equal(aiDockWidth(1920, 1800).width, 1000);
});
