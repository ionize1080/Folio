import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { ContentsBundle } from "../contents-bundle.cjs";
import { pairData,pairPreview } from "../src/bookmark-pairs.mjs";
import { makeNode,importJSON,parseTOC } from "../src/model.mjs";

test("paired data carries local views without actions and can recover an offset without losing coordinates",()=>{
  const heading=makeNode("Introduction");heading.target={kind:"none"};heading.open=false;
  const target=makeNode("Chapter",1,heading.id);
  target.bold=true;target.target={kind:"dest",page:4,mode:"XYZ",args:[0,2.54321,null],named:"Chapter"};
  const external=makeNode("Web");
  external.target={kind:"preserve",external:true,uri:"https://example.org"};
  const input=importJSON(JSON.stringify({format:"folio-outline/1",nodes:[heading,target,external]}));
  const data=pairData(input);
  assert.equal(data.skipped,1);
  assert.equal(data.named,1);
  assert.equal(data.items[0][5],0);
  assert.equal(data.items[1][5],6);
  assert.equal(data.items[1][0],1);
  assert.ok(!JSON.stringify(data).includes("https://"));
  const a=pairPreview(data,3,0,0,"append");
  assert.ok(a.warning);assert.equal(a.outside,1);
  assert.deepEqual(a.items.map(x=>x[2]),[null,null,null]);
  const b=pairPreview(data,3,-1,199998,"prepend");
  assert.ok(b.tooMany);
  assert.deepEqual(b.items[1].slice(2,5),[3,"XYZ",[0,2.54321,null]]);
  assert.ok(!pairPreview(data,3,-1,199998,"replace").tooMany);
  assert.equal(data.items[1][2],4);
  assert.throws(()=>pairPreview(data,3,-.1,0,"append"),/整数/);
  const bad=pairData(parseTOC("Welcome\t1\nbad",Infinity,0,true));
  assert.equal(bad.bad,1);assert.ok(pairPreview(bad,3,0,0,"append").warning);
});

async function setup(t) {
  const tmp=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(tmp,"folio-pairs-"));
  t.after(async()=>{
    assert.equal(path.dirname(await fs.realpath(dir)),tmp);
    await fs.rm(dir,{force:true,recursive:true});
  });
  const dest=path.join(dir,"output");
  const inner=path.join(dir,"More");
  await fs.mkdir(inner);await fs.mkdir(dest);
  const names=["Book 10.pdf","book 10.csv","book 10.json","Book 2.PDF","BOOK 2.TXT",
    "Résumé.pdf","Re\u0301sume\u0301.xcbkm","More/Book 2.PDF","More/Book 2.json","Unrelated.txt","No data.pdf"];
  await Promise.all(names.map(name=>fs.writeFile(path.join(dir,name),name)));
  const ctx={dir,dest,requests:[],input:dir};
  const controller=new ContentsBundle({
    active:()=>true,pickFolder:async output=>output?ctx.dest:ctx.input,
    progress:msg=>ctx.onProgress?.(msg),request:async params=>{
      ctx.requests.push(params);
      if (!params.output) {
        return ctx.info||{status:"ready",pages:3,bookmarks:2};
      }
      await fs.writeFile(params.output,"copy",{flag:"wx"});
      return {pdfCopy:true,pages:3,size:4,imported:ctx.fail ? 0 : params.imported.length};
    },
  });
  ctx.run=p=>controller.run(p);
  ctx.scan=async(recursive=false)=>{
    const plan=await ctx.run({op:"pick-pairs",recursive});
    ctx.previewId=plan.previewId;ctx.rows=plan.rows;
    return ctx.rows;
  };
  ctx.select=(index=0,option=0)=>({token:ctx.rows[index].choices[option].token,
    items:[[0,"Title",1,"Fit",[],4,"#123456"]]});
  ctx.read=(index,repair=false)=>ctx.run({op:"read-pair",previewId:ctx.previewId,
    token:ctx.select(index).token,repair});
  ctx.save=(selections,extras={})=>ctx.run({op:"save-pairs",previewId:ctx.previewId,
    title:"Copies",position:"append",selections,...extras});
  return ctx;
}

