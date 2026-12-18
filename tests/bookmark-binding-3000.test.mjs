import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ContentsBundle } from "../contents-bundle.cjs";

async function setup(t) {
  const parent = path.resolve(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, "folio-nav-test-"));
  assert.equal(path.dirname(dir), parent);
  t.after(async()=>{
    assert.equal(path.dirname(await fs.realpath(dir)), await fs.realpath(parent));
    await fs.rm(dir,{recursive:true,force:true});
  });
  const output = path.join(dir,"output");
  const other = path.join(dir,"other");
  await fs.mkdir(output); await fs.mkdir(other);
  const paths = [path.join(dir,"Book 2.pdf"),path.join(other,"Book 2.pdf"),
    path.join(dir,"Book 10.pdf"),path.join(dir,"Bad.pdf")];
  for(const [i,f] of paths.entries()) await fs.writeFile(f,"old"+i);
  await fs.writeFile(path.join(dir,"unrelated.txt"),"do not read");
  const ctx = {dir,paths,output,alive:true,records:[],updates:[],selection:paths};
  const controller = new ContentsBundle({
    pick:async()=>ctx.selection,
    pickFolder:async(save)=>save ? ctx.output : dir,
    active:()=>ctx.alive,
    progress:data=>{ctx.updates.push(data);ctx.onProgress?.(data);},
    request:async data=>{
      const index=paths.indexOf(data.input);
      assert.ok(index>=0,"unknown file");
      if(!data.output)return {status:["ready","signed","ready","invalid"][index],pages:3,
        previous:index===0?0:null};
      assert.ok(index===0||index===2);
      ctx.records.push(data);
      const bytes=Buffer.from("rewritten "+index);
      await fs.writeFile(data.output,bytes,{flag:"wx"});
      await ctx.onWrite?.(data);
      return {size:bytes.length,pdfCopy:true,pages:3,links:2,updated:data.options.update&&index===0};
    }
  });
  ctx.run=p=>controller.run(p);
  ctx.preview=async (title="Reading list")=>{
    const files=await ctx.run({op:"add"});
    const result=await ctx.run({op:"inspect-binding",files:files.map((f,i)=>({...f,title:"Chapter "+i})),
      options:{title,update:true,show:true,newWindow:true,output:dir}});
    return {...result,grants:files};
  };
  return ctx;
}

test("folder grants include only PDFs in natural order without reading subdirectories",async t=>{
  const {run}=await setup(t);
  const grants=await run({op:"folder"});
  assert.deepEqual(grants.map(f=>f.name),["Bad.pdf","Book 2.pdf","Book 10.pdf"]);
  assert.ok(grants.every(item=>Object.keys(item).sort().join(",")==="name,token"));
  assert.equal((await run({op:"add"})).length,1);
  await assert.rejects(run({op:"inspect-binding",files:[grants[0],grants[0]],options:{}}),/失效/);
  await assert.rejects(run({op:"inspect-binding",files:grants,options:{title:" "}}),/导航标题/);
  await assert.rejects(run({op:"bind",previewId:"fake"}),/失效/);
});

test("subfolder scans distinguish identical names, ignore junctions and enforce the overall limit",async t=>{
  const {dir,run}=await setup(t);
  const link=path.join(dir,"other","cycle");
  await fs.symlink(dir,link,process.platform==="win32"?"junction":"dir");
  const items=await run({op:"folder",recursive:true});
  assert.deepEqual(items.map(f=>f.relative),["Bad.pdf","Book 2.pdf","Book 10.pdf","other/Book 2.pdf"]);
  assert.equal(items[3].name,"Book 2.pdf");
  assert.ok(items.every(item=>!path.isAbsolute(item.relative)));
  await run({op:"release",tokens:items.map(f=>f.token)});
  await Promise.all(Array.from({length:97},(_,i)=>fs.writeFile(path.join(dir,"other",i+".PDF"),"")));
  await assert.rejects(run({op:"folder",recursive:true}),/100/);
  assert.equal((await run({op:"folder"})).length,3);
});

test("only cached versions and sanitized portable names reach a new, distinct folder",async t=>{
  const ctx=await setup(t);
  const {files,previewId,ready,links,included,grants}=await ctx.preview("../List");
  assert.equal(ready,2);
  assert.equal(links,4);
  assert.equal(included,3);
  assert.equal(files[0].update,true);
  assert.equal(files[1].file,"Book 2 (2).pdf");
  assert.equal(files[1].renamed,true);
  assert.ok(files.every(f=>!Object.hasOwn(f,"path")));
  await assert.rejects(ctx.run({op:"save",previewId}),/失效/);
  const folder=path.join(ctx.output,".._List");
  await fs.mkdir(folder);
  const r=await ctx.run({op:"bind",previewId,files:[{}],output:ctx.dir,options:{title:"elsewhere"}});
  assert.deepEqual(r,{saved:true,folder:".._List (2)",links:4,count:3});
  assert.deepEqual(await fs.readdir(folder),[]);
  const result=path.join(ctx.output,r.folder);
  assert.equal(await fs.readFile(path.join(result,"Book 2 (2).pdf"),"utf8"),"old1");
  assert.equal(await fs.readFile(ctx.paths[0],"utf8"),"old0");
  assert.equal(await fs.readFile(ctx.paths[2],"utf8"),"old2");
  assert.equal(ctx.records.length,2);
  for(const request of ctx.records){
    assert.equal(request.files[1].title,"Chapter 1");
    assert.ok(request.files.every(f=>!f.path));
    assert.equal(request.options.title,"../List");
    assert.equal(request.options.output,undefined);
  }
  assert.deepEqual(ctx.updates.map(p=>p.current),[1,2,3]);
  await ctx.run({op:"release",tokens:[grants[1].token]});
  await assert.rejects(ctx.run({op:"bind",previewId}),/失效/);
});

test("cancel while publishing discards only the new stage and permits a clean retry",async t=>{
  const ctx=await setup(t);
  const {previewId}=await ctx.preview("CON");
  ctx.onProgress=({current})=>{
    if(current===1)void ctx.run({op:"cancel-binding",previewId});
  };
  assert.deepEqual(await ctx.run({op:"bind",previewId}),{saved:false});
  assert.deepEqual(await fs.readdir(ctx.output),[]);
  assert.equal(ctx.records.length,1);
  ctx.onProgress=null;
  assert.equal((await ctx.run({op:"bind",previewId})).folder,"_CON");
});

test("changed sources, revoked grants, and failed writes never publish a partial folder",async t=>{
  for(const mode of ["before","during","revoked","partial","concurrent"]){
    const ctx=await setup(t);
    const {previewId}=await ctx.preview();
    const run=()=>ctx.run({op:"bind",previewId});
    const change=()=>fs.writeFile(ctx.paths[0],"external revision");
    if(mode==="before")await change();
    ctx.onWrite=async()=>{
      if(mode==="during")await change();
      if(mode==="revoked")ctx.alive=false;
      if(mode==="partial")throw Error("interrupted");
      if(mode==="concurrent"){
        await assert.rejects(run(),/失效/);
        throw Error("interrupted");
      }
    };
    await assert.rejects(run(),/源文件已更改|取消|interrupted/);
    assert.deepEqual(await fs.readdir(ctx.output),[]);
    assert.equal(await fs.readFile(ctx.paths[1],"utf8"),"old1");
  }
});
