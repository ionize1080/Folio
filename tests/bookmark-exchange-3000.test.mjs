import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, PDFHexString, PDFName, PDFRef } from "../src/vendor/pdf-lib.js";
import { PdfEngine } from "../src/pdf-core.mjs";
import { depths, importJSON, makeNode, MODES, portableBookmarks, parseTOC } from "../src/model.mjs";
import { transferPlan, bookmarkPageMap, importSelection, selectedBranches } from "../src/bookmark-transfer.mjs";
import { readPDFBookmarks, sourcePageLabels } from "../src/bookmark-pdf.mjs";
import { readBookmarkCSV, writeBookmarkCSV } from "../src/bookmark-csv.mjs";
import { readXChange, writeXChange } from "../src/bookmark-xchange.mjs";
import { insertGenerated } from "../src/generation.mjs";

const N = key=>PDFName.of(key);

test("copy from a PDF number tree preserves named views and remaps a chapter across editions",async()=>{
  const pdf=await PDFDocument.create(), c=pdf.context;
  for(let i=0;i<7;i++) pdf.addPage([480,640]);
  const prefix=text=>PDFHexString.fromText(text);
  const section=(start,style,extra={})=>c.register(c.obj({Nums:[start,{...(style?{S:style}:{}),...extra}]}));
  pdf.catalog.set(N("PageLabels"),c.obj({Kids:[section(0,"r"),section(2,"D",{P:prefix("第三部-"),St:9}),
    section(4,"A",{St:27}),section(6,null,{P:prefix("Appendix")})]}));
  const reader=new PdfEngine();
  await reader.open(await pdf.save());
  const top=makeNode("Overview",1), item=makeNode("Materials",3,top.id),tail=makeNode("Index",7);
  item.target.named="materials-9";
  item.target.args=[71.75,301,2];
  const bytes=await reader.save({nodes:[top,item,tail]});
  const source=await readPDFBookmarks(bytes);
  assert.equal(source.pageCount,7);
  assert.deepEqual(source.labels,["i","ii","第三部-9","第三部-10","AA","BB","Appendix"]);
  const map=bookmarkPageMap(source.labels,7,["i","I","ii","第三部-9","AA","AA","BB"],7);
  assert.deepEqual([...map],[1,3,4,0,-1,7,0]);
  const plan=transferPlan(source.nodes,7,0,[],{mapping:map});
  assert.equal(plan.outside,1);
  assert.deepEqual(plan.nodes.map(n=>n.target.page),[1,4,undefined]);
  assert.equal(plan.nodes[1].target.named,"materials-9");
  assert.deepEqual(plan.nodes[1].target.args,item.target.args);
  assert.equal(plan.nodes[2].target.kind,"none");
  assert.equal(plan.nodes[1].parent,plan.nodes[0].id);
  assert.equal(plan.nodes[0].sourceRef,null);
  assert(!JSON.stringify(plan.nodes).includes("PageLabels"));
});

test("repeated, missing, malformed and oversized page labels never silently choose a different page",async()=>{
  assert.deepEqual([...bookmarkPageMap(["A","A","B","a", "", "e\u0301"],6,["A","b","a","é"],4)],[-1,-1,0,3,0,4]);
  assert.deepEqual([...bookmarkPageMap(null,3,["i","1","2","3"],4)],[2,3,4]);
  assert.deepEqual([...bookmarkPageMap(["i","1","2"],3,null,2)],[0,1,2]);
  assert.equal(bookmarkPageMap(false,3,null,2),null);
  assert.equal(bookmarkPageMap(null,3,["1"],2),null);
  const pdf=await PDFDocument.create(), c=pdf.context;
  assert.equal(sourcePageLabels(pdf,3),null);
  const root=c.obj({}),ref=c.register(root);
  root.set(N("Kids"),c.obj([ref]));
  pdf.catalog.set(N("PageLabels"),ref);
  assert.equal(sourcePageLabels(pdf,3),false);
  const valid={S:"D"};
  for(const nums of [[1,valid],[0,valid,0,valid],[0],[0,{St:0}],[0,{S:"B"}],
    [0,{S:"a",St:10000000}],[0,{S:"R",St:9000000}],[0,valid,4,valid],[0,valid,1.5,valid]]) {
    pdf.catalog.set(N("PageLabels"),c.obj({Nums:nums}));
    assert.equal(sourcePageLabels(pdf,3),false);
  }
  pdf.catalog.set(N("PageLabels"),c.obj({Nums:[0,{},1,{P:PDFHexString.fromText("Plate")}]}));
  assert.deepEqual(sourcePageLabels(pdf,3),["","Plate","Plate"]);
  assert.deepEqual([...bookmarkPageMap(["","Plate","Plate"],3,["Plate","B"],2)],[0,-1,-1]);
});