test("only same-stem folder grants can be read and unambiguous relative names survive a rescan",async t=>{
  const c=await setup(t);
  const rows=await c.scan();
  assert.deepEqual(rows.map(x=>x.name),["Book 2.PDF","Book 10.pdf","No data.pdf","Résumé.pdf"]);
  assert.deepEqual(rows.map(x=>x.choices.length),[1,2,0,1]);
  assert.deepEqual(rows[1].choices.map(x=>x.kind),["csv","json"]);
  assert.equal(rows[3].choices[0].kind,"xcbkm");
  assert.ok(!JSON.stringify(rows).includes(c.dir));
  assert.deepEqual((await c.read(0)).bytes,Buffer.from("BOOK 2.TXT"));
  const old=c.select();
  await c.scan(true);
  assert.equal(c.rows[2].name,"More/Book 2.PDF");
  assert.equal(c.rows[2].output,"Book 2 (2).PDF");
  await assert.rejects(c.save([old]),/失效/);
  await assert.rejects(c.save([c.select()]),/失效/);
  await assert.rejects(c.run({op:"read-pair",previewId:c.previewId,token:"Unrelated.txt"}),/失效/);
  await c.read(0);await c.read(2);
  await assert.rejects(c.save([c.select(),c.select()]),/失效/);
  const result=await c.save([c.select(0),c.select(2)],{output:c.dir,input:c.dir,title:"../Copies"});
  assert.equal(result.count,2);assert.equal(result.folder,".._Copies");
  assert.deepEqual((await fs.readdir(path.join(c.dest,result.folder))).sort(),["Book 2 (2).PDF","Book 2.PDF"]);
  assert.equal(await fs.readFile(path.join(c.dir,"Book 2.PDF"),"utf8"),"Book 2.PDF");
  assert.equal(c.requests.at(-1).input,path.join(c.dir,"More","Book 2.PDF"));
});

test("change to PDF or sidecar after reading aborts a write including between output files",async t=>{
  const c=await setup(t);
  await c.scan();await c.read(0);
  await fs.appendFile(path.join(c.dir,"BOOK 2.TXT")," update");
  await assert.rejects(c.save([c.select()]),/更改/);
  await c.read(0);await c.read(1);
  c.onProgress=({current})=>{
    if (current===1) requireChange();
  };
  const {appendFileSync}=await import("node:fs");
  const requireChange=()=>appendFileSync(path.join(c.dir,"Book 10.pdf"),"changed");
  await assert.rejects(c.save([c.select(),c.select(1)]),/更改/);
  assert.deepEqual(await fs.readdir(c.dest),[]);
  c.onProgress=null;c.fail=true;
  await assert.rejects(c.save([c.select()]),/校验/);
  assert.deepEqual(await fs.readdir(c.dest),[]);
});

test("protected copies are excluded, repair needs the same invalid index, release cancels staged copies",async t=>{
  const c=await setup(t);
  await c.scan();
  await assert.rejects(c.read(0,true),/更改/);
  c.info={status:"signed"};assert.equal((await c.read(0)).status,"signed");
  await assert.rejects(c.save([c.select()]),/失效/);
  c.info={status:"invalid",canRepair:true};await c.read(0);
  c.info={status:"ready",pages:3,bookmarks:2,repaired:true};
  await c.read(0,true);assert.equal(c.requests.at(-1).repairXref,true);
  c.onProgress=()=>void c.run({op:"release-pairs",previewId:c.previewId});
  assert.deepEqual(await c.save([c.select()]),{saved:false});
  assert.equal(c.requests.at(-1).repairXref,true);
  assert.deepEqual(await fs.readdir(c.dest),[]);
  await assert.rejects(c.read(0),/失效/);
});
