// Exercise pointer activation, keyboard selection, undo, save and a second
// edit on an angled label using the desktop editor and its real PDF writer.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

(async () => {
  const {app,page,out,errors,frames,capture,openPDF,close} =
    await require("./ui-audit-support.cjs")("angled-edit-2120");
  page.setDefaultTimeout(45000);
  try {
    const {PDFDocument,StandardFonts,rgb,degrees} = await import("../src/vendor/pdf-lib.js");
    const doc = await PDFDocument.create(), sheet = doc.addPage([500,540]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const navy = rgb(.09,.17,.28), teal = rgb(.01,.42,.41);
    sheet.drawText("FIELD NOTES    /    03", {x:46,y:480,size:10,font:bold,color:teal});
    sheet.drawText("Survey transect", {x:44,y:441,size:28,font:bold,color:navy});
    sheet.drawLine({start:{x:46,y:420},end:{x:454,y:420},color:navy,thickness:.7});
    for (let y=116;y<=366;y+=50)
      sheet.drawLine({start:{x:46,y},end:{x:454,y},color:rgb(.83,.87,.91),thickness:.5});
    sheet.drawLine({start:{x:74,y:144},end:{x:424,y:319},color:teal,thickness:2.25});
    for (let j=0;j<=5;j++) sheet.drawCircle({x:74+70*j,y:144+35*j,size:4,color:teal});
    sheet.drawText("Survey 2025", {x:150,y:207,size:20,rotate:degrees(26.565),font,color:navy});
    sheet.drawText("Station A", {x:46,y:81,size:12,font,color:navy});
    sheet.drawText("Station B", {x:402,y:81,size:12,font,color:navy});
    const original = Buffer.from(await doc.save());
    const file = path.join(out,"survey.pdf"), saved = path.join(out,"corrected.pdf");
    fs.writeFileSync(file,original);
    await page.evaluate(async () => {
      const value = JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),
        saveSummary:false,protect:true});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.angleState = (await import("./app.mjs")).S;
    });
    await openPDF(file);
    await app.evaluate(({dialog},filePath) => {
      dialog.showSaveDialog=async () => ({canceled:false,filePath});
    },saved);
    const input=page.locator(".page-edit-input");
    async function begin(year) {
      await page.locator('[data-action="flow-edit"]').first().click();
      await page.locator('.page-edit-hit[title*="Survey '+year+'"]').first().click();
      await page.waitForFunction(text=>document.querySelector(".page-edit-input")?.value===text,
        "Survey "+year);
    }
    await begin(2025);
    await page.waitForFunction(()=>!!document.querySelector(".page-edit-caret")?.style.transform);
    await frames();
    await input.press("End");
    assert.equal(await input.evaluate(el=>el.selectionEnd),11);
    const transform = await page.locator(".page-edit-caret").evaluate(el=>el.style.transform);
    assert.match(transform,/rotate\(333\.43/);
    await input.press("Shift+Home");
    await frames();
    assert.equal(await input.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),"Survey 2025");
    assert.equal(await page.locator(".page-edit-collisions rect").count(),0);
    assert.match(await page.locator(".page-edit-marks rect").first().getAttribute("transform"),/rotate\(333\.43/);
    await capture("selection.png");
    await input.press("End");
    await input.press("Shift+ArrowLeft");
    await input.press("6");
    assert.equal(await input.inputValue(),"Survey 2026");
    await capture("edit.png");
    await page.locator("#pe-done").click();
    await page.waitForFunction(()=>!angleState.busy&&angleState.nativeEdits.length===1);
    await page.keyboard.press("Control+z");
    await page.waitForFunction(()=>!angleState.busy&&!angleState.nativeEdits.length);
    await page.keyboard.press("Control+y");
    await page.waitForFunction(()=>!angleState.busy&&angleState.nativeEdits.length===1);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!angleState.busy&&!angleState.dirty);
    assert.deepEqual(fs.readFileSync(file),original);
    const python=process.env.FOLIO_PYTHON||path.resolve("native/runtime/python.exe");
    const verify=execFileSync(python,["-c",`
import fitz,sys,math
with fitz.open(sys.argv[1]) as d:
    spans=d[0].get_texttrace()
    label=[s for s in spans if abs(s['dir'][1])>.1]
    text=''.join(chr(c[0]) for s in label for c in s['chars'])
    assert text=='Survey 2026',text
    assert all(abs(math.degrees(math.atan2(-s['dir'][1],s['dir'][0]))-26.565)<.01 for s in label)
    assert math.dist(label[0]['chars'][0][2],(150,333))<.02
    assert 'Station A' in d[0].get_text() and 'Station B' in d[0].get_text()
    print(text)
`,saved],{encoding:"utf8",windowsHide:true});
    await capture("saved.png");
    await begin(2026);
    await capture("reopened.png");
    assert.deepEqual(errors,[]);
    console.log("PASS",verify.trim(),transform);
  } catch (error) {
    console.error(errors,await page.evaluate(()=>[...document.querySelectorAll("#toast,#pe-status,#modal")]
      .map(i=>i.textContent.slice(0,140))));
    await capture("failed.png").catch(()=>{});
    throw error;
  } finally { await close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
