// Write a disposable set, move the complete folder and follow a GoToR through the UI.
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs");
(async()=>{
  const h=await require("./ui-audit-support.cjs")("bookmark-binding-3000");
  const {app,page,out,openPDF,capture,frames,errors,close}=h;
  page.setDefaultTimeout(25000);
  const panel=page.locator(".bookmark-panel");
  const field=k=>panel.locator('[data-field="'+k+'"]');
  const apply=panel.locator("[data-apply]");
  const items=panel.locator(".bp-bundle ol li");
  const inspect=async()=>{
    await panel.locator("[data-preview]").click();
    await panel.locator("[data-apply]:enabled").waitFor();
    await frames();
  };
  const check=async name=>{
    await frames();
    await capture(name+".png");
    if (name!=="binding-empty") {
      const notice=panel.locator(".bp-note");
      await notice.waitFor({state:"visible"});
      assert.ok(await notice.evaluate(el=>{
        const rect=el.getBoundingClientRect();
        const bounds=el.closest("dialog").querySelector("footer").getBoundingClientRect();
        return rect.top>=0 && rect.bottom<=bounds.top+1 && rect.width>0 &&
          el.clientHeight>=el.scrollHeight-1;
      }),"summary must be visible above the buttons");
    }
    const issues=await panel.evaluate(root=>[...root.querySelectorAll(
      ".bp-fields,.bp-subgrid,.bp-bundle li,.bp-bundle button,.bp-files-head,footer,label,nav")]
      .filter(el=>el.clientWidth>0 && el.scrollWidth>el.clientWidth+3)
      .map(el=>[el.tagName,el.className,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(issues,[]);
  };
  const open=async()=>{
    await page.locator("#ribbon-tab-bookmarks").click();
    await page.locator('[data-ribbon-command="bookmark-tools"]').first().click();
    await panel.locator('[data-tool="binding"]').click();
    await field("bindingTitle").waitFor();
  };
  try{
    const {PDFDocument,PDFName,PDFString}=await import("../src/vendor/pdf-lib.js");
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const {makeNode}=await import("../src/model.mjs");
    const dir=fs.mkdtempSync(path.join(out,"nav-"));
    const source=path.join(dir,"卷册"), extra=path.join(dir,"补充"), dest=path.join(dir,"Delivery");
    [source,extra,dest].forEach(p=>fs.mkdirSync(p));
    const create=async (label,signed=false)=>{
      const doc=await PDFDocument.create();
      doc.addPage([410,520]).drawText(label,{x:50,y:430});
      doc.addPage([410,520]).drawText("Other page");
      if(signed){
        const value=doc.context.register(doc.context.obj({Type:"Sig",ByteRange:[0,1,3,4],Contents:PDFString.of("x")}));
        const field=doc.context.register(doc.context.obj({FT:"Sig",T:PDFString.of("Sign"),V:value}));
        doc.catalog.set(PDFName.of("AcroForm"),doc.context.obj({Fields:[field]}));
        return doc.save();
      }
      const engine=new PdfEngine();
      await engine.open(await doc.save());
      return engine.save({nodes:[makeNode(label+" chapter",2)]});
    };
    const book=path.join(source,"Guide 2.pdf"), end=path.join(source,"Guide 10.pdf");
    const alt=path.join(extra,"Guide 2.pdf"), signed=path.join(extra,"Signed.pdf");
    const fixtures=[book,end,alt,signed];
    const bytes=[await create("Opening"),await create("Maps"),await create("Photos"),await create("Seal",true)];
    fixtures.forEach((file,i)=>fs.writeFileSync(file,bytes[i]));
    fs.writeFileSync(path.join(source,"ignore.txt"),"skip");
    fs.writeFileSync(path.join(source,"Unreadable.pdf"),"not a PDF");
    fs.mkdirSync(path.join(dest,"专题资料"));
    const appSelect=async(files)=>app.evaluate(({dialog},files)=>{
      dialog.showOpenDialog=async(_win,opts)=>{
        const next=files.shift();
        if(next==null)return {canceled:true,filePaths:[]};
        if(opts.properties.includes("openDirectory")!==!Array.isArray(next))throw Error("picker kind");
        return {canceled:false,filePaths:Array.isArray(next)?next:[next]};
      };
    },files);
    await openPDF(book);
    await appSelect([source,[book,alt,signed],null,dest]);
    await open();
    await check("binding-empty");
    await panel.locator("[data-bundle-folder]").click();
    await items.nth(2).waitFor();
    assert.deepEqual(await items.locator("input").evaluateAll(a=>a.map(e=>e.value)),["Guide 2","Guide 10","Unreadable"]);
    await panel.locator("[data-bundle-add]").click();
    await items.nth(4).waitFor();
    await field("bindingTitle").fill("专题资料");
    await items.nth(3).locator("input").fill("Photographs / 照片");
    await items.nth(3).locator("[data-move=up]").click();
    await items.nth(2).locator("[data-move=up]").click();
    await inspect();
    assert.deepEqual(await items.locator("small").evaluateAll(a=>a.map(e=>e.dataset.result)),
      ["ready","ready","ready","invalid","signed"]);
    assert.ok((await items.nth(1).locator("small").textContent()).includes("Guide 2 (2).pdf"));
    assert.match(await panel.locator('[role="status"]').innerText(),/4 .*9/);
    await check("binding-preview");
    await apply.click();
    await panel.locator("[data-apply]:enabled").waitFor();
    assert.deepEqual(fs.readdirSync(dest),["专题资料"]);
    await apply.click();
    await panel.waitFor({state:"detached"});
    const published=path.join(dest,"专题资料 (2)");
    const moved=path.join(dir,"已移动 #1");
    assert.equal(path.dirname(path.resolve(published)),path.resolve(dest));
    assert.equal(path.dirname(path.resolve(moved)),path.resolve(dir));
    fs.renameSync(published,moved);
    assert.deepEqual(fs.readdirSync(moved).sort(),["Guide 10.pdf","Guide 2 (2).pdf","Guide 2.pdf","Signed.pdf"].sort());
    fixtures.forEach((f,i)=>assert.deepEqual(fs.readFileSync(f),Buffer.from(bytes[i])));
    assert.deepEqual(fs.readFileSync(path.join(moved,"Signed.pdf")),Buffer.from(bytes[3]));
    const file=path.join(moved,"Guide 2.pdf"),target=path.join(moved,"Guide 2 (2).pdf");
    const loaded=await new PdfEngine().open(fs.readFileSync(file));
    assert.deepEqual(loaded.nodes.map(n=>n.title),["专题资料","Guide 2","Photographs / 照片","Guide 10","Signed","Opening chapter"]);
    assert.equal(loaded.nodes[1].target.page,1);
    assert.equal(loaded.nodes[1].bold,true);
    assert.equal(loaded.nodes[2].target.remote.file,path.basename(target));
    assert.equal(loaded.nodes[5].target.page,2);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(820,600));
    await page.evaluate(async()=>{
      (await import("./i18n.mjs")).setLanguage("en");
      (await import("./appearance.mjs")).applyAppearance({theme:"dark",palette:"mulberry"});
    });
    fs.mkdirSync(path.join(moved,"Z-folder"));
    fs.writeFileSync(path.join(moved,"Z-folder","Guide 2.pdf"),bytes[0]);
    await appSelect([moved]);
    await open();
    await field("recursive").check();
    await panel.locator("[data-bundle-folder]").click();
    await items.nth(4).waitFor();
    assert.match(await items.nth(4).locator("small").innerText(),/Z-folder\/Guide 2.pdf/);
    await inspect();
    assert.equal(await items.locator('[data-result="ready"]').count(),4);
    assert.ok((await items.first().locator("small").textContent()).includes("Refresh navigation"));
    await check("binding-refresh-dark");
    await panel.locator("[data-close]").click();
    await app.evaluate(({dialog},file)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});
      globalThis.confirms=[];
      dialog.showMessageBox=async(_win,options)=>{globalThis.confirms.push(options.detail);return {response:0};};
    },file);
    const nextTab=async before=>{
      const [tab]=await Promise.all([app.context().waitForEvent("page",{predicate:t=>t!==page,timeout:16000}),before()]);
      await tab.waitForURL("folio://app/index.html");
      await tab.locator("#tree [role=treeitem]").first().waitFor();
      return tab;
    };
    await panel.waitFor({state:"detached"});
    await frames();
    const nav=await nextTab(()=>page.locator('.tab-add').click());
    await nav.locator("#tree [role=treeitem]").filter({hasText:"Photographs"}).click();
    const there=await (async()=>{
      for(let i=0;i<180;i++){
        const more=app.context().pages().find(p=>p!==nav&&p!==page&&p.url()==="folio://app/index.html");
        if(more)return more;
        await new Promise(r=>setTimeout(r,100));
      }
      throw Error("related tab missing");
    })();
    await there.locator("#tree [role=treeitem]").filter({hasText:"Photos chapter"}).waitFor();
    assert.equal(await there.evaluate(async()=>(await import("./app.mjs")).S.page),1);
    assert.deepEqual(await app.evaluate(()=>globalThis.confirms),[target]);
    assert.deepEqual(errors,[]);
    console.log("PASS folder and PDF selection, duplicate names, unchanged signed copy, moved GoToR, preview and refresh");
  } catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(errors,await panel.locator("footer").allTextContents().catch(()=>[]),
      await page.evaluate(async()=>[(await window.desktop.tabsState()).documents.length,document.querySelector("#toast")?.textContent]).catch(()=>[]),
      await app.evaluate(()=>globalThis.confirms).catch(()=>[]));
    throw e;
  } finally {await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
