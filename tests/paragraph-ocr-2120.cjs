const path=require("node:path"), fs=require("node:fs"), assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");

(async()=>{
  const {app,page,out,capture,close,errors,openPDF}=await require("./ui-audit-support.cjs")("paragraph-ocr-2120");
  const input=page.locator(".page-edit-input");
  page.setDefaultTimeout(90000);
  try{
    const {PDFDocument,degrees}=await import("../src/vendor/pdf-lib.js");
    const src=path.join(out,"original.pdf"),saved=path.join(out,"revised.pdf");
    const doc=await PDFDocument.create(),p=doc.addPage([600,740]);
    p.setRotation(degrees(90));
    p.setCropBox(25,56,520,640);
    p.drawText("FOLIO 4832",{x:110,y:570,size:27});
    p.drawText("Other line 781",{x:85,y:220,size:20});
    fs.writeFileSync(src,await doc.save());
    await page.evaluate(async()=>{
      const value=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),saveSummary:false});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.testState=(await import("./app.mjs")).S;
    });
    await openPDF(src);
    await page.locator("[data-action=flow-edit]").first().click();
    await page.locator('.page-edit-hit[title*="FOLIO"]').first().click();
    await page.waitForFunction(()=>document.querySelector(".page-edit-input")?.value?.includes("4832"));
    await page.locator("#pe-recognize").click();
    const result=page.locator("#paragraph-text");
    await result.waitFor();
    const text=await result.inputValue();
    assert.match(text,/FOLIO 4832/i);
    assert.doesNotMatch(text,/Other|781/);
    await page.waitForFunction(()=>document.querySelector(".paragraph-ocr img")?.naturalWidth>0);
    await capture("verify.png");
    await page.keyboard.press("Escape");
    await page.locator("#modal").waitFor({state:"hidden"});
    assert.match(await input.inputValue(),/4832/);
    assert.equal(await page.evaluate(()=>Boolean(window.testState.flowDraftDirty)),false);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(880,630));
    await page.locator("#pe-recognize").click();
    await result.waitFor();
    await capture("compact.png");
    await result.fill("FOLIO 4837");
    await page.locator("#paragraph-apply").click();
    assert.equal(await input.inputValue(),"FOLIO 4837");
    await input.press("Control+z");
    assert.match(await input.inputValue(),/4832/);
    await input.press("Control+y");
    assert.match(await input.inputValue(),/4837/);
    await page.locator("#pe-done").click();
    await page.locator(".page-edit-bar").waitFor({state:"detached"});
    await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},saved);
    await page.keyboard.press("Control+Shift+s");
    await page.waitForFunction(()=>!window.testState.busy && window.testState.name==="revised.pdf");
    const body=execFileSync(process.env.FOLIO_PYTHON||"python",
      ["-c","import fitz,sys;d=fitz.open(sys.argv[1]);assert d[0].rotation==90;print(d[0].get_text())",saved],
      {encoding:"utf8",windowsHide:true});
    assert.match(body,/4837/);assert.match(body,/Other line 781/);assert.doesNotMatch(body,/4832/);
    assert.deepEqual(errors,[]);
    console.log("PASS rotated, cropped paragraph OCR, cancel, replace, undo/redo and PDF re-open");
  }catch(error){
    await capture("failure.png").catch(()=>{});
    console.error(await page.evaluate(()=>({ocr:document.querySelector("#pe-recognize")?.textContent,
      modal:document.querySelector("#modal-title")?.textContent,status:document.querySelector("#pe-status")?.textContent,
      toast:document.querySelector("#toast")?.textContent})),errors);
    throw error;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
