// Run with node tests/find-290.cjs. --benchmark also runs on v2.8.6 for comparison.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

async function makeFixture(file) {
  const { PDFDocument } = await import("../src/vendor/pdf-lib.js");
  const doc = await PDFDocument.create();
  for (let i = 1; i <= 200; i++) {
    const page = doc.addPage([595, 842]);
    for (let row = 1; row <= 25; row++) {
      page.drawText(`${i}.${row} • Folio test Folio item Folio text Folio sample`,
        { x: 52, y: 800 - row * 28, size: 12 });
    }
  }
  fs.writeFileSync(file, await doc.save());
}

(async () => {
  const h = await require("./ui-audit-support.cjs")("find-290");
  const { page, app, out } = h;
  try {
    const fixture = path.join(out, "find-290.pdf");
    await makeFixture(fixture);
    await h.openPDF(fixture);
    await page.keyboard.press("Control+f");
    const timings = await page.evaluate(async () => {
      const { S, surface } = await import("./app.mjs");
      const run = document.querySelector("[data-action=find-run]");
      const input = document.querySelector("#find-text");
      const count = document.querySelector("#find-count");
      async function search(query) {
        input.value = query;
        input.dispatchEvent(new Event("input"));
        const start = performance.now();
        run.click();
        await new Promise((resolve, reject) => {
          const observer = new MutationObserver(() => {
            if (S.hitIndex === 0 && S.hits.length === 20000 && !surface.navigating && count.textContent.startsWith("1/")) {
              observer.disconnect();
              clearTimeout(timer);
              resolve();
            }
          });
          const timer = setTimeout(() => {
            observer.disconnect();
            reject(Error("Search timeout: " + count.textContent));
          }, 30000);
          observer.observe(count, { childList: true });
        });
        return Math.round((performance.now() - start) * 10) / 10;
      }
      const coldMs = await search("Folio");
      const cachedMs = [];
      for (const query of ["folio", "Folio", "folio", "Folio", "folio"]) cachedMs.push(await search(query));
      return { coldMs, cachedMs, medianMs: [...cachedMs].sort((a,b) => a-b)[2],
        hiddenRows: document.querySelectorAll("#find-results .find-result-item").length };
    });
    console.log(JSON.stringify(timings));
    if (process.argv.includes("--benchmark")) return;
    assert.equal(timings.hiddenRows, 0, "collapsed list does not mount result rows");
    const input = page.locator("#find-text"), list = page.locator("#find-results");
    const selected = list.locator('[aria-selected="true"]');
    const expectIndex = async index => {
      await page.waitForFunction(async i => {
        const { S, surface } = await import("./app.mjs");
        return S.hitIndex === i && !surface.navigating;
      }, index);
      assert.equal(await list.getAttribute("aria-activedescendant"), "find-hit-" + index);
      assert.equal(await selected.getAttribute("aria-posinset"), String(index + 1));
      assert.equal(await selected.getAttribute("aria-setsize"), "20000");
      assert.equal(await selected.locator("mark").textContent(), "Folio");
      assert.ok(await list.locator("[role=option]").count() <= 17);
      assert.ok(await page.locator(".search-mark.current").count() >= 1);
    };
    await input.press("ArrowDown");
    await expectIndex(0);
    const activeX = () => page.locator(".search-mark.current").first().evaluate(el => parseFloat(el.style.left));
    const firstX = await activeX();
    await page.keyboard.press("ArrowDown");
    await expectIndex(1);
    assert.ok(await activeX() > firstX, "adjacent hits in a shared text run have distinct highlights");
    await page.keyboard.press("End");
    await expectIndex(19999);
    assert.equal(await selected.locator(".fr-page").textContent(), "p.200");
    await page.keyboard.press("ArrowUp");
    await expectIndex(19998);
    await page.keyboard.press("F3");
    await expectIndex(19999);
    await page.keyboard.press("F3");
    await expectIndex(0);
    await page.keyboard.press("Shift+F3");
    await expectIndex(19999);
    await page.keyboard.press("Home");
    await expectIndex(0);
    await list.evaluate(el => { el.scrollTop = el.scrollHeight * 0.5; });
    const middle = list.locator('[data-hit-index="10000"]');
    await middle.click();
    await expectIndex(10000);
    await page.keyboard.press("Shift+F10");
    await page.locator("#context-menu").waitFor({ timeout: 2500 });
    await page.keyboard.press("Escape");
    await middle.click({ button: "right" });
    await page.locator("#context-menu").waitFor();
    await page.keyboard.press("Escape");
    await h.capture("find-light.png");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 520));
    await page.evaluate(async () => (await import("./appearance.mjs")).applyAppearance({ theme: "dark", palette: "jade" }));
    for (const locale of ["zh-Hans", "zh-Hant", "en"]) {
      await page.evaluate(async lang => (await import("./i18n.mjs")).setLanguage(lang), locale);
      await h.frames();
      const bounds = await page.locator("#findbar").evaluate(el => {
        const bar = el.getBoundingClientRect(), rect = el.parentNode.getBoundingClientRect();
        const control = el.querySelector("#find-text").getBoundingClientRect();
        return { inside: bar.left >= rect.left && bar.right <= rect.right && bar.bottom <= rect.bottom,
          overflow: el.scrollWidth - el.clientWidth, inputWidth: control.width, list: el.querySelector("#find-results").clientHeight };
      });
      assert.ok(bounds.inside && bounds.overflow <= 1 && bounds.inputWidth >= 90 && bounds.list > 36, JSON.stringify(bounds));
    }
    await h.capture("find-compact.png");
    await input.fill("NoMoreResults");
    assert.equal(await list.isHidden(), true);
    assert.equal(await list.locator("[role=option]").count(), 0);
    assert.equal(await page.locator(".search-mark").count(), 0);
    await input.press("Enter");
    await page.waitForFunction(() => document.querySelector("#find-count").textContent === "No matches");
    await page.evaluate(() => {
      const input = document.querySelector("#find-text");
      input.value = "Folio";
      document.querySelector("#find-regex").click();
      document.querySelector("[data-action=find-close]").click();
    });
    await h.frames();
    assert.deepEqual(await page.evaluate(async () => {
      const { S } = await import("./app.mjs");
      return [S.hits.length, S.hitIndex, document.querySelector("#find-count").textContent, document.querySelector("#findbar").hidden];
    }), [0, -1, "", true]);
    assert.deepEqual(h.errors, []);
    console.log("Pass: virtual results, context menu, keyboard, cancellation, layouts in three locales");
  } finally {
    await h.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
