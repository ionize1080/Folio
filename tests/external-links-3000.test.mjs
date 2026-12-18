import test from "node:test";
import assert from "node:assert/strict";
import {followWeb} from "../follow-pdf.cjs";
import {validExternal,webAddress} from "../src/external-links.mjs";
import {MODES,makeNode,validate} from "../src/model.mjs";
import {PdfEngine} from "../src/pdf-core.mjs";
import {PDFDocument,PDFName,PDFString,PDFHexString} from "../src/vendor/pdf-lib.js";
import {groupedEntries} from "../src/bookmark-navigation.mjs";

test("web links require a current tab and an explicit choice on every visit",async()=>{
  let active=true,choice=0,lose=false;
  const dialogs=[],launches=[],copies=[];
  const opts={lifetime:{},current:()=>active,language:"en",dialog:{showMessageBox:async(win,opt)=>{
    dialogs.push(opt);
    if(lose)active=false;
    return {response:choice};
  }},shell:{openExternal:u=>launches.push(u)},clipboard:{writeText:u=>copies.push(u)}};
  for(const uri of ["file:///C:/example.pdf","ftp://example.org","https://name:pwd@example.org","mailto:a@example.org",
      "tel:123","javascript:void(0)","http://example.org/a\nb","\\\\example.org\\x","https://example.org/\u202e",{}])
    assert.equal(await followWeb({...opts,uri}),false);
  assert.equal(dialogs.length,0);
  opts.uri="HTTPS://EXAMPLE.ORG/abc def?x=1#page=5";
  const full="https://example.org/abc%20def?x=1#page=5";
  assert.equal(await followWeb(opts),false);
  assert.equal(dialogs[0].detail,full);
  assert.equal(dialogs[0].cancelId,0);
  assert.equal(dialogs[0].defaultId,0);
  choice=2;
  assert.equal(await followWeb(opts),true);
  assert.deepEqual(copies,[full]);
  assert.deepEqual(launches,[]);
  choice=1;
  assert.deepEqual(await Promise.all([followWeb(opts),followWeb(opts)]),[true,false]);
  assert.deepEqual(launches,[full]);
  lose=true;
  assert.equal(await followWeb(opts),false);
  assert.deepEqual(launches,[full]);
  assert.equal(await followWeb(opts),false);
  assert.equal(dialogs.length,4);
});

test("typed destinations retain byte keys, legacy names and view coordinates",async()=>{
  const pdf=await PDFDocument.create(),pg=pdf.addPage(),ctx=pdf.context,N=PDFName.of;
  pdf.catalog.set(N("URI"),ctx.obj({Base:PDFString.of("https://example.org/guide/")}));
  pg.node.set(N("Annots"),ctx.obj(["./a","https://example.org","file:/c:/x","mailto:hello@example.org"].map(uri=>
    ctx.obj({Type:"Annot",Subtype:"Link",Rect:[2,14,40,91],A:{S:"URI",URI:PDFHexString.fromText(uri)}}))));
  const e=new PdfEngine();
  await e.open(await pdf.save());
  assert.equal(e.pageLinks({page:1}).length,0);
  assert.deepEqual(e.pageLinks({page:1,includeWeb:true}).map(i=>i.target.uri),
    ["https://example.org/guide/a","https://example.org/"]);
  const remote=destination=>({kind:"external",actionType:"GoToR",external:true,
      remote:{file:"../Notes/页面 #1.pdf",destination,newWindow:false}});
  const uri=value=>({kind:"external",actionType:"URI",external:true,uri:value});
  const targets=[
    remote({bytes:[0,254,255,128]}),remote({legacy:"Name 1"}),
    remote({page:42,mode:"XYZ",args:[null,180,1.75]}),uri("https://example.org/中文"),uri("mailto:hello@example.org"),
  ];
  const nodes=groupedEntries(targets.map((target,i)=>({title:"Test "+i,target,subtype:"Link",pageLabel:"Page 1",page:1})),"pageLabel");
  assert.equal(nodes[0].target.page,1);
  assert.equal(nodes[0].target.kind,"dest");
  for(const invalid of [{kind:"external",actionType:"Launch",external:true},uri("file:///d:/abc"),
      remote({bytes:[-1]}),remote({page:0,mode:"Fit",args:[]}),remote({page:1,mode:"XYZ",args:[null,null,-2]}),
      remote({page:3,mode:"FitR",args:[1,0,0,1]}),remote({legacy:""}),{...targets[0],hasNext:true},
      {...targets[0],remote:{file:"../run.exe",destination:{bytes:[0]}}}]){
    assert.equal(validExternal(invalid,MODES),false);
    assert.throws(()=>validate([{...makeNode("Bad"),target:invalid}],1));
  }
  const saved=await e.save({nodes});
  const read=await new PdfEngine().open(saved);
  assert.equal(read.nodes.length,nodes.length);
  assert.equal(read.nodes[0].target.page,1);
  for(const [i,t]of targets.entries()){
    const target=read.nodes[i+1].target;
    assert.equal(target.actionType,t.actionType);
    if(t.remote)assert.deepEqual(target.remote,t.remote);
    else assert.equal(target.uri,webAddress(t.uri)||t.uri);
  }
});