test("a selected branch can cross preview pages and reattach its children at the nearest retained parent",()=>{
  const root=makeNode("Volume",1),part=makeNode("Section",2,root.id);
  const nodes=[root,part,...Array.from({length:160},(_,i)=>makeNode("Entry "+i,3,part.id)),makeNode("Appendix",4)];
  const pick=importSelection(nodes);
  assert.equal(pick.branch(0),162);
  assert.equal(pick.branch(1),161);
  assert.equal(pick.state(1),"all");
  pick.set(1,false);
  assert.equal(pick.count,2);
  assert.equal(pick.state(1),"none");
  assert.equal(pick.state(0),"some");
  pick.set(81,true);
  const result=selectedBranches(nodes,pick.enabled);
  assert.deepEqual(result.map(n=>n.title),["Volume","Entry 79","Appendix"]);
  assert.equal(result[1].parent,root.id);
  assert.equal(nodes[81].parent,part.id);
  pick.setAll(false);pick.set(1,true);
  assert.equal(pick.count,161);
  const subtree=selectedBranches(nodes,pick.enabled);
  assert.equal(subtree[0].parent,null);
  assert.equal(subtree[1].parent,part.id);
  pick.setAll(true);
  assert.equal(pick.count,nodes.length);
  pick.setRows([1,nodes.length-1],false);
  assert.equal(pick.count,nodes.length-2);
  assert.equal(pick.state(1),"some");
  assert.equal(pick.enabled[81],1);
});

test("excluded bookmarks reserve no names and do not inflate the warning count",()=>{
  const items=[makeNode("Omit",8),makeNode("Also omit",1),makeNode("Keep",2)];
  for (const node of items) node.target.named="Heading";
  const plan=transferPlan(items,2,0,[],{enabled:[0,0,1]});
  assert.equal(plan.outside,0);
  assert.equal(plan.direct,0);
  assert.equal(plan.nodes[2].target.named,"Heading");
});

test("a manual destination keeps original view parameters and takes precedence over offsets and matching",async()=>{
  const doc=await PDFDocument.create();
  for(let j=0;j<5;j++)doc.addPage([400,500]);
  const engine=new PdfEngine();
  await engine.open(await doc.save());
  const a=makeNode("First",1),b=makeNode("Fixed",2,a.id),c=makeNode("Manual",4);
  b.target={kind:"dest",mode:"FitR",page:2,args:[10,30,350,313],named:"Existing"};
  c.target={kind:"preserve",actionType:"URI",uri:"https://example.org/"};
  const {nodes}=portableBookmarks([a,b,c]), reserved=[{name:"Existing",page:2,mode:"FitR",args:b.target.args}];
  const overrides=new Map([[1,3],[2,5]]);
  const p=transferPlan(nodes,5,2,reserved,{mapping:[4,-1],overrides});
  assert.equal(p.outside,0);
  assert.equal(p.direct,1);
  assert.equal(p.nodes[1].target.named,undefined);
  assert.deepEqual(p.nodes[1].target.args,b.target.args);
  assert.deepEqual(p.nodes[2].target,{kind:"dest",mode:"XYZ",page:5,args:[null,null,null]});
  assert.equal(nodes[2].target.kind,"none");
  assert.deepEqual(transferPlan(nodes,5,1,reserved,{overrides}).nodes.map(n=>n.target.page),[2,3,5]);
  const cold=await new PdfEngine().open(await engine.save({nodes:p.nodes}));
  assert.deepEqual(cold.nodes.map(n=>n.target.page),[4,3,5]);
  assert.deepEqual(cold.nodes[1].target.args,b.target.args);
  assert.ok(!JSON.stringify(cold.nodes).includes("example.org"));
  for(const v of [0,6,1.25,NaN,null]){
    overrides.set(1,v);
    assert.throws(()=>transferPlan(nodes,5,0,[],{overrides}),/目标页码无效/);
  }
});

