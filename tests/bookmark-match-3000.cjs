// Check manual review, duplicate names, exact page numbers and portable copies.
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs");
(async()=>{
  const {app,page,out,openPDF,capture,frames,errors,close}=await require("./ui-audit-support.cjs")("bookmark-match-3000");
  page.setDefaultTimeout(16000);
  const panel=page.locator(".bookmark-panel"),field=k=>panel.locator('[data-field="'+k+'"]');
  const items=panel.locator(".bp-match-list li"),apply=panel.locator("[data-apply]");
  const open=async()=>{
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
    await panel.locator('[data-tool="match"]').click();
    await field("scope").selectOption("all");
  };
  const shot=async name=>{
    await frames();await capture(name+".png");
    const problems=await panel.evaluate(d=>[...d.querySelectorAll(".document-tool-detail,.bp-fields,.bp-match-list li,.bp-match-bar,.bp-files-head,footer,label,button,nav")]
      .filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+3)
      .map(el=>[el.tagName,el.className,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(problems,[]);
  };
  try{
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const {PDFDocument,PDFName}=await import("../src/vendor/pdf-lib.js");
    const {makeNode}=await import("../src/model.mjs");
    const N=PDFName.of;
    const root=fs.mkdtempSync(path.join(out,"project-"));
    const folder=path.join(root,"Documents"),dest=path.join(root,"Output");
    for(const dir of ["A","B","C"])fs.mkdirSync(path.join(folder,dir),{recursive:true});
    fs.mkdirSync(dest);
    const create=async(n,title)=>{
      const pdf=await PDFDocument.create();
      for(let i=1;i<=n;i++)pdf.addPage([410,520]).drawText(title+" "+i,{x:50,y:445});
      return pdf.save();
    };
    for(const [name,n]of [["A/Appendix.pdf",1],["B/Appendix.pdf",3],["章一.pdf",4],["C/field-notes.pdf",2]]){
      fs.writeFileSync(path.join(folder,name),await create(n,"Data"));
    }
    fs.writeFileSync(path.join(folder,"Notes.rtf"),"{\\rtf1\\ansi Notes}");
    fs.writeFileSync(path.join(folder,"Invalid.pdf"),"Not PDF");
    const e=new PdfEngine();
    await e.open(await create(2,"Index"));
    const nodes=["章一","Appendix","3. Field notes","Notes","Unchanged","B/Appendix.pdf"].map(t=>makeNode(t,2));
    nodes[1].target={kind:"none"};
    nodes[2].bold=true;nodes[2].parent=nodes[1].id;
    nodes[3].italic=true;
    const original=Buffer.from(await e.save({nodes})),input=path.join(root,"Index.pdf");
    fs.writeFileSync(input,original);
    await openPDF(input);
    await app.evaluate(({dialog},dir)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});
    },folder);
    const add=async()=>{
      await field("recursive").check();
      await field("matchPDF").uncheck();
      await field("matchMode").selectOption("loose");
      await panel.locator("[data-add-folder]").click();
      await items.last().waitFor();
      assert.equal(await items.count(),6);
    };
    await open();await shot("empty");await add();await shot("review");
    assert.match(await panel.locator(".bp-note").textContent(),/1/);
    assert.equal(await panel.locator(".bp-ambiguous").count(),1);
    assert.equal(await items.nth(0).locator("input").getAttribute("max"),"4");
    assert.equal(await items.nth(2).locator("input").getAttribute("max"),"2");
    assert.equal(await items.nth(3).locator("input").isDisabled(),true);
    assert.equal(await items.nth(5).locator("input").getAttribute("max"),"3");
    assert.equal(await items.nth(4).locator("select").inputValue(),"");
    await panel.locator(".bp-match-bar select").selectOption("duplicate");
    assert.equal(await items.count(),1);
    await items.first().locator("select").selectOption({label:"B/Appendix.pdf"});
    await items.first().locator("input").fill("4");
    assert.equal(await apply.isDisabled(),true);
    await items.first().locator("input").fill("3");
    assert.equal(await apply.isEnabled(),true);
    await panel.locator(".bp-match-bar select").selectOption("all");
    assert.equal(await items.nth(1).locator("input").inputValue(),"3");
    await items.nth(0).locator("input").fill("4");await shot("selected");
    const output=path.join(dest,"Linked.pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},output);
    await apply.click();await panel.waitFor({state:"detached"});
    const other=fs.mkdtempSync(path.join(out,"copy-"));
    fs.cpSync(root,other,{recursive:true});
    const file=path.join(other,"Output","Linked.pdf");
    const bytes=fs.readFileSync(file);
    const final=await new PdfEngine().open(bytes);
    assert.deepEqual(final.nodes.map(n=>n.title),nodes.map(n=>n.title));
    const targets=final.nodes.map(n=>n.target);
    assert.equal(targets[0].remote.file,"../Documents/章一.pdf");
    assert.equal(targets[0].remote.destination.page,4);
    assert.equal(targets[1].remote.destination.page,3);
    assert.equal(targets[1].remote.file,"../Documents/B/Appendix.pdf");
    assert.ok(final.nodes[2].bold&&final.nodes[3].italic);
    assert.equal(final.nodes[2].parent,final.nodes[1].id);
    assert.equal(targets[3].actionType,"Launch");
    assert.equal(targets[4].page,2);
    assert.ok(targets[5].remote);
    for(const target of targets){
      if(!target.remote)continue;
      const linked=path.resolve(path.dirname(file),target.remote.file);
      assert.ok((await PDFDocument.load(fs.readFileSync(linked))).getPageCount()>=target.remote.destination.page);
    }
    const result=await PDFDocument.load(bytes);
    const rtf=result.catalog.lookup(N("Outlines")).lookup(N("First")).lookup(N("Next")).lookup(N("Next")).lookup(N("A"));
    assert.equal(rtf.lookup(N("F")).lookup(N("UF")).decodeText(),"../Documents/Notes.rtf");
    assert.deepEqual(rtf.keys().map(k=>k.decodeText()).sort(),["F","S"]);
    assert.deepEqual(fs.readFileSync(input),original);
    await page.keyboard.press("Control+Shift+P");
    await page.locator("#cmd-input").fill("从文件和文件夹新建书签");
    await page.locator("#cmd-input").press("Enter");
    await field("fileGroup").waitFor();
    assert.equal(await field("matchTask").inputValue(),"create");
    await field("fileGroup").fill("资料");
    await field("recursive").check();
    await field("matchPDF").uncheck();
    await panel.locator("[data-add-folder]").click();
    await items.last().waitFor();
    assert.equal(await items.count(),5);
    const find=panel.locator(".bp-match-bar input"),allFiles=panel.locator(".bp-file-head input");
    await find.fill("Appendix");assert.equal(await items.count(),2);
    await allFiles.uncheck();
    await find.press("Escape");
    assert.equal(await items.count(),5);
    assert.equal(await items.locator("input[type=checkbox]:checked").count(),3);
    assert(await allFiles.evaluate(el=>el.indeterminate));
    await allFiles.check();
    assert.equal(await items.locator("input[type=checkbox]:checked").count(),5);
    const b=items.filter({hasText:"B/Appendix.pdf"});
    const edit=b.locator('input[type="text"]');
    await edit.fill("   ");assert(await apply.isDisabled());
    await edit.fill("第二份附录");
    await b.locator('input[type="number"]').fill("3");
    const skip=items.filter({hasText:"field-notes.pdf"});
    await skip.locator("input[type=checkbox]").uncheck();
    await field("keepExt").check();
    assert.equal(await edit.inputValue(),"第二份附录");
    assert.equal(await skip.locator("input[type=checkbox]").isChecked(),false);
    await panel.locator(".bp-match-bar select").selectOption("missing");
    assert.equal(await items.count(),1);
    await panel.locator(".bp-match-bar select").selectOption("all");
    await panel.locator(".bp-match-bar").scrollIntoViewIfNeeded();
    await shot("folder-index");
    const indexFile=path.join(dest,"Documents.pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},indexFile);
    await apply.click();
    await panel.waitFor({state:"detached"});
    const created=await new PdfEngine().open(fs.readFileSync(indexFile));
    assert.deepEqual(created.nodes.slice(0,6).map(n=>n.title),nodes.map(n=>n.title));
    assert.equal(created.nodes[0].target.page,2);
    assert(created.nodes[2].bold);
    assert.equal(created.nodes.length,6+1+2+4);
    assert.equal(created.nodes[6].title,"资料");
    const node=title=>created.nodes.find(n=>n.title===title);
    assert.equal(node("第二份附录").parent,node("B").id);
    assert.equal(node("B").parent,node("资料").id);
    assert.equal(node("第二份附录").target.remote.file,"../Documents/B/Appendix.pdf");
    assert.equal(node("第二份附录").target.remote.destination.page,3);
    assert.equal(node("Notes.rtf").target.actionType,"Launch");
    assert.equal(node("章一.pdf").parent,node("资料").id);
    assert(!node("C"));
    const moved=fs.mkdtempSync(path.join(out,"moved-"));
    fs.cpSync(root,moved,{recursive:true});
    const relocated=path.join(moved,"Output","Documents.pdf");
    for(const n of (await new PdfEngine().open(fs.readFileSync(relocated))).nodes){
      const target=n.target.remote;
      if(!target)continue;
      const linked=path.resolve(path.dirname(relocated),target.file);
      assert(fs.existsSync(linked));assert(linked.startsWith(moved));
      assert((await PDFDocument.load(fs.readFileSync(linked))).getPageCount()>=target.destination.page);
    }
    assert.deepEqual(fs.readFileSync(input),original);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    for(const lang of ["en","zh-Hant"]){
      await page.evaluate(async lang=>{
        (await import("./i18n.mjs")).setLanguage(lang);
        (await import("./appearance.mjs")).applyAppearance({theme:lang==="en"?"dark":"light",palette:"mulberry"});
      },lang);
      await open();await shot("settings-"+lang);await add();
      await panel.locator(".bp-match-list").scrollIntoViewIfNeeded();
      await shot("results-"+lang);
      await field("matchTask").selectOption("create");
      await panel.locator(".bp-match-bar").scrollIntoViewIfNeeded();
      await shot("create-"+lang);
      if(lang==="en"){
        for(const selector of [".bp-fields",".hint",".bp-note","footer"])assert.doesNotMatch(
          await panel.locator(selector).innerText(),/[\u4e00-\u9fff]/);
      }
      await panel.locator("[data-close]").click();
    }
    assert.deepEqual(errors,[]);
    console.log("PASS file matching, duplicates, manual selection, portable PDF pages, RTF, broken files, styles and translations");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(await panel.locator("footer").allTextContents(),errors);
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
