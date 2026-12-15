// Exercise the real editor, its incremental worker and the desktop file store.
// Redirect only the native file pickers, including one explicit cancellation.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const {execFileSync, spawn} = require("node:child_process");
const {once} = require("node:events");

// Keep an independent Windows reader open without FILE_SHARE_WRITE or
// FILE_SHARE_DELETE. Use only the disposable copy made during this test.
async function withReadLock(python, file, body) {
  const child = spawn(python, ["-u", "-c", `
import ctypes as c, sys
from ctypes import wintypes as w
k = c.WinDLL('kernel32', use_last_error=True)
k.CreateFileW.restype = w.HANDLE
k.CreateFileW.argtypes = (w.LPCWSTR,w.DWORD,w.DWORD,w.LPVOID,w.DWORD,w.DWORD,w.HANDLE)
k.CloseHandle.argtypes = (w.HANDLE,)
handle = k.CreateFileW(sys.argv[1], 0x80000000, 1, None, 3, 0, None)
if handle == w.HANDLE(-1).value:
    raise c.WinError(c.get_last_error())
try:
    print("ready")
    sys.stdin.readline()
finally:
    k.CloseHandle(handle)
`, file], {windowsHide:true,stdio:["pipe","pipe","inherit"]});
  const exited = once(child,"exit");
  try {
    const ready = await Promise.race([once(child.stdout,"data"),exited]);
    assert.equal(String(ready[0]).trim(),"ready");
    await body();
  } finally {
    child.stdin.end();
    await exited;
  }
}