const save = d=>d.save({addDefaultPage:false,useObjectStreams:false});
const views = {
  XYZ:[null,302.125,1.5], Fit:[], FitH:[null], FitV:[-32.5],
  FitR:[22,34,315.125,577], FitB:[], FitBH:[0], FitBV:[19],
};
function fixture() {
  const nodes=[];
  for (const [i,mode] of Object.keys(MODES).entries()) {
    const parent = i===1 || i===3 ? nodes[0].id : i===2 ? nodes[1].id : null;
    const n = makeNode("章 "+i+' “A, B” <test> "ä" 🐾',i+1,parent);
    n.target.mode=mode;
    n.target.args=views[mode];
    n.bold = !!(i&1);
    n.italic = !!(i&2);
    n.color = "#125abd";
    if (i===1) n.open=false;
    nodes.push(n);
  }
  return nodes;
}
function strip(nodes) {
  const indices = new Map(nodes.map((n,i)=>[n.id,i]));
  return nodes.map(({id,parent,sourceRef,...n})=>({...n,parent:indices.get(parent)??null}));
}

test("PDF-XChange archive stores independent root items, visible descendants and all eight views",async()=>{
  const nodes=fixture();
  const bytes=await writeXChange(nodes);
  const d=await PDFDocument.load(bytes);
  const roots=d.catalog.lookup(N("Bookmarks"));
  assert.equal(d.getPageCount(),0);
  assert.equal(roots.size(),5);
  for (let i=0;i<roots.size();i++)
    for (const k of ["Parent","Prev","Next"]) assert.equal(roots.lookup(i).has(N(k)),false);
  const first=roots.lookup(0), child=first.lookup(N("First"));
  assert.equal(first.lookup(N("Count")).asNumber(),2);
  assert.equal(child.lookup(N("Count")).asNumber(),-1);
  assert.equal(first.lookup(N("Dest")).get(0).asNumber(),0);
  assert.equal(child.get(N("Parent")),roots.get(0));
  const result=await readXChange(bytes);
  assert.equal(result.skipped,0);
  assert.deepEqual(strip(result.nodes),strip(nodes));
});

test("a named bookmark imports its numeric fallback and exports an independent, usable page view",async()=>{
  const d=await PDFDocument.create(), ctx=d.context;
  const title=PDFHexString.fromText("第 2 章");
  const item=ctx.obj({Title:title,Dest:PDFHexString.fromText("ChapterTwo"),N:[1,"FitBH",310]});
  const local=ctx.obj({Title:title,A:{S:"GoTo",D:[2,"XYZ",null,182.25,1.25]}});
  const unsafe=ctx.obj({Title:title,A:{S:"GoTo",D:[3,"Fit"],Next:{S:"URI"}}});
  const other=ctx.obj({Title:title,A:{S:"Launch",F:PDFHexString.fromText("blocked")}});
  const blank=ctx.obj({Title:title});
  d.catalog.set(N("Bookmarks"),ctx.obj([item,local,unsafe,other,blank].map(x=>ctx.register(x))));
  const {nodes,skipped,skippedAt}=await readXChange(await save(d));
  assert.equal(skipped,2);
  assert.deepEqual(skippedAt,[2,3]);
  assert.deepEqual(nodes[0].target,{kind:"dest",named:"ChapterTwo",page:2,mode:"FitBH",args:[310]});
  assert.deepEqual(nodes[1].target,{kind:"dest",page:3,mode:"XYZ",args:[null,182.25,1.25]});
  assert.ok(nodes.slice(2).every(n=>n.target.kind==="none"));
  const bytes=await writeXChange(nodes);
  const exported=(await PDFDocument.load(bytes)).catalog.lookup(N("Bookmarks")).lookup(0);
  assert.equal(exported.has(N("N")),false);
  assert.equal(exported.lookup(N("Dest")).lookup(0).asNumber(),1);
  const result=await readXChange(bytes);
  assert.equal(result.nodes[0].target.named,undefined);
  assert.equal(result.nodes[0].target.mode,"FitBH");
  assert.equal(result.nodes[0].target.page,2);
  assert.equal(result.skipped,0);
});

