// Pair a mixed folder using native pickers, the exchange worker and the PDF writer.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");

(async()=>{
  const {app,page,out,frames,errors,openPDF,close}=await require("./ui-audit-support.cjs")("bookmark-pairs-3000");
  const {PDFDocument,PDFName,PDFString}=await import("../src/vendor/pdf-lib.js");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  const {writeXChange}=await import("../src/bookmark-xchange.mjs");
  const {writeBookmarkCSV}=await import("../src/bookmark-csv.mjs");
  const {makeNode}=await import("../src/model.mjs");
  const dir=fs.mkdtempSync(path.join(out,"pairs-"));
  const pdf=path.join(dir,"PDF"), data=path.join(dir,"Index"), dest=path.join(dir,"Delivery");
  for (const folder of [pdf,data,dest]) fs.mkdirSync(path.join(folder,"Part 2"),{recursive:true});
  const q=selector=>page.locator(selector);
  const open=async()=>{
    await q("#ribbon-tab-bookmarks").click();
    await q('[data-ribbon-command="exchange"]').first().click();
    await q("#import-pairs").click();
    await q("#pair-browse").waitFor();
  };
  const pick=files=>app.evaluate(({dialog},files)=>{
    dialog.showOpenDialog=async(_w,options)=>{
      if (!options.properties.includes("openDirectory")) throw Error("Expected folders");
      const next=files.shift();
      return next?{canceled:false,filePaths:[next]}:{canceled:true,filePaths:[]};
    };
  },files);
  const row=name=>q("#pair-list tr").filter({has:q("strong").filter({hasText:name})}).first();
  const shot=async name=>{
    await frames();
    await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
    await q("#modal").screenshot({path:path.join(out,name+".png"),scale:"css"});
    const overflow=await q("#modal").evaluate(dialog=>{
      const sel=".pair-folders,.pair-settings,.bx-pairs,.pair-list,button,label,#modal-footer,#pair-status";
      return [...dialog.querySelectorAll(sel)].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+3)
        .map(el=>[el.className||el.id,el.scrollWidth,el.clientWidth]);
    });
    assert.deepEqual(overflow,[]);
  };
  try {
    const doc=await PDFDocument.create();
    for (let i=0;i<3;i++) doc.addPage([420,600]).drawText("Volume "+i);
    doc.catalog.set(PDFName.of("PageLabels"),doc.context.obj({Nums:[0,{S:"r"}]}));
    doc.catalog.set(PDFName.of("Dests"),doc.context.obj({Location:[doc.getPage(1).ref,"FitH",350]}));
    const engine=new PdfEngine();
    await engine.open(await doc.save());
    const source=await engine.save({nodes:[makeNode("Original",3)]});
    const names=["Book 2","Book 10","Catalog","Missing","Outside","Review","Map","Part 2/Book 2"];
    for(const name of names) fs.writeFileSync(path.join(pdf,name+".pdf"),source);
    doc.catalog.set(PDFName.of("Perms"),doc.context.obj({DocMDP:doc.context.register(
      doc.context.obj({Type:"Sig",ByteRange:[0,2,3,4],Contents:PDFString.of("x")}))}));
    fs.writeFileSync(path.join(pdf,"Signed.pdf"),await doc.save());
    const top=makeNode("Chapter 1",1);top.open=false;top.italic=true;top.color="#72A5F3";
    const child=makeNode("图表 二",2,top.id);
    child.target={kind:"dest",page:2,mode:"FitR",args:[12,32,240.3367,371],named:"Tables"};
    const list=[top,child];
    fs.writeFileSync(path.join(data,"book 2.TXT"),Buffer.from("\ufeff第一章\t1\r\n  附录\t2","utf16le"));
    fs.writeFileSync(path.join(data,"Map.xml"),(await import("../src/bookmark-xml.mjs")).writeBookmarkXML(list));
    fs.writeFileSync(path.join(data,"Book 10.csv"),writeBookmarkCSV(list));
    fs.writeFileSync(path.join(data,"Book 10.txt"),"Alternative\t1");
    fs.writeFileSync(path.join(data,"Catalog.json"),JSON.stringify({format:"folio-outline/1",nodes:list}));
    fs.writeFileSync(path.join(data,"Part 2","Book 2.xcbkm"),await writeXChange(list));
    fs.writeFileSync(path.join(data,"Review.txt"),"Not a valid row\nReview\t2");
    fs.writeFileSync(path.join(data,"Signed.txt"),"Signed\t1");
    fs.writeFileSync(path.join(data,"Outside.txt"),"After\t4");
    const damaged=path.join(pdf,"Index repair.pdf");
    const script="import runpy,sys; f=runpy.run_path('tests/xref-recovery-2120.py'); f['Path'](sys.argv[1]).write_bytes(f['damage'](f['fixture'](),0))";
    require("node:child_process").execFileSync(process.env.FOLIO_PYTHON||path.resolve("native/runtime/python.exe"),
      ["-c",script,damaged],{windowsHide:true});
    const original=fs.readFileSync(damaged);
    fs.writeFileSync(path.join(data,"Index repair.txt"),"New index\t3");
    await openPDF(path.join(pdf,"Book 2.pdf"));
    await open();
    await shot("empty");
    await pick([pdf,data,null,dest]);
    await q("#pair-separate").check();await q("#pair-tree").check();
    await q("#pair-browse").click();
    await q("#pair-save:enabled").waitFor();
    assert.equal(await q("#pair-list tr").count(),10);
    assert.equal(await q("#pair-list input:checked").count(),4);
    assert.match(await row("Signed").innerText(),/签名/);
    assert.match(await row("Missing").innerText(),/未匹配/);
    assert.match(await row("Outside").innerText(),/越界/);
    assert.match(await row("Review").innerText(),/无法解析/);
    assert.match(await row("Part 2").innerText(),/→ Book 2 \(2\).pdf/);
    await q("#pair-offset").fill("-1");
    await q("#pair-offset").blur();
    assert.equal(await row("Outside").locator("input").isChecked(),true);
    await q("#pair-offset").fill("0.5");
    assert.equal(await q("#pair-save").isDisabled(),true);
    await q("#pair-offset").fill("0");
    await q("#pair-list select").selectOption({label:"Book 10.csv"});
    await q("#pair-save:enabled").waitFor();
    assert.equal(await q("#pair-list input:checked").count(),5);
    await row("Index repair").locator("td:nth-child(4) button").click();
    await q("#pair-save:enabled").waitFor();
    assert.match(await row("Index repair").innerText(),/修复已验证/);
    assert.equal(await row("Index repair").locator("input").isChecked(),false);
    await row("Index repair").locator("input").check();
    await q("#pair-show").check();
    await shot("review");
    await row("Catalog").locator("button").click();
    await q("#pair-detail .pair-sample").last().waitFor();
    assert.match(await q("#pair-detail").innerText(),/图表 二.*\n?.*FitR/);
    await shot("detail");
    await q("#pair-back").click();
    await q("#pair-save").click();
    await q("#pair-save:enabled").waitFor();
    assert.deepEqual(fs.readdirSync(dest),["Part 2"]);
    await q("#pair-save").click();
    await q("#modal").waitFor({state:"hidden"});
    const copies=path.join(dest,"已导入书签");
    assert.deepEqual(fs.readdirSync(copies).sort(),["Book 2","Book 2 (2)","Book 10","Catalog","Index repair","Map"].map(n=>n+".pdf").sort());
    for (const name of fs.readdirSync(copies)) {
      const e=new PdfEngine();
      const {nodes,pageCount}=await e.open(fs.readFileSync(path.join(copies,name)));
      assert.equal(pageCount,3);
      assert.equal(nodes.length,3);
      if(name==="Index repair.pdf"){
        assert.deepEqual(nodes.map(n=>n.title),["First chapter","Notes","New index"]);
        assert.equal(nodes[2].target.page,3);
        assert.deepEqual(fs.readFileSync(damaged),original);
        continue;
      }
      assert.equal(nodes[0].title,"Original");
      assert.equal(nodes[1].title,name==="Book 2.pdf"?"第一章":"Chapter 1");
      assert.equal(nodes[2].parent,nodes[1].id);
      assert.equal(nodes[2].target.page,2);
      if(name!=="Book 2.pdf"){
        assert.equal(nodes[1].open,false);
        assert.equal(nodes[1].italic,true);
        assert.equal(nodes[1].color.toUpperCase(),"#72A5F3");
        assert.deepEqual(nodes[2].target.args,child.target.args);
      }
      assert.equal(e.doc.catalog.get(PDFName.of("PageMode")),PDFName.of("UseOutlines"));
    }
    for (const name of names) assert.deepEqual(fs.readFileSync(path.join(pdf,name+".pdf")),Buffer.from(source));
    const batch=path.join(dir,"Control"),target=path.join(dir,"Result");
    fs.mkdirSync(batch);fs.mkdirSync(target);
    fs.writeFileSync(path.join(batch,"A.pdf"),source);
    fs.writeFileSync(path.join(batch,"A.txt"),"First;plabel:iii;bold;close\n  Second;@Location;italic");
    await pick([batch,target]);await open();await q("#pair-browse").click();
    await q("#pair-txt:enabled").waitFor();
    await q("#pair-txt").selectOption("semicolon");
    await q("#pair-save:enabled").waitFor();
    assert.equal(await q("#pair-list input:checked").count(),1);
    await shot("control-file");
    await q("#pair-save").click();await q("#modal").waitFor({state:"hidden"});
    const reopened=await new PdfEngine().open(fs.readFileSync(path.join(target,"已导入书签","A.pdf")));
    assert.deepEqual(reopened.nodes.map(n=>n.target.page),[3,3,2]);
    assert.deepEqual(reopened.nodes[2].target.args,[350]);
    assert.equal(reopened.nodes[2].parent,reopened.nodes[1].id);
    assert.equal(reopened.nodes[1].bold&&reopened.nodes[2].italic,true);
    assert.equal(reopened.nodes[1].open,false);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    for (const language of ["en","zh-Hant"]) {
      await page.evaluate(async lang=>{
        (await import("./i18n.mjs")).setLanguage(lang);
        (await import("./appearance.mjs")).applyAppearance({theme:lang==="en"?"dark":"light",palette:"mulberry"});
      },language);
      await pick([pdf,data]);
      await open();
      await q("#pair-separate").check();await q("#pair-tree").check();
      await q("#pair-browse").click();
      await q("#pair-save:enabled").waitFor();
      await shot("compact-"+language);
      if(language==="en"){
        const ui=await q("#modal").evaluate(d=>[...d.querySelectorAll("th,button,label,#pair-status,td:nth-child(4),.pair-status small")]
          .filter(e=>e.clientWidth&&/[\u4e00-\u9fff]/.test(e.innerText)).map(e=>e.innerText));
        assert.deepEqual(ui,[]);
      }
      await q("#pair-back").click();
      await q("#xchg-range").waitFor();
      await q("#modal-close").click();
    }
    assert.deepEqual(errors,[]);
    console.log("PASS batch import, UTF-16, CSV, Folio JSON, XChange, nested matches, review, cancel, reopen, three locales");
  } catch(e){
    await q("#modal").screenshot({path:path.join(out,"failure.png"),timeout:2000}).catch(()=>{});
    console.error(errors,await q("#pair-status").allTextContents(),await q("#pair-list").allTextContents());
    throw e;
  } finally {await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
