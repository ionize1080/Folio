const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");

(async()=>{
  const h=await require("./ui-audit-support.cjs")("bookmark-bates-3000");
  const {app,page,out,frames,errors,capture,openPDF,close}=h;
  const {PDFDocument,PDFName,PDFHexString,degrees}=await import("../src/vendor/pdf-lib.js");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  const {makeNode}=await import("../src/model.mjs");
  const panel=page.locator(".bookmark-panel"), field=k=>panel.locator('[data-field="'+k+'"]');
  const list=panel.locator(".bates-review ol li"), enabled=panel.locator(".bates-review li input:checked");
  const mark=i=>list.nth(i).locator("input[type=checkbox]");
  const code=i=>list.nth(i).locator("input[type=text]");
  const open=async()=>{
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
    await panel.locator('[data-tool="bates"]').click();
    await field("scope").selectOption("all");
  };
  const preview=async()=>{
    await panel.locator("[data-preview]").click();
    await list.first().waitFor();
    await frames();
  };
  const apply=async()=>{
    await panel.locator("[data-apply]:enabled").click();
    await panel.waitFor({state:"detached"});
  };
  const shot=async name=>{
    await frames();
    await capture(name+".png");
    const issues=await panel.evaluate(el=>[...el.querySelectorAll("button,label,.bp-fields,footer,.bates-review,.bates-review li")]
      .filter(v=>v.clientWidth&&v.scrollWidth>v.clientWidth+3)
      .map(v=>[v.tagName,v.className,v.clientWidth,v.scrollWidth]));
    assert.deepEqual(issues,[]);
  };
  const titles=()=>page.evaluate(async()=>(await import("./app.mjs")).S.nodes.map(n=>n.title));
  try {
    const doc=await PDFDocument.create();
    for(let i=1;i<=7;i++) {
      const pg=doc.addPage([560,740]);
      pg.drawText("Body  "+i+"   LAB-100001",{x:65,y:400,size:14});
      if (i<=3) {
        pg.drawText("CASE-00010"+i,{x:390,y:30,size:12});
        pg.drawText("See 20260000",{x:20,y:30,size:12});
      }
      if(i===4){
        pg.drawText("EX-910107",{x:70,y:30,size:12});
        pg.drawText("EX-910108",{x:370,y:30,size:12});
      }
      if(i===5)pg.drawText("REF-000123",{x:50,y:701,size:12});
      if(i===7){
        pg.setRotation(degrees(90));
        pg.drawText("CASE-000107",{x:530,y:265,size:12,rotate:degrees(90)});
      }
    }
    doc.catalog.set(PDFName.of("PageLabels"),doc.context.obj({Nums:[
      0,{P:PDFHexString.fromText("TAB-"),S:"D",St:100001}]}));
    const engine=new PdfEngine();await engine.open(await doc.save());
    const nodes=Array.from({length:7},(_,i)=>makeNode("Sheet "+(i+1),i+1));
    nodes[0].target.args=[null,534.123456,0];nodes[1].target.named="Existing";
    const bytes=await engine.save({nodes});
    const base=path.join(out,"bates-input.pdf");
    fs.writeFileSync(base,bytes);
    await openPDF(base);
    await open();
    await preview();
    assert.equal(await list.count(),7);
    assert.equal(await enabled.count(),4);
    assert.equal(await code(0).inputValue(),"CASE-000101");
    assert.equal(await code(6).inputValue(),"CASE-000107");
    assert.equal(await code(5).inputValue(),"");
    assert.equal(await mark(4).isChecked(),false);
    await field("side").selectOption("right");
    await preview();
    assert.equal(await code(3).inputValue(),"EX-910108");
    assert.equal(await mark(3).isChecked(),false);
    await field("region").selectOption("labels");
    await preview();
    assert.equal(await enabled.count(),7);
    assert.equal(await code(2).inputValue(),"TAB-100003");
    await field("region").selectOption("edges");
    await field("side").selectOption("any");
    await field("template").fill("{title} [{bates}]");
    await field("nameTargets").check();
    await preview();
    const options=list.nth(3).locator("select");
    await options.selectOption("__manual");
    await code(3).fill("Test-120077");
    await list.nth(3).locator("button").click();
    assert.equal(await options.inputValue(),"Test-120077");
    await options.selectOption("EX-910108");
    assert.ok(!await code(3).isVisible());
    assert.ok(await options.isVisible());
    await code(5).fill("CUSTOM-900001");
    assert.equal(await enabled.count(),6);
    await shot("review");
    await apply();
    const corrected=["CASE-000101","CASE-000102","CASE-000103","EX-910108","","CUSTOM-900001","CASE-000107"];
    const expected=nodes.map((n,i)=>n.title+(corrected[i]?" ["+corrected[i]+"]":""));
    assert.deepEqual(await titles(),expected);
    await page.keyboard.press("Control+z");await frames();
    assert.deepEqual(await titles(),nodes.map(n=>n.title));
    await page.keyboard.press("Control+y");await frames();
    assert.deepEqual(await titles(),expected);
    const output=path.join(out,"bates-output-"+Date.now()+".pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},output);
    await page.keyboard.press("Control+Shift+s");
    for(let j=0;j<250&&!fs.existsSync(output);j++)await new Promise(r=>setTimeout(r,80));
    const result=await new PdfEngine().open(fs.readFileSync(output));
    assert.deepEqual(result.nodes.map(n=>n.title),expected);
    assert.equal(result.nodes[1].target.named,"Existing");
    assert.equal(result.nodes[0].target.named,"CASE-000101");
    assert.equal(result.nodes[3].target.named,"EX-910108");
    assert.deepEqual(result.nodes[0].target.args,nodes[0].target.args);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    for (const lang of ["en","zh-Hant"]) {
      await page.evaluate(async lang=>{
        (await import("./i18n.mjs")).setLanguage(lang);
        (await import("./appearance.mjs")).applyAppearance({theme:lang==="en"?"dark":"light",palette:"mulberry"});
      },lang);
      await open();
      await shot("fields-"+lang);
      await preview();
      assert.equal(await enabled.count(),0);
      await shot("review-"+lang);
      if(lang==="en")assert.ok(!/[\u4e00-\u9fff]/.test(await panel.locator(".document-tool-detail").innerText()));
      await panel.locator("[data-close]").click();
    }
    assert.deepEqual(fs.readFileSync(base),Buffer.from(bytes));assert.deepEqual(errors,[]);
    console.log("PASS footer, rotation, labels, competing candidates, manual input, existing destinations, undo, redo and reopen");
  } catch(e){
    await capture("failure.png").catch(()=>{});
    console.log(errors,await panel.locator("footer").allTextContents(),await list.allTextContents(),
      await list.locator('input[type=text]').evaluateAll(arr=>arr.map(el=>el.value)));
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
