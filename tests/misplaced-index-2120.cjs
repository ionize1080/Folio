// Save a new text box in a readable document whose final xref pointer is stale.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {execFileSync}=require("node:child_process");
(async()=>{
  const {page,app,capture,errors,close,out}=await require("./ui-audit-support.cjs")("misplaced-index-2120");
  page.setDefaultTimeout(30000);
  try{
    const input=path.join(out,"offset.pdf"),copy=path.join(out,"indexed-"+Date.now()+".pdf");
    const {PDFDocument,StandardFonts}=await import("../src/vendor/pdf-lib.js");
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const doc=await PDFDocument.create();
    const font=await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([500,600]).drawText("Field records",{x:45,y:540,size:23,font});
    doc.addPage([500,600]).drawText("Unchanged sibling",{x:45,y:540,size:17,font});
    const healthy=Buffer.from(await doc.save({useObjectStreams:false}));
    assert(!(await new PdfEngine().open(healthy)).misplacedIndex);
    const before=Buffer.from(healthy.toString("latin1").replace(/startxref\s+\d+\s+%%EOF/,"startxref\n1\n%%EOF"),"latin1");
    const info=await new PdfEngine().open(before);
    assert.equal(info.misplacedIndex,true);
    fs.writeFileSync(input,before);
    await app.evaluate(({dialog},[input,copy])=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[input]});
      dialog.showSaveDialog=async()=>({canceled:false,filePath:copy});
    },[input,copy]);
    await page.evaluate(async()=>{
      const value=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),saveSummary:false,protect:false});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.idx=(await import("./app.mjs")).S;
    });
    await page.locator('[data-action="open"]').first().click();
    await page.waitForFunction(async()=>{
      window.idx=(await import("./app.mjs")).S;
      return idx.info?.misplacedIndex&&!idx.busy&&document.querySelector(".pdf-page canvas");
    });
    await page.locator('[data-action="flow-edit"]').first().click();
    await page.locator("#pe-new").click();
    await page.waitForSelector(".page-edit-layer.placing-text");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#pe-new").getAttribute("aria-pressed"),"false");
    await page.locator("#pe-new").click();
    await page.waitForSelector(".page-edit-layer.placing-text");
    await capture("adding.png");
    const rect=await page.locator(".page-edit-layer").boundingBox();
    await page.mouse.click(rect.x+rect.width*.15,rect.y+Math.min(rect.height*.35,240));
    const text=page.locator(".page-edit-input");
    await page.locator(".page-edit-frame:not([hidden])").waitFor();
    await text.fill("Record 138");
    await page.locator("#pe-done").click();
    await page.waitForFunction(()=>!idx.busy&&idx.nativeEdits.length===1);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(name=>!idx.busy&&idx.name===name&&!idx.dirty,path.basename(copy));
    assert.deepEqual(fs.readFileSync(input),before);
    const result=await new PdfEngine().open(fs.readFileSync(copy));
    assert.equal(result.pageCount,info.pageCount);
    assert(!result.misplacedIndex);
    const py=process.env.FOLIO_PYTHON||path.resolve("native/runtime/python.exe");
    execFileSync(py,["-c","import fitz,sys; d=fitz.open(sys.argv[1]); assert not d.is_repaired and 'Record 138' in d[0].get_text()",copy],{windowsHide:true});
    assert.deepEqual(errors,[]);
    await capture("saved.png");
    console.log("PASS misplaced xref, add text box, save a separate copy with protection off");
  }catch(e){
    await capture("failed.png").catch(()=>{});
    console.error(errors,await page.evaluate(()=>[...document.querySelectorAll("#toast,#modal-title,#pe-status")].map(el=>el.textContent.slice(0,120))));
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
