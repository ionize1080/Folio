// End-to-end file action conversion, copy writes and translated compact UI.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
(async()=>{
  const {app,page,frames,out,capture,errors,openPDF,close}=await require("./ui-audit-support.cjs")("bookmark-actions-3000");
  const panel=page.locator(".bookmark-panel"),field=k=>panel.locator('[data-field="'+k+'"]');
  const apply=panel.locator("[data-apply]"),preview=panel.locator("[data-preview]");
  const open=async()=>{
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
    await panel.locator('[data-tool="web-links"]').click();
    await field("webRoot").fill("https://example.org/PDF Files/");
  };
  const ready=async n=>{
    await preview.click();
    await panel.locator("[data-apply]:enabled").waitFor({timeout:14000});
    assert.equal(await panel.locator(".bp-rows li").count(),n);
    await frames();
  };
  const shot=async name=>{
    await frames();await capture(name+".png");
    const issues=await panel.evaluate(d=>[...d.querySelectorAll(".document-tool-detail,.bp-fields,footer,label,button,nav,.bp-rows small")]
      .filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+4)
      .map(el=>[el.tagName,el.className,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(issues,[]);
  };
  try{
    const {PDFDocument,PDFName,PDFHexString}=await import("../src/vendor/pdf-lib.js");
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const N=PDFName.of,T=PDFHexString.fromText;
    const doc=await PDFDocument.create(), ctx=doc.context;
    const pg=doc.addPage([420,560]);
    pg.drawText("Annual report",{x:32,y:469,size:14});
    pg.drawText("Map",{x:32,y:426,size:14});
    const action=ctx.register(ctx.obj({S:"GoToR",F:{Type:"Filespec",F:T("file.pdf"),UF:T("2026/试验 #1.pdf")},D:[4,"XYZ",12,22,1.25]}));
    const root=ctx.obj({Type:"Outlines",Count:1}),ref=ctx.register(root);
    const item=ctx.register(ctx.obj({Title:T("Annual report"),A:action,Parent:ref}));
    root.set(N("First"),item);root.set(N("Last"),item);doc.catalog.set(N("Outlines"),ref);
    const links=[action,{S:"Launch",F:T("../maps/world map.pdf")}];
    pg.node.set(N("Annots"),ctx.obj(links.map((a,i)=>ctx.register(ctx.obj({
      Type:"Annot",Subtype:"Link",Rect:[30,466-i*43,144,486-i*43],A:a,
    })))));
    const file=path.join(out,"report.pdf"),before=Buffer.from(await doc.save());
    fs.writeFileSync(file,before);await openPDF(file);
    await open();await ready(2);await shot("relative");
    const urls=await panel.locator(".bp-rows small").allTextContents();
    const prefix="https://example.org/PDF%20Files/";
    assert.deepEqual(urls,Array(2).fill(prefix+"2026/%E8%AF%95%E9%AA%8C%20%231.pdf#page=5&zoom=125"));
    await field("pathMode").selectOption("flat");
    assert.ok(await apply.isDisabled());assert.ok(await field("fileRoot").isHidden());
    await ready(3);await shot("flat");
    await field("scope").selectOption("bookmarks");
    await ready(1);
    await field("scope").selectOption("links");await ready(2);
    await panel.locator("[data-close]").click();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    for(const lang of ["en","zh-Hant"]){
      await page.evaluate(async lang=>{
        (await import("./i18n.mjs")).setLanguage(lang);
        (await import("./appearance.mjs")).applyAppearance({theme:lang==="en"?"dark":"light",palette:"mulberry"});
      },lang);
      await open();await shot("settings-"+lang);
      await field("pathMode").selectOption("flat");await ready(3);
      await panel.locator(".bp-rows").scrollIntoViewIfNeeded();
      await shot("preview-"+lang);
      if(lang==="en"){
        for(const selector of [".hint",".bp-note",".bp-fields","footer"]){
          assert.doesNotMatch(await panel.locator(selector).innerText(),/[\u4e00-\u9fff]/);
        }
        await panel.locator("[data-close]").click();
      }
    }
    const output=path.join(out,"converted-"+Date.now()+".pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},output);
    await apply.click();await panel.waitFor({state:"detached"});
    const bytes=fs.readFileSync(output);
    const final=await new PdfEngine().open(bytes);
    assert.equal(final.nodes[0].target.uri,urls[0].replace("/2026/","/"));
    const result=await PDFDocument.load(bytes);
    const remote=result.getPages()[0].node.Annots().lookup(1).lookup(N("A"));
    assert.equal(remote.lookup(N("URI")).decodeText(),prefix+"world%20map.pdf");
    assert.deepEqual(fs.readFileSync(file),before);
    assert.deepEqual(errors,[]);
    console.log("PASS bookmark and annotation file actions, preview and converted copy");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(await panel.locator("footer").allTextContents(),errors);
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
