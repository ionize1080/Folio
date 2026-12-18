const assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs");

(async()=>{
  const {app,page,out,openPDF,frames,capture,errors,close}=await require("./ui-audit-support.cjs")("bookmark-presets-3000");
  const {PDFDocument,PDFName,PDFString}=await import("../src/vendor/pdf-lib.js");
  const {PdfEngine}=await import("../src/pdf-core.mjs");
  const doc=await PDFDocument.create(),file=path.join(out,"Report.pdf"),saved=path.join(out,"Copy-"+Date.now()+".pdf");
  for(const text of ["Alpha","Beta"]){
    const p=doc.addPage([480,640]);
    p.drawText(text,{x:40,y:520});p.drawText("Second line",{x:40,y:435});
  }
  doc.catalog.set(PDFName.of("PageLabels"),doc.context.obj({Nums:[0,{S:"r",P:PDFString.of("p-")}]}));
  const original=Buffer.from(await doc.save());
  fs.writeFileSync(file,original);
  const json=path.join(out,"templates.json");
  const preset=page.locator("#bookmark-presets"),buttons=preset.locator("#qm-buttons button");
  const el=id=>page.locator("#qm-"+id),manage=async()=>{await el("manage").click();await el("editor").waitFor();};
  const state=()=>page.evaluate(()=>current.nodes.map(n=>({title:n.title,parent:n.parent,id:n.id,page:n.target.page,mode:n.target.mode,color:n.color,bold:n.bold,italic:n.italic})));
  const fit=async()=>{
    await frames();
    const issues=await page.evaluate(()=>[...document.querySelectorAll(".tree-tools,#bookmark-presets,.qm-head,#qm-editor,.qm-form,.qm-move,.qm-color,#modal[open]")]
      .filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2).map(n=>[n.id||n.className,n.scrollWidth,n.clientWidth]));
    assert.deepEqual(issues,[]);
  };
  try{
    await page.evaluate(async()=>{
      window.current=(await import("./app.mjs")).S;
      const key="folio-settings",newValue=JSON.stringify({...JSON.parse(localStorage.getItem(key)||"{}"),saveSummary:false,protect:true});
      localStorage.setItem(key,newValue);dispatchEvent(new StorageEvent("storage",{key,newValue}));
    });
    await openPDF(file);
    await page.locator(".tree-preset-btn").click();await preset.waitFor();
    await buttons.nth(1).click();
    await page.waitForFunction(()=>current.nodes.length===1);
    assert.equal((await state())[0].title,"Alpha");
    assert.equal(await page.locator(".inline-name").count(),0);
    await page.evaluate(()=>{
      const n=[...document.querySelectorAll(".pdf-page .textLayer span")].find(n=>n.textContent==="Alpha").firstChild;
      const r=document.createRange();r.setStart(n,1);r.setEnd(n,4);const s=getSelection();s.removeAllRanges();s.addRange(r);
    });
    await buttons.nth(2).click();
    assert.equal((await state())[1].title,"lph");
    await manage();
    await el("add").click();
    await el("pattern").fill("{filename} · {label} / {pages} · {text}");
    await el("zoom").selectOption("FitH");await el("style").selectOption("both");
    await el("place").selectOption("child");
    await el("tinted").check();
    await el("color").evaluate(node=>{node.value="#9b2233";node.dispatchEvent(new Event("input",{bubbles:true}));});
    await el("up").click();
    await el("example").filter({hasText:"Report · p-i / 2 · Alpha"}).waitFor();
    await fit();await capture("manage.png");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({filePath,canceled:false});},json);
    await el("export").click();await el("status").filter({hasText:"已导出"}).waitFor();
    assert(!/Alpha|Report|lph/.test(fs.readFileSync(json,"utf8")));
    await el("default").click();
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},json);
    await el("load").click();await el("status").filter({hasText:"已合并 1"}).waitFor();
    await el("save").click();
    const num=page.locator("#page-number");await num.fill("2");await num.press("Enter");
    await page.waitForFunction(()=>current.page===2&&!current.busy);
    await buttons.last().click();
    await page.waitForFunction(()=>current.nodes.length===3);
    const nodes=await state();
    assert.deepEqual(nodes[2],{title:"Report · p-ii / 2 · Beta",parent:nodes[1].id,id:nodes[2].id,page:2,
      mode:"FitH",color:"#9b2233",bold:true,italic:true});
    await fit();await capture("used.png");
    await page.keyboard.press("Control+z");
    await page.waitForFunction(()=>current.nodes.length===2);
    await page.keyboard.press("Control+y");
    await page.waitForFunction(()=>current.nodes.length===3);
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({filePath,canceled:false});},saved);
    await page.keyboard.press("Control+s");await page.waitForFunction(()=>!current.busy&&!current.dirty);
    const info=await new PdfEngine().open(fs.readFileSync(saved));
    assert.equal(info.nodes[2].target.page,2);
    assert.equal(info.nodes[2].target.mode,"FitH");
    assert.equal(info.nodes[2].title,nodes[2].title);
    assert(info.nodes[2].bold&&info.nodes[2].italic);
    assert.deepEqual(fs.readFileSync(file),original);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,600));
    for(const lang of ["en","zh-Hant"]){
      await page.evaluate(async lang=>{
        (await import("./i18n.mjs")).setLanguage(lang);
        (await import("./appearance.mjs")).applyAppearance({theme:lang==="en"?"dark":"light"});
        document.documentElement.style.setProperty("--sidebar","220px");
      },lang);
      await fit();await capture("sidebar-"+lang+".png");
      await manage();await fit();await capture("templates-"+lang+".png");
      assert(await el("export").evaluate(b=>b.getBoundingClientRect().bottom<=document.querySelector("#modal-footer").getBoundingClientRect().top));
      if(lang==="en"){
        const chrome=await page.locator(".qm-form").evaluate(el=>{
          const copy=el.cloneNode(true);copy.querySelector("#qm-example").remove();return copy.textContent;
        });
        assert.doesNotMatch(chrome,/[\u4e00-\u9fff]/);
        assert.equal(await el("example").innerText(),"第 2 页");
        assert.equal(await buttons.nth(1).innerText(),"First line");
      }
      await page.keyboard.press("Escape");
    }
    assert.deepEqual(errors,[]);
    console.log("PASS bookmark templates, first line, selected substring, labels, import, colors, history and cold save");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(await page.evaluate(()=>[document.querySelector("#toast").textContent,document.querySelector("#modal-error")?.textContent,document.querySelector("#qm-status")?.textContent]),errors);
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
