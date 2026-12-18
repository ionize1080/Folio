// Link annotation to editable bookmark, including the actual reading surface.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
(async()=>{
  const {app,page,frames,out,capture,errors,openPDF,close}=await require("./ui-audit-support.cjs")("bookmark-sources-3000");
  const panel=page.locator(".bookmark-panel"),field=k=>panel.locator('[data-field="'+k+'"]');
  const apply=panel.locator("[data-apply]"),preview=panel.locator("[data-preview]");
  const open=async()=>{
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
    await field("source").selectOption("links");
  };
  const ready=async(type,n)=>{
    if(type)await field("linkKind").selectOption(type);
    await preview.click();
    await panel.locator("[data-apply]:enabled").waitFor({timeout:14000});
    assert.equal(await panel.locator(".bp-rows li").count(),n);
    await frames();
  };
  const shot=async name=>{
    await frames();await capture(name+".png");
    assert.deepEqual(await panel.evaluate(d=>[...d.querySelectorAll(".document-tool-detail,.bp-fields,footer,label,button,nav")]
      .filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+4)
      .map(el=>[el.tagName,el.className,el.scrollWidth,el.clientWidth])),[]);
  };
  try{
    const {PDFDocument,PDFName,PDFHexString,PDFString}=await import("../src/vendor/pdf-lib.js");
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const N=PDFName.of,T=PDFHexString.fromText;
    const doc=await PDFDocument.create(),ctx=doc.context;
    const pg=doc.addPage([420,560]),next=doc.addPage([420,560]);
    next.drawText("Second page");
    const uri="https://example.org/docs/?v=1#page=5";
    const actions=[
      ["Annual report",{S:"URI",URI:T(uri)}],
      ["Map",{S:"GoToR",F:{F:T("fallback.pdf"),UF:T("maps/线路图.pdf")},D:PDFString.of("A"),NewWindow:true}],
      ["See page two",{S:"GoTo",D:[next.ref,"Fit"]}],
      ["More information",{S:"URI",URI:T("www.example.org/info")}],
      ["Contact us",{S:"URI",URI:T("mailto:contact@example.org")}],
      ["Ignore actions",{S:"URI",URI:T(uri),Next:{S:"Named",N:"NextPage"}}],
    ];
    pg.node.set(N("Annots"),ctx.obj(actions.map(([title,A],i)=>{
      const y=460-i*54;
      pg.drawText(title,{x:32,y,size:14});
      return ctx.register(ctx.obj({Type:"Annot",Subtype:"Link",Rect:[30,y-3,222,y+18],Border:[0,0,0],A}));
    })));
    const file=path.join(out,"navigation.pdf");
    fs.writeFileSync(file,await doc.save());
    await app.evaluate(({dialog})=>{
      globalThis.webPrompts=[];
      dialog.showMessageBox=async(_win,options)=>{
        globalThis.webPrompts.push([options.detail,options.defaultId,options.cancelId]);
        return {response:0};
      };
    });
    await openPDF(file);
    const first=page.locator('.pdf-page[data-page="1"] .pdf-navigation a').first();
    await first.waitFor({timeout:12000});assert.equal(await first.getAttribute("title"),uri);
    assert.equal(await page.locator('.pdf-page[data-page="1"] .pdf-navigation a').count(),3);
    await first.focus();await page.keyboard.press("Enter");await frames();
    const prompts=()=>app.evaluate(()=>globalThis.webPrompts);
    assert.deepEqual(await prompts(),[[uri,0,0]]);
    await open();await ready("local",1);await ready("remote",1);await ready("web",2);
    await field("repairWeb").check();await ready(null,3);
    await shot("web");
    await field("byPage").check();await ready("all",6);await shot("grouped");
    assert.equal(await panel.locator(".bp-rows li>span").first().innerText(),"1");
    await panel.locator("[data-close]").click();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    for(const lang of ["en","zh-Hant"]){
      await page.evaluate(async lang=>{
        (await import("./i18n.mjs")).setLanguage(lang);
        (await import("./appearance.mjs")).applyAppearance({theme:lang==="en"?"dark":"light",palette:"mulberry"});
      },lang);
      await open();await field("linkKind").selectOption("all");await field("repairWeb").check();
      await ready(null,5);await shot("settings-"+lang);
      await panel.locator(".bp-rows").scrollIntoViewIfNeeded();await shot("links-"+lang);
      if(lang==="en"){
        assert.doesNotMatch(await panel.locator(".bp-fields").innerText(),/[\u4e00-\u9fff]/);
        await panel.locator("[data-close]").click();
      }
    }
    await apply.click();await panel.waitFor({state:"detached"});
    const nodes=()=>page.evaluate(async()=>(await import("./app.mjs")).S.nodes);
    assert.deepEqual((await nodes()).map(n=>n.title),actions.slice(0,-1).map(a=>a[0]));
    assert.equal((await prompts()).length,1);
    await page.keyboard.press("Control+z");await frames();assert.equal((await nodes()).length,0);
    await page.keyboard.press("Control+y");await frames();assert.equal((await nodes()).length,5);
    await page.locator('#tree [role="treeitem"]').filter({hasText:"Annual report"}).click();
    await frames();
    assert.deepEqual(await prompts(),[[uri,0,0],[uri,0,0]]);
    assert.equal(await page.locator("#prop-mode").inputValue(),"preserve");
    await capture("bookmark.png");
    const output=path.join(out,"generated-"+Date.now()+".pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},output);
    await page.keyboard.press("Control+Shift+s");
    for(let i=0;i<250&&!fs.existsSync(output);i++)await new Promise(r=>setTimeout(r,80));
    const final=await new PdfEngine().open(fs.readFileSync(output));
    assert.equal(final.nodes.length,5);
    assert.equal(final.nodes[0].target.uri,uri);
    assert.deepEqual(final.nodes[1].target.remote,{file:"maps/线路图.pdf",destination:{bytes:[65]},newWindow:true});
    assert.equal(final.nodes[2].target.page,2);
    assert.equal(final.nodes[3].target.uri,"https://www.example.org/info");
    assert.equal(final.nodes[4].target.uri,"mailto:contact@example.org");
    assert.deepEqual(errors,[]);
    console.log("PASS interactive web, contact, remote and local bookmark generation, prompts, undo and saved actions");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(await panel.locator("footer").allTextContents(),errors);
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
