// Exercise the actual search worker, the attributes popover and reversible pruning.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");

(async()=>{
  const h=await require("./ui-audit-support.cjs")("bookmark-filter-3000");
  const {app,page,out,capture,frames,errors}=h;
  page.setDefaultTimeout(16000);
  const {PDFDocument,PDFName,PDFString}=await import("../src/vendor/pdf-lib.js");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  const {makeNode}=await import("../src/model.mjs");
  try {
    const pdf=await PDFDocument.create();
    for(let i=1;i<=6;i++)pdf.addPage([420,590]).drawText("Chapter "+i,{x:80,y:445});
    const engine=new PdfEngine();
    await engine.open(await pdf.save());
    const a=makeNode("Part A"), b=makeNode("Part B",4);
    const first=makeNode("Section 1",2,a.id), second=makeNode("Section 2",3,a.id), third=makeNode("Section 3",5,b.id);
    first.bold=true; first.color="#336699";
    third.bold=true; third.italic=true; third.color="#336699";
    second.target={kind:"dest",page:3,mode:"Fit",args:[]};
    const nodes=[a,first,makeNode("Memo",2,first.id),second,b,third,makeNode("Note",5,third.id),makeNode("Website")];
    const raw=await PDFDocument.load(await engine.save({nodes}));
    const root=raw.catalog.lookup(PDFName.of("Outlines")),last=root.lookup(PDFName.of("Last"));
    last.delete(PDFName.of("Dest"));
    last.set(PDFName.of("A"),raw.context.obj({S:"URI",URI:PDFString.of("https://example.org/manual")}));
    const file=path.join(out,"chapters.pdf"), bytes=await raw.save();
    fs.writeFileSync(file,bytes);
    await h.openPDF(file);
    await page.evaluate(async()=>{window.outlineState=(await import("./app.mjs")).S;});
    await page.locator('[data-sidebar-tab="bookmarks"]').click();
    const popup=page.locator("#bookmark-filter-settings");
    const show=async()=>{
      if(!await popup.evaluate(e=>e.open))await popup.locator("summary").click();
    };
    const count=async n=>{
      await page.waitForFunction(n=>!document.querySelector("#filter-select").disabled &&
        document.querySelectorAll(".tree-row.filter-match").length===n,n);
    };
    const state=()=>page.evaluate(()=>window.outlineState.nodes.map(n=>[n.title,window.outlineState.index.get(n.parent)?.title]));
    const baseline=await state();
    assert.equal(baseline.length,8);
    await show();
    await page.locator("#filter-action").click();
    await page.getByRole("option",{name:"网址或邮件",exact:true}).click();
    await count(1);
    assert.equal(await page.locator(".tree-row.filter-match .title").innerText(),"Website");
    await page.selectOption("#filter-action","local");
    await page.selectOption("#filter-view","Fit");await count(1);
    assert.equal(await page.locator(".tree-row.filter-match .title").innerText(),"Section 2");
    await page.selectOption("#filter-view","");
    await page.fill("#filter-levels","2-1");
    await page.waitForFunction(()=>document.querySelector("#filter-count").classList.contains("error"));
    assert(await page.isDisabled("#filter-remove"));
    await page.fill("#filter-levels","2");
    await page.selectOption("#filter-children","parent");
    await page.selectOption("#filter-style","bold");
    await page.fill("#filter-color","#369");await count(2);
    await page.click("#filter-close");
    await page.locator("#filter").fill("Section");
    await count(2);
    assert.equal(await page.locator(".tree-row").count(),4);
    await page.click("#filter-select");
    assert.deepEqual(await page.evaluate(()=>[...window.outlineState.selected].map(id=>window.outlineState.index.get(id).title)),["Section 1","Section 3"]);
    await show();
    for (const [lang,dark,w,h] of [["zh-Hans",false,1140,830],["en",true,800,620],["zh-Hant",false,800,650]]) {
      await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setSize(...size),[w,h]);
      await page.evaluate(async({lang,dark})=>{
        (await import("./i18n.mjs")).setLanguage(lang);
        (await import("./appearance.mjs")).applyAppearance({theme:dark?"dark":"light",palette:"cobalt"});
      },{lang,dark});
      await frames();await show();
      const stats=await popup.locator(".filter-options").evaluate(e=>{
        const r=e.getBoundingClientRect(),f=e.querySelector(".filter-controls").getBoundingClientRect();
        const swatch=e.querySelector("#filter-color").getBoundingClientRect();
        const aligned=[...e.querySelectorAll("select")].every(q=>Math.abs(q.getBoundingClientRect().right-swatch.right)<1);
        return {x:e.scrollWidth-e.clientWidth,aligned,visible:r.top>0&&r.bottom<=innerHeight+1,
          actions:f.top>=r.top&&f.bottom<=r.bottom+1,height:r.height,width:r.width};
      });
      console.log(lang,stats);
      assert(stats.visible && stats.actions && stats.aligned && stats.x<=1);
      await capture("filter-"+lang+".png");
    }
    await page.click("#filter-remove");
    await page.locator("#filter-remove-apply").waitFor();
    assert.equal(await page.locator(".filter-remove-preview>div").count(),2);
    await capture("retain.png");
    const apply=async n=>{
      await page.click("#filter-remove-apply");
      await page.waitForFunction(n=>window.outlineState.nodes.length===n,n);
      await page.waitForFunction(()=>document.querySelector(".filter-actions").hidden);
    };
    await apply(6);
    assert.deepEqual((await state()).filter(([s])=>["Memo","Note"].includes(s)),[["Memo","Part A"],["Note","Part B"]]);
    const undo=async()=>{
      await page.locator("#tree").focus();
      await page.keyboard.press("Control+z");
      await page.waitForFunction(()=>window.outlineState.nodes.length===8);
      assert.deepEqual(await state(),baseline);
    };
    await undo();
    await show();await page.fill("#filter-levels","2");await count(3);
    await page.click("#filter-remove");await page.check("#filter-remove-branch");
    await apply(3);
    assert.deepEqual((await state()).map(([s])=>s),["Part A","Part B","Website"]);
    await undo();
    assert.deepEqual(fs.readFileSync(file),Buffer.from(bytes));
    assert.deepEqual(errors,[]);
    console.log("PASS compound filters, actions, ancestor paths, level deletion, branch deletion and undo");
  } catch(e) {
    await capture("failure.png").catch(()=>{});
    console.error(e.message?.slice(0,300),errors);
    throw e;
  } finally {await h.close();}
})().catch(e=>{console.error(e.stack?.slice(-400));process.exitCode=1;});
