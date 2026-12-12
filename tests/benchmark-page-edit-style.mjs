// Opt-in CPU benchmark. Example: node tests/benchmark-page-edit-style.mjs 3915c67 100000
// Measures only rangeStyle on a synthetic paragraph with one style run per
// character. It excludes opening, rendering, history, PDF writing and disk I/O.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rangeStyle } from "../src/flow-style.mjs";

const [, , revision, count = "10000"] = process.argv;
assert(/^[a-f0-9]{7,40}$/i.test(revision), "Supply the baseline Git commit hash");
const n = Number(count);
assert(Number.isSafeInteger(n) && n >= 10 && n <= 100000);
const source = execFileSync("git", ["show", revision + ":src/flow-style.mjs"]);
const { rangeStyle: original } = await import("data:text/javascript;base64," + source.toString("base64"));

function trial(size) {
  const paragraph = {
    text: "字".repeat(size),
    runs: Array.from({ length: size }, (_, i) => ({
      start: i, end: i + 1, bold: i % 2 === 0, fontName: "Folio", size: 12, color: "#123456",
    })),
  };
  return (apply) => {
    const model = { ...paragraph };
    const start = performance.now();
    apply(model, Math.floor(size / 5), Math.floor(size * 4 / 5), { color: "#ff0000", bold: true });
    return { ms: performance.now() - start, runs: model.runs };
  };
}
const warm = trial(1000);
for (let i = 0; i < 4; i++) {
  warm(original);
  warm(rangeStyle);
}
const apply = trial(n), baseline = [], current = [];
for (let i = 0; i < 3; i++) {
  const first = apply(i % 2 ? rangeStyle : original);
  const second = apply(i % 2 ? original : rangeStyle);
  assert.deepEqual(first.runs, second.runs);
  baseline.push(i % 2 ? second.ms : first.ms);
  current.push(i % 2 ? first.ms : second.ms);
}
const median = (values) => [...values].sort((a, b) => a - b)[1];
const oldMs = median(baseline), newMs = median(current);
console.log(JSON.stringify({ case: "synthetic rangeStyle", revision, runs: n, baseline,
  current, oldMs, newMs, speedup: oldMs / newMs }));