test("repair only corroborated indexed PDF targets, then reopen with genuine Page references",async()=>{
  const d=await PDFDocument.create();
  for (let i=0;i<4;i++) d.addPage();
  const e=new PdfEngine();
  await e.open(await d.save());
  const nodes=Array.from({length:7},(_,i)=>makeNode("Section "+i));
  e.writeOutlines(nodes);
  const c=e.doc.context;
  const items=nodes.map(n=>c.lookup(e.outlineRefs.get(n.id)));
  const good=c.obj([1,"XYZ",null,144.75,1.25]);
  items.forEach((item,i)=>{
    item.set(N("Dest"),good);
    if (i!==1) item.set(N("N"),good);
  });
  items[2].set(N("N"),c.obj([3,"XYZ",null,144.75,1.25]));
  items[3].set(N("Dest"),PDFHexString.fromText("MissingName"));
  items[4].delete(N("Dest"));
  items[4].set(N("A"),c.obj({S:"GoToR",D:good,F:PDFHexString.fromText("another.pdf")}));
  items[5].set(N("Dest"),c.obj([42,"Fit"]));
  items[5].set(N("N"),c.obj([42,"Fit"]));
  items[6].set(N("Dest"),c.obj([e.pages[3].ref,"Fit"]));
  const active=new PdfEngine(),read=await active.open(await e.doc.save());
  assert.deepEqual(read.nodes.map(n=>n.target.page),[2,undefined,undefined,2,undefined,undefined,4]);
  assert.equal(read.nodes.filter(n=>n.target.exchangeFallback).length,2);
  assert.equal(read.warnings.filter(w=>w.includes("书签交换")).length,1);
  const fixed=await active.save({nodes:read.nodes});
  const reopened=new PdfEngine(),cold=await reopened.open(fixed);
  assert.equal(cold.warnings.length,0);
  for (const i of [0,3]) {
    const source=reopened.sources.get(cold.nodes[i].sourceRef);
    assert.equal(source.has(N("N")),false);
    assert.ok(source.lookup(N("Dest")).get(0) instanceof PDFRef);
    assert.equal(cold.nodes[i].target.page,2);
    assert.deepEqual(cold.nodes[i].target.args,[null,144.75,1.25]);
  }
  assert.equal(cold.nodes[4].target.actionType,"GoToR");
  assert.equal(cold.nodes[6].target.page,4);
});

test("exchange parser rejects an ordinary PDF, a cyclic item list and invalid destination types",async()=>{
  const d=await PDFDocument.create();
  d.addPage();
  await assert.rejects(readXChange(await d.save()),/PDF-XChange/);
  const c=await PDFDocument.create(), dict=c.context.obj({Title:PDFHexString.fromText("loop")});
  const ref=c.context.register(dict);
  c.catalog.set(N("Bookmarks"),c.context.obj([ref]));
  dict.set(N("First"),ref);
  await assert.rejects(readXChange(await save(c)),/PDF-XChange/);
  dict.delete(N("First"));
  for(const dest of [[-1,"Fit"],[2,"FitR",20,10,1,4],[2,"XYZ",0,0,-1],[1,"Bogus"],[1,"Fit",17]]) {
    dict.set(N("Dest"),c.context.obj(dest));
    const result=await readXChange(await save(c));
    assert.equal(result.skipped,1);
    assert.equal(result.nodes[0].target.kind,"none");
  }
});

test("CSV preserves column semantics, multiline strings, spreadsheet literals and valid UTF-16 text",()=>{
  const nodes=fixture();
  nodes[0].target.named="=Name";
  const names = ["=SUM(A1:A2)","  +4","@Example","'=1","'archive","-17","a\nb\r\nc",'"comma, quote"'];
  nodes.forEach((n,i)=>{n.title=names[i];});
  const csv=writeBookmarkCSV(nodes);
  assert.match(csv,/"'=SUM\(A1:A2\)"/);
  assert.match(csv,/"'@Example"/);
  assert.match(csv,/"'=Name"/);
  const result=readBookmarkCSV(csv);
  assert.deepEqual(strip(result.nodes),strip(nodes));
  const c=readBookmarkCSV("sep=;\r\n页码;標題;层级;模式;缩放;顏色;粗體;展开\r\n;标题;1;;;;;0\r\n3;中英文;2;xyz;125%;ffeecc;是;1");
  assert.equal(c.nodes[1].parent,c.nodes[0].id);
  assert.equal(c.nodes[0].open,false);
  assert.equal(c.nodes[0].target.kind,"none");
  assert.equal(c.nodes[1].target.args[2],1.25);
  assert.equal(c.nodes[1].color,"#ffeecc");
  assert.equal(c.nodes[1].bold,true);
  const tsv=readBookmarkCSV("Title\tPage\tY\tMode\nHeader\t7\t313\tFitH");
  assert.deepEqual(tsv.nodes[0].target.args,[313]);
});

