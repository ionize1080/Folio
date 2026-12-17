// Directly sample a rendered heading. Three lines share every type
// attribute. Only the distance from the displayed margin separates them.
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs");

(async()=>{
  const {app,page,out,openPDF,frames,errors,capture,close}=await require("./ui-audit-support.cjs")("heading-position-3000");
  const {PDFDocument,StandardFonts,rgb}=await import("../src/vendor/pdf-lib.js");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  const file=path.join(out,"indents.pdf"),dest=path.join(out,"saved-"+Date.now()+".pdf");
  page.setDefaultTimeout(20000);
  const card=page.locator("#rule-list .rule-card:visible");
  const field=k=>card.locator('[data-field="'+k+'"]');
  const count=async n=>page.waitForFunction(n=>!document.querySelector("#multi-apply").disabled&&
    document.querySelectorAll("#multi-preview .preview-item").length===n,n);
  const check=async(name)=>{
    await frames();
    await capture(name+".png");
    const overflow=await page.locator(".rg-picked,.rg-match-position,.rg-extra-fields,.rules-editor,.rules-results").evaluateAll(
      nodes=>nodes.filter(el=>el.getClientRects().length&&el.scrollWidth>el.clientWidth+2).map(el=>el.className));
    assert.deepEqual(overflow,[]);
  };
  try{
    const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.HelveticaBold);
    for(let i=1;i<=2;i++){
      const p=doc.addPage([420,540]);
      for(const [x,y,text] of [[40,456,"Survey"],[80,375,"Method"],[110,306,"Results"]])
        p.drawText(text+" "+i,{font,size:18,x,y,color:rgb(.1,.3,.65)});
      p.drawText("Reference notes and charts",{x:40,y:202,size:11});
    }
    fs.writeFileSync(file,await doc.save());
    await openPDF(file);
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},dest);
    await page.evaluate(async()=>{window.bs=(await import("./app.mjs")).S;});
    const title=page.locator('.pdf-page[data-page="1"] .textLayer span').filter({hasText:"Survey 1"}).first();
    const b=await title.boundingBox();
    assert.ok(b?.width>10);
    const y=b.y+b.height*.52;
    await page.mouse.move(b.x+2,y);
    await page.mouse.down();await page.mouse.move(b.x+b.width-2,y,{steps:10});await page.mouse.up();
    await page.locator('#selection-quickbar [data-sq=heading]').click();
    await card.waitFor();
    assert.match(await card.locator(".rg-picked-text").textContent(),/Survey/);
    assert.equal(await field("matchFont").inputValue(),"Helvetica-Bold");
    await page.locator("#multi-range").fill("1-2");
    await count(6);
    await card.locator(".rg-picked [data-picked-inset]").click();
    await count(2);
    assert.equal(await field("insetMin").inputValue(),"38");
    assert.equal(await field("insetMax").inputValue(),"42");
    await check("picked");
    await card.locator("[data-clear-inset]").click();await count(6);
    await card.locator(".rg-picked [data-picked-inset]").click();await count(2);
    const add=async x=>{
      await page.locator("#rule-add").click();
      await card.locator("[data-picked-style]").click();
      await card.locator(".rg-match-style summary").click();
      await card.locator(".rg-match-position summary").click();
      await field("insetMax").fill(String(x+2));
      await field("insetMin").fill(String(x-2));
    };
    await add(80);await count(4);
    await add(110);await count(6);
    assert.equal(await field("level").inputValue(),"3");
    await field("sameLevel").check();await count(6);
    assert.equal(await field("level").inputValue(),"2");
    assert.equal(await field("name").inputValue(),"第 2 层 · 2");
    await check("same-level");
    await page.locator("#rule-undo").click();
    assert.equal(await field("level").inputValue(),"3");
    await page.locator("#rule-redo").click();await count(6);
    assert.equal(await field("level").inputValue(),"2");
    await page.locator("#multi-apply").click();
    await page.waitForFunction(()=>!document.querySelector("#modal[open]")&&bs.dirty);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(()=>!bs.busy&&!bs.dirty);
    const result=await new PdfEngine().open(fs.readFileSync(fs.existsSync(dest)?dest:file));
    const nodes=result.nodes;
    assert.deepEqual(nodes.map(n=>n.title),["Survey 1","Method 1","Results 1","Survey 2","Method 2","Results 2"]);
    for(const i of [0,3]){
      assert.ok(!nodes[i].parent);
      assert.equal(nodes[i+1].parent,nodes[i].id);
      assert.equal(nodes[i+2].parent,nodes[i].id);
    }
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="generate"]').first().click();
    await page.locator('[data-rule-index="2"]').click();
    assert.ok(await field("sameLevel").isChecked());
    assert.equal(await field("insetMin").inputValue(),"108");
    await count(6);
    assert.deepEqual(errors,[]);
    console.log("PASS selection sample, margins, same-level alternatives, undo, save, reopen and draft");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.log(await page.evaluate(()=>[...["#multi-summary","#toast","#modal-error"].map(s=>document.querySelector(s)?.textContent?.slice(0,116)),
      getSelection()?.toString()?.slice(0,48)]).catch(()=>[]),errors);
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
