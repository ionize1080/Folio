const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");

(async()=>{
  const {app,page,out,openPDF,capture,frames,errors,close}=await require("./ui-audit-support.cjs")("bookmark-pages-3000");
  const panel=page.locator(".bookmark-panel"),field=k=>panel.locator('[data-field="'+k+'"]');
  const preview=async n=>{
    await panel.locator("[data-preview]").click();
    await panel.locator("[data-preview]:enabled").waitFor();
    await frames();
    assert.equal(await panel.locator(".bp-rows li").count(),n,await panel.locator("footer span").textContent());
  };
  const tools=async()=>{
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
    await panel.locator('[data-tool="pages"]').click();await frames();
  };
  const apply=async()=>{
    await panel.locator("[data-apply]").click();
    await panel.waitFor({state:"detached"});await frames();
  };
  const saveDialog=filePath=>app.evaluate(({dialog},filePath)=>{
    dialog.showSaveDialog=async()=>({canceled:!filePath,filePath});
  },filePath);
  const state=async n=>{
    await page.waitForFunction(n=>!sheetState.busy&&sheetState.info.pageCount===n,n);
    return page.evaluate(()=>({
      titles:sheetState.nodes.map(n=>n.title+n.target.page),
      notes:sheetState.annotations.map(a=>a.page),rotation:sheetState.rotation,
      selected:[...sheetState.selectedPages],page:sheetState.page,
    }));
  };
  try{
    const {PDFDocument,PDFName,PDFString}=await import("../src/vendor/pdf-lib.js");
    const {makeNode}=await import("../src/model.mjs");
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const pdf=await PDFDocument.create(),engine=new PdfEngine(),c=pdf.context;
    const sheets=Array.from({length:8},(_,i)=>{
      const p=pdf.addPage([400+i+1,560]);
      p.drawText("Station "+(i+1),{x:42,y:480,size:16});return p;
    });
    const note=(n,value)=>sheets[n-1].node.set(PDFName.of("Annots"),c.obj([c.register(c.obj({
      Type:"Annot",Rect:[42,480,106,498],P:sheets[n-1].ref,...value,
    }))]));
    for(const i of [2,7])note(i,{Subtype:"Highlight",QuadPoints:[42,498,106,498,42,480,106,480]});
    note(5,{Subtype:"Link",Dest:[sheets[2].ref,"Fit"]});
    note(6,{Subtype:"Text",Contents:PDFString.of("Check route")});
    pdf.catalog.set(PDFName.of("PageLabels"),c.obj({Nums:[0,{S:"r"},1,{S:"D",St:9}]}));
    await engine.open(await pdf.save());
    const a=makeNode("Marina",2),nodes=[a,makeNode("Bridge",3,a.id),makeNode("Lake",5),makeNode("Station",7)];
    const before=Buffer.from(await engine.save({nodes})),source=path.join(out,"source.pdf");
    fs.writeFileSync(source,before);await openPDF(source);
    await page.evaluate(async()=>{
      const {S,surface,commit}=await import("./app.mjs");
      window.sheetState=S;
      commit(S.nodes,{annotations:[{type:"note",page:3,id:"a",rect:[40,140,62,162],text:"Keep me"},
        {type:"note",page:8,id:"b",rect:[60,100,82,122],text:"Route"}],rotation:{2:90,7:180}});
      await surface.go(2);
      S.selectedPages=new Set([2,3,7]);
    });
    const original=await state(8);
    await tools();
    await field("scope").selectOption("all");
    await field("reviewPages").selectOption("any");
    await field("condition").selectOption("both");
    await preview(3);
    await capture("both.png");
    await field("extent").selectOption("none");await preview(5);
    await field("reviewPages").selectOption("highlights");await preview(2);
    await saveDialog(null);
    await panel.locator("[data-apply]").click();
    await panel.locator("[data-apply]:enabled").waitFor();
    assert.match(await panel.locator("footer span").textContent(),/取消/);
    const target=path.join(out,"selected-"+Date.now()+".pdf");
    await saveDialog(target);await apply();
    const reader=new PdfEngine(),saved=await reader.open(fs.readFileSync(target));
    assert.deepEqual(reader.pages.map(p=>p.getWidth()-400),[2,7]);
    assert.deepEqual(reader.pages.map(p=>p.getRotation().angle),[90,180]);
    assert.deepEqual(saved.nodes.map(n=>n.title+n.target.page),["Marina1","Station2"]);
    assert.deepEqual(await state(8),original);
    await page.locator("#tree .tree-row").first().click({button:"right"});
    await page.getByRole("menuitem",{name:/删除书签及对应页/}).click();
    assert.equal(await field("pageTask").inputValue(),"delete");
    assert.equal(await field("scope").inputValue(),"selected");
    assert.equal(await field("pageOutput").inputValue(),"copy");
    await field("extent").selectOption("section");await preview(3);
    await field("pageOutput").selectOption("current");await preview(3);
    await capture("delete.png");await apply();
    const changed=await state(5);
    assert.deepEqual(changed.titles,["Lake2","Station4"]);
    assert.deepEqual(changed.notes,[5]);assert.deepEqual(changed.rotation,{4:180});
    assert.deepEqual(changed.selected,[4]);
    await page.keyboard.press("Control+z");
    const restored=await state(8);
    assert.deepEqual(restored.notes,[3,8]);assert.deepEqual(restored.rotation,original.rotation);
    assert.deepEqual(restored.titles,original.titles);assert.deepEqual(restored.selected,[2,3,7]);
    await page.keyboard.press("Control+y");
    assert.deepEqual((await state(5)).titles,changed.titles);
    await page.keyboard.press("Control+z");await state(8);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    await page.evaluate(async()=>{
      (await import("./i18n.mjs")).setLanguage("en");
      (await import("./appearance.mjs")).applyAppearance({theme:"dark",palette:"slate"});
    });
    await tools();await field("scope").selectOption("all");
    await field("extent").selectOption("none");await preview(5);
    const first=await panel.locator(".bp-rows li").first().boundingBox();
    const foot=await panel.locator("footer").boundingBox();
    assert.ok(first.y+first.height<=foot.y);
    assert.equal(await field("reviewPages").evaluate(el=>getComputedStyle(el.parentElement).opacity),"1");
    await capture("compact.png");
    assert.doesNotMatch(await panel.locator(".document-tool-detail").innerText(),/[\u4e00-\u9fff]/);
    await field("pageTask").selectOption("delete");await field("extent").selectOption("page");await preview(4);
    const trimmed=path.join(out,"short-"+Date.now()+".pdf");
    await saveDialog(trimmed);await apply();
    const short=new PdfEngine();
    assert.equal((await short.open(fs.readFileSync(trimmed))).nodes.length,0);
    const labels=short.doc.catalog.lookup(PDFName.of("PageLabels")).lookup(PDFName.of("Nums"));
    assert.deepEqual([0,2,4,6].map(i=>labels.lookup(i).asNumber()),[0,1,2,3]);
    assert.deepEqual([3,5,7].map(i=>labels.lookup(i).lookup(PDFName.of("St")).asNumber()),[11,13,15]);
    assert.deepEqual(short.pages.map(p=>p.getWidth()-400),[1,4,6,8]);
    assert.deepEqual(fs.readFileSync(source),before);assert.deepEqual(errors,[]);
    console.log("PASS annotation union and intersection, preview, cancel/retry, highlighted pages, section deletion, undo, copies and labels");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(await panel.locator("footer").allTextContents(),errors);
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});