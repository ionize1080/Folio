import test from "node:test";
import assert from "node:assert/strict";
import {
  FindPageCache, FIND_LIMIT, indexText, pageHits, pageMarks, scanPages,
} from "../src/find-index.mjs";
import { findPattern, findRanges } from "../src/find-matches.mjs";

function run(str, x = 0, y = 50, width = 10) {
  return { str, transform: [1, 0, 0, 1, x, y], width, height: 9 };
}
const literal = text => findRanges(text, findPattern("aa", {}), true);

test("index joins adjacent runs, inserts spaces across gaps, skips markers and preserves coordinates", () => {
  const entry = indexText([run("甲"), { type: "beginMarkedContent" }, run("乙", 10),
    run(""), run("丙", 26.75), run("😀", 0, 39.25)]);
  assert.equal(entry.text, "甲乙 丙 😀");
  const hits = [...pageHits(2, entry, [[0, 2], [2, 1], [3, 4]])];
  assert.equal(hits.length, 2, "a synthetic separator alone cannot be highlighted");
  assert.deepEqual(hits.map(h => [h.page, h.x, h.y, h.match]), [[2, 0, 71, "甲乙"], [2, 26.75, 71, "丙 😀"]]);
  assert.deepEqual(hits[0].snip, ["", "甲乙", " 丙 😀"]);
  assert.equal(hits[1].snippet, entry.text);
  const marks = [...pageMarks(hits, hits[1])];
  assert.deepEqual(marks.map(m => m.active), [false, false, true, true]);
  assert.equal(marks.at(-1).y, 39.25);
});

test("overlapping matches draw each covered text run once with the active hit on top", () => {
  const entry = indexText([run("a"), run("aa", 10), run("a", 20)]);
  const hits = [...pageHits(5, entry, literal(entry.text))];
  assert.deepEqual(hits.map(h => [h.first, h.last]), [[0, 1], [1, 1], [1, 2]]);
  assert.deepEqual([...pageMarks(hits, hits[1])].map(m => m.active), [false, true, false]);
  assert.deepEqual([...pageMarks(hits, { ...hits[1], page: 7 })].map(m => m.active), [false, false, false]);
});

test("cache shares in-flight work, evicts failed requests and respects its byte budget", async () => {
  let calls = 0;
  const cache = new FindPageCache({ async getPage() {
    calls++;
    if (calls === 1) throw Error("page failed");
    return { async getTextContent() { return { items: [run("aaaa")] }; } };
  } }, 320);
  await assert.rejects(cache.get(1), /page failed/);
  const second = cache.get(1);
  assert.equal(cache.get(1), second);
  assert.equal(await second, cache.get(1));
  const { hits, byPage } = await scanPages(cache, 4, literal, new AbortController().signal, () => {});
  assert.equal(hits.length, 12);
  assert.equal(byPage.size, 4);
  assert.equal(calls, 5, "an uncached prefetched page is not loaded twice");
  assert.ok(cache.bytes > 0 && cache.bytes <= 320);
  assert.equal(cache.pages.size, 1);
  assert.equal(cache.pending.size, 0);
});

test("aborted requests cannot publish results, even if the next page was already being extracted", async () => {
  const controller = new AbortController();
  const pages = [];
  const cache = new FindPageCache({ async getPage(page) {
    pages.push(page);
    return { async getTextContent() { return { items: [run("aaa")] }; } };
  } });
  const pending = scanPages(cache, 1000, literal, controller.signal, () => {});
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(pages, [1, 2]);
  const next = await scanPages(cache, 2, literal, new AbortController().signal, () => {});
  assert.deepEqual(next.hits.map(h => h.page), [1, 1, 2, 2]);
  assert.deepEqual(pages, [1, 2]);
});

test("literal scans stop at the global result cap within a dense page", async () => {
  const cache = new FindPageCache({ async getPage() {
    return { async getTextContent() { return { items: [run("a".repeat(FIND_LIMIT + 10))] }; } };
  } });
  const { hits, byPage } = await scanPages(cache, 1, literal, new AbortController().signal, () => {});
  assert.equal(hits.length, FIND_LIMIT);
  assert.equal([...pageMarks(byPage.get(1), hits.at(-1))].length, 1);
});
