// Exercise the ribbon, real PDF sources, history, desktop Save As and cold reopen.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

(async()=>{
  const h = await require("./ui-audit-support.cjs")("bookmark-organize-3000");
  const {app,page,out,capture,frames,errors} = h;
  page.setDefaultTimeout(30000);
  const {PDFDocument} = await import("../src/vendor/pdf-lib.js");
  const {PdfEngine} = await import("../src/pdf-core.mjs");
  const {makeNode} = await import("../src/model.mjs");
  try {
    const doc=await PDFDocument.create();
    for(let i=0;i<12;i++) doc.addPage([420,520]).drawText("Chapter "+(i+1),{x:35,y:410});
    const engine=new PdfEngine();
    await engine.open(await doc.save());
    const a=makeNode("Part 10",1), b=makeNode("Part 2",4), c=makeNode("Part 2",4);
    const study=makeNode("Methods",2,a.id);
    study.target={kind:"dest",page:2,mode:"XYZ",args:[25.2,367,1.5],named:"A.methods"};
    const result=makeNode("Results",3,a.id);
    result.color="#037a60";
    const before=[a,study,result,b,makeNode("Methods",4,b.id),c,makeNode("Results",5,c.id),
      makeNode("Results",6,c.id)];
    const base=path.join(out,"topics.pdf");
    const bytes=await engine.save({nodes:before});
    fs.writeFileSync(base,bytes);
    await h.openPDF(base);
    const panel=page.locator(".bookmark-panel");
    const field=k=>panel.locator('[data-field="'+k+'"]');
    const open=async()=>{
      await page.locator("#ribbon-tab-bookmarks").click();
      await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
      await panel.locator('[data-tool="organize"]').click();
      await field("arrange").waitFor();
    };
    const check=async name=>{
      await frames();
      await capture(name+".png");
      const bad=await panel.evaluate(d=>{
        const rect=d.getBoundingClientRect(), errors=[];
        if(rect.left<0 || rect.top<0 || rect.right>innerWidth+1 || rect.bottom>innerHeight+1)
          errors.push("window");
        for(const el of d.querySelectorAll("nav,button,label,select,footer,.bp-rows,.document-tool-detail")){
          if(el.clientWidth && el.scrollWidth>el.clientWidth+2)errors.push([el.tagName,el.className,el.scrollWidth,el.clientWidth]);
          if(el.tagName==="SELECT" && el.clientWidth){
            const ctx=document.createElement("canvas").getContext("2d");
            ctx.font=getComputedStyle(el).font;
            if(ctx.measureText(el.selectedOptions[0].text).width>el.clientWidth-25)errors.push(el.dataset.field);
          }
        }
        return errors;
      });
      assert.deepEqual(bad,[],name);
    };
    const current=()=>page.evaluate(async()=> (await import("./app.mjs")).S.nodes);
    const wait=async n=>page.waitForFunction(async n=>(await import("./app.mjs")).S.nodes.length===n,n);
    const apply=async()=>{
      await panel.locator("[data-apply]:enabled").click();
      await panel.waitFor({state:"detached"});
    };
    const rows=panel.locator(".bp-rows bdi");
    await open();
    await field("indexTitle").fill("Subject index");
    await rows.first().filter({hasText:"Subject index"}).waitFor();
    assert.deepEqual(await rows.allTextContents(),
      ["Subject index","Methods","Part 10","Part 2","Results","Part 10","Part 2","Part 2"]);
    await check("topics");
    await field("combine").uncheck();
    assert.equal(await rows.count(),11);
    await field("combine").check();
    await apply();
    await wait(16);
    const index=(await current()).slice(8);
    assert.deepEqual(index.filter(n=>n.target.kind!=="none").map(n=>n.target.page),[2,4,3,5,6]);
    assert.equal(index[2].target.named,"A.methods");
    await page.keyboard.press("Control+z");await wait(8);
    await page.keyboard.press("Control+y");await wait(16);
    await page.keyboard.press("Control+z");await wait(8);

    await open();
    await field("arrange").selectOption("append");
    await field("delimiter").selectOption("custom");
    await field("glue").fill(" · ");
    assert.deepEqual(await rows.allTextContents(),["Part 10 · Methods · Results","Part 2 · Methods","Part 2 · Results · Results"]);
    await check("append");
    await apply();await wait(8);
    assert.equal((await current())[0].title,"Part 10 · Methods · Results");
    assert.equal((await current())[1].target.named,"A.methods");
    await page.keyboard.press("Control+z");
    await page.waitForFunction(async()=>(await import("./app.mjs")).S.nodes[0].title==="Part 10");
    await open();
    await field("arrange").selectOption("append");
    await field("children").selectOption("branch");
    await field("removeAppended").check();
    assert.ok((await panel.locator(".bp-note").innerText()).includes("5"));
    await check("append-remove");
    await apply();await wait(3);
    assert.deepEqual((await current()).map(n=>n.title),["Part 10 Methods Results","Part 2 Methods","Part 2 Results Results"]);
    await page.keyboard.press("Control+z");await wait(8);
    await open();
    await field("arrange").selectOption("flat");
    assert.equal(await rows.count(),5);
    await field("levels").fill("2");
    assert.ok(await panel.locator("[data-apply]").isDisabled());
    await field("levels").fill("1");
    await check("flat");
    await apply();await wait(8);
    assert.ok((await current()).every(n=>n.parent===null));
    assert.equal((await current())[1].target.named,"A.methods");
    await page.keyboard.press("Control+z");
    await page.waitForFunction(async()=>(await import("./app.mjs")).S.nodes[1].parent!==null);

    await open();
    await field("arrange").selectOption("join");
    assert.equal(await rows.count(),1);
    await field("keepFirst").check();
    assert.equal(await rows.count(),2);
    assert.ok(await panel.locator(".bp-note").isVisible());
    await check("conflict");
    await field("keepFirst").uncheck();
    await apply();
    await wait(7);
    const joined=await current();
    assert.equal(joined.at(-1).parent,joined[3].id);
    assert.deepEqual(joined.map(n=>n.target.page),[1,2,3,4,4,5,6]);
    await open();
    await field("arrange").selectOption("order");
    await field("level").fill("1");
    assert.equal(await rows.count(),2);
    await check("order");
    await apply();
    assert.deepEqual((await current()).map(n=>n.target.page),[4,4,5,6,1,2,3]);

    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(830,620));
    await page.evaluate(async()=>{
      (await import("./i18n.mjs")).setLanguage("en");
      (await import("./appearance.mjs")).applyAppearance({theme:"dark",palette:"mulberry"});
    });
    await open();
    await check("topics-dark");
    await field("arrange").selectOption("append");
    await field("removeAppended").check();
    await check("append-dark");
    await field("arrange").selectOption("flat");
    await check("flat-dark");
    await field("arrange").selectOption("join");
    await field("keepFirst").check();
    await check("join-dark");
    await field("arrange").selectOption("order");
    await field("sortDirection").selectOption("desc");
    await check("order-dark");
    await field("arrange").selectOption("index");
    await apply();
    await wait(15);
    const output=path.join(out,"index-"+Date.now()+".pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},output);
    await page.keyboard.press("Control+Shift+s");
    for(let i=0;i<600&&!fs.existsSync(output);++i)await new Promise(r=>setTimeout(r,100));
    const saved=(await new PdfEngine().open(fs.readFileSync(output))).nodes;
    assert.deepEqual(saved.map(n=>n.title),(await current()).map(n=>n.title));
    assert.deepEqual(saved.slice(7).filter(n=>n.target.page).map(n=>n.target.page),[4,2,5,6,3]);
    const linked=saved.find((n,i)=>i>=7&&n.target.page===2);
    assert.equal(linked.target.named,"A.methods");
    assert.deepEqual(linked.target.args,study.target.args);
    assert.equal(Buffer.compare(fs.readFileSync(base),Buffer.from(bytes)),0);
    assert.deepEqual(errors,[]);
    console.log("PASS reverse topic index, sort, adjacent merge, conflicting targets, undo/redo, save and reopen");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(errors,await page.locator(".bookmark-panel footer").allTextContents().catch(()=>[]));
    throw e;
  }finally{await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
