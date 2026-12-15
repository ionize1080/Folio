// Use actual renderer pointer and keyboard input, including portrait and landscape pages.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const capture = require("./native-capture.cjs");
const out = path.resolve(process.env.FOLIO_AUDIT_OUT || "tests/output", "annotations-2120");
fs.mkdirSync(out, {recursive: true});
(async () => {
  const {app, page, close} = await require("./ui-audit-support.cjs")("annotations-2120");
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(18000);
  const $ = sel => page.locator(sel).first();
  const marks = () => page.evaluate(async () => (await import("./app.mjs")).S.annotations);
  const screenshot = name => capture(app, page, path.join(out, name + ".png"));
  const modal = async type => {
    await $('[data-action="annotate"]').click();
    await $("#anno-type").selectOption(type);
    await $("#anno-text").fill("Folio · " + type);
    if (type === "arrow") {
      await $("#anno-dash").selectOption("dashed");
      await $("#anno-width").fill("3");
      assert(await $("#anno-sample svg").evaluate(s => s.clientWidth >= 120 && s.clientHeight >= 35));
      assert((await $("#anno-color").boundingBox()).width >= 42);
      await screenshot("panel");
    }
  };
  const confirm = async () => {
    await $("#modal-footer button.primary").click();
    await page.waitForSelector("#canvas-host.drawing-annotation");
  };
  const draw = async (x, y, u, v, shift=false) => {
    const box = await $("#draw-layer").boundingBox();
    const a = box.x + x, b = box.y + y;
    await page.mouse.move(a, b);
    await page.mouse.down();
    if (shift) await page.keyboard.down("Shift");
    await page.mouse.move(box.x + u, box.y + v, {steps: 6});
    await page.mouse.up();
    if (shift) await page.keyboard.up("Shift");
  };
  try {
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1380, 900));
    const bytes = await page.evaluate(async () => {
      const {PDFDocument, StandardFonts, degrees} = await import("./vendor/pdf-lib.js");
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      for (const angle of [0,90,180,270]) {
        const p = doc.addPage([600, 800]);
        p.setRotation(degrees(angle));
        p.drawText("Annotation geometry " + angle, {x:28,y:768,size:15,font});
      }
      return Array.from(await doc.save());
    });
    const file = path.join(out, "original.pdf");
    fs.writeFileSync(file, Buffer.from(bytes));
    await app.evaluate(({dialog}, p) => {dialog.showOpenDialog = async () => ({canceled:false,filePaths:[p]});}, file);
    await $('[data-action="open"]').click();
    await page.waitForFunction(() => document.querySelector("#page-total").textContent.includes("4") && document.querySelector("#busy").hidden);
    await $("#draw-layer").waitFor();
    const samples = [
      ["arrow", 320, 80, 45, 78, true],
      ["line", 360, 50, 360, 178],
      ["ellipse", 40, 105, 280, 185],
      ["rectangle", 45, 200, 300, 238],
      ["note", 60, 261, 60, 261],
      ["ink", 130, 262, 310, 285],
      ["marker", 40, 310, 300, 330],
      ["highlight", 40, 350, 300, 372],
      ["underline", 40, 383, 300, 397],
      ["strikeout", 40, 410, 300, 435],
      ["squiggly", 40, 450, 300, 466],
    ];
    for (const [type, ...args] of samples) {
      console.log('Drawing',type);
      await modal(type);
      await confirm();
      await draw(...args);
      assert.equal((await marks()).at(-1)?.type, type);
    }
    const first = await marks();
    assert.equal(first[0].line[1], first[0].line[3]);
    assert(first[0].line[0] > first[0].line[2]);
    assert.equal(first[1].line[0], first[1].line[2]);
    await screenshot("drawn");
    console.log('Editing');
    await $(".annotation-mark.arrow").dblclick();
    assert.equal(await $("#anno-text").inputValue(), "Folio · arrow");
    await $("#anno-text").fill("编辑后的箭头 → 印刷校样");
    await $("#anno-width").fill("5");
    await $('#anno-palette button[data-paint="#344054"]').click();
    await screenshot("editing");
    await $("#modal-footer button.primary").click();
    const edited = await marks();
    assert.equal(edited[0].text, "编辑后的箭头 → 印刷校样");
    assert(edited[0].rect[1] < first[0].rect[1]);
    assert.equal(edited[0].id, first[0].id);
    assert.equal(edited.length, samples.length);
    await modal("line");
    await $("#anno-width").fill("");
    await $("#modal-footer button.primary").click();
    await $("#modal-error:not([hidden])").waitFor();
    await $("#anno-width").fill("1");
    await confirm();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".drawing-annotation").count(), 0);
    assert.equal((await marks()).length, samples.length);
    console.log('Rotations');
    for (let n = 2; n <= 4; n++) {
      await $("#page-number").fill(String(n));
      await $("#page-number").press("Enter");
      await page.waitForSelector('.pdf-page[data-page="' + n + '"] #draw-layer');
      await modal("arrow");
      await confirm();
      await draw(48, 110, 210, 146);
      const last = (await marks()).at(-1);
      assert.equal(last.page, n);
      assert.equal(last.type, "arrow");
    }
    const exported = await page.evaluate(async () => {
      const {S} = await import("./app.mjs");
      const {PdfEngine} = await import("./pdf-core.mjs");
      const engine = new PdfEngine();
      await engine.open(S.bytes);
      return Array.from(await engine.save({nodes:S.nodes,annotations:S.annotations}));
    });
    fs.writeFileSync(path.join(out, "annotated.pdf"), Buffer.from(exported));
    assert.deepEqual(errors, []);
    console.log("All 11 tools and four rotations, style edit, validation and Escape passed");
  } catch (e) {
    await screenshot("failure").catch(() => {});
    throw e;
  } finally { await close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
