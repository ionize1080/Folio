import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {PDFDocument,PDFName,PDFString,PDFHexString} from "../src/vendor/pdf-lib.js";
import {PdfEngine} from "../src/pdf-core.mjs";
import {navigationView,remoteGoTo} from "../src/pdf-links.mjs";
import {relativePdf,followPdf} from "../follow-pdf.cjs";

const N=PDFName.of,T=PDFHexString.fromText;
test("page links resolve legacy, explicit, and Unicode remote destinations and ignore actions with side effects",async()=>{
  const pdf=await PDFDocument.create(),c=pdf.context;
  const p=pdf.addPage(),b=pdf.addPage();
  const go={S:"GoToR",F:{F:T("old.pdf"),UF:T("中文/第 2 章.pdf")},D:[1,N("XYZ"),null,0,2]};
  const item=props=>c.register(c.obj({Type:"Annot",Subtype:"Link",Rect:[0,40,70,100],...props}));
  pdf.catalog.set(N("Dests"),c.obj({A:[p.ref,N("Fit")]}));
  pdf.catalog.set(N("Names"),c.obj({Dests:{Names:[PDFString.of("A"),[b.ref,N("FitH"),100]]}}));
  p.node.set(N("Annots"),c.obj([
    item({Dest:N("A")}),
    item({A:{S:"GoTo",D:PDFString.of("A")},QuadPoints:[0,70,30,70,0,40,30,40]}),
    item({A:go}),
    item({A:{...go,D:PDFString.of("A")}}),
    item({A:{S:"Launch",F:T("wrong.pdf")}}),
    item({A:{S:"URI",URI:T("https://example.org/#page=5")}}),
    item({A:{...go,F:{FS:"URL",F:T("https://example.org/a.pdf")}}}),
    item({A:{...go,F:{EF:{F:T("x")},F:T("x.pdf")}}}),
    item({A:{...go,Next:{S:"JavaScript"}}}),
    item({A:{...go,D:[-1,N("Fit")]}}),
    item({A:{...go,D:[b.ref,N("Fit")]}}),
    item({A:{...go,D:[0,N("FitR"),12,0,5,20]}}),
    item({A:{...go,D:[0,N("XYZ"),0,null,-1]}}),
    item({F:32,A:go}),item({OC:{},A:go}),item({A:{...go,F:T("x.exe")}}),
    item({A:go,Rect:[0,0,0,1]})
  ]));
  const engine=new PdfEngine();
  const info=await engine.open(await pdf.save());
  assert.ok(info.pages[0].hasAnnotations);
  const rows=engine.pageLinks({page:1});
  assert.equal(rows.length,4);
  assert.deepEqual(rows.slice(0,2).map(r=>r.target.page),[1,2]);
  assert.deepEqual(rows[1].quad,[0,70,30,70,0,40,30,40]);
  assert.deepEqual(rows[2].target.remote,{file:"中文/第 2 章.pdf",destination:{page:2,mode:"XYZ",args:[null,0,2]}});
  assert.equal(engine.remoteDestination(rows[3].target.remote.destination).page,2);
  assert.equal(engine.remoteDestination({page:3,mode:"Fit",args:[]}),null);
  assert.equal(engine.remoteDestination({bytes:[-4]}),null);
  assert.equal(engine.remoteDestination({bytes:[90]}),null);
  assert.equal(navigationView({page:1,mode:"constructor",args:[]},4),null);
  assert.equal(remoteGoTo(null),null);
});
test("relative PDF path suggestions are local and exclude devices, protocols and executable files",()=>{
  const base=path.resolve("volumes","目录.pdf");
  assert.equal(relativePdf(base,"../手册 2/min.pdf"),path.resolve("手册 2","min.pdf"));
  for(const file of ["\\\\host\\unsafe.pdf","//server/any.pdf","/home/test.pdf","C:/a.pdf","file://local/doc.pdf",
    "https://e/x.pdf","a.pdf.exe","AUX.pdf","nul/n.pdf","lpt1.pdf","bad\0.pdf","url?q=.pdf","path\u202e.pdf",
    "folder./b.pdf","b.pdf:abc.pdf","a.pdf "])
      assert.equal(relativePdf(base,file),null,file);
});
test("a cross-file jump always asks before opening and reuses the user choice only in the same tab",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"folio-jump-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const base=path.join(dir,"guide.pdf"),file=path.join(dir,"data.pdf");
  const key=p=>process.platform==="win32"?p.toLowerCase():p;
  await fs.writeFile(file,"%PDF-");
  const owner={},src={key:key(base),wc:owner};
  const actions=[],choices=[2,0,2];
  const tabs={active:src,open:async paths=>{actions.push(paths[0]);tabs.active={key:key(paths[0])};},
    request:async(tab,action,target)=>{actions.push([action,target.page]);return true;}};
  const ctx={owner,handle:"opaque",remote:{file:"data.pdf",destination:{page:2,mode:"Fit",args:[]}},
    tabs,store:{handles:new Map([["opaque",base]])},win:{},lifetime:new Set(),current:()=>true,
    dialog:{showMessageBox:async()=>({response:choices.shift()}),showOpenDialog:async()=>({canceled:true})}};
  assert.equal(await followPdf(ctx),false);
  assert.deepEqual(actions,[]);
  assert.equal(await followPdf(ctx),true);
  assert.deepEqual(actions,[file,["destination",2]]);
  tabs.active=src;
  assert.equal(await followPdf(ctx),true);
  assert.equal(choices.length,1);
  tabs.active=src;
  assert.equal(await followPdf({...ctx,lifetime:new Set()}),false);
  assert.equal(choices.length,0);
  assert.equal(await followPdf({...ctx,remote:{...ctx.remote,file:"//network/other.pdf"}}),false);
});
