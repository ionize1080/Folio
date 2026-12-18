// Exercise the actual ribbon, isolated exchange worker, desktop save and reopen.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const pause=ms=>new Promise(r=>setTimeout(r,ms));

(async()=>{
  const {app,page,close,out,frames,errors,openPDF}=await require("./ui-audit-support.cjs")("bookmark-exchange-3000");
  const {PDFDocument,PDFName,PDFHexString}=await import("../src/vendor/pdf-lib.js");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  const {readXChange}=await import("../src/bookmark-xchange.mjs");
  const {readBookmarkXML}=await import("../src/bookmark-xml.mjs");
  const {readBookmarkCSV}=await import("../src/bookmark-csv.mjs");
  const {makeNode,importJSON}=await import("../src/model.mjs");
  const seed=Date.now();
  const file=ext=>path.join(out,"marks-"+seed+"."+ext);
  const q=selector=>page.locator(selector);
  const current=()=>page.evaluate(async()=> (await import("./app.mjs")).S.nodes);
  const waitForCount=async n=>page.waitForFunction(async n=>(await import("./app.mjs")).S.nodes.length===n,n);
  const setOpen=async f=>app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:!file,filePaths:file?[file]:[]});},f);
  const setOutput=async f=>app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:!filePath,filePath});},f);
  const open=async()=>{
    await q("#ribbon-tab-bookmarks").click();
    await q('[data-ribbon-command="exchange"]').first().click();
    await q("#xchg-range").waitFor();
  };
  const check=async label=>{
    await frames();
    await q("#modal").evaluate(async d=>Promise.all(d.getAnimations().map(a=>a.finished.catch(()=>{}))));
    const problems=await q("#modal").evaluate(d=>{
      const out=[];
      for(const el of [d,...d.querySelectorAll(".bx-panel,.bx-format,.bx-project,.bx-controls,label,button,select")]){
        if(!el.clientWidth)continue;
        if(el.scrollWidth>el.clientWidth+3)out.push([el.id||el.className,el.scrollWidth,el.clientWidth]);
      }
      for (const action of ["import","export"]) {
        const buttons=Array.from(d.querySelectorAll('.bx-format [id^="'+action+'-"]'),b=>b.getBoundingClientRect());
        if(buttons.some(r=>Math.abs(r.left-buttons[0].left)>1||Math.abs(r.width-buttons[0].width)>1))
          out.push(["misaligned",action,buttons.map(r=>[r.x,r.width])]);
      }
      const box=d.getBoundingClientRect();
      if(box.top<0 || box.bottom>innerHeight+.5 || box.left<0 || box.right>innerWidth+.5)out.push(box);
      if(document.documentElement.lang.startsWith("en")) {
        for (const el of d.querySelectorAll("label,button,th,.hint,.bx-format small")) {
          if(!el.closest('[translate="no"]') && /[\u4e00-\u9fff]/.test(el.innerText))
            out.push(["translation",el.id,el.innerText]);
        }
      }
      return out;
    });
    await q("#modal").screenshot({path:path.join(out,label+".png"),scale:"css"});
    assert.deepEqual(problems,[],label);
  };
  const after=async (selector,fn,timeout=20000)=>{
    const until=Date.now()+timeout;
    while(Date.now()<until){
      if(await q("#modal-error").isVisible())throw Error(await q("#modal-error").innerText());
      if(await fn())return;
      await pause(80);
    }
    throw Error(selector+": "+(await q("#toast").textContent()));
  };
  try{
    const doc=await PDFDocument.create();
    for(let i=0;i<6;i++)doc.addPage([400,580]).drawText("Section "+(i+1),{x:30,y:500});
    doc.catalog.set(PDFName.of("PageLabels"),doc.context.obj({Nums:[
      0,{S:"r"},2,{S:"D",P:PDFHexString.fromText("A-")},
    ]}));
    const engine=new PdfEngine();
    await engine.open(await doc.save());
    const a=makeNode("卷首 Book I",1);
    const b=makeNode('A, "B" & Ω',3,a.id);
    b.color="#0066cc";b.italic=true;b.target.args=[null,255.25,1.5];b.target.named="review-3";
    const c=makeNode("末页 🐾",6,b.id);
    c.bold=true;c.target.mode="FitR";c.target.args=[40,100,300,430];
    const d=makeNode("Notes",2);
    const original=await engine.save({nodes:[a,b,c,d]});
    fs.writeFileSync(file("pdf"),original);
    await openPDF(file("pdf"));
    await open();
    await check("zh-Hans");
    await setOpen(null);
    await q("#import-json").click();
    await page.waitForFunction(()=>!document.querySelector("#import-json").disabled);
    await setOutput(null);
    await q("#export-xcbkm").click();
    await page.waitForFunction(()=>!document.querySelector("#export-xcbkm").disabled);
    for(const ext of ["xcbkm","csv","json","txt","html","xml"]){
      await setOutput(file(ext));
      await q("#export-"+ext).click();
      await after("export "+ext,()=>fs.existsSync(file(ext)));
      await page.waitForFunction(()=>!document.querySelector("#export-xcbkm").disabled);
      assert.ok(fs.statSync(file(ext)).size>25);
    }
    const x=(await readXChange(fs.readFileSync(file("xcbkm")))).nodes;
    assert.deepEqual(x.map(n=>n.target.page),[1,3,6,2]);
    assert.deepEqual(x[1].target.args,b.target.args);
    assert.equal(x[1].target.named,undefined);
    assert.equal(readBookmarkCSV(fs.readFileSync(file("csv"),"utf8")).nodes[1].target.named,"review-3");
    assert.equal(importJSON(fs.readFileSync(file("json"),"utf8"),6).nodes.length,4);
    assert.equal((fs.readFileSync(file("html"),"utf8").match(/#page=/g)||[]).length,4);
    const xml=readBookmarkXML(fs.readFileSync(file("xml"),"utf8")).nodes;
    assert.deepEqual(xml.map(n=>n.target.page),[1,3,6,2]);
    assert.deepEqual(xml[1].target.args,b.target.args);
    assert.equal(xml[2].title,c.title);
    fs.writeFileSync(file("ab.txt"),"Reference;plabel:A-1;bold;FitWidth\n  Details;@review-3;italic\nWeb;uri:https://example.org/\nCommand;menu:Print");
    await q("#xchg-delimiter").selectOption("semicolon");
    await setOpen(file("ab.txt"));await q("#import-abtxt").click();
    await after("control file",()=>q("#xchg-apply").isVisible());
    assert.equal(await q("#xchg-import-links").isChecked(),false);
    await check("control-preview");
    await q("#xchg-apply").click();
    await waitForCount(8);
    const control=(await current()).slice(4);
    assert.deepEqual(control.map(n=>n.target.page),[3,3,undefined,undefined]);
    assert.equal(control[1].parent,control[0].id);
    assert.equal(control[0].target.mode,"FitH");
    assert.deepEqual(control[1].target.args,b.target.args);
    assert.equal(control[0].bold&&control[1].italic,true);
    assert.equal(control[2].target.kind,"none");
    assert.equal(control[3].target.kind,"none");
    await page.keyboard.press("Control+z");await waitForCount(4);
    await open();
    await setOpen(file("xml"));
    await q("#import-xml").click();
    await after("XML preview",()=>q("#xchg-apply").isVisible());
    await check("xml-preview");
    await q("#xchg-apply").click();
    await q("#modal").waitFor({state:"hidden"});
    await frames();
    assert.deepEqual((await current()).slice(4).map(n=>n.title),xml.map(n=>n.title));
    await page.keyboard.press("Control+z");await frames();
    assert.equal((await current()).length,4);
    await open();
    fs.writeFileSync(file("named.xml"),'<Bookmark><Title Action="GoTo" Named="review-3">Resolved</Title>'+
      '<Title Action="GoTo" Named="unbound">Missing</Title></Bookmark>');
    await setOpen(file("named.xml"));await q("#import-xml").click();
    await after("XML references",()=>q("#xchg-apply").isVisible());
    assert.equal(await q("#xchg-edit-0").innerText(),"3");
    assert.equal(await q("#xchg-edit-1").innerText(),"—");
    await page.keyboard.press("Escape");
    const old=await PDFDocument.create();
    for(let i=0;i<5;i++)old.addPage([400,580]);
    old.catalog.set(PDFName.of("PageLabels"),old.context.obj({Nums:[
      0,{S:"r"},1,{S:"D",P:PDFHexString.fromText("A-")},
      4,{P:PDFHexString.fromText("Appendix")},
    ]}));
    const first=makeNode("Older edition",1);
    const middle=makeNode("Start of Part A",2,first.id);
    middle.target.args=[20,380,1.75];
    const end=makeNode("Part A.3",4,middle.id);
    const appendix=makeNode("Obsolete",5);
    const writer=new PdfEngine();
    await writer.open(await old.save());
    const source=await writer.save({nodes:[first,middle,end,appendix]});
    fs.writeFileSync(file("older.pdf"),source);
    await open();await setOpen(file("older.pdf"));
    await q("#import-outline-pdf").click();
    await after("PDF import",()=>q("#xchg-apply").isVisible());
    await q("#xchg-method").selectOption("labels");
    assert.equal(await q("#xchg-shift").isDisabled(),true);
    assert.match(await q("#xchg-list").innerText(),/未匹配页码标签/);
    await q("#xchg-all").click();
    assert.equal(await q("#xchg-apply").isDisabled(),true);
    await q("#xchg-pick-1").click();
    assert.equal(await q("#xchg-pick-2").isChecked(),true);
    assert.equal(await q("#xchg-pick-0").evaluate(el=>el.indeterminate),true);
    await q("#xchg-method").selectOption("current");
    assert.equal(+await q("#xchg-shift").inputValue(),await page.evaluate(async()=>(await import("./app.mjs")).S.page-2));
    await q("#xchg-method").selectOption("labels");
    assert.deepEqual(await q("#xchg-list td:nth-child(2)").allTextContents(),["—","1","2","—"]);
    await check("match-editions");
    await q("#xchg-apply").click();
    await waitForCount(6);
    const copied=(await current()).slice(-2);
    assert.deepEqual(copied.map(n=>n.target.page),[3,5]);
    assert.deepEqual(copied[0].target.args,middle.target.args);
    assert.equal(copied[0].parent,null);
    assert.equal(copied[1].parent,copied[0].id);
    assert.deepEqual(fs.readFileSync(file("older.pdf")),Buffer.from(source));
    await page.keyboard.press("Control+z");await waitForCount(4);
    // Keep selection when a branch spans multiple windows of the preview.
    const large=await PDFDocument.create();
    for(let i=0;i<4;i++)large.addPage([400,580]);
    large.catalog.set(PDFName.of("PageLabels"),large.context.obj({Nums:[
      0,{S:"r"},1,{S:"D",P:PDFHexString.fromText("A-")},
      3,{S:"D",P:PDFHexString.fromText("A-")},
    ]}));
    const more=new PdfEngine();
    await more.open(await large.save());
    const group=makeNode("Full branch",1);
    const complete=[group,...Array.from({length:161},(_,i)=>makeNode("Place "+i,3,group.id)),
      makeNode("Conflict",4),makeNode("Tail",1)];
    fs.writeFileSync(file("many.pdf"),await more.save({nodes:complete}));
    await open();await setOpen(file("many.pdf"));await q("#import-outline-pdf").click();
    await after("long PDF import",()=>q("#xchg-apply").isVisible());
    await q("#xchg-method").selectOption("labels");
    await q("#xchg-only").check();
    assert.equal(await q("#xchg-list tr").count(),1);
    assert.match(await q("#xchg-list").innerText(),/页码标签重复/);
    // Excluding every warning must keep all clean rows, even on other pages.
    await q("#xchg-all").click();
    assert.equal(await q("#xchg-pick-162").isChecked(),false);
    assert.match(await q("#xchg-report").textContent(),/163 \/ 164/);
    await q("#xchg-all").click();
    await q("#xchg-edit-162").click();
    const editor=q("#xchg-editor");
    await editor.waitFor();
    assert.equal(await q("#xchg-candidates button").count(),1);
    await q("#xchg-page").fill("8");
    assert.equal(await q("#xchg-set").isDisabled(),true);
    await page.keyboard.press("Escape");
    await editor.waitFor({state:"hidden"});
    await q("#xchg-edit-162").click();
    await q("#xchg-candidates button").first().click();
    assert.equal(await q("#xchg-page").inputValue(),"3");
    await editor.screenshot({path:path.join(out,"target-repair.png"),scale:"css"});
    await page.keyboard.press("Enter");
    assert.equal(await q("#xchg-only").isChecked(),false);
    assert.equal(await q("#xchg-only").isDisabled(),true);
    await q("#xchg-method").selectOption("shift");
    await q("#xchg-next").click();await q("#xchg-next").click();
    assert.equal(await q("#xchg-edit-162").textContent(),"3");
    await q("#xchg-edit-162").click();
    await q("#xchg-unset").click();
    assert.equal(await q("#xchg-edit-162").textContent(),"4");
    await q("#xchg-method").selectOption("labels");
    await q("#xchg-edit-2").click();await q("#xchg-same").check();
    await q("#xchg-page").fill("6");await q("#xchg-set").click();
    assert.equal(await q("#xchg-edit-77").textContent(),"6 (A-4)");
    await q("#xchg-next").click();
    assert.equal(await q("#xchg-edit-108").textContent(),"6 (A-4)");
    await q("#xchg-edit-108").click();await q("#xchg-same").check();
    await q("#xchg-unset").click();
    assert.equal(await q("#xchg-edit-108").textContent(),"4 (A-2)");
    await q("#xchg-prev").click();
    await q("#xchg-pick-0").click();
    await q("#xchg-next").click();await q("#xchg-next").click();
    assert.equal(await q("#xchg-pick-161").isChecked(),false);
    await q("#xchg-pick-162").click();
    assert.equal(await q("#xchg-pick-163").isChecked(),true);
    await q("#xchg-pick-161").click();
    await q("#xchg-prev").click();
    await q("#xchg-pick-80").click();
    await q("#xchg-apply").click();await waitForCount(7);
    const partial=(await current()).slice(-3);
    assert.deepEqual(partial.map(n=>n.title),["Place 79","Place 160","Tail"]);
    assert.ok(partial.every(n=>n.parent===null));
    assert.deepEqual(partial.map(n=>n.target.page),[4,4,1]);
    await page.keyboard.press("Control+z");await waitForCount(4);
    const id=(await current())[1].id;
    await q('.tree-row[data-id="'+id+'"]').click();
    await open();
    await q("#xchg-range").selectOption("branch");
    const branch=file("branch.xcbkm");
    await setOutput(branch);await q("#export-xcbkm").click();
    await after("branch",()=>fs.existsSync(branch));
    await page.waitForFunction(()=>!document.querySelector("#export-xcbkm").disabled);
    const archived=(await readXChange(fs.readFileSync(branch))).nodes;
    assert.deepEqual(archived.map(n=>n.target.page),[3,6]);
    assert.equal(archived[0].parent,null);
    assert.equal(archived[1].parent,archived[0].id);
    await setOpen(branch);await q("#import-xcbkm").click();
    await q("#xchg-apply").waitFor();
    await q("#xchg-shift").fill("1");await q("#xchg-only").check();
    assert.equal(await q("#xchg-list tr").count(),1);
    assert.match(await q("#xchg-list").innerText(),/页码超出范围/);
    await q("#xchg-shift").fill("-.5");
    assert.equal(await q("#xchg-apply").isDisabled(),true);
    await q("#xchg-shift").fill("-1");
    assert.equal(await q("#xchg-only").isChecked(),false);
    await q("#xchg-position").selectOption("child");
    assert.deepEqual(await q("#xchg-list td:nth-child(2)").allTextContents(),["3","4"]);
    await check("insert-branch");
    await q("#xchg-apply").click();
    await waitForCount(6);
    const inserted=await current();
    assert.deepEqual(inserted.map(n=>n.target.page),[1,3,2,5,6,2]);
    assert.equal(inserted[2].parent,inserted[1].id);
    assert.equal(inserted[3].parent,inserted[2].id);
    await page.keyboard.press("Control+z");await waitForCount(4);
    await page.keyboard.press("Control+y");await waitForCount(6);
    await open();
    await setOpen(file("txt"));await q("#import-txt").click();await q("#xchg-apply").waitFor();
    assert.equal(await q("#xchg-list tr").count(),4);
    await q("#modal-footer button").first().click();
    await page.evaluate(async()=>{
      (await import("./i18n.mjs")).setLanguage("en");
      (await import("./appearance.mjs")).applyAppearance({theme:"dark",palette:"mulberry"});
    });
    await check("en-dark");
    await setOpen(file("csv"));await q("#import-csv").click();
    await q("#xchg-position").selectOption("replace");
    await check("en-preview");
    await q("#xchg-edit-1").click();
    await q("#xchg-page").fill("4");
    await q("#xchg-set").click();
    assert.equal(await q("#xchg-edit-1").textContent(),"4");
    await q("#xchg-edit-1").click();
    assert.equal(await q("#xchg-set").textContent(),"Apply");
    assert.equal(await q("#xchg-unset").textContent(),"Use automatic match");
    await q("#xchg-editor").screenshot({path:path.join(out,"target-en.png"),scale:"css"});
    await q("#xchg-unset").click();
    await q("#xchg-apply").click();await waitForCount(4);
    const output=file("reopened.pdf");
    await setOutput(output);await page.keyboard.press("Control+Shift+s");
    await after("saved",()=>fs.existsSync(output),60000);
    const cold=await new PdfEngine().open(fs.readFileSync(output));
    assert.deepEqual(cold.nodes.map(n=>n.title),[a.title,b.title,c.title,d.title]);
    assert.deepEqual(cold.nodes[1].target.args,b.target.args);
    assert.equal(cold.nodes[1].target.named,"review-3");
    assert.equal(cold.nodes[2].bold,true);
    assert.deepEqual(cold.nodes[2].target.args,c.target.args);
    assert.equal(cold.nodes[2].parent,cold.nodes[1].id);
    assert.deepEqual(fs.readFileSync(file("pdf")),Buffer.from(original));
    fs.writeFileSync(file("links.xml"),'<Bookmark>'+
      '<Title Action="URI" URI="https://example.org/s?q=1&amp;x=2">Catalog</Title>'+
      '<Title Action="GoToR" File="Appendix/Chart #4.pdf" Page="0 FitH 0" NewWindow="false">Chart</Title>'+
      '<Title Action="Launch" File="bad.exe">Heading</Title></Bookmark>');
    await open();await setOpen(file("links.xml"));await q("#import-xml").click();
    await q("#xchg-import-links").waitFor();
    assert.equal(await q("#xchg-import-links").isChecked(),false);
    assert.match(await q("#xchg-list").innerText(),/example.org/);
    await q("#xchg-only").check();
    assert.equal(await q("#xchg-list tr").count(),3);
    await q("#xchg-import-links").check();
    assert.equal(await q("#xchg-list tr").count(),1);
    await q("#xchg-only").uncheck();
    await q("#xchg-edit-1").click();await q("#xchg-page").fill("2");await q("#xchg-set").click();
    assert.equal(await q("#xchg-edit-1").textContent(),"2");
    await q("#xchg-edit-1").click();await q("#xchg-unset").click();
    await q("#xchg-shift").fill("9");
    await check("links-preview");
    await q("#xchg-apply").click();await waitForCount(7);
    const imported=(await current()).slice(-3);
    assert.deepEqual(imported.map(n=>n.target.kind),["external","external","none"]);
    assert.equal(imported[1].target.remote.destination.page,1);
    await page.keyboard.press("Control+z");await waitForCount(4);
    await page.keyboard.press("Control+y");await waitForCount(7);
    const savedLinks=file("linked.pdf");
    await setOutput(savedLinks);await page.keyboard.press("Control+Shift+s");
    await after("linked PDF",()=>fs.existsSync(savedLinks),60000);
    const linked=await new PdfEngine().open(fs.readFileSync(savedLinks));
    assert.equal(linked.nodes[4].target.uri,imported[0].target.uri);
    assert.deepEqual(linked.nodes[5].target.remote,imported[1].target.remote);
    assert.equal(linked.nodes[6].target.kind,"none");
    await open();
    await q("#xchg-export-links").waitFor();
    assert.equal(await q("#xchg-export-links").isChecked(),false);
    for(const enabled of [false,true]){
      await q("#xchg-export-links").setChecked(enabled);
      for(const ext of ["xml","html","json"]){
        const name=file("links-"+enabled+"."+ext);
        await setOutput(name);await q("#export-"+ext).click();
        await after("link export "+ext,()=>fs.existsSync(name));
        await page.waitForFunction(()=>!document.querySelector("#export-xml").disabled);
        const text=fs.readFileSync(name,"utf8");
        assert.equal(text.includes("example.org"),enabled&&ext!=="json");
        assert.equal(text.includes("Appendix/"),enabled&&ext!=="json");
        assert.doesNotMatch(text,/bad\.exe/);
        if(enabled&&ext==="xml")assert.match(text,/Page="0 FitH 0"/);
      }
    }
    await check("links-export");
    await setOpen(savedLinks);await q("#import-outline-pdf").click();
    await q("#xchg-import-links").waitFor();
    assert.equal(await q("#xchg-import-links").isChecked(),false);
    await q("#xchg-apply").click();await waitForCount(14);
    assert.deepEqual((await current()).slice(-3).map(n=>n.target.kind),["none","none","none"]);
    assert.deepEqual(errors,[]);
    console.log("PASS exchange, import preview, offsets, branch insert, undo/redo, replace and cold save");
  }catch(e){
    console.error(e.message,errors,await q("#modal-error").textContent({timeout:1000}).catch(()=>""));
    await page.screenshot({path:path.join(out,"error.png"),scale:"css"}).catch(()=>{});
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