(async () => {
  const {app,page,out,errors,close,capture,openPDF} = await require("./ui-audit-support.cjs")("save-conflicts-2120");
  const file = path.join(out,"draft.pdf"), copy = path.join(out,"retained.pdf");
  const {PDFDocument} = await import("../src/vendor/pdf-lib.js");
  const {PdfEngine} = await import("../src/pdf-core.mjs");
  const python = process.env.FOLIO_PYTHON || path.resolve("native/runtime/python.exe");
  page.setDefaultTimeout(90000);
  try {
    const doc = await PDFDocument.create();
    const pdfPage = doc.addPage([460,640]);
    pdfPage.drawText("Original paragraph",{x:32,y:549,size:16});
    pdfPage.drawText("Control line",{x:32,y:410,size:14});
    const engine = new PdfEngine();
    await engine.open(await doc.save());
    const {makeNode} = await import("../src/model.mjs");
    fs.writeFileSync(file,await engine.save({nodes:[makeNode("Review")]}));
    const original = fs.readFileSync(file);
    await page.evaluate(async () => {
      const value = JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),protect:false,saveMode:"auto",saveSummary:false});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.saveState = (await import("./app.mjs")).S;
    });
    await openPDF(file);
    await app.evaluate(({dialog},[source,target]) => {
      globalThis.saveQuestions=[];
      dialog.showSaveDialog = async (_,options) => {
        globalThis.saveQuestions.push([options.title,options.defaultPath]);
        const step=globalThis.saveQuestions.length;
        return step===1 ? {canceled:true} : {canceled:false,filePath:step===2?source:target};
      };
    },[file,copy]);
    await page.locator('[data-action="flow-edit"]').first().click();
    const hit = page.locator(".page-edit-hit:not(.unavailable)").first();
    await hit.waitFor();
    const row = page.locator('.page-edit-hit[title*="Original"]').first();
    await row.click();
    const input = page.locator(".page-edit-input");
    await page.waitForFunction(()=>document.querySelector(".page-edit-input")?.value?.includes("Original"));
    await input.fill("Revised paragraph");
    await page.locator("#pe-done").click();
    await page.locator(".page-edit-bar").waitFor({state:"detached"});
    assert(await page.evaluate(()=>window.saveState.dirty));
    // Another application writes a different, still valid PDF at the same path.
    const external = await PDFDocument.create();
    external.addPage().drawText("External version");
    const externalBytes=Buffer.from(await external.save());
    fs.writeFileSync(file,externalBytes);
    const save = () => page.locator('[data-action="save"]').first().click();
    await save();
    await page.waitForFunction(()=>!window.saveState.busy&&document.querySelector("#toast").textContent.includes("当前修改"));
    assert(await page.evaluate(()=>window.saveState.dirty&&window.saveState.name==="draft.pdf"));
    assert.deepEqual(fs.readFileSync(file),externalBytes);
    await capture("retained-draft.png");
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!window.saveState.busy&&window.saveState.lastSaveMetrics?.savedCopy);
    const state=await page.evaluate(()=>({dirty:window.saveState.dirty,name:window.saveState.name,metrics:window.saveState.lastSaveMetrics}));
    assert.equal(state.dirty,false);
    assert.equal(state.name,"retained.pdf");
    const question=await app.evaluate(()=>globalThis.saveQuestions);
    assert.equal(question.length,3);
    for(const [title,name] of question.slice(0,2)){assert.match(title,/其他程序/);assert.equal(name,"draft-copy.pdf");}
    assert.match(question[2][0],/不同的文件名/);
    assert.deepEqual(fs.readFileSync(file),externalBytes);
    const bytes=fs.readFileSync(copy);
    assert(bytes.subarray(0,original.length).equals(original),"An incremental copy must contain its full original prefix");
    assert.equal(state.metrics.bytes,bytes.length);
    const reopened=await new PdfEngine().open(bytes);
    assert.deepEqual(reopened.nodes.map(n=>n.title),["Review"]);
    function text(){
      return execFileSync(python,["-c","import fitz,sys; d=fitz.open(sys.argv[1]);print(d[0].get_text())",copy],{encoding:"utf8",windowsHide:true});
    }
    assert.match(text(),/Revised paragraph/);
    assert.doesNotMatch(text(),/Original paragraph/);
    assert.match(text(),/Control line/);
    await page.locator("[data-action=undo]").first().click();
    await page.waitForFunction(()=>window.saveState.dirty&&!window.saveState.busy);
    await save();
    await page.waitForFunction(()=>!window.saveState.dirty&&!window.saveState.busy);
    assert.equal(await app.evaluate(()=>globalThis.saveQuestions.length),3);
    assert.match(text(),/Original paragraph/);
    assert.deepEqual(fs.readFileSync(file),externalBytes);
    await capture("undo-copy.png");
    if (process.platform === "win32") {
      const locked = fs.readFileSync(copy);
      const recovered = path.join(out,"recovered.pdf");
      await app.evaluate(({dialog},dest)=>{
        dialog.showSaveDialog = async (_,options)=>{
          globalThis.saveQuestions.push([options.title,options.defaultPath]);
          return {canceled:false,filePath:dest};
        };
      }, recovered);
      await page.keyboard.press("Control+y");
      await page.waitForFunction(()=>window.saveState.dirty&&!window.saveState.busy);
      await withReadLock(python,copy,async()=>{
        await page.keyboard.press("Control+s");
        await page.waitForFunction(()=>!window.saveState.busy&&window.saveState.name==="recovered.pdf");
        assert.deepEqual(fs.readFileSync(copy),locked);
        assert.deepEqual(fs.readFileSync(file),externalBytes);
        const questions=await app.evaluate(()=>globalThis.saveQuestions);
        assert.equal(questions.length,4);
        assert.match(questions[3][0],/无法写入原位置/);
        const body=execFileSync(python,["-c","import fitz,sys; print(fitz.open(sys.argv[1])[0].get_text())",recovered],{encoding:"utf8",windowsHide:true});
        assert.match(body,/Revised paragraph/);
        assert.match(body,/Control line/);
        await capture("locked-copy.png");
      });
    }
    assert.deepEqual(errors,[]);
    console.log("PASS: cancel keeps draft, retry writes a complete PDF, undo saves to the copy",state.metrics);
  } finally {await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
