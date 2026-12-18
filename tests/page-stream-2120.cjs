// Exercise Ctrl+S directly at the caret, immediately re-enter a paragraph,
// then undo/redo. Compare every saved revision against a reference renderer.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

(async () => {
  const {app, page, openPDF, out, errors, capture, frames, close} =
    await require("./ui-audit-support.cjs")("page-stream-2120");
  const python = process.env.FOLIO_PYTHON || path.resolve("native/runtime/python.exe");
  const run = (script,...args) => execFileSync(python,["-c",script,...args],{encoding:"utf8",windowsHide:true});
  const src = path.join(out, "field-test.pdf"), original = path.join(out,"before.pdf");
  page.setDefaultTimeout(45000);
  try {
    run(`
import fitz,sys
with fitz.open() as d:
    for n in range(40):
        p=d.new_page(width=612,height=792)
        p.insert_text((50,80),'Observation %02d  |  April 2026'%(n+1),fontsize=15)
        p.insert_text((50,124),'Field report',fontsize=18)
        p.insert_text((50,755),'Unchanged footer',fontsize=12)
        if n%10==0:
            p.add_highlight_annot(p.search_for('Field report'))
    d.set_toc([[1,'Start',1],[1,'End',40]])
    d.set_page_labels([dict(startpage=0,style='D',firstpagenum=1,prefix='R-'),
                       dict(startpage=1,style='D',firstpagenum=1,prefix=''),
                       dict(startpage=3,style='D',firstpagenum=4,prefix='R-')])
    d.save(sys.argv[1],garbage=4,deflate=True)
`,original);
    fs.copyFileSync(original,src);
    await page.evaluate(async () => {
      const value = JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),
        saveSummary:false, protect:false, saveMode:"incremental"});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.pageStreamState = (await import("./app.mjs")).S;
    });
    await openPDF(src);
    await app.evaluate(({dialog}) => {dialog.showSaveDialog=async()=>({canceled:true});});
    const pn = page.locator("#page-number");
    for (const [value,number,label] of [["=1",2,"1"],["1",1,"R-1"],["r-40",40,"R-40"]]) {
      await pn.fill(value);
      // Reproduce a late paint between entering a page label and committing it.
      await page.evaluate(async () => {
        const {surface, S} = await import("./app.mjs");
        surface.activate(S.page);
      });
      assert.equal(await pn.inputValue(),value,"repainting must preserve a pending page label");
      await pn.press("Tab");
      await page.waitForFunction(([n,l])=>pageStreamState.page===n &&
        document.querySelector("#current-page-label").textContent===l,[number,label]);
    }
    await page.locator('[data-action="flow-edit"]').first().click();
    const input = page.locator(".page-edit-input");
    const saved = [];
    async function save(digit) {
      const before=fs.statSync(src).size, t=Date.now();
      await page.keyboard.press("Control+s");
      await page.waitForFunction(d=>!pageStreamState.busy && !pageStreamState.dirty &&
        !pageStreamState.flowDraftDirty && pageStreamState.nativeEdits[0]?.model.text.endsWith("202"+d),digit);
      await frames();
      assert(fs.statSync(src).size>before,"expected a new appended revision");
      assert.equal(await page.locator("#current-page-label").textContent(),"R-40");
      const file=path.join(out,"step-"+saved.length+"-"+digit+".pdf");
      fs.copyFileSync(src,file);
      saved.push(file);
      console.log("Saved",digit,Date.now()-t,"ms");
    }
    for (const [old,next] of [["6","7"],["7","8"],["8","9"]]) {
      await page.locator('.page-edit-hit[title*="April 202'+old+'"]').first().click();
      await page.waitForFunction(d=>document.querySelector(".page-edit-input")?.value.endsWith("202"+d),old);
      assert(await input.evaluate(el=>document.activeElement===el && !el.disabled),"caret needs immediate focus");
      await page.keyboard.press("End");
      await page.keyboard.press("Shift+ArrowLeft");
      assert.equal(await input.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),old);
      await page.keyboard.press(next);
      if (old==="7") {
        // Replace a prepared revision during the same typing session.
        await page.waitForTimeout(600);
        await input.press("Shift+ArrowLeft");
        await page.keyboard.press("5");
        await input.press("Shift+ArrowLeft");
        await page.keyboard.press(next);
      }
      await save(next);
      if (next === "7") {
        // A slow background layout pass must not replace the edit confirmation.
        await page.evaluate(() => pageStreamState.flowEdit.updateAI({regions:[]}));
      }
      assert.match(await page.locator("#pe-status").innerText(),/已应用/);
      assert.equal(await page.locator("#pe-refine").isVisible(),false);
    }
    await capture("edits.png");
    for(const [action,digit] of [["undo","8"],["redo","9"]]) {
      await page.locator('[data-action="'+action+'"]').first().click();
      await page.waitForFunction(()=>pageStreamState.dirty&&!pageStreamState.busy);
      await save(digit);
    }
    run(`
import fitz,sys
with fitz.open(sys.argv[1]) as ref:
    before=ref[-1].get_texttrace()
    for file in sys.argv[2:]:
        with fitz.open(file) as d:
            assert d.get_toc()==ref.get_toc() and d[-1].get_label()=='R-40'
            assert len(d)==40 and sum(len(list(p.annots())) for p in d)==4
            actual=d[-1].get_texttrace()
            assert [s['font'] for s in actual]==[s['font'] for s in before]
            assert [g[2] for s in actual for g in s['chars']]==[g[2] for s in before for g in s['chars']]
            assert ''.join(chr(g[0]) for g in actual[0]['chars'])=='Observation 40  |  April 202'+file[-5]
            for n in range(39):
                assert d[n].get_pixmap(dpi=54).digest==ref[n].get_pixmap(dpi=54).digest
`,original,...saved);
    assert.deepEqual(errors,[]);
  } catch(e) {
    await capture("issue.png");
    throw e;
  } finally {
    await close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
