import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {FileStore} from "../file-store.cjs";
import {ContentsBundle} from "../contents-bundle.cjs";
import {PDFDocument,PDFName,PDFString,PDFHexString} from "../src/vendor/pdf-lib.js";
import {PdfEngine} from "../src/pdf-core.mjs";
import {commentIndex} from "../src/annotation-review.mjs";
import {decodePdfText,pdfStringBytes} from "../src/pdf-text-string.mjs";

const N=PDFName.of;
const spaced=s=>PDFHexString.of(Buffer.from("\ufeff"+s).toString("hex").match(/.{2}/g).join(" \r\n"));
test("PDF 2.0 text, supplementary characters, language spans and byte keys round trip",async()=>{
  const pdf=await PDFDocument.create(),c=pdf.context;
  const a=pdf.addPage(),b=pdf.addPage();
  const title=spaced("图书 \x1bjaJP\x1b🌈️");
  const ref=c.register(c.obj({Title:title,Dest:PDFHexString.of(" 41 ")}));
  pdf.catalog.set(N("Outlines"),c.register(c.obj({First:ref,Last:ref,Count:1})));
  pdf.catalog.set(N("Names"),c.obj({Dests:{Names:[
    PDFString.of("A"),[b.ref,N("Fit")],spaced("A"),[a.ref,N("Fit")]]}}));
  a.node.set(N("Annots"),c.obj([c.register(c.obj({Type:"Annot",Subtype:"Text",Rect:[1,2,12,20],T:spaced("高"),Contents:title}))]));
  const engine=new PdfEngine(),{nodes}=await engine.open(await pdf.save({useObjectStreams:false}));
  assert.equal(nodes[0].title,"图书 🌈️");
  assert.equal(nodes[0].target.page,2);
  const [entry]=commentIndex(engine.pages).rows;
  assert.equal(entry.text,"图书 🌈️");assert.equal(entry.author,"高");
  nodes[0].italic=true;
  const raw=await engine.save({nodes});
  const reopened=await PDFDocument.load(raw);
  const original=reopened.catalog.lookup(N("Outlines")).lookup(N("First")).lookup(N("Title"));
  assert.deepEqual(pdfStringBytes(original),pdfStringBytes(title));
  assert.equal(decodePdfText(original),"图书 🌈️");
  assert.equal(decodePdfText(PDFHexString.of("41 42 4")),"AB@");
  assert.equal(decodePdfText(PDFString.of("ab\\\r\ncd\ref")),"abcd\nef");
  assert.equal(decodePdfText(PDFString.of("\\357\\273\\277\\342\\202\\254")),"€");
  assert.equal(decodePdfText(PDFHexString.fromText("🎐\x1ben\x1bEN")),"🎐EN");
});

async function setup(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"folio-index-test-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const source=path.join(dir,"主要 #1.pdf");
  const other=path.join(dir,"docs");
  await fs.mkdir(other);
  const same=path.join(other,path.basename(source));
  await fs.writeFile(source,"base");await fs.writeFile(same,"second");
  const ctx={open:[source],targets:[],alive:true,calls:[],source,same,dir,other};
  ctx.store=new FileStore(async()=>ctx.targets.shift()||null);
  ctx.bundle=new ContentsBundle({
    request:async data=>{
      ctx.calls.push(data);
      if(data.options.preview)return {preview:"img",items:2};
      const bytes=Buffer.from("%PDF-1.7\n"+data.files[0].file);
      await fs.writeFile(data.output,bytes,{flag:"wx"});
      return {size:bytes.length};
    },
    pick:async()=>ctx.open,active:()=>ctx.alive,store:ctx.store
  });
  ctx.run=data=>ctx.bundle.run(data);
  return ctx;
}
test("only explicit grants are readable and stale sources cannot be saved",async t=>{
  const ctx=await setup(t),{run,source,same,store,dir}=ctx;
  const [file]=await run({op:"add"});
  assert.deepEqual(Object.keys(file).sort(),["name","token"]);
  assert.equal(file.name,path.basename(source));
  await assert.rejects(run({op:"preview",files:[{token:source}]}),/失效/);
  await assert.rejects(run({op:"preview",files:[file,file]}),/失效/);
  const {previewId}=await run({op:"preview",files:[{...file,path:same}],options:{}});
  assert.equal(ctx.calls[0].files[0].path,source);
  ctx.targets=[source];
  await assert.rejects(run({op:"save",previewId}),/保护/);
  assert.equal(await fs.readFile(source,"utf8"),"base");
  const hard=path.join(dir,"copy.pdf");
  await fs.link(source,hard);
  ctx.targets=[hard];
  await assert.rejects(run({op:"save",previewId}),/保护/);
  const target=path.join(dir,"index.pdf");
  ctx.targets=[target];
  await fs.writeFile(source,"changed");
  await assert.rejects(run({op:"save",previewId}),/已更改/);
  await assert.rejects(fs.stat(target),{code:"ENOENT"});
  assert.equal(store.tickets.size,0);
  await run({op:"release",tokens:[file.token]});
  await assert.rejects(run({op:"save",previewId}),/失效/);
  ctx.alive=false;
  await assert.rejects(run({op:"add"}),/失效/);
});
test("index paths follow the final save location after conflict, never the temporary directory",async t=>{
  const ctx=await setup(t),{run,source,store,dir,other}=ctx;
  const target=path.join(other,"master.pdf");
  ctx.targets=[path.join(dir,"master.pdf"),target];
  let initial=true;
  store.replace=async(tmp,file)=>{
    if(initial){initial=false;throw Object.assign(Error("busy"),{code:"EBUSY"});}
    return fs.rename(tmp,file);
  };
  const files=await run({op:"add"});
  const {previewId}=await run({op:"preview",files,options:{}});
  assert.deepEqual(await run({op:"save",previewId,options:{nameOnly:true},files:[]}),{saved:true});
  assert.equal(ctx.calls[1].files[0].file,path.basename(source));
  assert.equal(ctx.calls[2].files[0].file,"../"+path.basename(source));
  assert.equal(await fs.readFile(target,"utf8"),"%PDF-1.7\n../"+path.basename(source));
  assert.equal(store.tickets.size+store.streams.size,0);
});
test("portable file names reject collisions and work after a canceled save",async t=>{
  const ctx=await setup(t),{run,source,same,other}=ctx;
  ctx.open=[source,same,source];
  const files=await run({op:"add"});
  assert.equal(files.length,2);
  const options={nameOnly:true};
  await assert.rejects(run({op:"preview",files,options}),/重复/);
  const {previewId}=await run({op:"preview",files:files.slice(0,1),options});
  assert.deepEqual(await run({op:"save",previewId}),{saved:false});
  ctx.targets=[path.join(other,"index.pdf")];
  assert.deepEqual(await run({op:"save",previewId}),{saved:true});
  assert.equal(ctx.calls.at(-1).files[0].file,path.basename(source));
});
