// Use the actual text editor, modal, history and save path. No private inputs.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const {execFileSync} = require("node:child_process");
const python = process.env.FOLIO_PYTHON || path.resolve("native/runtime/python.exe");
const run=(code,...args)=>execFileSync(python,["-c",code,...args],{encoding:"utf8",windowsHide:true});
(async()=>{
  const {app,page,out,openPDF,capture,errors,close}=await require("./ui-audit-support.cjs")("ruby-edit-2120");
  page.setDefaultTimeout(22000);
  try {
    const file=path.join(out,"reader.pdf"),saved=path.join(out,"corrected.pdf");
    run(`
import fitz,sys
from pathlib import Path
sys.path.insert(0,'native')
from generated_cmaps import repair
doc=fitz.open();p=doc.new_page(width=400,height=260)
p.insert_font(fontname='F',fontfile='native/fonts/NotoSansSC.ttf')
p.insert_font(fontname='L',fontfile='native/fonts/DejaVuSans.ttf')
p.insert_text((40,114),'春天来到了山野。',fontsize=14,fontname='F')
p.insert_text((70,100),'lai',fontsize=9,fontname='L')
p.insert_text((40,48),'READING     /     03',fontsize=10,fontname='L',color=(.06,.39,.37))
p.draw_line((40,59),(360,59),color=(.7,.8,.8),width=.5)
doc.subset_fonts()
Path(sys.argv[1]).write_bytes(repair(doc.tobytes(),generated=True))
`,file);
    const before=fs.readFileSync(file);
    await page.evaluate(async()=>{
      const value=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),saveSummary:false,protect:true});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.rubyState=(await import("./app.mjs")).S;
    });
    await openPDF(file);
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},saved);
    const input=page.locator(".page-edit-input");
    async function edit(base){
      await page.locator('[data-action="flow-edit"]').first().click();
      await page.locator('.page-edit-hit[title*="春"]').first().click();
      await page.waitForFunction(t=>document.querySelector(".page-edit-input")?.value===t,base);
      await page.locator("#pe-more").click();
      await page.locator("#pe-layout-mode").selectOption("reflow");
      await page.locator("#pe-close-properties").click();
      await input.press("Control+Home");
      await input.press("ArrowRight");
      await input.press("Delete");
      await page.locator("#pe-done").click();
    }
    await edit("春天来到了山野。");
    await page.waitForFunction(()=>!rubyState.busy&&rubyState.nativeEdits.length===1);
    const action=await page.evaluate(()=>rubyState.nativeEdits[0].ruby.labels[0]);
    assert.equal(action.action,"follow");
    assert(Math.abs(action.dx+14)<.3);
    await page.keyboard.press("Control+z");
    await page.waitForFunction(()=>!rubyState.busy&&!rubyState.nativeEdits.length);
    await page.keyboard.press("Control+y");
    await page.waitForFunction(()=>!rubyState.busy&&rubyState.nativeEdits.length===1);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!rubyState.busy&&!rubyState.dirty);
    assert.deepEqual(fs.readFileSync(file),before);
    run(`
import fitz,sys
with fitz.open(sys.argv[1]) as d:
    label=d[0].search_for('lai')
    assert len(label)==1 and abs(label[0].x0-56)<1.6,label
    assert '春来到了山野。' in d[0].get_text()
`,saved);
    await capture("followed.png");
    await edit("春来到了山野。");
    const keep=page.getByRole("button",{name:"保留注音原位",exact:true});
    await keep.waitFor();
    await capture("position.png");
    await page.locator("#modal").getByRole("button",{name:"取消",exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector(".page-edit-input")?.disabled&&rubyState.flowDraftDirty);
    assert.equal(await input.inputValue(),"春到了山野。");
    await page.locator("#pe-done").click();
    await keep.click();
    await page.waitForFunction(()=>!rubyState.busy&&!rubyState.flowDraftDirty&&rubyState.nativeEdits[0]?.model.text==="春到了山野。");
    assert.equal(await page.evaluate(()=>rubyState.nativeEdits[0].ruby.labels[0].action),"keep");
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!rubyState.busy&&!rubyState.dirty);
    run(`
import fitz,sys
with fitz.open(sys.argv[1]) as d:
    label=d[0].search_for('lai')
    assert len(label)==1 and abs(label[0].x0-56)<1.6,label
    assert '春到了山野。' in d[0].get_text()
`,saved);
    await capture("saved.png");
    await page.locator('[data-action="flow-edit"]').first().click();
    const label=page.locator('.page-edit-hit[title="lai"]').first();
    await label.waitFor();
    assert(Math.abs(await label.evaluate(el=>parseFloat(el.style.left))*4-56)<2);
    await label.click();
    await page.waitForFunction(()=>document.querySelector(".page-edit-input")?.value==="lai");
    await input.fill("la");
    await page.locator("#pe-done").click();
    await page.waitForFunction(()=>!rubyState.busy&&rubyState.nativeEdits.length===2);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!rubyState.busy&&!rubyState.dirty);
    run(`
import fitz,sys
with fitz.open(sys.argv[1]) as d:
    label=d[0].search_for('la')
    assert len(label)==1 and abs(label[0].x0-56)<1.6,label
    assert 'lai' not in d[0].get_text()
`,saved);
    await capture("independent.png");
    assert.deepEqual(errors,[]);
    console.log("PASS",action.action,action.dx,"undo redo save, cancel preserves draft, explicit keep");
  } catch(e) {
    await capture("failed.png").catch(()=>{});
    console.error(errors,await page.evaluate(()=>[...document.querySelectorAll("#toast,#pe-status,#modal")].map(el=>el.textContent.slice(0,180))));
    throw e;
  } finally { await close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
