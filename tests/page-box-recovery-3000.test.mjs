import {test} from "node:test";
import assert from "node:assert/strict";
import {PDFDocument,PDFName,PDFString} from "../src/vendor/pdf-lib.js";
import {PdfEngine} from "../src/pdf-core.mjs";
import {readPageBoxes} from "../src/page-organization-geometry.mjs";
import {preparePDFOpen} from "../src/encrypted-open.mjs";

const N=PDFName.of;
async function fixture(signed=false){
  const doc=await PDFDocument.create(),ctx=doc.context;
  const items=[
    {CropBox:[500,10,700,80]},
    {CropBox:[0,0,0,0]},
    {CropBox:[0,50,300]},
    {CropBox:[10,45,"Bad",800]},
    {MediaBox:[1,2,3],Rotate:45,UserUnit:-1},
    {CropBox:[500,550,-51,50],Rotate:-90,UserUnit:2},
    {},
  ];
  for(const [i,item] of items.entries()){
    const page=doc.addPage([480,640]);
    for(const [name,value]of Object.entries(item))page.node.set(N(name),ctx.obj(value));
    if(i===6){
      const parent=page.node.lookup(N("Parent"));
      parent.set(N("Rotate"),ctx.obj(90));
      parent.set(N("MediaBox"),ctx.obj([-80,0,200,480]));
      page.node.delete(N("MediaBox"));
    }else if(item.Rotate==null)page.node.set(N("Rotate"),ctx.obj(0));
    page.node.set(N("PrivateNote"),PDFString.of("page "+i));
  }
  if(signed)doc.catalog.set(N("TestSignature"),ctx.register(ctx.obj({
    Type:"Sig",ByteRange:[0,21,29,12],Contents:PDFString.of("test fixture")
  })));
  return doc.save();
}

test("repair only malformed page attributes and retain valid inherited, reversed and partially clipped boxes",async()=>{
  const input=await fixture(),before=input.slice(),engine=new PdfEngine();
  const info=await engine.open(input);
  assert.deepEqual(info.invalidPageGeometry,[1,2,3,4,5]);
  assert.deepEqual(info.pages.map(p=>[p.box.x,p.box.y,p.width,p.height,p.rotation,p.userUnit]),[
    ...Array(4).fill([0,0,480,640,0,1]),[0,0,612,792,0,1],[0,50,480,500,270,2],[-80,0,280,480,90,1]
  ]);
  const boxes=await readPageBoxes(input);
  assert.deepEqual(boxes[0].crop,boxes[0].media);
  const copy=await engine.pageBoxCopy();
  assert(copy?.length>input.length);
  assert.deepEqual(copy.slice(0,input.length),before);
  assert.deepEqual(input,before);
  const cold=new PdfEngine(),checked=await cold.open(copy);
  assert.deepEqual(checked.pages,info.pages);
  assert.equal(checked.invalidPageGeometry,undefined);
  assert.equal(await cold.pageBoxCopy(),null);
  assert.equal(cold.pages[5].node.get(N("CropBox")).toString(),"[ 500 550 -51 50 ]");
  assert.equal(cold.pages[6].node.has(N("MediaBox")),false);
  assert.equal(engine.pages[2].node.lookup(N("CropBox")).size(),3);
  assert.equal(cold.pages[2].node.lookup(N("CropBox")).size(),4);
  for(const [i,p]of cold.pages.entries())assert.equal(p.node.get(N("PrivateNote")).decodeText(),"page "+i);
});

test("a signed source or unsafe xref cannot be automatically revised",async()=>{
  const engine=new PdfEngine();
  await engine.open(await fixture(true));
  assert.equal(await engine.pageBoxCopy(),null);
  await engine.open(await fixture());
  engine.doc.catalog.set(N("AcroForm"),engine.doc.context.obj({Fields:[{FT:"Sig",V:{ByteRange:[0,1,3,4]}}]}));
  assert.equal(await engine.pageBoxCopy(),null);
  await engine.open(await fixture());
  engine.incrementalSafe=false;
  assert.equal(await engine.pageBoxCopy(),null);
});

test("reject any correction that would display a different crop, rotation or unit",async()=>{
  for(const mode of ["before","after","rotation","unit","count","parse","ok"]){
    const source=new Uint8Array([1]),copy=new Uint8Array([2]),disposed=[],issued=[];
    async function parse(bytes){
      const first=bytes===source;
      if(!first&&mode==="parse")throw Error("unreadable");
      const different=first?mode==="before":mode==="after";
      return {
        info:{pageCount:1,nodes:[],pages:[{box:{x:30,y:10,width:200,height:550},rotation:90,userUnit:1}],
          ...(first?{invalidPageGeometry:[1]}:{})},
        temp:{terminate(){disposed.push("worker"+bytes[0]);},postMessage({method}){
          issued.push(method);this.onmessage({data:{result:copy}});
        }},
        pdf:{numPages:!first&&mode==="count"?2:1,
          async getPage(){return {view:[different?0:30,10,230,560],rotate:!first&&mode==="rotation"?0:90,
            userUnit:!first&&mode==="unit"?2:1};},
          async destroy(){disposed.push("pdf"+bytes[0]);}},
      };
    }
    const r=await preparePDFOpen(source,{parse,checkGeometry:true});
    assert.equal(r.bytes,mode==="ok"?copy:source);
    assert.deepEqual(issued,mode==="before"?[]:["pageBoxCopy"]);
    assert.deepEqual(disposed,mode==="ok"?["worker1","pdf1"]:["before","parse"].includes(mode)?[]:["worker2","pdf2"]);
  }
});
