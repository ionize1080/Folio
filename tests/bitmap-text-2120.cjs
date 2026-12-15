const path = require("node:path");
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const python = process.env.FOLIO_PYTHON || path.resolve("native/runtime/python.exe");
const run = (...args) => execFileSync(python, args, {encoding:"utf8", windowsHide:true});

(async () => {
  const {app,page,out,openPDF,errors,capture,close} =
    await require("./ui-audit-support.cjs")("bitmap-text-2120");
  page.setDefaultTimeout(90000);
  const real = process.env.FOLIO_BITMAP_SAMPLE;
  const src = real || path.join(out,"numbered-masks.pdf");
  const dest = path.join(out,real ? "corrected-book.pdf" : "corrected-mask.pdf");
  try {
    if (!real) run("tests/bitmap-text-2120.py",src);
    await page.evaluate(async()=>{
      const newValue=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),saveSummary:false});
      localStorage.setItem("folio-settings",newValue);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue}));
      window.testState=(await import("./app.mjs")).S;
    });
    await openPDF(src);
    await page.locator("[data-action=flow-edit]").first().click();
    const rows=page.locator('.page-edit-hit[title*="位图文字"]');
    await rows.first().waitFor();
    if (!real) assert.equal(await rows.count(),9);
    await rows.first().click();
    const text=page.locator("#paragraph-text");
    await text.waitFor();
    const raw=await text.inputValue();
    await capture(real ? "book-recognition.png" : "line-recognition.png");
    console.log("rows",await rows.count(),"recognized characters",raw.length);
    if (!real) assert.match(raw.replace(/\s/g,""),/FOL[I1][O0]4826/i);
    else assert.match(raw,/8128/);
    const value=real ? raw.replace("8128","8129") : "FOLIO 4827";
    await text.fill(value);
    await page.locator("#paragraph-apply").click();
    await page.waitForFunction(v=>window.testState.flowDraftDirty &&
      document.querySelector(".page-edit-input")?.value===v,value);
    await page.waitForFunction(()=>!document.querySelector("#pe-done").disabled);
    await capture(real ? "book-edit.png" : "line-edit.png");
    await page.locator("#pe-done").click();
    await page.locator(".page-edit-bar").waitFor({state:"detached"});
    assert.equal(await page.evaluate(()=>window.testState.nativeEdits.length),1);
    const usedFace = await page.evaluate(()=> {
      const m = window.testState.nativeEdits[0].model;
      return {font:m.fontName, size:m.size, glyphs:m.originalLayout?.glyphs?.length};
    });
    console.log("face",usedFace);
    await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},dest);
    await page.keyboard.press("Control+Shift+s");
    await page.waitForFunction(name=>!window.testState.busy && window.testState.name===name,path.basename(dest));
    run("-c", String.raw`
import fitz,sys
with fitz.open(sys.argv[1]) as before,fitz.open(sys.argv[2]) as after:
    assert len(before)==len(after)
    s=after[0].get_text()
    actual="".join(s.split())
    assert sys.argv[3] in actual, repr(actual[:160])
    assert any("FolioMask" in font[3] for font in after[0].get_fonts()), after[0].get_fonts()[:8]
    top=133 if sys.argv[3]=='8129' else 102
    crop=fitz.Rect(0,top,before[0].rect.width,before[0].rect.height)
    assert before[0].get_pixmap(clip=crop).samples==after[0].get_pixmap(clip=crop).samples
    if sys.argv[3]!='8129':assert 'Keep318' in actual
`, src,dest,real ? "8129" : "FOLIO4827");
    assert.deepEqual(errors,[]);
    console.log("PASS bitmap line OCR, review, apply, save and independent pixel/text check");
  } catch (err) {
    await capture("failure.png").catch(()=>{});
    console.error(await page.evaluate(()=>({status:document.querySelector("#pe-status")?.textContent,
      modal:document.querySelector("#modal-title")?.textContent,
      toast:document.querySelector("#toast")?.textContent})),errors);
    throw err;
  } finally {await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
