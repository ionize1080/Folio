import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {FileStore} from "../file-store.cjs";

const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
test("embedded data uses a save dialog with a safe default extension",async ()=>{
  const picks=[];
  const store=new FileStore(async(name,kind)=>{picks.push([name,kind]);return null;});
  for(const name of ["photo.JPG","nested/file.pdf","payload.exe","note.\u202etxt.exe","other","archive.7z"])
    assert.equal(await store.prepare({kind:"attachment",name}),null);
  assert.deepEqual(picks,[["photo.JPG","jpg"],["file.pdf","pdf"],["payload.exe.bin","bin"],
    ["note.txt.exe.bin","bin"],["other.bin","bin"],["archive.7z","7z"]]);
  await assert.rejects(store.prepare({kind:"exe",name:"payload.exe"}),/Invalid save/);
});
async function fixture(t,replace) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"folio-save-conflict-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const original=Buffer.from("original"),file=path.join(dir,"original.pdf");
  const copy=path.join(dir,"copy.pdf");
  await fs.writeFile(file,original);
  const store=new FileStore(async()=>copy,replace);
  const handle=await store.grantRead(file,original);
  const prepare=(id=handle,options={})=>store.prepare({handle:id,kind:"pdf",name:"original.pdf",protect:false,...options});
  const write=(ticket,bytes,more={})=>store.saveFromEditor({ticket,kind:"pdf",bytes,offerCopy:true,...more});
  return {store,original,file,copy,handle,prepare,write};
}
test("tool exports stream in chunks and retain the source after a locked destination",async t=>{
  let attempts=0;
  const {store,file,copy,handle,original}=await fixture(t, async(tmp,dest)=>{
    if (!attempts++) throw Object.assign(Error("locked"),{code:"EPERM"});
    return fs.rename(tmp,dest);
  });
  const dir=path.dirname(file);
  const generated=path.join(dir,"validated.pdf"),retry=path.join(dir,"retry.pdf");
  const data=Buffer.alloc(5*1024**2+37,63);
  data.write("%PDF-1.7");
  await fs.writeFile(generated,data);
  const picks=[file,copy,retry],titles=[];
  store.pick=async(name,kind,title)=>{titles.push(title);return picks.shift()||null;};
  const result=await store.saveGeneratedPDF(generated,data.length,{name:"index.pdf",handle,copyTitle:"Try another location"});
  assert.equal(result.name,"retry.pdf");
  assert.deepEqual(titles,[undefined,"Try another location","Try another location"]);
  assert.equal(hash(await fs.readFile(retry)),hash(data));
  assert.deepEqual(await fs.readFile(file),original);
  assert.equal(store.streams.size,0);
  assert.equal(store.tickets.size,0);
  assert.deepEqual((await fs.readdir(dir)).sort(),["original.pdf","retry.pdf","validated.pdf"]);
});
test("tool export aborts on tab close or cancellation and checks the staged length",async t=>{
  const {store,file,copy,original,handle}=await fixture(t);
  const opts={name:"copy.pdf",handle};
  await assert.rejects(store.saveGeneratedPDF(file,4,opts),/大小无效/);
  await assert.rejects(store.saveGeneratedPDF(file,original.length+1,opts),/大小无效/);
  let active=true;
  const append=store.appendStream.bind(store);
  store.appendStream=async (...args)=>{const result=await append(...args);active=false;return result;};
  assert.equal(await store.saveGeneratedPDF(file,original.length,opts,()=>active),null);
  store.pick=async()=>null;
  assert.equal(await store.saveGeneratedPDF(file,original.length,opts),null);
  assert.equal(store.tickets.size+store.streams.size,0);
  assert.deepEqual(await fs.readdir(path.dirname(copy)),["original.pdf"]);
});
test("external revision survives a tool export and the validated result can be saved again",async t=>{
  const {store,file,copy,original,handle}=await fixture(t);
  const retry=path.join(path.dirname(file),"retry.pdf"),picks=[copy,retry];
  store.pick=async()=>picks.shift()||null;
  const finish=store.finishStream.bind(store);
  store.finishStream=async id=>{
    if (picks.length) await fs.writeFile(copy,"external");
    return finish(id);
  };
  const result=await store.saveGeneratedPDF(file,original.length,{name:"output.pdf",handle});
  assert.equal(result.name,"retry.pdf");
  assert.equal(await fs.readFile(copy,"utf8"),"external");
  assert.deepEqual(await fs.readFile(retry),original);
  assert.equal(store.tickets.size+store.streams.size,0);
});
test("a re-open after an external write cannot silently authorize an older tab",async t=>{
  const {store,original,file,copy,prepare,write}=await fixture(t);
  const other=Buffer.from("external");
  await fs.writeFile(file,other);
  const second=await store.grantRead(file,other);
  assert.equal((await prepare(second)).baseHash,hash(other));
  const pending=await prepare();
  assert.equal(pending.baseHash,hash(original));
  const revised=Buffer.from("revised");
  assert.deepEqual(await write(pending,revised),{offerCopy:"changed"});
  store.pick=async()=>file;
  const same=await prepare(undefined,{forceAs:true});
  assert.deepEqual(await write(same,revised),{offerCopy:"changed"});
  await assert.rejects(prepare(undefined,{copyOnly:true}),/副本/);
  assert.deepEqual(await fs.readFile(file),other);
  store.pick=async()=>copy;
  const copied=await write(await prepare(undefined,{copyOnly:true}),revised);
  assert.equal(copied.sha256,hash(revised));
  assert.deepEqual(await fs.readFile(copy),revised);
  assert.equal((await prepare(second)).baseHash,hash(other));
});
test("a blocked replace offers another path and does not leave a temporary file",async t=>{
  let errorCode="EPERM";
  const {file,copy,original,prepare,write}=await fixture(t,async (a,b)=>{
    if(errorCode)throw Object.assign(new Error("in use"),{code:errorCode});
    await fs.rename(a,b);
  });
  const bytes=Buffer.from("full revision");
  for(const code of ["EPERM","EBUSY","EACCES","EROFS","ENOSPC"]) {
    errorCode=code;
    assert.deepEqual(await write(await prepare(),bytes),{offerCopy:code==="ENOSPC"?"full":"unavailable"});
    assert.deepEqual(await fs.readFile(file),original);
    assert.deepEqual(await fs.readdir(path.dirname(file)),["original.pdf"]);
  }
  await assert.rejects(write(await prepare(),bytes,{offerCopy:false}),/失败/);
  await assert.rejects(write({ticket:"absent"},bytes),/失效/);
  errorCode=null;
  await write(await prepare(undefined,{copyOnly:true}),bytes);
  assert.deepEqual(await fs.readFile(copy),bytes);
});
test("two simultaneous incremental writes cannot interleave or overwrite each other",async t=>{
  const {store,handle,original,file,prepare,write}=await fixture(t);
  const second=await store.grantRead(file,original);
  const append={append:true,baseLength:original.length,baseHash:hash(original)};
  const firstTicket=await prepare(handle),secondTicket=await prepare(second);
  const [a,b]=await Promise.all([
    write(firstTicket,Buffer.from("-A"),append),
    write(secondTicket,Buffer.from("-B"),append)
  ]);
  assert.ok(a.incremental);
  assert.deepEqual(b,{offerCopy:"changed"});
  assert.equal(await fs.readFile(file,"utf8"),"original-A");
  assert.equal((await prepare(handle)).baseHash,a.sha256);
  assert.equal((await prepare(second)).baseHash,hash(original));
  assert.equal(store.writers.size,0);
});
