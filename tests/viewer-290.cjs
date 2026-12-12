// Exercise Chromium scroll limits and PDF.js together. A 100k-page geometry
// index reuses one real demo page; this does not benchmark parsing a large PDF.
const assert = require("node:assert/strict");

(async () => {
  const h = await require("./ui-audit-support.cjs")("viewer-290");
  try {
    await h.openPDF("docs/examples/Folio-Demo.pdf");
    await h.page.locator("#busy").waitFor({ state: "hidden" });
    const result = await h.page.evaluate(async () => {
      const { S, surface } = await import("./app.mjs");
      const { PageSurface } = await import("./viewer.mjs");
      const original = await S.pdf.getPage(1);
      const info = { pageCount: 100000, pages: Array(100000).fill(S.info.pages[0]) };
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;top:0;left:0;width:520px;height:430px;overflow:auto;visibility:hidden";
      document.body.append(host);
      const errors = [];
      let release;
      const stalled = new Promise(resolve => { release = resolve; });
      const watchdog = setTimeout(() => release(original), 10000);
      const pdf = { getPage: async n => n === 1 ? stalled : original };
      const state = { pdf, info, page: 1, rotation: {}, zoom: "1.25" };
      const view = new PageSurface(surface.pdfjs, host, state, {}, () => {}, err => errors.push(err.message));
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const checkpoints = [];
      const check = expected => {
        const entry = view.entries.get(expected);
        const rect = entry?.shell.getBoundingClientRect();
        checkpoints.push({
          expected, active: state.page, context: view.context().currentPage,
          captured: view.capture().page, mounted: view.entries.size,
          visible: Boolean(rect && rect.top < host.clientHeight && rect.bottom > 0 &&
            rect.left < host.clientWidth && rect.right > 0),
          text: Boolean(entry?.text.querySelector("span")),
        });
      };
      try {
        view.reset();
        await view.refresh(null, false);
        const blocked = view.update();
        const abandoned = view.entries.get(1);
        // A fresh location must paint before the earlier worker reply arrives.
        view.scrollTop = view.boxByPage.get(73124).y;
        await view.update(false);
        check(73124);
        release(original);
        await blocked;
        const canceled = abandoned.cancelled && !abandoned.shell.isConnected && !abandoned.canvas.width;
        const handle = document.createElement("span");
        handle.style.cssText = "position:absolute;left:12px;top:612px;width:8px;height:8px";
        view.entries.get(73124).shell.append(handle);
        view.reveal(handle, "center");
        await frame();
        const centerError = Math.abs(handle.getBoundingClientRect().top + 4 - host.clientHeight / 2);
        await view.go(100000);
        check(100000);
        await view.zoom("2.5");
        check(100000);
        const before = view.scrollTop;
        view.wheel(new WheelEvent("wheel", { deltaY: -7, cancelable: true }));
        const wheelDelta = view.scrollTop - before;
        await view.go(1);
        check(1);
        view.layout = "horizontal";
        await view.go(61512);
        check(61512);
        host.scrollLeft = host.scrollWidth;
        await view.update();
        check(100000);
        const bytes = view.canvasBytes();
        view.cancel();
        const retained = view.canvasBytes();

        // Move the actual sidebar to the very end and back one row, ensuring
        // both native tab order and rebased positions survive virtualization.
        const oldInfo = S.info, oldPdf = S.pdf, oldPage = S.page, oldZoom = S.zoom;
        S.info = { ...oldInfo, ...info };
        S.pdf = pdf;
        const list = document.getElementById("thumb-list");
        try {
          surface.reset();
          S.zoom = "1.25";
          await surface.go(52141);
          const prior = surface.scrollTop;
          surface.host.dispatchEvent(new KeyboardEvent("keydown", {
            bubbles: true, key: "ArrowDown", code: "ArrowDown", cancelable: true,
          }));
          const keyDelta = surface.scrollTop - prior;
          document.getElementById("sidebar-tab-thumbnails").click();
          const slider = document.getElementById("thumb-zoom-slider");
          slider.value = "240";
          slider.dispatchEvent(new Event("input"));
          await frame();
          list.scrollTop = list.scrollHeight;
          await frame();
          const last = list.querySelector('[data-page="100000"]');
          const visible = last && last.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 2 &&
            last.getBoundingClientRect().bottom > list.getBoundingClientRect().top;
          list.scrollTop -= 300;
          await frame();
          const order = [...list.querySelectorAll(".thumb-card")].map(el => Number(el.dataset.page));
          return { checkpoints, canceled, centerError, wheelDelta, keyDelta, bytes, retained, visible, order, errors };
        } finally {
          document.getElementById("sidebar-tab-bookmarks").click();
          surface.reset();
          S.info = oldInfo;
          S.pdf = oldPdf;
          S.zoom = oldZoom;
          await surface.go(oldPage, null, false);
        }
      } finally {
        clearTimeout(watchdog);
        release(original);
        view.cancel();
        host.remove();
      }
    });
    console.log(JSON.stringify(result));
    for (const row of result.checkpoints) {
      for (const key of ["active", "context", "captured"]) assert.equal(row[key], row.expected);
      assert(row.visible && row.text && row.mounted <= 8);
    }
    assert.equal(result.canceled, true);
    assert(result.centerError < 2);
    assert.equal(result.keyDelta, 48);
    assert.equal(result.wheelDelta, -7);
    assert(result.bytes > 0);
    assert.equal(result.retained, 0);
    assert.equal(result.visible, true);
    assert(result.order.length > 1 && result.order.length < 20);
    assert.deepEqual(result.order, result.order.toSorted((a, b) => a - b));
    assert.deepEqual([...result.errors, ...h.errors], []);
  } finally {
    await h.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
