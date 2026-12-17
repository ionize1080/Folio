// Build a standalone folder index using the actual Electron dialog and worker.
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs");
(async()=>{
  const {app,page,out,frames,capture,errors,openPDF,close}=await require("./ui-audit-support.cjs")("contents-bundle-3000");
  page.setDefaultTimeout(24000);
  const d=page.locator(".bookmark-panel");
  const field=k=>d.locator('[data-field="'+k+'"]');
  const status=d.locator('[role="status"]'),apply=d.locator("[data-apply]");
  const rows=d.locator(".bp-bundle ol li");
  const preview=async()=>{
    await d.locator("[data-preview]").click();
    await page.waitForFunction(()=>!document.querySelector(".bookmark-panel [data-apply]")?.disabled);
    await d.locator(".bp-sheet img").evaluate(img=>img.decode());
    await frames();
  };
  const check=async label=>{
    const issues=await d.evaluate(root=>[...root.querySelectorAll(".bp-fields,.bp-subgrid,.bp-bundle li,.bp-bundle button,.bp-files-head,.bp-preview,footer,label")]
      .filter(el=>el.clientWidth>0 && el.scrollWidth>el.clientWidth+3).map(el=>[el.tagName,el.className,el.scrollWidth,el.clientWidth]));
    await capture(label+".png");
    assert.deepEqual(issues,[]);
  };
  try{
    const {PDFDocument,PDFName}=await import("../src/vendor/pdf-lib.js");
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const {makeNode}=await import("../src/model.mjs");
    const seed=await PDFDocument.create();
    for(let i=1;i<=4;i++)seed.addPage([405,640]).drawText("Volume "+i);
    const plain=await seed.save(),engine=new PdfEngine();
    await engine.open(plain);
    const parent=makeNode("Transit map",1);
    const chapter=makeNode("地铁与公交",3,parent.id);
    chapter.target={kind:"dest",page:3,mode:"XYZ",args:[12.25,401,1.75]};
    const marked=await engine.save({nodes:[parent,chapter]});
    const folder=path.join(out,"资料册 2");
    fs.mkdirSync(folder,{recursive:true});
    const file=path.join(folder,"交通指南.pdf"),two=path.join(out,"城区图.pdf"),other=path.join(folder,"副本.pdf");
    const target=path.join(out,"总目录.pdf");
    fs.writeFileSync(file,marked);fs.writeFileSync(two,plain);fs.writeFileSync(other,plain);
    await openPDF(two);
    await app.evaluate(({dialog},[filePaths,filePath])=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths});
      let cancel=true;
      dialog.showSaveDialog=async()=>{if(cancel){cancel=false;return {canceled:true};}return {canceled:false,filePath};};
    },[[file,two,other],target]);
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-master"]').first().click();
    assert.equal(await field("position").inputValue(),"bundle");
    assert.ok(!await field("scope").isVisible());
    await d.locator("[data-bundle-add]").click();
    await rows.nth(2).waitFor();
    await rows.nth(2).locator('[data-move="remove"]').click();
    await rows.nth(0).locator('[data-move="down"]').click();
    assert.equal(await rows.first().locator("input").inputValue(),"城区图");
    await rows.nth(1).locator("input").fill("交通与出行");
    await field("title").fill("城市指南");
    await preview();
    assert.match(await status.innerText(),/4/);
    await check("master");
    await d.locator('[data-tool="number"]').click();
    await d.locator('[data-tool="toc"]').click();
    assert.equal(await rows.nth(1).locator("input").inputValue(),"交通与出行");
    await preview();
    await apply.click();
    await status.filter({hasText:"已取消保存"}).waitFor();
    assert.ok(await apply.isEnabled());
    await apply.click();
    await d.waitFor({state:"detached"});
    const raw=fs.readFileSync(target);
    assert.deepEqual(fs.readFileSync(file),Buffer.from(marked));
    assert.deepEqual(fs.readFileSync(two),Buffer.from(plain));
    const doc=await PDFDocument.load(raw);
    const N=PDFName.of;
    const links=doc.getPage(0).node.lookup(N("Annots"));
    assert.equal(links.size(),4);
    const action=links.lookup(3).lookup(N("A"));
    assert.equal(action.get(N("S")).asString(),"/GoToR");
    assert.equal(action.lookup(N("F")).lookup(N("UF")).decodeText(),"资料册 2/交通指南.pdf");
    assert.equal(action.lookup(N("D")).get(0).asNumber(),2);
    assert.equal(action.lookup(N("D")).get(3).asNumber(),401);
    const reader=new PdfEngine(), loaded=await reader.open(raw);
    assert.deepEqual(loaded.nodes.map(n=>n.title),["城区图","交通与出行","Transit map","地铁与公交"]);
    assert.ok(loaded.nodes.every(n=>n.target.actionType==="GoToR"));
    assert.deepEqual(reader.pageLinks({page:1}).map(row=>row.target.remote.destination.page),[1,1,1,3]);
    // Follow the fourth row of the actual saved index.
    await app.evaluate(({dialog})=>{
      dialog.showMessageBox=async()=>({response:0});
      dialog.showOpenDialog=async()=>({canceled:true});
    });
    const created=app.context().waitForEvent("page",{predicate:p=>p!==page});
    await page.evaluate(file=>window.desktop.openDocumentPaths([file]),target);
    const index=await created;
    const item=index.locator(".pdf-navigation a").nth(3);
    await index.waitForFunction(()=>!document.body.classList.contains("inactive-document-view"));
    await index.locator("#busy").waitFor({state:"hidden"});
    await index.evaluate(async()=>{
      const {surface}=await import("./app.mjs");
      await surface.update();
      await Promise.all([...surface.entries.values()].map(e=>e.promise));
    });
    // Opening a document tab may replace a provisional page during layout.
    // Wait for the live link to settle and check hit testing on the text layer.
    await item.scrollIntoViewIfNeeded();
    const box=await item.boundingBox();
    assert.ok(box?.width>0&&box.height>0);
    const x=box.x+box.width*.4,y=box.y+box.height/2;
    await index.mouse.move(x,y);
    await index.locator(".pdf-navigation a:nth-child(4).hit").waitFor();
    const opened=app.context().waitForEvent("page",{predicate:p=>p!==page&&p!==index});
    opened.catch(()=>{});
    await index.mouse.click(x,y);
    const volume=await opened;
    await volume.waitForURL("folio://app/index.html");
    await volume.locator("#page-shell").waitFor();
    await volume.waitForFunction(async()=>{
      const {S}=await import("./app.mjs");
      return S.name==="交通指南.pdf"&&S.page===3&&String(S.zoom)==="1.75";
    });
    assert.deepEqual(errors,[]);
    console.log("PASS standalone master TOC, reorder, remove, rename, relaunch, save cancellation, Unicode paths");
  }catch(e){
    console.error(await status.innerText({timeout:600}).catch(()=>"closed"),errors);
    await capture("failure.png").catch(()=>{});
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
