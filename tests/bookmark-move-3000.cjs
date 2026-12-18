const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
(async()=>{
  const {app,page,out,openPDF,capture,frames,errors,close}=await require("./ui-audit-support.cjs")("bookmark-move-3000");
  const panel=page.locator(".bookmark-panel"),field=k=>panel.locator('[data-field="'+k+'"]');
  const tools=async key=>{
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
    await panel.locator('[data-tool="'+key+'"]').click();
    await frames();
  };
  const apply=async()=>{
    await panel.locator("[data-apply]").click();
    await panel.waitFor({state:"detached"});
    await frames();
  };
  const check=async (title,first,dirty=true)=>{
    await page.evaluate(async ([t,p,dirty])=>{
      const {S}=await import("./app.mjs"),start=performance.now();
      while(S.busy||S.nodes[0].title!==t||S.nodes[0].target.page!==p||S.dirty!==dirty){
        if(performance.now()-start>12000)throw Error("Expected "+t+" at page "+p+", dirty="+dirty);
        await new Promise(r=>setTimeout(r,40));
      }
    },[title,first,dirty]);
    await frames();
    const result=await page.evaluate(async()=>{
      const {S}=await import("./app.mjs");
      return {marks:S.nodes.map(n=>n.title+n.target.page),
        widths:Array.from(await Promise.all(Array.from({length:S.info.pageCount},async(_,i)=>(await S.pdf.getPage(i+1)).view[2]-400))),
        notes:S.annotations.map(a=>a.page),rotation:S.rotation,dirty:S.dirty,
        selected:S.nodes.filter(n=>S.selected.has(n.id)).map(n=>n.title),pages:[...S.selectedPages]};
    });
    assert.equal(result.dirty,dirty);
    return result;
  };
  const press=async key=>{await page.keyboard.press("Control+"+key);await frames();};
  const drag=async (a,b)=>{
    const dt=await page.evaluateHandle(()=>new DataTransfer());
    const rows=page.locator("#tree .tree-row"),r=await rows.nth(b).boundingBox();
    await rows.nth(a).dispatchEvent("dragstart",{dataTransfer:dt});
    for(const action of ["dragover","drop"]){
      await page.locator("#tree").dispatchEvent(action,{dataTransfer:dt,clientX:r.x+45,clientY:r.y+r.height-2});
      await frames();
    }
    await dt.dispose();
  };
  try{
    const {PDFDocument,PDFName}=await import("../src/vendor/pdf-lib.js");
    const {makeNode}=await import("../src/model.mjs");
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const doc=await PDFDocument.create(),initial=new PdfEngine();
    for(let p=1;p<=9;p++)doc.addPage([400+p,560]).drawText("Part "+p,{x:40,y:456,size:18});
    await initial.open(await doc.save());
    const a=makeNode("North",2);
    const before=Buffer.from(await initial.save({nodes:[a,makeNode("Harbor",3,a.id),makeNode("West",5),makeNode("South",8)]}));
    const file=path.join(out,"source.pdf");fs.writeFileSync(file,before);
    await openPDF(file);
    await page.evaluate(async()=>{
      const {S,surface}=await import("./app.mjs");
      window.editState=S;
      await surface.go(2);await surface.update();
    });
    await page.locator('[data-action="flow-edit"]').first().click();
    await page.locator('.page-edit-hit[title*="Part 2"]').first().click();
    await page.waitForFunction(()=>document.querySelector(".page-edit-input")?.value?.includes("Part 2"));
    await page.locator(".page-edit-input").fill("Bay 42");
    await page.locator("#pe-done").click();
    await page.waitForFunction(()=>!editState.busy && editState.nativeEdits.length===1);
    const text=async n=>page.evaluate(async n=>{
      const p=await editState.pdf.getPage(n);
      return (await p.getTextContent()).items.map(r=>r.str).join("").replace(/\s+/g,"");
    },n);
    await tools("reading");
    assert.equal(await field("bookmarkMovePages").isChecked(),false);
    await field("bookmarkMovePages").check();await frames();
    await capture("preferences.png");await apply();
    await page.evaluate(async()=>{
      const {S,commit}=await import("./app.mjs");
      commit(S.nodes,{annotations:[{type:"note",id:"d1",page:3,rect:[40,140,62,162],text:"Follow this page"}],rotation:{4:90}});
      S.selectedPages=new Set([3,8]);
    });
    await drag(0,3);
    const moved=await check("West",2);
    assert.deepEqual(moved.marks,["West2","South5","North7","Harbor8"]);
    assert.deepEqual(moved.widths,[1,5,6,7,8,9,2,3,4]);
    assert.deepEqual(moved.rotation,{9:90});assert.deepEqual(moved.notes,[8]);
    assert.deepEqual(moved.pages,[8,5]);assert.deepEqual(moved.selected,["North"]);
    assert.equal(await text(7),"Bay42");
    await capture("dragged.png");
    await press("z");
    const restored=await check("North",2);
    assert.deepEqual(restored.widths,[1,2,3,4,5,6,7,8,9]);
    assert.equal(await text(2),"Bay42");
    assert.equal(await page.evaluate(()=>editState.nativeEdits.length),1);
    assert.deepEqual(restored.notes,[3]);assert.deepEqual(restored.rotation,{4:90});
    await press("y");assert.deepEqual(await check("West",2),moved);
    const target=path.join(out,"reordered-"+Date.now()+".pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},target);
    await press("Shift+s");
    for(let i=0;i<250&&!fs.existsSync(target);i++)await new Promise(r=>setTimeout(r,80));
    const reader=new PdfEngine(),final=await reader.open(fs.readFileSync(target));
    assert.deepEqual(final.nodes.map(n=>n.title+n.target.page),moved.marks);
    assert.deepEqual(reader.pages.map(p=>p.getWidth()-400),moved.widths);
    assert.equal(reader.pages[8].getRotation().angle,90);
    assert.deepEqual(reader.pages.map(p=>p.node.lookup(PDFName.of("Annots"))?.size()||0),[0,0,0,0,0,0,0,1,0]);
    await check("West",2,false);await press("z");await check("North",2);
    await press("y");await check("West",2,false);
    await tools("reading");await field("bookmarkMovePages").uncheck();await apply();
    await drag(0,1);
    const outline=await check("South",5);
    assert.deepEqual(outline.widths,moved.widths);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    await page.evaluate(async()=>{
      (await import("./i18n.mjs")).setLanguage("en");
      (await import("./appearance.mjs")).applyAppearance({theme:"dark",palette:"slate"});
    });
    await tools("sort");
    assert.equal(await field("orderDestination").inputValue(),"copy");
    await field("orderDestination").selectOption("current");await frames();
    await capture("current.png");
    assert.doesNotMatch(await panel.locator(".document-tool-detail").innerText(),/[\u4e00-\u9fff]/);
    await apply();
    const sorted=await check("South",2);
    assert.deepEqual(sorted.widths,[1,8,9,5,6,7,2,3,4]);
    await press("z");assert.deepEqual((await check("South",5)).widths,moved.widths);
    await press("z");await check("West",2,false);
    await press("z");await check("North",2);
    await press("z");assert.deepEqual((await check("North",2)).notes,[]);
    await press("z");await check("North",2);
    assert.equal(await text(2),"Part2");
    // The last save contains the reordered document. Undoing its edits
    // must still mark this as dirty so a normal Save writes the old order.
    await press("s");await check("North",2,false);
    const reverted=new PdfEngine();
    assert.deepEqual((await reverted.open(fs.readFileSync(target))).nodes.map(n=>n.title+n.target.page),restored.marks);
    assert.deepEqual(reverted.pages.map(p=>p.getWidth()-400),restored.widths);
    assert.equal(reverted.pages.some(p=>p.node.lookup(PDFName.of("Annots"))?.size()),false);
    assert.deepEqual(fs.readFileSync(file),before);
    assert.deepEqual(errors,[]);
    console.log("PASS drag sections, live notes, rotation, selection, in-place reorder, multi-step undo across save and reopen");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(await page.evaluate(async()=>{
      const {S}=await import("./app.mjs");
      return [S.busy,S.dirty,S.nodes.map(n=>n.title+n.target.page),
        ...[...document.querySelectorAll("footer,#toast,#status")].map(e=>e.innerText)];
    }).catch(()=>null),errors);
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});