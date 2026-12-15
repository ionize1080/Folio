// Drive the actual rule dialog at three viewport sizes and in two languages.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

(async () => {
  const h = await require("./ui-audit-support.cjs")("batch-rules-2120");
  const {app, page, out, capture, openPDF} = h;
  const {PDFDocument} = await import("../src/vendor/pdf-lib.js");
  const {PdfEngine} = await import("../src/pdf-core.mjs");
  const {makeNode} = await import("../src/model.mjs");
  page.setDefaultTimeout(40000);
  try {
    const doc = await PDFDocument.create();
    doc.addPage([480, 620]).drawText("Folio batch review", {x:40, y:560, size:18});
    const engine = new PdfEngine();
    await engine.open(await doc.save());
    const file = path.join(out, "chapters.pdf");
    const nodes = Array.from({length:14}, (_,i)=> makeNode("Chapter " + (i+1)));
    fs.writeFileSync(file, await engine.save({nodes}));
    await openPDF(file);
    for (const [width, height, locale] of [[1200,840,"zh-Hans"],[800,520,"zh-Hans"],[800,520,"en"]]) {
      await app.evaluate(({BrowserWindow}, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width,height]);
      await page.evaluate(async locale => (await import("./i18n.mjs")).setLanguage(locale),locale);
      await h.frames();
      const proxy = page.locator('[data-ribbon-command="batch"]').first();
      const category = await proxy.evaluate(e=>e.closest(".ribbon-category").id.replace("ribbon-panel-",""));
      await page.locator("#ribbon-tab-"+category).click();
      await proxy.click();
      await page.locator("#batch-fields").waitFor();
      await page.locator('.choice-seg [data-value="all"]').click();
      const card = op => page.locator('.batch-selector button[data-value="'+op+'"]');
      const options = await page.locator("#batch-op option").evaluateAll(els=>els.map(e=>e.value));
      assert.equal(options.length,11);
      for (const op of options) {
        await card(op).click();
        await h.frames();
        const problems = await page.evaluate(() => {
          const get = s=>document.querySelector(s);
          const dialog = get("#modal").getBoundingClientRect(),footer = get("#modal-footer").getBoundingClientRect();
          const mismatches = [];
          if (footer.bottom>dialog.bottom+.5 || footer.bottom>innerHeight || dialog.top<0) mismatches.push("footer");
          for (const e of document.querySelectorAll(".batch-grid,.batch-selector,.batch-work,#batch-fields,.batch-parameter,.batch-work .form-grid,.batch-selector button,#modal-footer")) {
            if(e.scrollWidth > e.clientWidth+2) mismatches.push([e.className,e.id,e.scrollWidth,e.clientWidth]);
          }
          return mismatches;
        });
        if (problems.length || ["prefix","parameters","open"].includes(op)) await capture(width+"-"+locale+"-"+op+".png");
        if (problems.length) console.error(await page.evaluate(()=>[...document.querySelectorAll("#modal,#modal-body,.batch-grid,.batch-grid>*")].map(e=>[e.tagName,e.className,e.dataset.size,e.clientWidth,e.clientHeight,getComputedStyle(e).display,getComputedStyle(e).gridTemplateColumns])));
        assert.deepEqual(problems,[],locale+" "+width+" "+op+" "+JSON.stringify(problems));
        if(op==="parameters"){
          const input = page.locator('[data-param-value="1"]');
          assert(await input.isDisabled());
          await page.locator('[data-parameter="1"]').selectOption("relative");
          assert(await input.isEnabled());
          await page.locator('[data-parameter="1"]').selectOption("null");
          assert(await input.isDisabled());
        }
      }
      await card("prefix").click();
      await page.locator("#b-prefix").fill("Section • ");
      await page.waitForFunction(()=>!document.querySelector("#batch-apply").disabled);
      await h.frames();
      await capture(width+"-"+locale+"-diff.png");
      if(locale==="en"){
        await page.locator("#batch-apply").click();
        await page.locator("#modal").waitFor({state:"hidden"});
        const titles = () => page.evaluate(async ()=>(await import("./app.mjs")).S.nodes.map(n=>n.title));
        assert.deepEqual(await titles(),nodes.map(n=>"Section • "+n.title));
        await page.keyboard.press("Control+z");
        await page.waitForFunction(async ()=>(await import("./app.mjs")).S.nodes[0]?.title==="Chapter 1");
        assert.deepEqual(await titles(),nodes.map(n=>n.title));
      } else await page.locator("#modal-close").click();
    }
    assert.deepEqual(h.errors,[]);
    console.log("11 bookmark rules, three window/locale configurations, preview, apply and undo passed");
  } finally {await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
