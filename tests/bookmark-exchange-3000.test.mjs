import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, PDFHexString, PDFName, PDFRef } from "../src/vendor/pdf-lib.js";
import { PdfEngine } from "../src/pdf-core.mjs";
import { depths, importJSON, makeNode, MODES, portableBookmarks, parseTOC } from "../src/model.mjs";
import { transferPlan } from "../src/bookmark-transfer.mjs";
import { readBookmarkCSV, writeBookmarkCSV } from "../src/bookmark-csv.mjs";
import { readXChange, writeXChange } from "../src/bookmark-xchange.mjs";
import { insertGenerated } from "../src/generation.mjs";

const N = key=>PDFName.of(key);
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
