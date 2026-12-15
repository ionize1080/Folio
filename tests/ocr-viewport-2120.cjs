// Exercise the real OCR dialog with 880 pages and late, unrelated page updates.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const capture = require("./native-capture.cjs");
const out = path.resolve("tests/output/ocr-viewport-2120");
fs.mkdirSync(out, {recursive:true});
(async () => {
  const {app, page} = await require("./creative-harness.cjs")();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(20000);
  try {
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1440,900));
    const bytes = await page.evaluate(async () => {
      const {PDFDocument, StandardFonts} = await import("./vendor/pdf-lib.js");
      const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
      for(let n=1; n<=880; n++){
        const p = pdf.addPage(n === 90 ? [720,540] : [600,800]);
        if(n>88 && n<95) p.drawText("OCR test page " + n, {x:48,y:365,size:15,font});
      }
      return Array.from(await pdf.save());
    });
    const file = path.join(out,"review.pdf");
    fs.writeFileSync(file,Buffer.from(bytes));
    await app.evaluate(({dialog},file) => {dialog.showOpenDialog = async () => ({canceled:false,filePaths:[file]});}, file);
    await page.locator('[data-action=open]').first().click();
    await page.waitForFunction(() => document.querySelector("#page-total").textContent.includes("880") && document.querySelector("#busy").hidden);
    await page.evaluate(async () => {
      const {S} = await import("./app.mjs");
      S.ocr = Array.from({length:880},(_,i)=>({id:"row-"+i,page:i+1,text:"OCR test page "+(i+1),confidence:.94,
        quad:[[48,380],[209,380],[209,360],[48,360]]}));
    });
    await page.locator("[data-action=ocr]").first().click();
    const host = page.locator(".ocr-dialog .native-preview");
    const control = page.locator("#ocr-zoom");
    const go = page.locator("#ocr-review-page");
    await page.waitForSelector(".ocr-stream-page.active[data-ready]");
    await go.fill("91");
    await go.press("Enter");
    await go.blur();
    await page.waitForSelector('.ocr-stream-page.active[data-page="91"][data-ready]');
    await control.selectOption("1.5");
    await page.waitForSelector('.ocr-stream-page.active[data-ready]');
    await host.evaluate(h=>{
      const a=h.querySelector(".active");
      h.scrollTop+=a.getBoundingClientRect().bottom-h.getBoundingClientRect().bottom+190;
    });
    await page.waitForSelector('[data-page="92"].ocr-stream-page[data-ready] canvas');
    const dimensions = () => host.evaluate(h => {
      const a=h.querySelector(".ocr-stream-page.active");
      const rect = e=>e.getBoundingClientRect();
      const b=h.querySelector('[data-page="92"].ocr-stream-page');
      return {active:a.dataset.page,top:rect(a).top,width:rect(a.querySelector("canvas")).width,
        next:rect(b.querySelector("canvas")).width,
        mounted:h.querySelectorAll("canvas").length,overflow:h.scrollWidth-h.clientWidth};
    });
    const before=await dimensions();
    assert.equal(before.active,"91");assert.equal(before.width,900);assert.equal(before.next,900);
    assert(before.mounted<16 && before.overflow>0);
    await capture(app,page,path.join(out,"adjacent.png"));
    await page.locator("#ocr-results-list .ocr-row").first().click();
    const text=page.locator("#ocr-correction");
    await text.fill("Unsaved correction 91");
    const wheel = (deltaY,ctrlKey=true) => host.evaluate((h,{deltaY,ctrlKey})=>{
      const r=h.getBoundingClientRect(), c=h.querySelector("#ocr-canvas");
      const clientX=r.left+h.clientWidth*.6, clientY=r.top+h.clientHeight*.4;
      const pos=()=>{const b=c.getBoundingClientRect();return [(clientX-b.left)/b.width,(clientY-b.top)/b.height]};
      const a=pos();
      const canceled=!c.dispatchEvent(new WheelEvent("wheel",{deltaY,ctrlKey,clientX,clientY,cancelable:true,bubbles:true}));
      const b=pos();
      return {canceled,error:Math.abs(a[1]-b[1])*c.getBoundingClientRect().height};
    },{deltaY,ctrlKey});
    const zoom=await wheel(-100);
    assert(zoom.canceled && zoom.error<=1.1,JSON.stringify(zoom));
    assert.equal(await control.inputValue(),"1.75");
    assert.equal(await text.inputValue(),"Unsaved correction 91");
    assert.equal((await wheel(60,false)).canceled,false);
    await wheel(100);
    await page.waitForSelector(".ocr-stream-page.active[data-ready]");
    assert.equal(await control.inputValue(),"1.5");
    const stationary=await host.evaluate(async h=>{
      const a=h.querySelector(".ocr-stream-page.active"), samples=[];
      for(let i=0;i<18;i++){
        await new Promise(r=>setTimeout(r,25));
        samples.push(a.getBoundingClientRect().top);
      }
      return Math.max(...samples)-Math.min(...samples);
    });
    assert(stationary<=1, "Idle OCR page drifted "+stationary);
    await page.locator("#ocr-scroll-mode").selectOption("single");
    assert.equal(await page.locator(".ocr-stream-page:visible").count(),1);
    await control.selectOption("2");
    await page.waitForSelector(".ocr-stream-page.active[data-ready]");
    assert.equal(await text.inputValue(),"Unsaved correction 91");
    await page.locator("#ocr-correct").click();
    await page.locator("#ocr-next").click();
    await page.waitForSelector('.ocr-stream-page.active[data-page="92"][data-ready]');
    await page.locator("#ocr-prev").click();
    await page.waitForSelector('.ocr-stream-page.active[data-page="91"][data-ready]');
    await page.locator("#ocr-results-list .ocr-row").first().click();
    assert.equal(await text.inputValue(),"Unsaved correction 91");
    await page.locator("#ocr-scroll-mode").selectOption("continuous");
    await control.selectOption("fit");
    await page.waitForSelector(".ocr-stream-page.active[data-ready]");
    const fit=await host.evaluate(h=>h.scrollWidth-h.clientWidth);
    assert(fit<=1, "Fit mode overflow "+fit);
    assert.deepEqual(errors,[]);
    const report={before,zoom,stationary,fit};
    fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2));
    console.log(report);
  }catch(e){
    await capture(app,page,path.join(out,"failure.png")).catch(()=>{});
    throw e;
  }finally{await app.close();}
})().catch(e=>{console.error(e); process.exitCode=1;});
