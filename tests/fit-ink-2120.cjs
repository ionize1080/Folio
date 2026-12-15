// Save a replacement wider than an inherited PDF clip. Reject first, then
// accept the measured fit, undo, redo and verify the saved document.
const fs=require("node:fs"), path=require("node:path");
const {execFileSync}=require("node:child_process");
const assert=require("node:assert/strict");

(async()=>{
  const h=await require("./ui-audit-support.cjs")("fit-ink-2120");
  const {app,page,out,capture,errors,openPDF,close}=h;
  const {PDFDocument,pushGraphicsState,popGraphicsState,clip,rectangle,endPath}=await import("../src/vendor/pdf-lib.js");
  const python=process.env.FOLIO_PYTHON||path.resolve("native/runtime/python.exe");
  const file=path.join(out,"clip.pdf"),saved=path.join(out,"adapted.pdf");
  page.setDefaultTimeout(45000);
  try {
    const doc=await PDFDocument.create(),sheet=doc.addPage([470,620]);
    sheet.setCropBox(13,21,422,575);
    sheet.pushOperators(pushGraphicsState(),rectangle(43,533,34,25),clip(),endPath());
    sheet.drawText("Old",{x:44,y:540,size:18});
    sheet.pushOperators(popGraphicsState());
    sheet.drawText("Control",{x:130,y:540,size:18});
    sheet.drawText("Unchanged",{x:44,y:388,size:18});
    const original=Buffer.from(await doc.save());
    fs.writeFileSync(file,original);
    await page.evaluate(async()=>{
      const value=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),saveSummary:false,protect:true});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.draftState=(await import("./app.mjs")).S;
    });
    await openPDF(file);
    await app.evaluate(({dialog},filePath)=>{
      dialog.showSaveDialog=async()=>({canceled:false,filePath});
    },saved);
    const begin=async text=>{
      if(!(await page.locator(".page-edit-bar").count()))await page.locator('[data-action="flow-edit"]').first().click();
      await page.locator('.page-edit-hit[title*="'+text+'"]').first().click();
      await page.waitForFunction(s=>document.querySelector(".page-edit-input")?.value?.includes(s),text);
    };
    const input=page.locator(".page-edit-input"),done=page.locator("#pe-done");
    await begin("Old");
    await input.fill("WIDE");
    await page.locator("#pe-more").click();
    await page.locator(".pe-position>summary").click();
    const width=page.locator('input[data-frame="width"]');
    await width.fill("80");await width.dispatchEvent("change");
    await page.locator("#pe-close-properties").click();
    await done.click();
    const modal=page.locator("#modal[open]");
    await modal.waitFor();
    await capture("fit-offer.png");
    assert.match(await modal.innerText(),/适应原边界/);
    await modal.locator("#modal-footer button").first().click();
    await input.waitFor();assert.equal(await input.inputValue(),"WIDE");
    assert.equal(await page.evaluate(()=>draftState.nativeEdits.length),0);
    await done.click();
    await modal.waitFor();
    await modal.locator("#modal-footer button.primary").click();
    await page.waitForFunction(()=>!draftState.busy&&draftState.nativeEdits.length===1);
    await page.locator(".page-edit-bar").waitFor({state:"detached"});
    const m=await page.evaluate(()=>draftState.nativeEdits[0].model);
    assert(m.fittedInk&&m.size<18&&m.size>5);
    await page.keyboard.press("Control+z");
    await page.waitForFunction(()=>!draftState.busy&&!draftState.nativeEdits.length);
    await page.keyboard.press("Control+y");
    await page.waitForFunction(()=>!draftState.busy&&draftState.nativeEdits.length===1);
    await capture("adapted.png");
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!draftState.busy&&!draftState.dirty);
    const inspect=execFileSync(python,["-c",
      "import fitz,sys,json;d=fitz.open(sys.argv[1]);p=d[0];print(json.dumps([[w[4],list(w[:4])] for w in p.get_text('words')]))",saved],
      {encoding:"utf8",windowsHide:true});
    const words=JSON.parse(inspect);
    assert(words.some(([text])=>text==="WIDE"),inspect);
    assert(!words.some(([text])=>text==="Old"),inspect);
    assert(words.some(([text])=>text==="Control"));
    assert(words.some(([text])=>text==="Unchanged"));
    assert.deepEqual(fs.readFileSync(file),original);
    await begin("WIDE");
    assert.equal(await input.inputValue(),"WIDE");
    await capture("edit-again.png");
    assert.deepEqual(errors,[]);
    console.log("PASS",m.size,words);
  }catch(error){
    console.error(errors,await page.evaluate(()=>[...document.querySelectorAll("#toast,#pe-status,#modal")].map(i=>i.textContent.slice(0,160))));
    await capture("failed.png").catch(()=>{});throw error;
  }finally{await close();}
})().catch(error=>{console.error(error);process.exitCode=1});
