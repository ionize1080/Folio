const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
(async()=>{
  const {page,app,out,capture,frames,openPDF,errors,close}=await require("./ui-audit-support.cjs")("reading-links-3000");
  const current=tab=>tab.evaluate(async()=>{const {S}=await import("./app.mjs");return [S.page,S.zoom];});
  const waitPage=async(tab,page,zoom)=>{
    await tab.waitForFunction(async([p,z])=>{
      const {S}=await import("./app.mjs");
      return S.page===p&&(!z||String(S.zoom)===z)&&!S.busy;
    },[page,zoom],{timeout:11000});
  };
  try{
    const {PDFDocument,PDFName,PDFHexString}=await import("../src/vendor/pdf-lib.js");
    const N=PDFName.of,T=PDFHexString.fromText;
    const target=await PDFDocument.create();
    for(let i=1;i<=5;i++)target.addPage([380,530]).drawText("Destination "+i);
    const folder="文档 #1";
    fs.mkdirSync(path.join(out,folder),{recursive:true});
    const targetName=folder+"/线路图.pdf";
    const full=path.join(out,targetName);
    fs.writeFileSync(full,await target.save());
    const pdf=await PDFDocument.create(),c=pdf.context;
    const a=pdf.addPage([380,530]),b=pdf.addPage([380,530]);
    a.drawText("Local link",{x:42,y:462,size:15});
    a.drawText("File link",{x:42,y:410,size:15});
    b.drawText("Back to contents",{x:42,y:462,size:15});
    const link=(y,props)=>c.register(c.obj({Type:"Annot",Subtype:"Link",Rect:[38,y-4,200,y+16],Border:[0,0,0],...props}));
    const remote=page=>({S:"GoToR",F:{Type:"Filespec",UF:T(targetName),F:T("wrong.pdf")},D:[page,N("XYZ"),8,468,1.75]});
    a.node.set(N("Annots"),c.obj([link(462,{Dest:[b.ref,N("Fit")]}),link(410,{A:remote(3)}),
      link(340,{A:{S:"Launch",F:T("wrong.pdf")}}),link(220,{A:{...remote(2),Next:remote(1)}})]));
    b.node.set(N("Annots"),c.obj([link(462,{A:{S:"GoTo",D:[a.ref,N("FitH"),null]}})]));
    const first=c.register(c.obj({Title:T("Other chapter"),A:remote(1)}));
    pdf.catalog.set(N("Outlines"),c.register(c.obj({Type:"Outlines",First:first,Last:first,Count:1})));
    const file=path.join(out,"Index.pdf");
    fs.writeFileSync(file,await pdf.save());
    // A tall first page must reserve scrollbar space before the first paint.
    // Track the actual rendered link across the initial ResizeObserver pass.
    await page.evaluate(()=>{
      const host=document.querySelector("#canvas-host");
      const observer=new MutationObserver(()=>{
        const link=host.querySelector(".pdf-navigation a");
        if (!link) return;
        observer.disconnect();
        window.firstReadingLink=link;
      });
      observer.observe(host,{childList:true,subtree:true});
    });
    await openPDF(file);
    const links=p=>page.locator('.pdf-page[data-page="'+p+'"] .pdf-navigation a');
    await links(1).first().waitFor();
    await page.locator("#busy").waitFor({state:"hidden"});
    assert.equal(await links(1).count(),2);
    assert.equal(await page.evaluate(async()=>{
      const {surface}=await import("./app.mjs");
      await surface.refresh();
      return surface.host.scrollWidth===surface.host.clientWidth &&
        window.firstReadingLink===surface.host.querySelector(".pdf-navigation a");
    }),true,"fit to width keeps the first link mounted without horizontal overflow");
    const homeId=(await page.evaluate(()=>window.desktop.tabsState())).activeDocumentId;
    const point=async a=>{
      await a.scrollIntoViewIfNeeded();
      await frames();
      const r=await a.boundingBox();
      return [r.x+r.width*.26,r.y+r.height*.5];
    };
    const [x,y]=await point(links(1).first());
    await page.mouse.move(x,y);
    await page.locator(".pdf-navigation a.hit").waitFor();
    await capture("hover.png");
    await page.mouse.down();
    await page.mouse.move(x+51,y+1,{steps:5});
    await page.mouse.up();
    await frames();
    assert.equal((await current(page))[0],1);
    await page.mouse.click(...await point(links(1).first()));
    await waitPage(page,2,"fit");
    await links(2).first().focus();
    await page.keyboard.press("Enter");
    await waitPage(page,1,"width");
    await app.evaluate(({dialog})=>{
      globalThis.navConfirms=[];
      dialog.showMessageBox=async(_win,options)=>{
        globalThis.navConfirms.push(options.detail);
        return {response:globalThis.navConfirms.length===1?2:0};
      };
      dialog.showOpenDialog=async()=>({canceled:true});
    });
    await page.mouse.click(...await point(links(1).nth(1)));
    await frames();
    assert.deepEqual(await app.evaluate(()=>globalThis.navConfirms),[full]);
    assert.equal((await page.evaluate(()=>window.desktop.tabsState())).documents.length,1);
    const created=app.context().waitForEvent("page",{predicate:p=>p!==page,timeout:14000});
    await page.mouse.click(...await point(links(1).nth(1)));
    const next=await created;
    await next.waitForURL("folio://app/index.html");
    await next.locator("#page-shell").waitFor();
    await waitPage(next,4,"1.75");
    await page.evaluate(id=>window.desktop.tabSelect(id),homeId);
    await page.locator('#tree [role="treeitem"]').filter({hasText:"Other chapter"}).click();
    await waitPage(next,2,"1.75");
    assert.deepEqual(await app.evaluate(()=>globalThis.navConfirms),[full,full]);
    assert.equal((await page.evaluate(()=>window.desktop.tabsState())).documents.length,2);
    assert.deepEqual(errors,[]);
    console.log("PASS click, drag selection, keyboard, ignored actions, GoToR cancel, approve and reuse");
  }catch(e){
    console.error(errors,await current(page).catch(()=>null));
    await capture("failure.png").catch(()=>{});
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
