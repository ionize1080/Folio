const assert = require("node:assert/strict");
const audit = require("./ui-audit-support.cjs");

(async () => {
  const { app, page, errors, close } = await audit("ai-resize-3000", {scale: 2});
  try {
    const handle = page.locator(".ai-resize-handle");
    const resize = async n => {
      await app.evaluate(({ BrowserWindow }, width) => {
        const w = BrowserWindow.getAllWindows()[0];
        w.setMinimumSize(780, 600);
        w.setSize(width, 850);
      }, n);
      await page.waitForFunction(width => Math.abs(innerWidth - width) <= 2, n);
    };
    const check = async (width, preference) => {
      await page.waitForFunction(([expected, saved]) => {
        const handle = document.querySelector(".ai-resize-handle");
        const actual = document.querySelector(".inspector").getBoundingClientRect().width;
        return Number(handle.getAttribute("aria-valuenow")) === actual &&
          Math.abs(actual - expected) <= 1 &&
          Number(localStorage.getItem("folio-ai-width")) === saved;
      }, [width, preference]);
    };

    await resize(800);
    await page.locator(".folio-ai-open").click();
    await handle.waitFor({state: "visible"});
    await check(360, 0);
    await resize(1440);
    await check(480, 0);
    await handle.focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await check(530, 530);
    await resize(800);
    await check(440, 530);
    // requestAnimationFrame supplies a timestamp. It must not act as a save flag.
    await page.evaluate(() => window.dispatchEvent(new Event("folio-studio-visibility")));
    await page.waitForTimeout(120);
    await check(440, 530);
    await resize(1440);
    await check(530, 530);

    const {x, y} = await handle.boundingBox();
    await page.mouse.move(x + 3, y + 45);
    await page.mouse.down();
    await page.mouse.move(x - 67, y + 45, {steps: 10});
    await page.mouse.up();
    await check(600, 600);
    await handle.dblclick({position: {x: 3, y: 40}});
    await check(480, 0);
    await resize(800);
    await check(360, 0);
    assert.deepEqual(errors, []);
    console.log("PASS native AI dock, mouse, keyboard, temporary limits, restore and reset");
  } finally {
    await close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
