// Select a real page style, preview both levels, save and reopen the actual file.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

(async () => {
  const h = await require("./ui-audit-support.cjs")("heading-styles-2120");
  const { page, app, frames, capture, errors, out } = h;
  const { PDFDocument, PDFName, PDFString, StandardFonts, rgb } = await import("../src/vendor/pdf-lib.js");
  const { PdfEngine } = await import("../src/pdf-core.mjs");
  try {
    const file = path.join(out, "headings.pdf");
    const saved = path.join(out, "outline.pdf");
    const doc = await PDFDocument.create();
    const heading = await doc.embedFont(StandardFonts.HelveticaBold);
    const sub = await doc.embedFont(StandardFonts.TimesRomanItalic);
    const titles = ["1.1.2 INTRODUCTION TO PDF", "2.1 READING ON IOS", "3.1 WRONG COLOR", "4.1 WRONG SIZE"];
    for (const [i, title] of titles.entries()) {
      const p = doc.addPage([480, 644]);
      p.drawText(title, {x:50, y:560, size:[18,18.2,18,18.5][i], font:heading, color:i===2 ? rgb(0,0,0) : rgb(.10,.30,.72)});
      p.drawText("Overview", {x:50, y:510, size:14, font:sub, color:rgb(.05,.45,.32)});
      p.drawText("A paragraph of ordinary text.", {x:50, y:460, size:12});
      p.drawText("Footnote", {x:50, y:70, size:14, font:sub, color:rgb(.05,.45,.32)});
    }
    const ctx = doc.context;
    doc.catalog.set(PDFName.of("PageLabels"),ctx.obj({Nums:[0,{S:"D",P:PDFString.of("B-")}]}));
    fs.writeFileSync(file, await doc.save());
    await h.openPDF(file);
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},saved);
    await page.evaluate(async () => {globalThis.bookState=(await import("./app.mjs")).S;});
    await page.locator("#ribbon-tab-bookmarks").click();
    const open = async () => {
      await page.locator('[data-ribbon-command="generate"]').first().click();
      await page.locator("#rule-list .rule-card:visible").waitFor();
    };
    await open();
    const card=page.locator("#rule-list .rule-card:visible");
    const field=k=>card.locator('[data-field="'+k+'"]');
    const preview=async n=> {
      await page.waitForFunction(n => !document.querySelector("#multi-apply").disabled &&
        document.querySelectorAll("#multi-preview .preview-item").length === n, n);
      return page.locator("#multi-preview .preview-item").allTextContents();
    };
    const check=async name=>{
      await frames();
      const overflow=await page.locator("#modal-body, .rules-editor, .rules-results, .rg-extra[open] .rg-extra-fields").evaluateAll(
        els=>els.filter(el=>el.getClientRects().length>0&&el.scrollWidth>el.clientWidth+2).map(el=>[el.className,el.clientWidth,el.scrollWidth]));
      await capture(name+".png");
      assert.deepEqual(overflow,[]);
    };
    const choose=async (text,shot) => {
      await card.locator("[data-get-styles]").click();
      const b=card.locator("[data-sample]").filter({hasText:text});
      await b.first().waitFor();
      if(shot)await check(shot);
      await b.first().click();
    };
    await page.locator("#multi-range").fill("1-4");
    await choose("INTRODUCTION","sample");
    assert.equal(await field("matchFont").inputValue(),"Helvetica-Bold");
    assert.equal(await field("matchSize").inputValue(),"18");
    assert.equal(await field("matchBold").inputValue(),"yes");
    await preview(2);
    await check("source");
    await field("matchInk").uncheck();await preview(3);
    await field("matchInk").check();
    await field("sizeTolerance").fill("0.1");await preview(1);
    await field("sizeTolerance").fill("0.25");await preview(2);
    await card.locator(".rg-match-style summary").click();
    await card.locator(".rg-title-options summary").click();
    await field("stripNumber").check();
    await field("titleCase").selectOption("title");
    await field("caseExceptions").fill("PDF, iOS, to, on");
    await field("prefix").fill("Part {n} - ");
    await field("suffix").fill(" [{label}]");
    const results=await preview(2);
    assert.match(results[0],/Part 1 - Introduction to PDF \[B-1\]/);
    assert.match(results[1],/Part 2 - Reading on iOS \[B-2\]/);
    await check("format");
    await card.locator(".rg-title-options summary").click();
    await field("zoomMode").selectOption("FitH");
    await field("open").uncheck();
    await preview(2);
    await page.locator("#multi-preview .preview-item").last().click();
    await page.locator("#multi-target-preview").waitFor({state:"visible"});
    await check("position");
    await page.locator("#rule-add").click();
    await choose("Overview");
    await card.locator(".rg-match-style summary").click();
    await field("zoomMode").selectOption("fixed");
    await field("zoomPercent").fill("135");
    await page.locator(".rules-settings > summary").click();
    await page.locator("#multi-omit").fill("FOOTNOTE");
    await page.locator("#multi-consecutive").check();
    await preview(4);
    await check("exclude");
    await page.locator("#multi-apply").click();
    await page.waitForFunction(()=>!document.querySelector("#modal[open]") && bookState.dirty);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!bookState.busy && !bookState.dirty);
    const result=await new PdfEngine().open(fs.readFileSync(fs.existsSync(saved) ? saved : file));
    const a=result.nodes;
    assert.deepEqual(a.map(n=>n.title),["Part 1 - Introduction to PDF [B-1]","Overview","Part 2 - Reading on iOS [B-2]","Overview"]);
    assert.equal(a[1].parent,a[0].id);
    assert.equal(a[3].parent,a[2].id);
    assert.deepEqual(a.map(n=>n.target.page),[1,1,2,2]);
    assert.equal(a[0].target.mode,"FitH");
    assert(Math.abs(a[0].target.args[0]-594)<.1,JSON.stringify(a[0].target));
    assert.equal(a[0].open,false);
    assert(Math.abs(a[1].target.args[2]-1.35)<.001);
    await open();
    await page.locator("[data-rule-index='0']").click();
    assert.equal(await field("matchFont").inputValue(),"Helvetica-Bold");
    assert.equal(await field("caseExceptions").inputValue(),"PDF, iOS, to, on");
    await preview(4);
    for (const [lang,theme] of [["en","dark"],["zh-Hant","light"]]){
      await page.locator("#modal-close").click();
      await page.evaluate(async({lang,theme})=>{
        (await import("./appearance.mjs")).applyAppearance({theme,palette:"cobalt"});
        await (await import("./i18n.mjs")).setLanguage(lang);
      },{lang,theme});
      await app.evaluate(({ BrowserWindow })=>BrowserWindow.getAllWindows()[0].setSize(1152,800));
      await open();
      await page.locator("[data-rule-index='0']").click();
      await card.locator("[data-get-styles]").click();
      await card.locator("[data-sample]").first().waitFor();
      if (lang === "en") assert.equal(await card.locator("[data-get-styles]").textContent(),"Sample current page");
      await check(lang);
    }
    assert.deepEqual(errors,[]);
    console.log("Sampled PDF font, ink, tolerance, exclusions, title cases and view destinations persisted");
  } catch(error) {
    console.log("status",await page.locator("#multi-summary").allTextContents(), errors);
    await capture("error.png").catch(()=>{});
    throw error;
  } finally { await h.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
