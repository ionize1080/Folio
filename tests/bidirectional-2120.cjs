// Desktop editing with RTL source geometry, an LTR number, undo and reopen.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

(async () => {
  const {app,page,out,errors,frames,capture,openPDF,close} =
    await require("./ui-audit-support.cjs")("bidirectional-2120");
  page.setDefaultTimeout(35000);
  const python=process.env.FOLIO_PYTHON||path.resolve("native/runtime/python.exe");
  const options={encoding:"utf8",windowsHide:true,env:{...process.env,PYTHONUTF8:"1"}};
  try {
    const file=path.join(out,"notes.pdf"),saved=path.join(out,"travel-guide.pdf");
    execFileSync(python,["tests/bidirectional-2120.py","--fixture",file],options);
    const original=fs.readFileSync(file);
    await page.evaluate(async () => {
      const value=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),
        saveSummary:false,protect:true});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.flowState=(await import("./app.mjs")).S;
    });
    await openPDF(file);
    await app.evaluate(({dialog},filePath) => {
      dialog.showSaveDialog=async () => ({canceled:false,filePath});
    },saved);
    const input=page.locator(".page-edit-input");
    const caret=page.locator(".page-edit-caret");
    async function begin(text) {
      await page.locator('[data-action="flow-edit"]').first().click();
      await page.locator('.page-edit-hit[title*="'+text+'"]').first().click();
      await page.waitForFunction(t=>{
        const input=document.querySelector(".page-edit-input");
        return input?.value===t && !input.disabled && input.dir==="rtl";
      },text);
      assert.equal(await page.locator("#pe-writing-mode").inputValue(),"horizontal-rtl");
      await frames();
    }
    const caretX=async () => {
      await frames();
      return caret.evaluate(el=>el.getBoundingClientRect().left);
    };
    const first="مرحبا بالعالم",second="مرحبا بكم";
    await begin(first);
    await input.press("Home");
    const startX=await caretX();
    await input.press("ArrowLeft");
    assert.equal(await input.evaluate(el=>el.selectionEnd),1);
    assert.ok((await caretX())<startX);
    await input.press("End");
    assert.ok((await caretX())<startX-30);
    await input.press("Shift+Home");
    assert.equal(await input.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),first);
    await capture("selection.png");
    await page.keyboard.insertText(second);
    await page.waitForFunction(t=>document.querySelector(".page-edit-input")?.value===t,second);
    await input.press("Control+z");
    assert.equal(await input.inputValue(),first);
    await input.press("Control+y");
    assert.equal(await input.inputValue(),second);
    await page.locator("#pe-done").click();
    await page.waitForFunction(()=>!flowState.busy && flowState.nativeEdits.length===1);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!flowState.busy && !flowState.dirty);
    assert.deepEqual(fs.readFileSync(file),original);
    const indexed=await page.evaluate(async()=>{
      const {FindPageCache}=await import("./find-index.mjs");
      return (await new FindPageCache(flowState.pdf).get(1)).text;
    });
    assert.ok(indexed.includes(second),indexed);
    assert.ok(!indexed.includes(first),indexed);
    assert.ok(indexed.replace(/\s/g,"").includes("دليلالسفر2026"),indexed);
    await capture("saved.png");
    await begin(second);
    await input.press("Home");
    assert.ok(Math.abs(await caretX()-startX)<6);
    assert.equal(await page.locator(".page-edit-collisions rect").count(),0);
    await capture("reopened.png");
    const text=execFileSync(python,["-c",
      "import fitz,sys;d=fitz.open(sys.argv[1]);print(''.join(d[0].get_text().split()))",saved],options);
    assert.ok(text.includes("مرحبابكم"),text);
    assert.ok(!text.includes("مرحبابالعالم"),text);
    assert.ok(text.includes("שלום(1)2026"),text);
    assert.ok(text.includes("دليلالسفر2026"),text);
    assert.deepEqual(errors,[]);
    console.log("PASS RTL arrow position, selection, text entry, undo/redo, Save As, mixed numbers and reopen");
  } catch (error) {
    console.error(errors,await page.evaluate(()=>[...document.querySelectorAll("#toast,#pe-status,#modal")]
      .map(i=>i.textContent.slice(0,155))));
    await capture("failed.png").catch(()=>{});
    throw error;
  } finally { await close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