test("bad CSV rows never silently change a page number or create a broken tree",()=>{
  for (const text of [
    'Title,Page,Level\nHeading,1,3','Title,Page\nSheet,1.5','Title,Page\n"Title,1',
    'Title,Page,Page\na,4,5','Title,Page\nx,=5','Title,Page,Mode\nA,1,FitR',
    'Title,Page\nAb"c",1','Title,Page,Color\nA,1,bad','Title,Page,Top\nA,2,1e999',
    'Title,Page,Mode\nA,2,constructor','Title,Page\nA,1,2',
    '', '\ufeff\r\n\r\n', 'Title,Page\nA,9007199254740992', 'Title,Page\nA,1e999',
    'Title,Page'+',unknown'.repeat(127)+'\nA,1', 'Title,Page\n'+'a'.repeat(32769)+',1',
  ]) assert.throws(()=>readBookmarkCSV(text),Error,text);
});

test("export scope reconnects selected descendants and JSON does not carry raw data or invent page one",()=>{
  const nodes=fixture();
  nodes[2].target={kind:"preserve",page:2,mode:"Fit",args:[],hasNext:true};
  nodes[1].target={kind:"preserve",external:true,actionType:"URI",uri:"secret"};
  nodes[0].raw="secret";
  nodes[0].decoded={Title:"secret"};
  nodes[0].sourceRef="1 0 R";
  const selected=portableBookmarks(nodes,"selected",new Set([nodes[2].id,nodes[0].id]));
  assert.equal(selected.nodes.length,2);
  assert.equal(selected.nodes[1].parent,selected.nodes[0].id);
  assert.equal(selected.skipped,1);
  const branch=portableBookmarks(nodes,"branch",new Set([nodes[1].id,nodes[2].id]));
  assert.deepEqual([...depths(branch.nodes).values()],[0,1]);
  const value=importJSON(JSON.stringify({format:"folio-outline/1",nodes}),8);
  assert.equal(value.skipped,2);
  assert.doesNotMatch(JSON.stringify(value),/secret|1 0 R/);
  assert.equal(value.nodes[1].target.kind,"none");
  assert.equal(value.nodes[2].target.kind,"none");
  const tbl=parseTOC("Section\t\n  Contents\t2",6,0,true);
  assert.deepEqual(tbl.nodes.map(n=>n.target.kind),["none","dest"]);
  assert.equal(tbl.nodes[0].id,tbl.nodes[1].parent);
});

test("page offsets and name collisions are previewed without mutating the imported outline",()=>{
  const nodes=fixture(),name="Existing";
  nodes[0].target.named=name;
  const plan=transferPlan(nodes,8,1,[{name}]);
  assert.equal(plan.outside,1);
  assert.equal(plan.direct,1);
  assert.equal(plan.nodes[7].target.kind,"none");
  assert.equal(plan.nodes[0].target.page,2);
  assert.equal(plan.nodes[0].target.named,undefined);
  assert.equal(nodes[0].target.page,1);
  assert.equal(nodes[0].target.named,name);
  const same = {name,page:1,mode:"XYZ",args:views.XYZ};
  assert.equal(transferPlan(nodes,8,0,[same]).nodes[0].target.named,name);
  assert.equal(transferPlan(nodes,8,0,[same,{...same,page:2}]).direct,1);
  assert.equal(transferPlan(nodes,8,0,[same,{name}]).direct,1);
  assert.throws(()=>transferPlan(nodes,8,.5));
  const anchor=makeNode("Parent");
  const tree=insertGenerated([anchor],plan.nodes,"child",anchor.id);
  assert.equal(tree[1].parent,anchor.id);
  assert.equal(tree[2].parent,tree[1].id);
  assert.equal(tree[8].parent,anchor.id);
});
