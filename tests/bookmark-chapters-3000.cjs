// Verify chapter covers, repeated titles, navigation and copy-only saves in Electron.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");

(async()=>{
  const {app,page,frames,out,capture,errors,openPDF,close}=await require("./ui-audit-support.cjs")("bookmark-chapters-3000");
  const panel=page.locator(".bookmark-panel"), field=k=>panel.locator('[data-field="'+k+'"]');
  const apply=panel.locator("[data-apply]"), preview=panel.locator("[data-preview]");
  const ready=async()=>{
    await panel.locator("[data-apply]:enabled").waitFor();
    await panel.locator(".bp-sheet img").evaluate(img=>img.decode());
    await frames();
  };
  const open=async()=>{
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
    await panel.locator('[data-tool="chapters"]').click();
    await field("scope").selectOption("all");
  };
  const save=async(name)=>{
    const output=path.join(out,name+"-"+Date.now()+".pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},output);
    await apply.click();
    await panel.waitFor({state:"detached"});
    return fs.readFileSync(output);
  };
  const shot=async name=>{
    await frames();
    await capture(name+".png");
    const issues=await panel.evaluate(d=>[...d.querySelectorAll(".document-tool-detail,.bp-subgrid,.bp-fields,footer,label,button,nav")]
      .filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+4)
      .map(el=>[el.tagName,el.className,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(issues,[]);
  };
  try{
    const {PDFDocument,degrees}=await import("../src/vendor/pdf-lib.js");
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const {makeNode}=await import("../src/model.mjs");
    const doc=await PDFDocument.create();
    const nodes=[];
    for(let i=1;i<=4;i++){
      const p=doc.addPage([492,668]);
      p.drawText("FIELD NOTES   /   "+i,{x:34,y:498,size:18});
      p.drawText("Annual report",{x:195,y:640,size:14});
      p.setRotation(degrees(90*(i-1)));
      const n=makeNode(["春季调研","Summer reading","Field notes","冬季小结"][i-1],i);
      if(i===1)n.target.named="field";
      n.color="#254f83";
      nodes.push(n,makeNode("Section "+i+" · A walk along the river",i,n.id));
    }
    const engine=new PdfEngine();await engine.open(await doc.save());
    const before=Buffer.from(await engine.save({nodes})),file=path.join(out,"notes.pdf");
    fs.writeFileSync(file,before);
    await openPDF(file);
    await open();
    assert.ok(await apply.isDisabled());
    await field("size").fill("24");
    await field("labelPrefix").fill("Ch-");
    await field("style").check();
    assert.ok(await field("bold").isDisabled());
    await preview.click();await ready();
    assert.equal(await panel.locator(".bp-sheet>div span").innerText(),"1 / 4");
    await shot("covers");
    await panel.locator(".bp-sheet button").nth(1).click();await ready();
    assert.equal(await panel.locator(".bp-sheet>div span").innerText(),"2 / 4");
    await shot("rotated");
    await field("position").selectOption("bottom");
    assert.equal(await field("size").inputValue(),"10");
    assert.ok(await field("avoid").isVisible());
    assert.ok(await field("compact").isChecked());
    await field("compact").uncheck();
    await field("position").selectOption("cover");
    assert.equal(await field("size").inputValue(),"24");
    assert.ok(!await field("compact").isVisible());
    await preview.click();await ready();
    const output=await save("covers");
    const report=await new PdfEngine().open(output);
    assert.equal(report.pageCount,8);
    assert.deepEqual(report.nodes.map(n=>n.target.page),[2,2,4,4,6,6,8,8]);
    assert.equal(report.nodes[0].target.named,"field");
    await open();
    await field("position").selectOption("top");
    await field("level").fill("1");
    await field("font").selectOption("serif");
    await preview.click();await ready();
    await shot("running");
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    for(const lang of ["en","zh-Hant"]){
      await page.evaluate(async lang=>{
        (await import("./i18n.mjs")).setLanguage(lang);
        (await import("./appearance.mjs")).applyAppearance({theme:lang==="en"?"dark":"light",palette:"mulberry"});
      },lang);
      await panel.locator("[data-close]").click();await open();
      await field("position").selectOption("bottom");
      await field("align").selectOption("right");
      await shot("settings-"+lang);
      await preview.click();await ready();
      await shot("preview-"+lang);
      const paper=panel.locator(".bp-paper");
      const fit=await paper.evaluate(e=>{
        const d=e.closest(".document-tool-detail").getBoundingClientRect(),img=e.firstElementChild.getBoundingClientRect();
        return img.bottom<=d.bottom+2&&img.top>=d.top-2&&e.scrollHeight<=e.clientHeight+1;
      });
      assert.ok(fit,"The preview must show the full page in a compact window");
      await panel.locator(".bp-sheet button").nth(2).click();await frames();
      assert.ok(await paper.evaluate(el=>el.scrollTop>0&&el.scrollHeight-el.scrollTop-el.clientHeight<2));
      await shot("footer-zoom-"+lang);
      if(lang==="en"){
        const untranslated=await panel.locator(".document-tool-detail").evaluate(el=>{
          const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),bad=[];
          for(let node; (node=walk.nextNode()); ) {
            if(/[\u4e00-\u9fff]/.test(node.data)&&!node.parentElement.closest('[translate="no"]'))bad.push(node.data);
          }
          return bad;
        });
        assert.deepEqual(untranslated,[]);
      }
    }
    const final=await new PdfEngine().open(await save("footer"));
    assert.equal(final.pageCount,4);
    assert.deepEqual(final.nodes.map(n=>n.title),nodes.map(n=>n.title));
    assert.deepEqual(fs.readFileSync(file),before);
    assert.deepEqual(errors,[]);
    console.log("PASS chapter sheets, crop rotation, multiple headings, local targets, preview and saved copies");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(await panel.locator("footer").allTextContents(),errors);
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
