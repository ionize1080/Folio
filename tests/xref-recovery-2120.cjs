// Opening a recovered copy must never reuse the damaged file's save handle.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

(async()=>{
  const h = await require("./ui-audit-support.cjs")("xref-recovery-2120");
  const {app,page,out,errors} = h;
  const python = process.env.FOLIO_PYTHON || path.resolve("native/runtime/python.exe");
  const {PdfEngine} = await import("../src/pdf-core.mjs");
  const input = path.join(out,"bad-index.pdf"), copy = path.join(out,"recovered-"+Date.now()+".pdf");
  page.setDefaultTimeout(60000);
  try{
    execFileSync(python,["tests/xref-recovery-2120.py","--fixture",input],{windowsHide:true});
    const before=fs.readFileSync(input);
    await app.evaluate(({dialog},[input,copy])=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[input]});
      dialog.showSaveDialog=async()=>({canceled:false,filePath:copy});
    },[input,copy]);
    await page.evaluate(async () => {
      const value = JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),protect:false,saveSummary:false});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
    });
    const open=async()=>{
      await page.locator('[data-action="open"]').first().click();
      await page.locator("#modal[open]").waitFor();
      assert.match(await page.locator("#modal-title").innerText(),/修复 PDF/);
    };
    await open();
    await h.capture("repair-confirm.png");
    await page.locator("#modal-footer button").first().click();
    await page.locator("#busy").waitFor({state:"hidden"});
    assert(!await page.evaluate(async()=>!!(await import("./app.mjs")).S.pdf));
    await open();
    await page.evaluate(async () => { window.recoveryState=(await import("./app.mjs")).S; });
    await page.locator("#modal-footer .primary").click();
    await page.waitForFunction(()=>window.recoveryState.info?.repaired&&!window.recoveryState.busy);
    await page.locator(".pdf-page .textLayer span").first().waitFor();
    assert.deepEqual(await page.evaluate(()=>[window.recoveryState.name,!!window.recoveryState.handle,window.recoveryState.nodes[0].title]),
      ["bad-index-recovered.pdf",false,"First chapter"]);
    await h.capture("recovered.png");
    await page.keyboard.press("Control+s");
    await page.waitForFunction(name=>window.recoveryState.name===name&&!window.recoveryState.busy,path.basename(copy));
    const info=await new PdfEngine().open(fs.readFileSync(copy));
    assert.equal(info.pageCount,3);
    assert.deepEqual(info.nodes.map(n=>[n.title,n.target.page]),[["First chapter",1],["Notes",2]]);
    assert.deepEqual(fs.readFileSync(input),before);
    assert.deepEqual(errors,[]);
    console.log("PASS cancel, repair, view, save copy and verify bookmarks");
  }catch(e){
    console.log(await page.evaluate(()=>[document.querySelector("#toast")?.textContent,document.querySelector("#modal-title")?.textContent,window.recoveryState?.name]));
    await h.capture("failure.png").catch(()=>{});
    throw e;
  }finally{await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
