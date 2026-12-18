const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");

(async()=>{
  const {app,page,out,errors,openPDF,frames,capture,close}=await require("./ui-audit-support.cjs")("document-info-3000");
  const {PDFDocument,PDFName,PDFString}=await import("../src/vendor/pdf-lib.js");
  const file=path.join(out,"font-list.pdf"),saved=path.join(out,"fonts-"+Date.now()+".csv");
  page.setDefaultTimeout(35000);
  try{
    const doc=await PDFDocument.create();
    doc.setTitle("Font check / 2");
    doc.context.lookup(doc.context.trailerInfo.Info).set(PDFName.of("Pages"),PDFString.of("9000"));
    for(const i of [1,2]){
      const p=doc.addPage([480,640]);
      p.drawText("Actual heading "+i,{x:48,y:510,size:16});
      if(i===2){
        const fonts=p.node.Resources().lookup(PDFName.of("Font"));
        for(let j=0;j<63;j++){
          const name=j===0?"=Formula":j===1?"FontWithAVeryLongName".repeat(6):"Sample"+j;
          const obj=doc.context.obj({Type:"Font",Subtype:"Type1",BaseFont:name,Encoding:"WinAnsiEncoding"});
          fonts.set(PDFName.of("TT"+j),doc.context.register(obj));
        }
      }
    }
    const original=Buffer.from(await doc.save());
    fs.writeFileSync(file,original);
    await openPDF(file);
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},saved);
    const dt=page.locator(".document-tools"),fonts=dt.locator('[data-info-tab="fonts"]');
    async function show(){
      await page.locator(".more-tools summary").click();
      await page.locator("#document-utilities").click();
    }
    async function fits(){
      await frames();
      const bad=await dt.evaluate(el=>[el,...el.querySelectorAll(".document-tool-detail,.di-nav,.di-scroll,.di-controls,.di-page,.di-export")]
        .filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.scrollWidth,n.clientWidth]));
      assert.deepEqual(bad,[]);
    }
    await show();
    // Let the user switch tools immediately. A deferred read must not
    // overwrite another action or its form, even on a cold native start.
    await dt.locator('[data-utility-action="metadata"]').click();
    await dt.locator('input[data-key="Producer"]').waitFor();
    assert.equal(await fonts.count(),0);
    await dt.locator('[data-utility-action="inspect"]').click();
    await dt.locator(".di-properties dd").first().waitFor();
    assert.equal(await dt.locator(".di-properties dd").first().innerText(),"2");
    await fits();await capture("summary.png");
    await dt.locator('[data-info-tab="overview"]').press("End");
    assert.match(await dt.locator(".di-properties").innerText(),/9000/);
    await page.keyboard.press("ArrowLeft");
    await dt.locator(".di-fonts").waitFor();
    const find=dt.locator(".di-controls input"),select=dt.locator(".di-controls select");
    assert.equal(await dt.locator("tbody tr").count(),30);
    await dt.locator(".di-page button").last().click();
    assert.match(await dt.locator(".di-page span").innerText(),/^31–60/);
    await dt.locator(".di-page button").first().click();
    await fits();await capture("fonts.png");
    await select.selectOption("program");
    assert.equal(await dt.locator(".di-export button").isDisabled(),true);
    await select.selectOption("missing");
    await find.fill("formula");
    assert.equal(await dt.locator("tbody tr").count(),1);
    await dt.locator(".di-export button").click();
    await dt.locator(".di-export span").filter({hasText:"已导出"}).waitFor();
    const csv=fs.readFileSync(saved,"utf8");
    assert.equal(csv[0],"\ufeff");
    assert.equal(csv.trim().split(/\r?\n/).length,2);
    assert.match(csv,/"'=Formula"/);
    await find.press("Escape");
    assert.equal(await find.inputValue(),"");
    assert.equal(await dt.locator("tbody tr").count(),30);
    await page.keyboard.press("Escape");
    await dt.waitFor({state:"detached"});
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    await page.evaluate(async()=>{
      (await import("./i18n.mjs")).setLanguage("en");
      (await import("./appearance.mjs")).applyAppearance({theme:"dark",palette:"mulberry"});
      window.docState=(await import("./app.mjs")).S;
    });
    await show();
    await dt.locator("[data-run]").click();
    await fonts.click();
    assert.equal(await dt.locator(".di-fonts th").first().innerText(),"Font and encoding");
    await fits();await capture("fonts-compact.png");
    await find.fill("sample54");
    await dt.locator("tbody td:last-child button").click();
    await dt.waitFor({state:"detached"});
    await page.waitForFunction(()=>docState.page===2&&!docState.busy);
    assert.deepEqual(fs.readFileSync(file),original);
    assert.deepEqual(errors,[]);
    console.log("PASS font search, pagination, localizations, keyboard tabs, CSV, read-only page jump");
  } catch(e) {
    console.error(await page.evaluate(()=>[document.querySelector(".document-tools [data-status]")?.textContent,document.querySelector(".di-export")?.textContent]));
    await capture("failed.png").catch(()=>{});
    throw e;
  } finally {await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
