// The recovered page can still accept new outlines and review annotations.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

(async () => {
  const h = await require("./ui-audit-support.cjs")("partial-recovery-2120");
  const {app,page,out,capture,errors} = h;
  const python = process.env.FOLIO_PYTHON || path.resolve("native/runtime/python.exe");
  const {PdfEngine} = await import("../src/pdf-core.mjs");
  const input = path.join(out,"damaged.pdf"), copy = path.join(out,"review-"+Date.now()+".pdf");
  try {
    execFileSync(python,["tests/xref-recovery-2120.py","--partial",input],{windowsHide:true});
    const before = fs.readFileSync(input);
    await app.evaluate(({dialog},[input,copy]) => {
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[input]});
      dialog.showSaveDialog=async()=>({canceled:false,filePath:copy});
    },[input,copy]);
    await page.evaluate(async () => { window.rec=(await import("./app.mjs")).S; });
    await page.locator('[data-action="open"]').first().click();
    await page.locator("#modal[open]").waitFor();
    assert.match(await page.locator("#modal-title").innerText(),/修复 PDF/);
    await page.locator("#modal-footer .primary").click();
    await page.waitForFunction(()=>rec.info?.repaired&&!rec.busy);
    await page.locator(".pdf-page").first().waitFor();
    const status=await page.evaluate(()=>[rec.name,!!rec.handle,rec.info.reviewKind]);
    assert.deepEqual(status,["damaged-recovered.pdf",false,"content"]);
    assert.equal(await page.locator("#document-preflight").innerText(),"部分恢复");
    assert.match(await page.locator("#document-preflight").getAttribute("title"),/显示为空白/);
    assert.equal(await page.locator("#tree-empty p").innerText(),"此文档还没有书签");
    await capture("partial.png");
    await page.locator('#tree-empty [data-action="add-selection"]').click();
    await page.locator(".inline-name").fill("Page to review");
    await page.locator(".inline-name").press("Enter");
    await page.locator("#filter").fill("elsewhere");
    await page.locator("#tree-clear-filter").click();
    await page.locator(".tree-row").first().waitFor();
    await page.locator('[data-rail="annotate"]').click();
    await page.locator("#anno-type").selectOption("rectangle");
    await page.locator("#anno-text").fill("Review the original before sharing");
    await page.locator("#modal-footer .primary").click();
    await page.locator("#canvas-host.drawing-annotation").waitFor();
    const r=await page.locator(".pdf-page").first().boundingBox();
    await page.mouse.move(r.x+r.width*.12,r.y+r.height*.17);await page.mouse.down();
    await page.mouse.move(r.x+r.width*.82,r.y+r.height*.28,{steps:8});await page.mouse.up();
    await page.waitForFunction(()=>rec.annotations.length===1);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(name=>!rec.busy&&rec.name===name&&!rec.dirty,path.basename(copy));
    assert.deepEqual(fs.readFileSync(input),before);
    const result=await new PdfEngine().open(fs.readFileSync(copy));
    assert.equal(result.nodes[0].title,"Page to review");
    const verify="import pikepdf,sys\nwith pikepdf.open(sys.argv[1],attempt_recovery=False) as pdf:\n"+
      "    page=pdf.pages[0]; assert len(page.Annots)==1 and page.Annots[0].Subtype=='/Square'\n"+
      "    assert page.Contents.Filter=='/Unsupported' and page.Contents.read_raw_bytes()==b'opaque-literal-payload'";
    execFileSync(python,["-c",verify,copy],{windowsHide:true});
    assert.deepEqual(errors,[]);
    await capture("saved.png");
    console.log("PASS visible recovery warning, manual bookmark, filter reset and new annotation on a copy");
  } catch(error) {
    console.log(errors,await page.locator("#toast").allTextContents());
    await capture("failure.png").catch(()=>{});
    throw error;
  } finally { await h.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
