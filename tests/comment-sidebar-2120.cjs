const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const capture = require("./native-capture.cjs");
const out = path.resolve(process.env.FOLIO_AUDIT_OUT || "tests/output","comments-2120");

(async () => {
  fs.mkdirSync(out,{recursive:true});
  const {app,page,close} = await require("./ui-audit-support.cjs")("comments-2120");
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  const $ = sel => page.locator(sel).first();
  const click = sel => $(sel).click();
  const screenshot = name => capture(app,page,path.join(out,name+".png"));
  const count = n => page.waitForFunction(n=>document.querySelectorAll("#comments-list .comment-item").length===n,n);
  try {
    const {PdfEngine} = await import("../src/pdf-core.mjs");
    const {PDFDocument, degrees} = await import("../src/vendor/pdf-lib.js");
    const pdf = await PDFDocument.create();
    for (const angle of [0,90,180,270]) {
      const p = pdf.addPage([500,680]);
      p.setRotation(degrees(angle));
      p.setCropBox(35,50,420,550);
      p.drawText("Review notes / "+angle,{x:82,y:540,size:15});
    }
    const engine = new PdfEngine();
    await engine.open(await pdf.save());
    const annotations = [
      {type:"arrow",page:1,line:[88,490,240,490],color:"#5267DB",text:"复核初稿 → 最终印刷版",width:3},
      {type:"highlight",page:1,rect:[80,537,220,556],text:"核对导语中的计量单位"},
      {type:"note",page:2,rect:[150,300,174,324],text:"第 2 页 <i>保留原样</i>"},
      {type:"ellipse",page:3,rect:[77,516,240,568],text:"检查图题"},
      {type:"rectangle",page:4,rect:[78,520,234,570],text:"检查附录版式"},
    ];
    const file = path.join(out,"review.pdf");
    fs.writeFileSync(file,await engine.save({nodes:[],annotations}));
    await app.evaluate(({dialog},p)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[p]});},file);
    await click('[data-action="open"]');
    await page.waitForFunction(()=>document.querySelector("#page-total").textContent.includes("4") && document.querySelector("#busy").hidden);
    await click("#sidebar-tab-comments");
    await count(5);
    assert.equal(await $("#comments-list").locator("i").count(),0);
    await screenshot("list");
    await $("#comments-find").fill("附录版式");
    await count(1);
    await click(".comment-jump");
    await page.waitForFunction(()=>document.querySelector("#page-number").value==="4");
    await click(".comment-actions button");
    await $("#reply-text").fill("已复核，保留当前版式。");
    await screenshot("reply");
    await click("#modal-footer .primary");
    await $("#comments-find").fill("");
    await count(6);
    await click('[data-action="undo"]');
    await count(5);
    await click('[data-action="redo"]');
    await count(6);
    await $("#comments-order").selectOption("author");
    await $("#comments-type").selectOption("回复");
    await count(1);
    await screenshot("filtered");
    await page.locator(".comment-actions button").filter({hasText:"回复"}).click();
    await $("#reply-text").fill("收到，已检查。");
    await click("#modal-footer .primary");
    await count(2);
    await screenshot("thread");
    const pending=await page.evaluate(async()=>(await import("./app.mjs")).S.annotations);
    assert.equal(pending[1].replyTo.draftId,pending[0].id);
    const firstReply=page.locator('[aria-label="已复核，保留当前版式。"][role=button]').first();
    await firstReply.press("Delete");
    await count(0);
    const remaining=await page.evaluate(async()=>(await import("./app.mjs")).S.annotations);
    assert.equal(remaining.length,1);
    assert.equal(remaining[0].text,"收到，已检查。");
    assert.equal(remaining[0].replyTo,undefined);
    await click('[data-action="undo"]');
    await count(2);
    await click('[data-action="undo"]');
    await count(1);
    await $("#comments-type").selectOption("");
    const saved = await page.evaluate(async()=>{
      const {S}=await import("./app.mjs");
      const {PdfEngine}=await import("./pdf-core.mjs");
      const pdf = new PdfEngine();
      await pdf.open(S.bytes);
      return Array.from(await pdf.save({nodes:S.nodes,annotations:S.annotations}));
    });
    fs.writeFileSync(path.join(out,"reviewed.pdf"),Buffer.from(saved));
    const check = new PdfEngine();
    await check.open(new Uint8Array(saved));
    const {rows} = check.comments();
    assert.equal(rows.length,6);
    assert.equal(rows[0].subject,"箭头");
    const parent = rows.find(r=>r.type==="Square");
    assert.equal(rows.find(r=>r.isReply).parent,parent.ref);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(840,575));
    await page.evaluate(async()=>{ (await import("./i18n.mjs")).setLanguage("en"); });
    await page.waitForTimeout(300);
    await screenshot("small");
    assert(await page.locator(".sidebar-mode-tabs button").evaluateAll(tabs =>
      tabs.every(tab => [...tab.querySelectorAll("span,svg")].some(el => el.getBoundingClientRect().width>4))));
    const inset = await page.evaluate(() => {
      const icon=document.querySelector(".comments-search svg").getBoundingClientRect();
      const field=document.querySelector("#comments-find").getBoundingClientRect();
      return [icon.left-field.left,Math.abs(icon.top+icon.height/2-field.top-field.height/2)];
    });
    assert(inset[0] >= 5 && inset[1] < 2,JSON.stringify(inset));
    await page.evaluate(async()=>{
      (await import("./i18n.mjs")).setLanguage("zh-Hant");
      (await import("./appearance.mjs")).applyAppearance({theme:"dark",palette:"mulberry"});
    });
    await page.waitForTimeout(250);
    await screenshot("dark");
    assert.deepEqual(errors,[]);
    console.log("Comment filtering, rotated navigation, reply, undo/redo and PDF /IRT round-trip passed.");
  } catch(e) {
    await screenshot("error").catch(()=>{});
    throw e;
  } finally { await close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
