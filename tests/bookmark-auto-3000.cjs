// Actual desktop scan, inline title editing, grouping, re-opening and undo.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");

(async()=>{
  const h=await require("./ui-audit-support.cjs")("bookmark-auto-3000");
  const {app,page,out,capture,frames,errors}=h;
  const {PDFDocument,StandardFonts}=await import("../src/vendor/pdf-lib.js");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  const {makeNode}=await import("../src/model.mjs");
  const panel=page.locator(".bookmark-panel");
  const field=k=>panel.locator('[data-field="'+k+'"]');
  const op=k=>panel.locator('[data-auto="'+k+'"]');
  const current=()=>page.evaluate(async()=>(await import("./app.mjs")).S.nodes);
  const check=async name=>{
    await frames();await capture(name+".png");
    assert.deepEqual(await panel.evaluate(root=>{
      const problems=[];
      for(const e of root.querySelectorAll("nav,button,label,footer,.ah-line,.ah-bar,.ah-title,.ah-review,.document-tool-detail")){
        if(e.clientWidth && e.scrollWidth>e.clientWidth+2)problems.push([e.tagName,e.className,e.clientWidth,e.scrollWidth]);
      }
      return problems;
    }),[],name);
  };
  const open=async()=>{
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-auto"]').first().click();
    await field("sensitivity").waitFor();
  };
  const preview=panel.locator("[data-preview]");
  const apply=panel.locator("[data-apply]");
  const rows=panel.locator(".ah-list>.ah-line");
  const search=panel.locator('.ah-bar input');
  const title=n=>rows.nth(n).locator(".ah-title input");
  const mark=n=>rows.nth(n).locator('input[type="checkbox"]');
  const level=n=>rows.nth(n).locator("select");
  try{
    const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.HelveticaBold);
    for(let i=1;i<=14;i++){
      const p=doc.addPage([490,632]);
      p.drawText("FOLIO USER GUIDE",{font,size:16,x:44,y:595});
      p.drawText(i+" Project setup",{font,size:22,x:44,y:520});
      p.drawText(i+".1 Team settings",{font,size:16,x:44,y:454});
      for(let j=0;j<10;j++)p.drawText("Use the project menu to add a team or to change the working hours.",{size:11,x:44,y:416-17*j});
    }
    const engine=new PdfEngine();await engine.open(await doc.save());
    const before=[makeNode("1 Project setup",1)];
    const bytes=await engine.save({nodes:before});
    const base=path.join(out,"headings.pdf");
    fs.writeFileSync(base,bytes);
    await h.openPDF(base);
    await open();await check("start");
    await preview.click();
    await search.waitFor();
    await check("headings");
    assert.equal(await rows.count(),24);
    assert.equal(await title(0).inputValue(),"1 Project setup");
    assert.equal(await mark(0).isChecked(),false);
    assert.equal(await level(1).inputValue(),"2");
    assert.equal(await title(1).inputValue(),"1.1 Team settings");
    await op("source").nth(1).click();
    await panel.locator(".ah-detail canvas").waitFor();
    await frames();
    await check("source");
    assert.equal(await page.evaluate(async()=>(await import("./app.mjs")).S.page),1);
    await op("source").nth(1).click();
    await op("next").click();
    assert.equal(await rows.count(),4);
    await op("prev").click();
    await title(1).fill("1.1 团队 · Équipe");
    await level(1).selectOption("1");
    await field("sensitivity").selectOption("strict");
    await page.waitForFunction(()=>document.querySelector('.ah-title input')?.isConnected);
    assert.equal(await title(1).inputValue(),"1.1 团队 · Équipe");
    assert.equal(await level(1).inputValue(),"1");
    await field("sensitivity").selectOption("balanced");
    await search.waitFor();
    await search.fill("Team settings");
    assert.equal(await rows.count(),14);
    await panel.locator('.ah-head input').uncheck();
    assert.equal(await mark(0).isChecked(),false);
    await mark(0).check();await mark(1).check();
    await search.fill("");
    await check("review");
    await apply.click();
    await panel.waitFor({state:"detached"});
    const generated=await current();
    assert.equal(generated.length,16);
    assert.equal(generated[1].title,"1.1 团队 · Équipe");
    assert.equal(generated[1].parent,null);
    assert.equal(generated[3].title,"2.1 Team settings");
    assert.equal(generated[3].parent,generated[2].id);
    assert.equal(generated[3].target.page,2);
    assert.equal(generated[3].target.mode,"XYZ");
    assert.ok(Math.abs(generated[3].target.args[0]-44)<.1);
    await page.keyboard.press("Control+z");
    await page.waitForFunction(async()=>(await import("./app.mjs")).S.nodes.length===1);
    await page.keyboard.press("Control+y");
    await page.waitForFunction(async()=>(await import("./app.mjs")).S.nodes.length===16);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(820,600));
    await page.evaluate(async()=>{
      (await import("./i18n.mjs")).setLanguage("en");
      (await import("./appearance.mjs")).applyAppearance({theme:"dark",palette:"mulberry"});
    });
    await open();
    await panel.locator("summary").click();
    await field("zoomMode").selectOption("FitH");
    await field("pages").fill("2-4");
    await field("place").selectOption("replace");
    await check("advanced-dark");
    await panel.locator("summary").click();
    await preview.click();await search.waitFor();
    assert.equal(await rows.count(),6);
    assert.ok(await mark(0).isChecked());
    await op("source").first().click();
    await panel.locator(".ah-detail canvas").waitFor();
    await check("source-dark");
    await panel.locator("[data-close]").click();
    const output=path.join(out,"reviewed-"+Date.now()+".pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},output);
    await page.keyboard.press("Control+Shift+s");
    for(let i=0;i<600&&!fs.existsSync(output);++i)await new Promise(r=>setTimeout(r,100));
    const saved=(await new PdfEngine().open(fs.readFileSync(output))).nodes;
    assert.deepEqual(saved.map(n=>n.title),generated.map(n=>n.title));
    assert.deepEqual(saved[3].target.args,generated[3].target.args);
    assert.equal(saved[3].parent,saved[2].id);
    assert.deepEqual(fs.readFileSync(base),Buffer.from(bytes));
    assert.deepEqual(errors,[]);
    console.log("PASS automatic heading detection, review, crop, range, undo, save, reopen");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(errors,await panel.locator("footer,.ah-bar").allTextContents().catch(()=>[]));
    throw e;
  }finally{await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
