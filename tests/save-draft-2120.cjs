// Exercise the live renderer, real layout bridge and file writer together.
const fs=require("node:fs"), path=require("node:path");
const {execFileSync}=require("node:child_process");
const assert=require("node:assert/strict");

(async()=>{
  const {app,page,out,capture,errors,openPDF,close}=await require("./ui-audit-support.cjs")("save-draft-2120");
  const {PDFDocument}=await import("../src/vendor/pdf-lib.js");
  const python=process.env.FOLIO_PYTHON||path.resolve("native/runtime/python.exe");
  const file=path.join(out,"selector.pdf"),saved=path.join(out,"output.pdf");
  const text=()=>execFileSync(python,["-c",
    "import fitz,sys;sys.stdout.buffer.write(fitz.open(sys.argv[1])[0].get_text().encode('utf8'))",saved],
    {encoding:"utf8",windowsHide:true});
  page.setDefaultTimeout(75000);
  try {
    const doc=await PDFDocument.create(),sheet=doc.addPage([470,620]);
    sheet.drawText("Projection 2025 for the spring term",{x:44,y:540,size:15});
    sheet.drawText("Final entry",{x:44,y:388,size:15});
    sheet.drawText("Unchanged control",{x:44,y:284,size:15});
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
    const enter=async(name)=>{
      if(!(await page.locator(".page-edit-bar").count()))await page.locator('[data-action="flow-edit"]').first().click();
      await page.locator('.page-edit-hit[title*="'+name+'"]').first().click();
      await page.waitForFunction(s=>document.querySelector(".page-edit-input")?.value?.includes(s),name);
    };
    const input=page.locator(".page-edit-input"),done=page.locator("#pe-done");
    const preview=async()=>{
      await page.locator("#pe-refine:enabled").click();
      await page.locator("#pe-keep-fast:visible").waitFor();
      assert(await input.isDisabled());
    };
    await enter("Projection");
    const changed="Revised 2026";
    await input.fill(changed);
    await page.locator("#pe-more").click();
    await page.locator(".pe-position>summary").click();
    await page.locator('input[data-frame="height"]').fill("64");
    await page.locator('input[data-frame="height"]').dispatchEvent("change");
    await page.locator("#pe-close-properties").click();
    await preview();
    assert.match(await done.innerText(),/应用精排并完成/);
    await page.locator("#pe-keep-fast").click();
    assert(await input.isEnabled());
    assert.equal(await input.inputValue(),changed);
    await preview();
    await capture("refined.png");
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!draftState.busy&&!draftState.dirty&&draftState.name==="output.pdf");
    assert.match(text(),/Revised\s+2026/);
    assert(!text().includes("Projection"));
    await enter("Final entry");
    await input.fill("Final ");
    // Complete the ongoing composition after Save/Done has been requested.
    await page.evaluate(()=>{
      const i=document.querySelector(".page-edit-input");
      i.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
      i.dispatchEvent(new CompositionEvent("compositionupdate",{bubbles:true,data:"文"}));
      document.querySelector("#pe-done").click();
      setTimeout(()=>{
        i.value="Final 文";
        i.dispatchEvent(new InputEvent("input",{bubbles:true,isComposing:true,inputType:"insertCompositionText",data:"文"}));
        i.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:"文"}));
        i.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:"文"}));
      },100);
    });
    await page.locator(".page-edit-bar").waitFor({state:"detached"});
    assert(await page.evaluate(()=>draftState.dirty));
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!draftState.busy&&!draftState.dirty);
    const result=text();
    assert.match(result,/Final\s*文/);
    assert.equal(result.split("文").length,2);
    assert.match(result,/Unchanged control/);
    assert.match(result,/Revised\s+2026/);
    assert.deepEqual(fs.readFileSync(file),original);
    assert.deepEqual(errors,[]);
    console.log("PASS: Save from refined preview, keep fast, late IME input, protected original and live PDF reopen");
  } catch(error) {
    console.error(errors,await page.evaluate(()=>[...document.querySelectorAll("#toast,#pe-status,#pe-refine,#modal")].map(i=>i.textContent.slice(0,140))));
    await capture("failed.png").catch(()=>{});
    throw error;
  } finally {await close();}
})().catch(error=>{console.error(error);process.exitCode=1});
