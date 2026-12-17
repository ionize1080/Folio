// Check the visible settings, preview and exported destinations together.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");

(async()=>{
  const {app,page,out,frames,capture,errors,openPDF,close}=await require("./ui-audit-support.cjs")("contents-3000");
  page.setDefaultTimeout(45000);
  const d=page.locator(".bookmark-panel");
  const field=k=>d.locator('[data-field="'+k+'"]');
  const section=k=>d.locator('details[data-section="'+k+'"] > summary').click();
  const status=()=>d.locator('[role="status"]').innerText();
  const applied=async()=>{
    await page.waitForFunction(()=>!document.querySelector(".bookmark-panel [data-apply]")?.disabled);
    await d.locator(".bp-sheet img").evaluate(img=>img.decode());
    await frames();
  };
  async function check(label) {
    await frames();
    const issues=await d.evaluate(dialog=>{
      const problem=[];
      for(const el of dialog.querySelectorAll("details,.bp-fields,.bp-subgrid,summary,.document-tool-detail,nav,footer,button,label,select")) {
        if(!el.clientWidth)continue;
        if(el.scrollWidth>el.clientWidth+3)problem.push([el.className,el.dataset.field,el.scrollWidth,el.clientWidth]);
      }
      const box=dialog.getBoundingClientRect();
      if(box.top<0 || box.bottom>innerHeight || box.left<0 || box.right>innerWidth)problem.push(box);
      return problem;
    });
    await capture(label+".png");
    assert.deepEqual(issues,[],label);
  }
  try{
    const {PDFDocument}=await import("../src/vendor/pdf-lib.js");
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const {makeNode}=await import("../src/model.mjs");
    const seed=await PDFDocument.create();
    for(let i=0;i<7;i++)seed.addPage([352,540]).drawText("Part "+(i+1),{x:30,y:475,size:21});
    const engine=new PdfEngine();
    await engine.open(await seed.save());
    const marks=[];
    for (let i=1;i<=7;i++) {
      const main=makeNode("城市漫步   "+i,i);
      main.bold=true;
      main.color="#2c5263";
      marks.push(main);
      for (let k=1;k<=5;k++){
        const row=makeNode("Section "+i+"."+k+"    Waterfront and public transport",i,main.id);
        marks.push(row,makeNode("交通换乘与无障碍通道",i,row.id));
      }
    }
    const file=path.join(out,"routes.pdf"),copy=path.join(out,"index.pdf");
    fs.writeFileSync(file,await engine.save({nodes:marks}));
    const before=fs.readFileSync(file);
    await openPDF(file);
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
    await d.locator('[data-tool="toc"]').click();
    await field("position").selectOption("end");
    assert.equal(await field("insertAt").isVisible(),false);
    await field("title").fill("滨水交通指南");
    await field("minLevel").fill("3");
    await field("depth").fill("2");
    await d.locator("[data-preview]").click();
    assert.ok(await d.locator("[data-apply]").isDisabled());
    await field("minLevel").fill("1");
    await field("depth").fill("0");
    await section("paper");
    await field("paper").selectOption("custom");
    await field("units").selectOption("in");
    assert.ok(Math.abs(+(await field("width").inputValue())-210/25.4)<.001);
    await field("width").fill("6");
    await field("height").fill("9");
    await field("orientation").selectOption("landscape");
    await field("equalMargins").check();
    await field("marginTop").fill("0.5");
    for (const k of ["marginBottom","marginLeft","marginRight"]) {
      assert.equal(await field(k).inputValue(),"0.5");
      assert.ok(await field(k).isDisabled());
    }
    await field("units").selectOption("mm");
    assert.equal(await field("marginTop").inputValue(),"12.7");
    await field("marginTop").scrollIntoViewIfNeeded();
    await check("paper");
    await section("paper");
    await section("text");
    await field("theme").selectOption("cool");
    await field("titleAlign").selectOption("center");
    await field("styleSize").fill("26");
    await field("stylePart").selectOption("level2");
    await field("styleFont").selectOption("serif");
    await field("styleSize").fill("13");
    await field("styleItalic").check();
    await field("stylePart").selectOption("title");
    assert.equal(await field("styleSize").inputValue(),"26");
    await field("stylePart").selectOption("level2");
    assert.equal(await field("styleFont").inputValue(),"serif");
    await field("repeatTitle").uncheck();
    await field("compactSpaces").uncheck();
    await d.locator("[data-preview]").click();
    await applied();
    await field("styleFont").scrollIntoViewIfNeeded();
    await check("hierarchy");
    assert.ok(await field("styleFont").locator("optgroup option").count()>0);
    const firstPreview=await d.locator(".bp-paper img").getAttribute("src");
    await d.locator(".bp-sheet button").nth(2).click();
    assert.ok(await d.locator(".bp-paper img.enlarged").isVisible());
    await d.locator(".bp-sheet button").nth(2).click();
    await d.locator(".bp-sheet button").nth(1).click();
    await applied();
    assert.notEqual(await d.locator(".bp-paper img").getAttribute("src"),firstPreview);
    await section("text");
    await section("labels");
    await field("labelPrefix").fill("Guide-");
    await field("numberStyle").selectOption("R");
    await field("numberStart").fill("3");
    await field("labelMode").selectOption("physical");
    await field("leaderStyle").selectOption("dashes");
    await applied();
    await field("numberStart").scrollIntoViewIfNeeded();
    await check("page-labels");
    await page.evaluate(async()=>{
      (await import("./i18n.mjs")).setLanguage("en");
      (await import("./appearance.mjs")).applyAppearance({theme:"dark",palette:"mulberry"});
    });
    await check("en-dark");
    await app.evaluate(({dialog},filePath)=>{
      dialog.showSaveDialog=async()=>({canceled:false,filePath});
    },copy);
    await d.locator("[data-apply]").click();
    await d.waitFor({state:"detached"});
    const data=fs.readFileSync(copy),report=await new PdfEngine().open(data);
    assert.equal(report.nodes.length,marks.length+1);
    assert.equal(report.nodes[0].target.page,8);
    assert.equal(report.nodes[1].target.page,1);
    assert.equal(report.nodes.at(-1).target.page,7);
    const doc=await PDFDocument.load(data);
    assert.ok(doc.getPageCount()>9);
    assert.deepEqual(doc.getPage(7).getSize(),{width:648,height:432});
    assert.equal(doc.getPage(0).getWidth(),352);
    assert.deepEqual(fs.readFileSync(file),before);
    assert.deepEqual(errors,[]);
    console.log("PASS contents preview, hierarchy styles, conversion, navigation and appended PDF",doc.getPageCount());
  }catch(e){
    console.error(await status().catch(()=>"closed"),errors);
    await capture("failure.png").catch(()=>{});
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
