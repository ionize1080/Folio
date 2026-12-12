// node tests/flow-hit-benchmark-290.cjs "D:\APP\PDF Samples\PitStopReference.pdf" 12
// Times coordinate resolution only. Each indexed drag includes tree construction.
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require("playwright");
const { NativeBridge } = require("../native-bridge.cjs");

async function main() {
  const [, , file, page = "1"] = process.argv;
  if (!file || !Number.isSafeInteger(+page) || +page < 1)
    throw Error("Expected a PDF path and an optional 1-based page number");
  const root = path.resolve(__dirname, "..");
  const native = new NativeBridge(
    path.join(root, "native"),
    process.env.FOLIO_PYTHON,
  );
  let browser;
  try {
    const { objects, size, tables } = await native.request({
      command: "inspect",
      input: path.resolve(file),
      page: +page,
    });
    browser = await chromium.launch({
      headless: true,
      ...(process.platform === "win32" ? { channel: "chrome" } : {}),
    });
    const tab = await browser.newPage();
    await tab.exposeFunction("loadFont", (fontKey) =>
      native.request({ command: "font-fast", fontKey }),
    );
    await tab.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.hostname !== "localhost") return route.abort();
      if (url.pathname === "/")
        return route.fulfill({
          body: "<!doctype html>",
          contentType: "text/html",
        });
      if (!/^\/[\w-]+\.mjs$/.test(url.pathname)) return route.abort();
      return route.fulfill({
        body: fs.readFileSync(path.join(root, "src", url.pathname.slice(1))),
        contentType: "text/javascript",
      });
    });
    await tab.goto("http://localhost/");
    const result = await tab.evaluate(
      async ({ objects, size, tables }) => {
        const { pageCandidates, createHitTester } = await import(
          "/flow-page-model.mjs"
        );
        const { canFast, fastLayout, FastFonts } = await import(
          "/fast-layout.mjs"
        );
        const m = pageCandidates(objects, ...size, [], tables)
          .map((c) => c.model)
          .filter(
            (m) =>
              m.originalLayout &&
              !m.rotation &&
              !m.writingMode?.startsWith("vertical") &&
              canFast(m),
          )
          .sort((a, b) => b.text.length - a.text.length)[0];
        if (!m)
          throw Error("No horizontal paragraph with original glyph positions");
        const fonts = new FastFonts((_, args) => window.loadFont(args.fontKey));
        await fonts.prepare(m);
        const { glyphs, anchors } = fastLayout(m, fonts.measure);
        const points = Array.from({ length: 240 }, (_, i) => {
          const g = glyphs[Math.floor((i * glyphs.length) / 240)];
          return [g.x + g.w * (i % 2 ? 0.75 : 0.25), g.y + g.h / 2];
        });
        // Reference implementation from 3915c67 for the same horizontal input.
        function exhaustive(x, y) {
          const blank = Object.entries(anchors).find(
            ([, a]) =>
              a &&
              y >= a.y &&
              y <= a.y + a.h &&
              !glyphs.some(
                (g) =>
                  g.w > 0.05 &&
                  g.h > 0.05 &&
                  g.y < a.y + a.h &&
                  g.y + g.h > a.y,
              ),
          );
          if (blank) return +blank[0];
          const distance = (g) =>
            Math.max(g.x - x, 0, x - g.x - g.w) ** 2 +
            4 * Math.max(g.y - y, 0, y - g.y - g.h) ** 2;
          const g = glyphs.reduce((a, b) =>
            distance(b) < distance(a) ? b : a,
          );
          return x > g.x + g.w / 2 ? g.end : g.start;
        }
        const hit = createHitTester(glyphs, anchors);
        for (const [x, y] of points)
          if (exhaustive(x, y) !== hit(x, y))
            throw Error("Changed caret offset");
        function sample(indexed, count) {
          let sum = 0;
          const start = performance.now();
          for (let i = 0; i < count; i++) {
            const resolve = indexed
              ? createHitTester(glyphs, anchors)
              : exhaustive;
            for (const [x, y] of points) sum += resolve(x, y);
          }
          window.checksum = sum;
          return (performance.now() - start) / count;
        }
        sample(false, 2);
        sample(true, 32);
        const before = [],
          after = [];
        for (let i = 0; i < 7; i++) {
          if (i % 2) after.push(sample(true, 32));
          before.push(sample(false, 1));
          if (!(i % 2)) after.push(sample(true, 32));
        }
        const median = (values) => values.sort((a, b) => a - b)[3];
        const exhaustiveMs = median(before),
          indexedMs = median(after);
        return {
          glyphs: glyphs.length,
          points: points.length,
          exhaustiveMs,
          indexedMs,
          speedup: exhaustiveMs / indexedMs,
        };
      },
      { objects, size, tables },
    );
    console.log(
      JSON.stringify({
        file: path.basename(file),
        page: +page,
        chromium: browser.version(),
        ...result,
      }),
    );
  } finally {
    native.cancel();
    await browser?.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
