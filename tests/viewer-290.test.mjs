import test from "node:test";
import assert from "node:assert/strict";
import { PageSurface } from "../src/viewer.mjs";
import { MAX_SCROLL_LENGTH, virtualAxis } from "../src/scroll-axis.mjs";

function setup(t, count = 64) {
  const dpr = Object.getOwnPropertyDescriptor(globalThis, "devicePixelRatio");
  Object.defineProperty(globalThis, "devicePixelRatio", { configurable: true, value: 1 });
  t.after(() => {
    if (dpr) Object.defineProperty(globalThis, "devicePixelRatio", dpr);
    else delete globalThis.devicePixelRatio;
  });
  const pages = Array.from({ length: count }, (_, i) => ({
    box: { width: i % 3 === 0 ? 142 : 270, height: i % 4 === 0 ? 380 : 105 },
    rotation: i % 9 === 0 ? 90 : 0,
    userUnit: i % 13 === 0 ? 1.2 : 1,
  }));
  return Object.assign(Object.create(PageSurface.prototype), {
    host: { clientWidth: 820, clientHeight: 620, scrollTop: 0, scrollLeft: 0 },
    settings: {}, entries: new Map(), fallback: new Map(), stage: { style: {} },
    layout: "continuous", cover: true, gaps: true, viewRotation: 0, epoch: 0, tileSerial: 0,
    s: { pdf: {}, page: 30, rotation: {}, zoom: "1", info: { pages, pageCount: count } },
  });
}

test("warm zoom reuses the index and reads viewport width once for 10000 pages", async t => {
  const s = setup(t, 10000);
  let reads = 0;
  Object.defineProperty(s.host, "clientWidth", { get: () => { reads++; return 840; } });
  await s.refresh(null, false);
  const first = s.boxes, byPage = s.boxByPage;
  const width = first[5999].w;
  s.s.zoom = "1.25";
  reads = 0;
  await s.refresh(null, false);
  assert.equal(reads, 1);
  assert.equal(s.boxes, first);
  assert.equal(s.boxByPage, byPage);
  assert.equal(s.boxByPage.get(6000).w, width * 1.25);
});

test("the viewport index matches exhaustive intersection on uneven spreads and rotated pages", async t => {
  const s = setup(t);
  for (const layout of ["continuous", "two-continuous", "single", "two", "horizontal"]) {
    for (const cover of [true, false]) {
      s.layout = layout;
      s.cover = cover;
      await s.refresh(null, false);
      for (const b of s.boxes) {
        for (const [x, y] of [[b.x, b.y], [b.x + b.w, b.y + b.h], [b.x - 45, b.y - 45]]) {
          const all = s.boxes.filter(item => item.x + item.w > x && item.y + item.h > y &&
            item.x < x + 400 && item.y < y + 300);
          assert.deepEqual(s.boxesIn(x, y, 400, 300), all);
        }
      }
    }
  }
});

test("a giant foldout does not force a full scan for scrolling or AI view context", async t => {
  const s = setup(t, 10000);
  s.s.info.pages[0] = { box: { width: 100, height: 4_000_000 }, rotation: 0 };
  await s.refresh(null, false);
  const y = s.host.scrollTop = s.boxByPage.get(9800).y;
  let reads = 0;
  s.boxes = new Proxy(s.boxes, { get(target, key) {
    if (typeof key === "string" && /^\d+$/.test(key)) reads++;
    return target[key];
  } });
  assert.equal(s.boxesIn(0, y, 820, 620)[0].page, 9800);
  assert.equal(s.context().visiblePages.some(({ page }) => page === 9800), true);
  assert(reads < 100, `read ${reads} page boxes`);
});

test("compressed scrollbars preserve exact PDF jumps, native drag and both endpoints", () => {
  for (const horizontal of [true, false]) {
    const pos = horizontal ? "scrollLeft" : "scrollTop";
    let raw = 0;
    const host = {
      clientWidth: 640, clientHeight: 640,
      get [pos]() { return raw; },
      set [pos](value) { raw = Math.round(value); },
    };
    assert.equal(virtualAxis(host, MAX_SCROLL_LENGTH, horizontal), null);
    const axis = virtualAxis(host, 88765432, horizontal);
    axis.value = 62102345.25;
    assert(raw < MAX_SCROLL_LENGTH);
    assert.equal(axis.value, 62102345.25);
    host[pos] = (MAX_SCROLL_LENGTH - 640) / 2;
    assert.equal(axis.value, (88765432 - 640) / 2);
    axis.value = Infinity;
    assert.equal(axis.value, 88765432 - 640);
    assert.equal(raw, MAX_SCROLL_LENGTH - 640);
    axis.value = -10;
    assert.equal(axis.value, 0);
  }
});

test("canvas budget evicts hidden pages while preserving the editor and accounting for fallbacks", async t => {
  const s = setup(t);
  s.s.flowEdit = { editing: true, page: 1 };
  const entry = page => ({
    b: { x: 0, y: 1000 * page, w: 800, h: 900, page },
    canvas: { width: 2000, height: 3000 },
    ratio: 1, lastUsed: page, tiles: new Map(),
    shell: { dataset: { ready: "true" }, remove() {}, querySelectorAll() { return []; } },
  });
  for (let n = 1; n <= 7; n++) s.entries.set(n, entry(n));
  s.fallback.set(1, entry(1));
  s.entries.get(1).tiles.set("0:0", {
    ready: true, canvas: { width: 512, height: 512, remove() {} },
  });
  assert.equal(s.canvasBytes(), 8 * 24_000_000 + 512 * 512 * 4);
  await s.renderTiles(s.tileSerial);
  assert(s.canvasBytes() <= 128 * 1024 * 1024);
  assert(s.entries.has(1));
  assert(!s.entries.has(2));
  s.cancel();
  await s.update(false);
  assert.equal(s.canvasBytes(), 0);
});
