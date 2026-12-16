// A scaled, unembedded Unicode vertical CMap must use its original text
// state in both the idle preview and the document saved from the desktop.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");

(async () => {
  const {app,page,openPDF,out,errors,capture,close,frames} =
    await require("./ui-audit-support.cjs")("vertical-edit-2120");
  page.setDefaultTimeout(50000);
  const python = process.env.FOLIO_PYTHON || path.resolve("native/runtime/python.exe");
  const execute = (script,file) => execFileSync(python,["-c",script,file],{windowsHide:true});
  try {
    const src=path.join(out,"columns.pdf"), dest=path.join(out,"corrected.pdf");
    execute("import runpy,sys,pathlib; fixture=runpy.run_path('tests/vertical-edit-2120.py')['fixture']; pathlib.Path(sys.argv[1]).write_bytes(fixture())",src);
    const original=fs.readFileSync(src);
    await page.evaluate(async () => {
      const value=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),
        protect:true,saveSummary:false});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.columnState=(await import("./app.mjs")).S;
    });
    await openPDF(src);
    await app.evaluate(({dialog},filePath)=>{
      dialog.showSaveDialog=async()=>({canceled:false,filePath});
    },dest);
    const input=page.locator(".page-edit-input");
    const start=()=>page.locator('[data-action="flow-edit"]').first().click();
    await start();
    const columns=page.locator('.page-edit-hit[title*="あ〜あ"]');
    await columns.first().waitFor();
    assert.equal(await columns.count(),4);
    await columns.nth(2).click();
    await page.waitForFunction(()=>document.activeElement?.matches(".page-edit-input"));
    assert.equal(await input.inputValue(),"あ〜あ");
    await input.press("Home");
    await input.press("ArrowDown");
    await input.press("Shift+ArrowDown");
    await frames();
    assert.equal(await input.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),"〜");
    await capture("selection.png");
    await page.keyboard.insertText("あ");
    assert.equal(await input.inputValue(),"あああ");
    await page.locator('.page-edit-column-proof[data-preserved="true"]').waitFor();
    assert.equal(await page.locator("#pe-font-source").innerText(),"保留原竖排");
    assert.equal(await page.locator("#pe-fallback").isVisible(),false);
    await capture("preview.png");
    await page.locator("#pe-done").click();
    await page.waitForFunction(()=>!columnState.busy&&columnState.nativeEdits.length===1);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!columnState.busy&&!columnState.dirty);
    assert.deepEqual(original,fs.readFileSync(src));
    execute("import sys,runpy,pathlib; ms=runpy.run_path('tests/vertical-edit-2120.py')['columns'](pathlib.Path(sys.argv[1]).read_bytes()); assert len(ms)==4 and ms[1]['text']=='\\u3042'*3 and ms[1]['verticalSource']['x']==124",dest);
    await start();
    await page.locator('.page-edit-hit[title*="あああ"]').click();
    await page.waitForFunction(()=>document.querySelector(".page-edit-input")?.value==="あああ");
    await capture("reopened.png");
    assert.deepEqual(errors,[]);
    console.log("PASS vertical column preview, edit, save and reopen");
  } catch(error) {
    console.error(errors,await page.evaluate(()=>[...document.querySelectorAll("#pe-status,#toast,#modal")]
      .map(e=>e.textContent.slice(0,120))));
    await capture("failed.png").catch(()=>{});
    throw error;
  } finally {await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
