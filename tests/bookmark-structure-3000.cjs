const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
(async()=>{
  const {app,page,out,openPDF,capture,frames,errors,close}=await require("./ui-audit-support.cjs")("bookmark-structure-3000");
  const panel=page.locator(".bookmark-panel"),field=k=>panel.locator('[data-field="'+k+'"]');
  const tools=async()=>{
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
    await panel.locator('[data-tool="targets"]').click();
    await field("scope").selectOption("all");
    await field("operation").selectOption("plain");
    await frames();
  };
  try{
    const {PDFDocument,PDFName,PDFHexString}=await import("../src/vendor/pdf-lib.js");
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const N=PDFName.of;
    const doc=await PDFDocument.create(),c=doc.context,pg=doc.addPage([420,620]);
    pg.drawText("River walk",{x:40,y:512,size:23});
    const root=c.obj({Type:"StructTreeRoot"}),tree=c.register(root);
    doc.catalog.set(N("StructTreeRoot"),tree);
    const outline=c.obj({Type:"Outlines"}),ref=c.register(outline);
    doc.catalog.set(N("Outlines"),ref);
    const children=[];
    let previous;
    const titles=["Chapter A","Chapter B","Tagged heading","Follow-up action","Structure view","No page","Regular"];
    for(const [i,title]of titles.entries()){
      const se=c.register(c.obj({Type:"StructElem",S:i===2?"H1":"Document",P:tree,Pg:pg.ref}));
      children.push(se);
      const item=c.obj({Parent:ref,Title:PDFHexString.fromText(title)});
      const dest=[pg.ref,"XYZ",12,500-i*44,1.25];
      if(i!==6)item.set(N("SE"),se);
      if(i===1)item.set(N("Dest"),c.obj(dest));
      else if(i!==5)item.set(N("A"),c.obj({S:"GoTo",D:dest,
        ...(i===3?{Next:{S:"Named",N:"NextPage"}}:{}),...(i===4?{SD:[se,"Fit"]}:{})}));
      const id=c.register(item);
      if(previous){previous.item.set(N("Next"),id);item.set(N("Prev"),previous.id);}
      else outline.set(N("First"),id);
      previous={id,item};
    }
    outline.set(N("Last"),previous.id);
    outline.set(N("Count"),c.obj(titles.length));root.set(N("K"),c.obj(children));
    const file=path.join(out,"source.pdf");
    const before=Buffer.from(await doc.save());
    fs.writeFileSync(file,before);await openPDF(file);
    await tools();
    const preview=()=>panel.locator(".bp-rows bdi").allTextContents();
    assert.deepEqual(await preview(),titles.slice(0,2));await capture("documents.png");
    await field("includeTags").check();await frames();
    assert.deepEqual(await preview(),titles.slice(0,3));
    await panel.locator("[data-close]").click();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    await page.evaluate(async()=>{
      (await import("./i18n.mjs")).setLanguage("en");
      (await import("./appearance.mjs")).applyAppearance({theme:"dark",palette:"mulberry"});
    });
    await tools();
    assert.doesNotMatch(await panel.locator(".document-tool-detail").innerText(),/[\u4e00-\u9fff]/);
    await capture("compact.png");
    await panel.locator("[data-apply]").click();
    await panel.waitFor({state:"detached"});
    const count=()=>page.evaluate(async()=>(await import("./app.mjs")).S.nodes.filter(n=>n.structure?.detached).length);
    assert.equal(await count(),2);
    await page.keyboard.press("Control+z");await frames();assert.equal(await count(),0);
    await page.keyboard.press("Control+y");await frames();assert.equal(await count(),2);
    const target=path.join(out,"plain-"+Date.now()+".pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},target);
    await page.keyboard.press("Control+Shift+s");
    for(let j=0;j<250&&!fs.existsSync(target);j++)await new Promise(r=>setTimeout(r,80));
    const bytes=fs.readFileSync(target);
    const reader=new PdfEngine(),final=await reader.open(bytes);
    const original=await new PdfEngine().open(before);
    assert.deepEqual(final.nodes.map(n=>n.structure?.tag||null),[null,null,"H1","Document","Document","Document",null]);
    assert.deepEqual(final.nodes.map(n=>n.target),original.nodes.map(n=>n.target));
    assert.equal(reader.doc.catalog.lookup(N("StructTreeRoot")).lookup(N("K")).size(),children.length);
    assert.deepEqual(fs.readFileSync(file),before);
    assert.deepEqual(errors,[]);
    console.log("PASS regular bookmark conversion, reversal, tag preservation and view/action protection");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(await panel.locator("footer").allTextContents(),errors);
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
