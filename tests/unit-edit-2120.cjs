// A page with non-default physical units, a crop offset and a blank table.
// Exercise hit testing, a background repaint, native write and reopen.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

(async () => {
  const {app,page,out,errors,frames,capture,openPDF,close} =
    await require("./ui-audit-support.cjs")("unit-edit-2120");
  page.setDefaultTimeout(45000);
  try {
    const {PDFDocument,PDFName,PDFNumber,StandardFonts,rgb} = await import("../src/vendor/pdf-lib.js");
    const doc = await PDFDocument.create(), sheet = doc.addPage([480,460]);
    sheet.setCropBox(40,30,400,400);
    sheet.node.set(PDFName.of("UserUnit"),PDFNumber.of(10));
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const color = rgb(.11,.2,.31);
    sheet.drawText("Field log", {x:70,y:374,size:19,font,color});
    const rule = (x,y,a,b) => sheet.drawLine({start:{x,y},end:{x:a,y:b},color,thickness:.8});
    for (let x=70;x<=410;x+=170) rule(x,198,x,330);
    for (let y=198;y<=330;y+=66) rule(70,y,410,y);
    sheet.drawText("North", {x:80,y:296,size:12,font,color});
    sheet.drawText("South", {x:80,y:230,size:12,font,color});
    const original = Buffer.from(await doc.save());
    const file = path.join(out,"units.pdf"), saved = path.join(out,"updated.pdf");
    fs.writeFileSync(file,original);
    await page.evaluate(async () => {
      const value = JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),
        saveSummary:false,protect:true});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.unitState = (await import("./app.mjs")).S;
    });
    await openPDF(file);
    await app.evaluate(({dialog},filePath) => {
      dialog.showSaveDialog=async () => ({canceled:false,filePath});
    },saved);
    const start = () => page.locator('[data-action="flow-edit"]').first().click();
    const cell = page.locator('.table-cell-hit[data-cell-id="t0-r1-c1"]');
    const input=page.locator(".page-edit-input");
    await start();
    await cell.waitFor();
    assert.equal(await page.locator(".table-cell-hit").count(),4);
    assert.equal(await page.locator("#toast.show").filter({hasText:"正在识别当前页"}).count(),0);
    const geometry = await cell.evaluate(el=>{
      const a=el.getBoundingClientRect(), b=el.closest(".page-edit-layer").getBoundingClientRect();
      const s=400/b.width;
      return [(a.x-b.x)*s,(a.y-b.y)*s,a.width*s,a.height*s];
    });
    [200,166,170,66].forEach((v,i)=>assert.ok(Math.abs(geometry[i]-v)<.2,geometry.join()));
    await cell.click();
    await page.waitForFunction(()=>document.activeElement?.matches(".page-edit-input"));
    await page.keyboard.insertText("Delta");
    assert.equal(await input.inputValue(),"Delta");
    await frames();
    await capture("typed.png");
    await page.locator("#pe-done").click();
    await page.waitForFunction(()=>!unitState.busy&&unitState.nativeEdits.length>0);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!unitState.busy&&!unitState.dirty);
    assert.deepEqual(fs.readFileSync(file),original);
    const python=process.env.FOLIO_PYTHON||path.resolve("native/runtime/python.exe");
    const verify=execFileSync(python,["-c",`
import fitz,sys
with fitz.open(sys.argv[1]) as d:
    page=d[0]
    assert tuple(page.rect)==(0,0,4000,4000)
    assert tuple(page.cropbox)==(40,30,440,430)
    assert page.get_text().count("Delta")==1,page.get_text()
    assert all(label in page.get_text() for label in ("North","South","Field log"))
    box=page.search_for("Delta")[0]
    assert fitz.Rect(2000,1660,3700,2320).contains(box),box
    labels={chr(t["chars"][0][0]):t for t in page.get_texttrace() if t["chars"]}
    left,right=labels["S"],labels["D"]
    assert abs(left["size"]-right["size"])<.02
    assert max(abs(a-b) for a,b in zip(left["color"],right["color"]))<.005
    x0,y0=left["chars"][0][2]
    x1,y1=right["chars"][0][2]
    assert abs(y0-y1)<.02 and abs((x1-x0)-1700)<.02
    print(box)
`,saved],{encoding:"utf8",windowsHide:true});
    await capture("saved.png");
    await start();
    await cell.waitFor();
    assert.equal(await cell.count(),1);
    await cell.click();
    await page.waitForFunction(()=>document.querySelector(".page-edit-input")?.value==="Delta");
    await capture("reopened.png");
    await input.press("End");
    await input.press("2");
    await page.locator("#pe-done").click();
    await page.waitForFunction(()=>!unitState.busy&&unitState.dirty);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!unitState.busy&&!unitState.dirty);
    execFileSync(python,["-c",`
import fitz,sys
with fitz.open(sys.argv[1]) as d:
    text=d[0].get_text()
    assert text.count("Delta")==1 and "Delta2" in text,text
`,saved],{encoding:"utf8",windowsHide:true});
    assert.deepEqual(errors,[]);
    console.log("PASS",geometry,verify.trim());
  } catch(error) {
    console.error(errors,await page.evaluate(()=>[...document.querySelectorAll("#toast,#pe-status,#modal")]
      .map(i=>i.textContent.slice(0,140))));
    await capture("failed.png").catch(()=>{});
    throw error;
  } finally { await close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
