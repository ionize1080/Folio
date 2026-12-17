// Use real PDF bookmarks and the local dictionary, with typography checks
// available even on a Windows installation that has no English dictionary.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");

(async()=>{
  const h=await require("./ui-audit-support.cjs")("bookmark-proof-3000");
  const {app,page,out,capture,frames,errors}=h;
  page.setDefaultTimeout(15000);
  const {PDFDocument}=await import("../src/vendor/pdf-lib.js");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  const {makeNode}=await import("../src/model.mjs");
  const panel=page.locator(".bookmark-panel");
  const field=k=>panel.locator('[data-field="'+k+'"]');
  const op=k=>panel.locator('[data-proof="'+k+'"]');
  const word=panel.locator(".bp-review-title mark");
  const edit=panel.locator("[data-proof-edit]");
  const current=()=>page.evaluate(async()=>(await import("./app.mjs")).S.nodes);
  const check=async name=>{
    await frames();
    await capture(name+".png");
    assert.deepEqual(await panel.evaluate(root=>{
      const problems=[];
      for(const e of root.querySelectorAll("nav,button,label,select,footer,.bp-review,.bp-review-item,.bp-review-edit,.document-tool-detail")){
        if(e.clientWidth && e.scrollWidth>e.clientWidth+2)problems.push([e.tagName,e.className,e.clientWidth,e.scrollWidth]);
      }
      return problems;
    }),[],name);
  };
  const open=async()=>{
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
    await panel.locator('[data-tool="proof"]').click();
    await word.waitFor();
  };
  const title=async text=>panel.locator("mark").filter({hasText:text}).waitFor();
  const apply=async()=>{
    await panel.locator("[data-apply]:enabled").click();
    await panel.waitFor({state:"detached"});
  };
  try{
    const doc=await PDFDocument.create();
    for(let i=0;i<6;i++)doc.addPage([420,520]).drawText("Test "+(i+1));
    const engine=new PdfEngine();await engine.open(await doc.save());
    const top=makeNode("Chpater 1",1);
    const child=makeNode("Chpater 2，，资料",2,top.id);
    child.target={kind:"dest",page:2,mode:"XYZ",args:[25,377,1.5],named:"A.methods"};
    child.bold=true;child.color="#147853";
    const before=[top,child,makeNode("Chpater 3",3),makeNode("结果。。附表",4),
      makeNode("信\uFFFD与  数据",5),makeNode("Résumé / PDF 2.0",6)];
    const bytes=await engine.save({nodes:before});
    const base=path.join(out,"proof.pdf");
    fs.writeFileSync(base,bytes);
    await h.openPDF(base);
    const original=await current();
    await open();
    const english=await field("dictionary").locator('[value="en-US"]').count();
    if(english){
      if(await field("dictionary").inputValue()!=="en-US")await field("dictionary").selectOption("en-US");
      await title("Chpater");
      await op("suggest").filter({hasText:"Chapter"}).first().click();
      assert.equal(await edit.inputValue(),"Chapter");
      await check("proof-local");
      await edit.fill("Part");await edit.press("Enter");
      assert.equal(await word.innerText(),"Chpater");
      await op("suggest").filter({hasText:"Chapter"}).first().click();
      await op("replace-all").click();
      await title("，，");
      await op("ignore").click();
      await title("。。");
      await op("prev").click();await op("prev").click();
      await op("restore").click();
      await title("，，");
      await op("replace").click();
      await title("。。");
      await check("proof-staged");
      await op("list").click();
      const queue=panel.locator(".bp-review-queue");
      await queue.locator("select").selectOption("done");
      assert.equal(await op("jump").count(),4);
      await queue.locator("input").fill("Part");
      assert.equal(await op("jump").count(),1);
      await check("proof-list");
      await op("jump").click();
      assert.equal(await panel.locator(".bp-review-title ins").innerText(),"Part");
      await op("list").click();await op("list").click();
      await panel.locator('[data-tool="organize"]').click();
      await panel.locator('[data-tool="proof"]').click();
      await panel.locator(".bp-review-title ins").waitFor();
      assert.equal(await panel.locator(".bp-review-title ins").innerText(),"Part");
      assert.deepEqual((await current()).map(n=>n.title),original.map(n=>n.title));
      await apply();
      assert.deepEqual((await current()).slice(0,3).map(n=>n.title),["Part 1","Chapter 2，资料","Chapter 3"]);
      await page.keyboard.press("Control+z");
      await page.waitForFunction(async()=>(await import("./app.mjs")).S.nodes[0].title==="Chpater 1");
      assert.deepEqual((await current()).map(n=>n.title),original.map(n=>n.title));
      await page.keyboard.press("Control+y");
      await page.waitForFunction(async()=>(await import("./app.mjs")).S.nodes[0].title==="Part 1");
      await open();
    }
    await field("dictionary").selectOption("");
    await title(english?"。。":"，，");
    await op("replace").click();
    if(!english){await title("。。");await op("replace").click();}
    await word.filter({hasText:"\uFFFD"}).waitFor();
    await edit.fill("息");
    await edit.press("Enter");
    await op("replace").click();
    await check("proof-typography");
    await apply();
    assert.deepEqual((await current()).slice(3,5).map(n=>n.title),["结果。附表","信息与数据"]);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(820,600));
    await page.evaluate(async()=>{
      (await import("./i18n.mjs")).setLanguage("en");
      (await import("./appearance.mjs")).applyAppearance({theme:"dark",palette:"mulberry"});
    });
    await page.keyboard.press("Control+z");
    await open();
    await field("dictionary").selectOption("");
    await title(english?"。。":"，，");
    await check("proof-dark");
    await op("list").click();await check("proof-list-dark");await op("list").click();
    await op("ignore").click();await op("reset").click();
    await panel.locator("[data-close]").click();
    await page.keyboard.press("Control+y");
    await page.waitForFunction(async()=>(await import("./app.mjs")).S.nodes[4].title==="信息与数据");
    const output=path.join(out,"reviewed-"+Date.now()+".pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},output);
    await page.keyboard.press("Control+Shift+s");
    for(let i=0;i<600&&!fs.existsSync(output);++i)await new Promise(r=>setTimeout(r,100));
    const saved=(await new PdfEngine().open(fs.readFileSync(output))).nodes;
    assert.deepEqual(saved.map(n=>n.title),(await current()).map(n=>n.title));
    assert.equal(saved[1].target.named,"A.methods");
    assert.deepEqual(saved[1].target.args,child.target.args);
    assert.equal(saved[1].parent,saved[0].id);
    assert.equal(saved[1].bold,true);
    assert.equal(saved[1].color,original[1].color);
    assert.deepEqual(fs.readFileSync(base),Buffer.from(bytes));
    assert.deepEqual(errors,[]);
    console.log("PASS review, undo/redo, save, reopen, named destination. English spelling",Boolean(english));
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(errors,await panel.locator("footer,.bp-review-nav").allTextContents().catch(()=>[]));
    throw e;
  }finally{await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
