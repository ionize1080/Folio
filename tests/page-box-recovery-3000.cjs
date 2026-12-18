const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");

(async()=>{
  const {app,page,out,errors,openPDF,capture,close}=await require("./ui-audit-support.cjs")("page-box-recovery-3000");
  const {PDFDocument,PDFName}=await import("../src/vendor/pdf-lib.js");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  const file=path.join(out,"invalid-boxes.pdf"),saved=path.join(out,"checked-"+Date.now()+".pdf");
  const python=process.env.FOLIO_PYTHON||path.resolve("native/runtime/python.exe");
  page.setDefaultTimeout(35000);
  try{
    const doc=await PDFDocument.create();
    for(const [i,crop] of [[15,20,470,610],[900,0,1000,350],[50,30,50,500],[10,10,200],null].entries()){
      const p=doc.addPage([480,640]);
      p.drawText("Route "+(i+1),{x:48,y:510,size:16});
      if(crop)p.node.set(PDFName.of("CropBox"),doc.context.obj(crop));
      if(i===4)p.node.set(PDFName.of("Rotate"),doc.context.obj(45));
    }
    const original=Buffer.from(await doc.save());
    fs.writeFileSync(file,original);
    await page.evaluate(async()=>{
      const value=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),saveSummary:false,protect:false});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.boxState=(await import("./app.mjs")).S;
    });
    await openPDF(file);
    const state=await page.evaluate(()=>[boxState.info.reviewKind,boxState.info.geometryList,boxState.info.pageCount]);
    assert.deepEqual(state,["geometry","2, 3, 4, 5",5]);
    assert.equal(await page.locator("#document-preflight").innerText(),"已修正页面参数");
    await capture("opened.png");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},saved);
    const number=page.locator("#page-number");
    await number.fill("2");await number.press("Enter");
    await page.waitForFunction(()=>boxState.page===2&&!boxState.busy);
    await page.locator('[data-action="flow-edit"]').first().click();
    await page.locator('.page-edit-hit[title*="Route 2"]').first().click();
    const input=page.locator(".page-edit-input");
    await input.fill("River 2");
    await page.locator("#pe-done").click();
    await page.waitForFunction(()=>!boxState.busy&&boxState.nativeEdits.length===1);
    await capture("edited.png");
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!boxState.busy&&!boxState.dirty);
    assert.deepEqual(fs.readFileSync(file),original);
    const result=await new PdfEngine().open(fs.readFileSync(saved));
    assert.equal(result.invalidPageGeometry,undefined);
    assert.deepEqual(result.pages.map(p=>[p.width,p.height,p.rotation]),[[455,590,0],...Array(4).fill([480,640,0])]);
    const check=JSON.parse(execFileSync(python,["-c",
      "import fitz,sys,json;print(json.dumps([p.get_text().strip() for p in fitz.open(sys.argv[1])]))",saved],
      {encoding:"utf8",windowsHide:true}));
    assert.deepEqual(check,["Route 1","River 2","Route 3","Route 4","Route 5"]);
    assert.deepEqual(errors,[]);
    console.log("PASS page-only geometry repair, viewport, real edit, protected source and cold save");
  } catch(e) {
    console.error(await page.evaluate(()=>[document.querySelector("#toast")?.textContent,document.querySelector("#modal-error")?.textContent]));
    await capture("failed.png").catch(()=>{});
    throw e;
  } finally {await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
