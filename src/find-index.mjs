import {readingContent} from "./reading-content.mjs";
// Keep geometry at PDF precision without retaining PDF.js font data or each
// source item. Text offsets are UTF-16, as are RegExp match indices.
export function indexText(items) {
  const offsets = new Uint32Array(items.length * 2);
  const boxes = new Float64Array(items.length * 4);
  const parts = [];
  let length = 0, count = 0, prev, rtlLine = false;
  for (const item of items) {
    const str = item.str;
    if (!str) continue;
    const x = item.transform[4], y = item.transform[5];
    if (prev && !/\s$/.test(prev.str) && !/^\s/.test(str)) {
      const sameLine = Math.abs(y - prev.transform[5]) < Math.max(4, (item.height || 10) * 0.5);
      if (!sameLine) rtlLine = false;
      const gap = (rtlLine || item.dir === "rtl") && x < prev.transform[4]
        ? prev.transform[4] - (x + (item.width || 0))
        : x - (prev.transform[4] + (prev.width || 0));
      const wordGap = rtlLine || item.dir === "rtl" ? .18 : .25;
      if (!sameLine || gap > Math.max(1.5, (item.height || 10) * wordGap)) {
        parts.push(" ");
        length++;
      }
    }
    parts.push(str);
    offsets[count * 2] = length;
    length += str.length;
    offsets[count * 2 + 1] = length;
    boxes[count * 4] = x;
    boxes[count * 4 + 1] = y;
    boxes[count * 4 + 2] = item.width;
    boxes[count * 4 + 3] = item.height;
    count++;
    rtlLine ||= item.dir === "rtl";
    if (item.hasEOL) rtlLine = false;
    prev = item;
  }
  return { text: parts.join(""), offsets, boxes, count };
}

// Scans always start on page 1. An LRU smaller than the document would evict
// every page just before its next use. Keep a bounded prefix instead. Pages
// beyond the budget are still searchable and live only while results need them.
export class FindPageCache {
  pages = new Map();
  pending = new Map();
  bytes = 0;

  constructor(pdf, budget = 24 * 1024 * 1024) {
    this.pdf = pdf;
    this.budget = budget;
  }

  get(page) {
    if (this.pages.has(page)) return this.pages.get(page);
    if (!this.pending.has(page)) {
      // PDF.js extraction cannot itself be aborted. Concurrent searches
      // share that one request; callers check cancellation after it settles.
      const request = this.load(page).finally(() => this.pending.delete(page));
      this.pending.set(page, request);
    }
    return this.pending.get(page);
  }

  async load(page) {
    const source = await this.pdf.getPage(page);
    const entry = indexText((await readingContent(source)).items);
    const bytes = entry.offsets.byteLength + entry.boxes.byteLength + entry.text.length * 2 + 256;
    if (this.bytes + bytes <= this.budget) {
      this.pages.set(page, entry);
      this.bytes += bytes;
    }
    return entry;
  }
}

// Store intervals, even for overlapping matches. Materializing every covered
// run and three strings per hit used to dominate repeat searches.
class Hit {
  constructor(page, entry, start, end, first, last) {
    this.page = page;
    this.entry = entry;
    this.start = start;
    this.end = end;
    this.first = first;
    this.last = last;
  }
  get x() { return this.entry.boxes[this.first * 4]; }
  get y() {
    const i = this.first * 4;
    return this.entry.boxes[i + 1] + (this.entry.boxes[i + 3] || 10) + 12;
  }
  get match() { return this.entry.text.slice(this.start, this.end); }
  get snip() {
    const { text } = this.entry;
    const from = Math.max(0, this.start - 24), to = Math.min(text.length, this.end + 44);
    return [(from ? "…" : "") + text.slice(from, this.start).trimStart(), this.match,
      text.slice(this.end, to).trimEnd() + (to < text.length ? "…" : "")];
  }
  get snippet() { return this.snip.join(""); }
}

export function* pageHits(page, entry, ranges) {
  const { count, offsets } = entry;
  // Starts and ends are monotonic for our literal and regex matchers.
  let first = 0, last = 0;
  for (const [at, length] of ranges) {
    const end = at + length;
    while (first < count && offsets[first * 2 + 1] <= at) first++;
    if (first === count) break;
    if (offsets[first * 2] >= end) continue; // synthetic space between runs
    last = Math.max(last, first);
    while (last + 1 < count && offsets[(last + 1) * 2] < end) last++;
    yield new Hit(page, entry, at, end, first, last);
  }
}

// Only a mounted page needs highlights. Paint each covered PDF run once,
// including when the active result shares a run with a previous match.
export function* pageMarks(pageHits, current) {
  let next = 0;
  for (const hit of pageHits) {
    const { boxes } = hit.entry;
    for (let run = Math.max(next, hit.first); run <= hit.last; run++) {
      const i = run * 4;
      yield {
        x: boxes[i], y: boxes[i + 1], width: boxes[i + 2], height: boxes[i + 3],
        active: current?.page === hit.page && current.first <= run && run <= current.last,
      };
    }
    next = Math.max(next, hit.last + 1);
  }
}

export const FIND_LIMIT = 20000;

export async function scanPages(cache, pageCount, getRanges, signal, progress) {
  const hits = [], byPage = new Map();
  let yielded = performance.now(), reported = -Infinity, prefetched;
  const giveControl = async () => {
    if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
    else await new Promise(resolve => setTimeout(resolve, 0));
    signal.throwIfAborted();
    yielded = performance.now();
  };
  for (let page = 1; page <= pageCount; page++) {
    signal.throwIfAborted();
    if (performance.now() - reported >= 120) {
      progress(page);
      reported = performance.now();
    }
    const request = prefetched ?? cache.get(page);
    // Keep just one page ahead so extraction can overlap matching. Observe
    // a rejection even if this scan ends before awaiting the next page.
    prefetched = page < pageCount ? cache.get(page + 1) : undefined;
    prefetched?.catch?.(() => {});
    const entry = await request;
    signal.throwIfAborted();
    const ranges = await getRanges(entry.text, FIND_LIMIT - hits.length);
    signal.throwIfAborted();
    let marks;
    for (const hit of pageHits(page, entry, ranges)) {
      if (!marks) byPage.set(page, marks = []);
      marks.push(hit);
      hits.push(hit);
      if (hits.length >= FIND_LIMIT) return { hits, byPage };
      if (hits.length % 512 === 0 && performance.now() - yielded > 10) await giveControl();
    }
    if (performance.now() - yielded > 10) await giveControl();
  }
  return { hits, byPage };
}
