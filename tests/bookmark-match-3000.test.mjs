import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import {matchFiles} from "../src/bookmark-match.mjs";
import {makeNode} from "../src/model.mjs";
import {ContentsBundle} from "../contents-bundle.cjs";

test("matching prioritizes exact paths, distinguishes repeated names and protects chains",()=>{
  const files=["文档.pdf","A/附录.pdf","B/附录.pdf","chapter-one.pdf","目录.rtf","数据.csv"]
    .map((relative,i)=>({relative,name:relative.split("/").at(-1),token:"file"+i}));
  const nodes=["文档","附录","B\\附录.pdf","1.2. Chapter One","第２章  目录","数据","手动","文档"]
    .map(title=>makeNode(title));
  nodes[0].target={kind:"none"};
  nodes[5].target={kind:"preserve",actionType:"URI",external:true};
  nodes[7].target={kind:"preserve",actionType:"GoTo",page:1,hasNext:true};
  const plan=matchFiles(nodes,nodes,files,{mode:"loose"});
  assert.equal(plan.kept,2);
  assert.deepEqual(plan.rows.map(r=>r.file?.token),["file0",undefined,"file2","file3","file4",undefined]);
  assert.equal(plan.rows[1].ambiguous,true);
  assert.deepEqual(matchFiles(nodes,nodes,files,{policy:"empty"}).rows.map(r=>r.index),[0]);
  const manual=new Map([[nodes[1].id,{token:"file2",page:3}],[nodes[2].id,{token:"",page:1}]]);
  const alt=matchFiles(nodes,nodes,files,{policy:"all",manual});
  assert.equal(alt.rows.length,7);
  assert.equal(alt.rows[1].page,3);
  assert.equal(alt.rows[1].ambiguous,false);
  assert.equal(alt.rows[2].file,null);
  assert.equal(alt.rows[5].file.token,"file5");
  const ordered=matchFiles(nodes,nodes.slice(1,3),files,{mode:"order"});
  assert.deepEqual(ordered.rows.map(r=>r.file?.token),["file0","file1"]);
  assert.equal(matchFiles(nodes,nodes,files,{mode:"manual"}).rows.some(r=>r.file),false);
});

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"folio-match-test-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const a=path.join(root,"A","source.pdf"),b=path.join(root,"B","source.pdf");
  for(const file of [a,b]){
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(file,"mock");
  }
  const txt=path.join(root,"report.txt");
  await fs.writeFile(txt,"report");
  const saved=[],state={files:[a,b,txt,path.join(root,"ignore.tmp")],active:true,
    destinations:[path.join(root,"Output","index.pdf"),path.join(root,"index.pdf")],leases:0};
  const instance=new ContentsBundle({active:()=>state.active,pick:async()=>state.files,pickFolder:async()=>root,
    acquire:handle=>{
      assert.equal(handle,"opened");
      state.leases++;
      return {file:"original.pdf",release:async()=>{state.leases--;}};
    },
    store:{saveGeneratedPDF:async(output,size,opts,active,generate)=>{
      for(const target of state.destinations){
        assert(active());assert.equal(await generate(target),10);
      }
      return true;
    }},
    request:async opts=>{
      assert.equal(opts.command,"bookmark-match");
      if(opts.mode==="inspect"){
        assert(opts.files.every(file=>file.endsWith(".pdf")));
        return {files:opts.files.map(()=>({pages:3}))};
      }
      assert.equal(opts.input,"original.pdf");
      saved.push(opts);
      if(state.touch)await fs.appendFile(a,"other");
      return {size:10,count:opts.targets.length};
    }
  });
  const run=(op,options={})=>instance.run({op,...options});
  const items=await run("pick-match",{pdfOnly:false});
  assert.equal(items.length,3);
  assert(items.every(f=>!f.path&&!f.relative.includes(root)));
  assert.notEqual(items[0].relative,items[1].relative);
  const rows=items.map((f,index)=>({index,title:"Example",token:f.token,page:f.pdf?3:1}));
  const submit=(opts={})=>run("save-match",{sourceHandle:"opened",rows,total:3,...opts});
  return {run,items,rows,submit,saved,state,a};
}
test("retrying in a different output folder recalculates file paths and never overwrites the selected source",async t=>{
  const {run,items,rows,submit,saved,state,a}=await fixture(t);
  assert.deepEqual(await submit(),{saved:true});
  assert.deepEqual(saved.map(o=>o.files.map(f=>f.file)),
    [["../A/source.pdf","../B/source.pdf","../report.txt"],["A/source.pdf","B/source.pdf","report.txt"]]);
  assert.equal(state.leases,0);
  await assert.rejects(submit({nameOnly:true}),/文件名重复/);
  await assert.rejects(submit({rows:[{...rows[0],page:4}]}));
  await assert.rejects(submit({rows:[rows[1],rows[1]]}));
  await assert.rejects(submit({rows:[{...rows[0],token:"foreign"}]}));
  state.destinations=[a];
  await assert.rejects(submit(),/原文件保护/);
  await run("release-match",{tokens:items.map(f=>f.token)});
  await assert.rejects(submit(),/文件选择/);
  assert.equal(state.leases,0);
  assert.equal(saved.length,2);
});
test("changed links fail before publication and the source lease is released",async t=>{
  const {saved,state,submit}=await fixture(t);
  state.touch=true;
  await assert.rejects(submit(),/源文件已更改/);
  assert.equal(state.leases,0);
  await assert.rejects(submit(),/源文件已更改/);
  assert.equal(saved.length,1);
});

test("creating file bookmarks uses picker-owned paths and handles an empty outline",async t=>{
  const {rows,submit,saved}=await fixture(t);
  const plan={append:true,folders:true,total:0,group:"  Folder  ",rows:rows.map(row=>({...row,folders:["untrusted"]}))};
  assert.deepEqual(await submit(plan),{saved:true});
  assert.equal(saved[0].group,"Folder");
  assert.deepEqual(saved[0].files.slice(0,2).map(f=>f.folders),[["A"],["B"]]);
  assert(saved[0].targets.every(t=>!("folders" in t)));
  await assert.rejects(submit({...plan,rows:[{...rows[0],title:" "}]}));
  await assert.rejects(submit({...plan,rows:[rows[0],{...rows[0],index:1}]}));
  await assert.rejects(submit({...plan,group:"a".repeat(1025)}));
});
