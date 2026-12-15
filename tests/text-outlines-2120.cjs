const fs=require("node:fs"), path=require("node:path"),assert=require("node:assert/strict");

(async()=>{
  const h=await require("./ui-audit-support.cjs")("text-outlines-2120");
  const {app,page,out,capture,frames,errors}=h;
  const {PDFDocument,StandardFonts,rgb,degrees}=await import("../src/vendor/pdf-lib.js");
  const {makeNode}=await import("../src/model.mjs");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  page.setDefaultTimeout(70000);
  try{
    const file=path.join(out,"editable.pdf"),target=path.join(out,"paths.pdf");
    const pdf=await PDFDocument.create(),regular=await pdf.embedFont(StandardFonts.Helvetica),heavy=await pdf.embedFont(StandardFonts.TimesRomanBold);
    for(let i=1;i<=3;i++){
      const pg=pdf.addPage([430,575]);
      pg.drawText("Field Notes "+i,{x:37,y:504,font:heavy,size:33,color:rgb(.08,.23,.39)});
      pg.drawRectangle({x:37,y:477,width:351,height:2,color:rgb(.07,.57,.54)});
      pg.drawText("Proof of the title, symbols and punctuation.",{x:37,y:432,size:14,font:regular});
      for(let j=0;j<9;j++)pg.drawText("Sample line "+(j+1)+"     2026    /    09     "+String.fromCharCode(65+j),{x:37,y:391-j*24,size:13,font:regular});
      pg.drawText("Folio",{x:250,y:59,font:heavy,size:43,rotate:degrees(17),color:rgb(.06,.42,.44)});
    }
    const p=new PdfEngine();
    await p.open(await pdf.save());
    const input=await p.save({nodes:[makeNode("Proof",1),makeNode("Other",3)]});
    fs.writeFileSync(file,input);
    await h.openPDF(file);
    await app.evaluate(({dialog},filePath)=>dialog.showSaveDialog=async()=>({canceled:false,filePath}),target);
    await page.locator("#ribbon-tab-edit").click();
    await page.locator('[data-ribbon-command="text-outlines"]').first().click();
    const d=page.locator(".outline-text-dialog");
    const ready=async()=>{
      await d.locator("[data-refresh]:enabled").waitFor();
      await d.locator(".ot-paper:visible").waitFor();
      assert(await d.locator("[data-save]").isEnabled(),await d.locator('[role="status"]').innerText());
      await frames();
    };
    await ready();
    const fonts=await d.locator("[data-font] option").allTextContents();
    assert(fonts.includes("Helvetica")&&fonts.includes("Times-Bold"),JSON.stringify(fonts));
    await capture("compare.png");
    await d.locator("[data-scope]").selectOption("custom");
    await d.locator("[data-pages]").fill("7");
    assert(await d.locator("[data-save]").isDisabled());
    await d.locator("[data-pages]").fill("1,3");await ready();
    await d.locator("[data-next]").click();await ready();
    assert.match(await d.locator("[data-page-number]").innerText(),/3/);
    await d.locator("[data-font]").selectOption("Helvetica");await ready();
    await d.locator("[data-zoom]").selectOption("1");
    const w=await d.locator(".ot-paper").evaluate(el=>el.clientWidth);
    await d.locator(".ot-view").evaluate(el=>el.dispatchEvent(new WheelEvent("wheel",{deltaY:-120,ctrlKey:true,cancelable:true})));
    assert.equal(await d.locator(".ot-paper").evaluate(el=>el.clientWidth),2*w);
    await d.locator("[data-split]").fill("23");
    await d.locator("[data-zoom]").selectOption("fit");
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,520));
    await frames();
    await capture("compact.png");
    const errors2=await d.evaluate(dialog=>{
      const invalid=[];
      for(const el of dialog.querySelectorAll(".ot-bar,.ot-body,.ot-options,footer,button")){
        if(el.scrollWidth>el.clientWidth+2||el.getBoundingClientRect().right>innerWidth)invalid.push(el.outerHTML.slice(0,80));
      }
      return invalid;
    });
    assert.deepEqual(errors2,[]);
    await d.locator("[data-font]").selectOption("");await ready();
    await d.locator("[data-save]").click();
    await d.waitFor({state:"detached"});
    const saved=fs.readFileSync(target);
    const q=new PdfEngine(), loaded=await q.open(saved);
    assert.deepEqual(loaded.nodes.map(n=>n.target.page),[1,3]);
    const counts=await page.evaluate(async data=>{
      const pdfjs=await import("./vendor/pdf.mjs");
      const pdf=await pdfjs.getDocument({data:new Uint8Array(data),useWorkerFetch:false}).promise;
      try{return await Promise.all([1,2,3].map(async n=>{
        const page=await pdf.getPage(n),text=await page.getTextContent(),ops=await page.getOperatorList();
        return {chars:text.items.map(item=>item.str||"").join("").length,paths:ops.fnArray.filter(n=>n===pdfjs.OPS.constructPath).length};
      }));}finally{await pdf.destroy();}
    },Array.from(saved));
    assert.equal(counts[0].chars,0);assert(counts[0].paths>=10);
    assert(counts[1].chars>80);assert.equal(counts[2].chars,0);
    assert.deepEqual(fs.readFileSync(file),Buffer.from(input));assert.deepEqual(errors,[]);
    console.log("PASS",fonts,counts);
  }catch(e){
    console.log(errors,await page.locator(".outline-text-dialog footer").allTextContents().catch(()=>[]));
    await capture("failure.png").catch(()=>{});throw e;
  }finally{await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
