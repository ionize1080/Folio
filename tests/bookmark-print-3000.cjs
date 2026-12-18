// Independent list printing must never render a source page by mistake.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
(async()=>{
  const {app,page,out,errors,openPDF,capture,frames,close}=await require("./ui-audit-support.cjs")("bookmark-print-3000");
  const {PDFDocument,PDFName}=await import("../src/vendor/pdf-lib.js");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  const {makeNode}=await import("../src/model.mjs");
  const panel=page.locator(".bookmark-panel");
  const field=name=>panel.locator('[data-field="'+name+'"]');
  const rows=panel.locator(".bp-rows li");
  const apply=panel.locator("[data-apply]");
  const print=page.locator(".print-dialog");
  const dest=async file=>app.evaluate(({dialog},filePath)=>{
    dialog.showSaveDialog=async()=>({canceled:!filePath,filePath});
  },file);
  const shot=async tag=>{
    await frames();
    await capture(tag+".png");
    const overflow=await panel.evaluate(d=>[...d.querySelectorAll("label,footer,button,.bp-fields,.document-tool-detail")]
      .filter(x=>x.clientWidth&&x.scrollWidth>x.clientWidth+2)
      .map(x=>[x.tagName,x.className,x.scrollWidth,x.clientWidth]));
    assert.deepEqual(overflow,[]);
  };
  try{
    const dir=fs.mkdtempSync(path.join(out,"print-"));
    const doc=await PDFDocument.create();
    for(let i=0;i<8;i++)doc.addPage([420,620]).drawText("CONFIDENTIAL BODY "+(i+1));
    doc.catalog.set(PDFName.of("PageLabels"),doc.context.obj({Nums:[0,{S:"r"},3,{S:"D"}]}));
    const engine=new PdfEngine();await engine.open(await doc.save());
    const head=makeNode("Chapter A");head.target={kind:"none"};head.bold=true;
    const child=makeNode("Chapter A.1",2,head.id);child.italic=true;
    const second=makeNode("Alpha 章节",3,child.id);second.color="#a53100";
    const tail=makeNode("Second branch",4);
    const nodes=[head,child,second,tail];
    for(let i=0;i<90;i++)nodes.push(makeNode("Part "+i,1+i%8,tail.id));
    const bytes=await engine.save({nodes}),file=path.join(dir,"Report.pdf");
    fs.writeFileSync(file,bytes);await openPDF(file);
    const first=page.locator("#tree .tree-row .title").first();
    const context=async()=>{
      await first.click({button:"right"});
      await page.getByRole("menuitem",{name:"打印书签清单…"}).click();
      await field("listDestination").waitFor();
    };
    const open=async()=>{
      await page.locator("#ribbon-tab-bookmarks").click();
      await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
      await panel.locator('[data-tool="print"]').click();
      await field("extent").selectOption("list");
    };
    await context();
    assert.equal(await field("scope").inputValue(),"selected");
    assert.equal(await rows.count(),1);
    await field("scope").selectOption("branch");
    assert.equal(await rows.count(),3);
    assert.deepEqual(await rows.locator(":scope>span").allTextContents(),["","ii","iii"]);
    await field("depth").fill("2");
    assert.equal(await rows.count(),2);
    await field("depth").fill("0");
    await field("listStyle").check();
    await field("listTitle").fill("Review 清单");
    await field("listDestination").selectOption("pdf");
    await shot("print-list");
    await dest(null);
    await apply.click();
    await panel.locator("[data-apply]:enabled").waitFor();
    const copy=path.join(dir,"list.pdf");
    await dest(copy);
    await apply.click();
    await panel.waitFor({state:"detached"});
    const listed=await new PdfEngine().open(fs.readFileSync(copy));
    assert.equal(listed.pageCount,1);assert.equal(listed.nodes.length,0);
    const summary=await page.evaluate(async bytes=>{
      const pdfjs=await import("./vendor/pdf.mjs");
      const {pdfLoadingOptions}=await import("./pdf-loading.mjs");
      const file=await pdfjs.getDocument({...pdfLoadingOptions,data:Uint8Array.from(bytes)}).promise;
      const pg=await file.getPage(1);
      const text=(await pg.getTextContent()).items.map(n=>n.str).join("").replace(/\s/g,"");
      await file.destroy();return text;
    },[...fs.readFileSync(copy)]);
    for (const word of ["Review清单","ChapterA.1","Alpha章节","ii","iii"])assert.ok(summary.includes(word),summary);
    assert.ok(!/CONFIDENTIAL|Secondbranch/.test(summary));
    await context();
    await field("scope").selectOption("all");
    await field("listPaper").selectOption("a5");
    await apply.click();
    await print.locator("[data-pdf]:enabled").waitFor();
    assert.match(await print.locator("[data-name]").textContent(),/书签清单/);
    const n=Number((await print.locator("[data-range]").inputValue()).split("-").pop());
    assert.ok(n>=3&&n<8,"expected list, not source pages, got "+n);
    await print.locator("[data-next]").click();
    await frames();
    await capture("preview.png");
    const printed=path.join(dir,"printed.pdf");
    await dest(printed);
    await print.locator("[data-quality]").selectOption("150");
    await print.locator("[data-pdf]:enabled").click();
    await print.waitFor({state:"detached",timeout:60000});
    const proof=await PDFDocument.load(fs.readFileSync(printed));
    assert.equal(proof.getPageCount(),n);
    await page.keyboard.press("Control+p");
    await print.locator("[data-pdf]:enabled").waitFor();
    assert.equal(await print.locator("[data-range]").inputValue(),"1-8");
    await print.locator("[data-cancel]").click();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    for (const lang of ["en","zh-Hant"]){
      await page.evaluate(async lang=>{
        (await import("./i18n.mjs")).setLanguage(lang);
        (await import("./appearance.mjs")).applyAppearance({theme:lang==="en"?"dark":"light",palette:"mulberry"});
      },lang);
      await open();
      await field("listDestination").selectOption("pdf");
      await shot("print-list-"+lang);
      if(lang==="en")assert.ok(!/[\u4e00-\u9fff]/.test(await panel.locator(".bp-fields").innerText()));
      await panel.locator("[data-close]").click();
    }
    assert.deepEqual(fs.readFileSync(file),Buffer.from(bytes));
    assert.deepEqual(errors,[]);
    console.log("PASS selected heading and branch, indent depth, list, labels, cancellation, searchable PDF, print to PDF, source print restored");
  } catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(errors,await panel.locator('[role="status"]').allTextContents(),await print.locator("[data-status]").allTextContents());
    throw e;
  } finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
