// Real renderer, worker and copy-save path. Never send a job to a printer.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

(async()=>{
  const h=await require("./ui-audit-support.cjs")("bookmark-panel-2120");
  const {app,page,out,frames,capture,errors}=h;
  page.setDefaultTimeout(60000);
  const {PDFDocument,PDFName,PDFString}=await import("../src/vendor/pdf-lib.js");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  const {makeNode}=await import("../src/model.mjs");
  try{
    const source=await PDFDocument.create();
    const pages=Array.from({length:6},()=>source.addPage([490,632]));
    pages[0].drawText("Echo",{x:42,y:526,size:15});
    pages[0].drawText("Orchid",{x:42,y:485,size:15});
    pages[0].drawText("Index",{x:42,y:576,size:22});
    for(const [i,p] of pages.entries())p.drawText("Sheet "+(i+1),{x:42,y:145,size:12});
    const c=source.context;
    pages[0].node.set(PDFName.of("Annots"),c.obj([c.register(c.obj({
      Type:"Annot",Subtype:"Highlight",Rect:[40,520,83,541],QuadPoints:[40,541,83,541,40,520,83,520],C:[1,0.25,0],
      T:PDFString.of("Editor"),Contents:PDFString.of("Check date"),
    }))]));
    source.catalog.set(PDFName.of("PageLabels"),c.obj({Nums:[0,{S:"r"},1,{S:"D"}]}));
    const engine=new PdfEngine();
    await engine.open(await source.save());
    const nodes=[makeNode("Orchid",5),makeNode("Echo",2)];
    nodes[0].target.args=[7.23456789,541.778899,null];
    const fixture=path.join(out,"six-chapters.pdf");
    fs.writeFileSync(fixture,await engine.save({nodes}));
    await h.openPDF(fixture);
    const d=page.locator(".bookmark-panel");
    const field=k=>d.locator('[data-field="'+k+'"]');
    const tool=k=>d.locator('[data-tool="'+k+'"]').click();
    const enabled=async()=>{
      await page.waitForFunction(()=>{
        const d=document.querySelector(".bookmark-panel");
        return !d.querySelector("[data-apply]").disabled || (!d.querySelector("[data-preview]").disabled &&
          !d.querySelector("[data-preview]").hidden);
      });
      assert(await d.locator("[data-apply]").isEnabled(),await d.locator('[role="status"]').innerText());
    };
    const preview=async()=>{await d.locator("[data-preview]").click();await enabled();};
    const apply=async()=>{await enabled();await d.locator("[data-apply]").click();await d.waitFor({state:"detached"});};
    const open=async (key="bookmark-tools")=>{
      await page.locator("#ribbon-tab-bookmarks").click();
      await page.locator('[data-ribbon-command="'+key+'"]').first().click();
      await d.waitFor();
    };
    const check=async name=>{
      await frames();
      const problems=await d.evaluate(d=>{
        const errors=[];
        const r=d.getBoundingClientRect();
        for(const el of d.querySelectorAll("header,footer,.document-tool-detail,nav,button,input,select,.bp-fields")){
          const a=el.getBoundingClientRect();
          if(!a.width || !a.height)continue;
          if(a.right>r.right+2 || a.left<r.left-2)errors.push(el.outerHTML.slice(0,60));
          if(el.matches(".document-tool-detail,nav,footer,button") && el.scrollWidth>el.clientWidth+2)
            errors.push([el.tagName,el.className,el.scrollWidth,el.clientWidth]);
        }
        const a=d.querySelector("[data-apply]").getBoundingClientRect();
        if(a.bottom>innerHeight||a.right>innerWidth)errors.push("apply");
        return errors;
      });
      await capture(name+".png");
      assert.deepEqual(problems,[],name+" overflow "+JSON.stringify(problems));
      console.log(name,"OK");
    };
    const current=()=>page.evaluate(async()=> (await import("./app.mjs")).S.nodes);
    const destination=async name=>{
      const file=path.join(out,name+".pdf");
      await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
      return file;
    };
    await open();
    await preview();
    assert.equal(await d.locator(".bp-rows bdi").first().textContent(),"Echo");
    await field("group").selectOption("author");await preview();
    assert.equal(await d.locator(".bp-rows bdi").first().textContent(),"Editor");
    await check("highlights");
    await field("source").selectOption("comments");await preview();
    assert.equal(await d.locator(".bp-rows bdi").last().textContent(),"Check date");
    await field("source").selectOption("labels");await preview();
    assert.deepEqual(await d.locator(".bp-rows bdi").allTextContents(),["i","1","2","3","4","5"]);
    await field("source").selectOption("text");
    await field("terms").fill("Echo\nOrchid");await preview();await check("terms");
    await tool("toc");await preview();
    await d.locator(".bp-sheet img").evaluate(e=>e.decode());
    await check("contents");
    const toc=await destination("contents");
    await apply();
    const read=async file=>new PdfEngine().open(fs.readFileSync(file));
    const inserted=await read(toc);
    assert.deepEqual(inserted.nodes.map(n=>n.target.page),[1,6,3]);
    await open();await tool("links");await preview();await check("links");
    assert.equal(await d.locator(".bp-rows li").count(),2);
    const linked=await destination("linked");
    await apply();
    const linkDoc=await PDFDocument.load(fs.readFileSync(linked));
    assert.equal(linkDoc.getPage(0).node.Annots().size(),3);
    await open();await tool("sort");await check("order");
    const ordered=await destination("ordered");
    await apply();
    assert.deepEqual((await read(ordered)).nodes.map(n=>n.target.page),[2,4]);
    await open();await tool("print");await check("print");
    assert.equal(await d.locator("[data-print-range]").inputValue(),"2-6");await apply();
    const print=page.locator(".print-dialog");
    assert.equal(await print.locator("[data-range]").inputValue(),"2-6");
    await print.locator("[data-pdf]:enabled").waitFor();
    await capture("print-preview.png");
    await print.locator("[data-cancel]").click();
    await open();await tool("number");await check("number");await apply();
    assert.deepEqual((await current()).map(n=>n.title),["1 Orchid","2 Echo"]);
    await open();await tool("targets");
    await field("prefix").fill("Chapter ");await enabled();await check("targets");await apply();
    assert.equal((await current())[0].target.named,"Chapter 1 Orchid");
    await page.locator("#tree .tree-row .title").first().click();
    await page.evaluate(()=>{
      const bold=document.querySelector("#prop-bold");bold.click();
      document.querySelector("#properties").requestSubmit();
    });
    const first=(await current())[0];
    assert.ok(first.bold);
    assert.equal(first.target.named,"Chapter 1 Orchid");
    assert.deepEqual(first.target.args,[7.23456789,541.778899,null]);
    await open();await tool("reading");
    await field("bookmarkLabels").check();await field("wrap").check();
    await field("bookmarkStyle").check();await field("bookmarkItalic").check();
    await field("bookmarkSize").selectOption("16");await field("bookmarkZoom").selectOption("FitH");
    await check("reading");await apply();
    assert.equal(await page.locator("#tree .tree-row .page").first().innerText(),"4");
    assert.equal(await page.locator("#tree .tree-row .title").first().evaluate(e=>getComputedStyle(e).fontSize),"16px");
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,520));
    await open();
    for(const key of ["collect","auto","targets","number","proof","organize","toc","binding","links","sort","print","reading"]){
      await tool(key);await check("compact-"+key);
    }
    await d.locator('[data-field="bookmarkColor"]').scrollIntoViewIfNeeded();
    await check("compact-style");
    await d.locator("[data-close]").click();
    assert.deepEqual(errors,[]);
    console.log("PASS",out);
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error("renderer",errors,await page.locator(".bookmark-panel footer").allTextContents().catch(()=>[]));
    throw e;
  }finally{await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
