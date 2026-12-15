// Exercise every Document Tools and Bookmark Tools panel in a compact desktop window.
// Run with isolated preferences and a synthetic file so document data stays out of the UI checks.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

(async () => {
  const h = await require("./ui-audit-support.cjs")("panels-languages-2120");
  const {app, page, out, errors, frames} = h;
  page.setDefaultTimeout(45000);
  const issues = [], visits = [];
  try {
    const {PDFDocument} = await import("../src/vendor/pdf-lib.js");
    const src = await PDFDocument.create();
    for (const s of ["Introduction", "Notes", "Appendix"]) src.addPage([520, 640]).drawText(s);
    const file = path.join(out,"chapters.pdf");
    fs.writeFileSync(file,await src.save());
    await h.openPDF(file);
    const resize = (w,h) => app.evaluate(({BrowserWindow},[w,h]) => BrowserWindow.getAllWindows()[0].setSize(w,h), [w,h]).then(frames);
    const dismiss = async d => {
      await d.locator("[data-close]").click();
      await d.waitFor({state:"detached"});
    };
    for (const [lang,theme] of [["en","dark"],["zh-Hant","light"]]) {
      await page.evaluate(async ([lang,theme])=>{
        (await import("./i18n.mjs")).setLanguage(lang);
        (await import("./appearance.mjs")).applyAppearance({theme, palette:"mulberry"});
      }, [lang,theme]);
      const check = async (d, id) => {
        await frames();
        const name = lang+"-"+id;
        const result = await d.evaluate((d,en) => {
          const defects = [];
          const box = d.getBoundingClientRect();
          if (box.left < -1 || box.top < -1 || box.right > innerWidth+1 || box.bottom > innerHeight+1) defects.push("dialog bounds");
          for (const el of d.querySelectorAll("header,footer,nav,button,.document-tool-detail,.bp-fields,.form-grid,.ot-bar,.ot-body,.ot-options")) {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            const label = el.tagName+" "+(el.className || el.textContent.trim().slice(0,42));
            if (el.scrollWidth > el.clientWidth+2) defects.push([label, "width", el.scrollWidth,el.clientWidth]);
            if (el.matches("button") && el.scrollHeight > el.clientHeight+2) defects.push([label, "height",el.scrollHeight,el.clientHeight]);
            if (el.closest("footer") && (r.bottom > innerHeight || r.right > innerWidth || r.left < 0)) defects.push([label, "footer bounds"]);
          }
          if(en) {
            const text = [d.innerText, ...[...d.querySelectorAll("option,input,textarea,[aria-label]")].flatMap(el=> [
              el.placeholder,el.getAttribute("aria-label"),el.matches("option") ? el.textContent : ""
            ])].join("\n");
            defects.push(...new Set(text.split("\n").filter(s=>/[\u3400-\u9fff]/u.test(s))));
          }
          return defects;
        }, lang==="en");
        visits.push(name);
        if (result.length) issues.push({name,result});
        if (process.env.FOLIO_AUDIT_OUT || result.length) await h.capture(name+".png");
        console.log(name,result.length ? JSON.stringify(result):"OK");
      };
      await resize(1240,820);
      await page.locator("#ribbon-tab-bookmarks").click();
      await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
      const bp = page.locator(".bookmark-panel");
      await bp.waitFor();
      await resize(800,520);
      for (const id of ["collect","targets","number","toc","links","sort","print","reading"]) {
        await bp.locator('[data-tool="'+id+'"]').click();
        await check(bp,id);
      }
      await dismiss(bp);
      await resize(1240,820);
      await page.locator(".more-tools summary").click();
      await page.locator("#document-utilities").click();
      const dt = page.locator(".document-tools[open]");
      await dt.waitFor();
      await resize(800,520);
      const actions = await dt.locator("[data-utility-action]").evaluateAll(els=>els.map(el=>el.dataset.utilityAction));
      assert(actions.length>=26);
      const search = dt.locator("[data-dt-search]");
      await search.fill("zzzzzz");
      await dt.locator(".dt-empty:visible").waitFor();
      const item = dt.locator('[data-utility-action="annotations-report"]');
      await search.fill((await item.textContent()).trim());
      assert.equal(await item.isVisible(),true);
      await search.press("Enter");
      assert.equal(await item.getAttribute("aria-pressed"),"true");
      await search.press("Escape");
      assert.equal(await search.inputValue(),"");
      assert.equal(await dt.locator("[data-utility-action]:visible").count(),actions.length);
      for(const id of actions) {
        await dt.locator('[data-utility-action="'+id+'"]').click();
        if (["metadata","fill"].includes(id)) await dt.locator("[data-run]:enabled").waitFor();
        if (["page-labels","viewer-preferences","attachments"].includes(id))
          await dt.locator("[data-result] > *").first().waitFor();
        await check(dt,id);
      }
      await dismiss(dt);
      await resize(1240,820);
      await page.locator("#ribbon-tab-edit").click();
      await page.locator('[data-ribbon-command="text-outlines"]').first().click();
      const ot = page.locator(".outline-text-dialog");
      await resize(800,520);
      await ot.locator(".ot-paper:visible").waitFor();
      await ot.locator("[data-refresh]:enabled").waitFor();
      await check(ot,"outlines");
      await dismiss(ot);
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(issues,[]);
    console.log("PASS",visits.length,"panels");
  } finally {
    fs.writeFileSync(path.join(out,"report.json"), JSON.stringify({visits,issues,errors},null,2));
    await h.close();
  }
})().catch(error => { console.error(error); process.exitCode=1; });
