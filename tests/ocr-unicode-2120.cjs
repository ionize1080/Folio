// Correct a scan with a supplementary character through the actual OCR dialog.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {execFileSync}=require("node:child_process");
(async()=>{
  const {page,app,capture,openPDF,errors,close,out}=await require("./ui-audit-support.cjs")("ocr-unicode-2120");
  page.setDefaultTimeout(30000);
  try{
    const file=path.join(out,"observations.pdf"),copy=path.join(out,"searchable.pdf");
    const data=await page.evaluate(async()=>{
      const {PDFDocument,StandardFonts,rgb}=await import("./vendor/pdf-lib.js");
      const d=await PDFDocument.create(),p=d.addPage([450,360]);
      const font=await d.embedFont(StandardFonts.HelveticaBold);
      p.drawText("FIELD JOURNAL     /     DECEMBER",{font,size:10,x:42,y:315,color:rgb(.1,.38,.4)});
      p.drawLine({start:{x:42,y:298},end:{x:410,y:298},color:rgb(.75,.81,.84),thickness:.6});
      const c=document.createElement("canvas");
      c.width=840;c.height=90;
      const ctx=c.getContext("2d");
      ctx.font="54px 'Microsoft YaHei', sans-serif";
      ctx.fillStyle="#182a40";
      ctx.fillText("星空观测 🌌  2026",0,66);
      const img=await d.embedPng(c.toDataURL());
      p.drawImage(img,{x:42,y:213,width:280,height:30});
      const value=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),saveSummary:false,protect:true});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      window.scanState=(await import("./app.mjs")).S;
      return Array.from(await d.save());
    });
    fs.writeFileSync(file,Buffer.from(data));
    await openPDF(file);
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},copy);
    await page.evaluate(()=>{
      scanState.ocr=[{id:"row-1",page:1,text:"星空观测 2026",confidence:.91,quad:[[42,237],[192,237],[192,217],[42,217]]}];
    });
    await page.locator("[data-action=ocr]").first().click();
    await page.waitForSelector(".ocr-stream-page.active[data-ready]");
    await page.locator("#ocr-results-list .ocr-row").first().click();
    await page.waitForFunction(()=>document.querySelector("#ocr-correction")?.value==="星空观测 2026");
    await page.locator("#ocr-correction").fill("星空观测 🌌 2026");
    await capture("correction.png");
    await page.locator("#ocr-apply").click();
    await page.waitForFunction(()=>!document.querySelector("#modal[open]")&&!scanState.busy&&scanState.dirty);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!scanState.busy&&!scanState.dirty);
    assert(fs.existsSync(copy));
    assert(fs.statSync(copy).size-fs.statSync(file).size<30000);
    await page.keyboard.press("Control+f");
    await page.locator("#find-text").fill("🌌");
    await page.locator("#find-text").press("Enter");
    await page.waitForFunction(()=>scanState.hits?.length===1);
    await capture("search.png");
    const text=await page.locator(".pdf-page .textLayer").first().innerText();
    assert(text.replace(/\s+/gu,"").includes("星空观测🌌2026"),text);
    const py=process.env.FOLIO_PYTHON || path.resolve("native/runtime/python.exe");
    execFileSync(py,["-c",PY,file,copy],{windowsHide:true});
    assert.deepEqual(errors,[]);
    console.log("PASS searched and extracted Unicode in the desktop OCR layer",fs.statSync(copy).size-fs.statSync(file).size);
  }catch(e){
    await capture("failed.png").catch(()=>{});
    console.error(errors,await page.evaluate(()=>[...document.querySelectorAll("#toast,#ocr-status,#find-count,#ocr-correction")].map(el=>el.value||el.textContent.slice(0,130))));
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

const PY=String.raw`
import fitz,sys
with fitz.open(sys.argv[1]) as d,fitz.open(sys.argv[2]) as r:
    assert d[0].get_pixmap().samples==r[0].get_pixmap().samples
    assert '星空观测 🌌 2026' in r[0].get_text()
    assert not d[0].search_for('星空观测')
`;
