const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { folderFiles, folderPdfs, limit } = require("./pdf-folders.cjs");
const { portableNames, publishCopies } = require("./bookmark-binding.cjs");

const invalid = "文件选择已失效，请重新扫描";
const stale = "PDF 或书签文件已更改，请重新扫描";
const stem = name=>name.replace(/\.[^.]+$/,"").normalize("NFC").toLowerCase();
const label = s=>typeof s==="string" ? s.slice(0,60) : undefined;
const budget = 64 * 1024 * 1024;

async function stamp(file) {
  const s = await fs.lstat(file,{bigint:true}).catch(()=>null);
  if (!s?.isFile() || s.isSymbolicLink() || await fs.realpath(file)!==file) throw Error(stale);
  return {size:Number(s.size), id:[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join("/")};
}

async function versions({pdf,sidecar}) {
  const [a,b] = await Promise.all([stamp(pdf.path),stamp(sidecar.path)]);
  return {stamp:a.id+"|"+b.id,size:b.size};
}

// A grant belongs to one selected folder pair and a single dialog lifetime.
// The renderer receives relative labels and opaque candidate IDs only.
class BookmarkPairs {
  constructor(owner) {
    this.owner=owner;
  }
  active(scan) {
    return this.scan===scan && this.owner.active();
  }
  async pick({recursive,separate,pdfLabel,dataLabel}) {
    if (this.job) throw Error(invalid);
    const scan={id:randomUUID(),entries:new Map()};
    this.scan=scan;
    const active=()=>this.active(scan);
    const root=await this.owner.pickFolder(false,label(pdfLabel));
    if (!root || !active()) return null;
    const other=separate===true ? await this.owner.pickFolder(false,label(dataLabel)) : root;
    if (!other || !active()) return null;
    const docs=await folderPdfs(root,recursive===true,active);
    if (!active()) return null;
    const names=portableNames(docs.map(pdf=>({file:pdf.name})));
    const byStem=new Map();
    const rows=docs.map((pdf,i)=>{
      const key=stem(pdf.relative);
      if (!byStem.has(key)) byStem.set(key,[]);
      const row={name:pdf.relative, output:names[i].file, choices:[]};
      byStem.get(key).push({row,pdf});
      return row;
    });
    for await (const sidecar of folderFiles(other,recursive===true,active)) {
      const kind=/\.(txt|json|csv|xcbkm|xml)$/i.exec(sidecar.name)?.[1]?.toLowerCase();
      if (!kind) continue;
      const candidates=byStem.get(stem(sidecar.relative));
      if (!candidates) continue;
      // Distinct names can normalize to the same key on case-sensitive disks.
      // In this case require exact spelling instead of guessing a PDF.
      const exact=sidecar.relative.slice(0,-kind.length-1);
      const match=candidates.length===1 ? candidates[0] :
        candidates.find(o=>o.pdf.relative.slice(0,-4)===exact);
      if (!match) continue;
      const {row,pdf}=match;
      const token=randomUUID();
      row.choices.push({token,kind,name:sidecar.relative});
      scan.entries.set(token,{pdf,sidecar,kind,file:row.output});
    }
    if (!active()) return null;
    for (const row of rows) row.choices.sort((a,b)=>a.name.localeCompare(b.name));
    return {previewId:scan.id,rows};
  }
  async read({previewId,token,repair,control}) {
    const scan=this.scan, pair=scan?.entries.get(token);
    if (!pair || previewId!==scan.id || this.job || !this.active(scan)) throw Error(invalid);
    pair.info=null;
    const before=await versions(pair);
    if (before.size>budget) throw Error("书签文件过大，请分支导出");
    const repairXref=repair===true && pair.repairable===before.stamp;
    if (repair===true && !repairXref) throw Error(stale);
    const labels=control===true && pair.kind==="txt";
    const info=await this.owner.request({command:"bookmark-binding",input:pair.pdf.path,checkIndex:true,
      repairXref,labels,resolveNames:labels||pair.kind==="xml"});
    if (!this.active(scan)) throw Error(invalid);
    const {status,pages,bookmarks}=info;
    pair.repairable=info.canRepair===true || (repairXref&&info.repaired) ? before.stamp : null;
    if (status!=="ready") return {status,pages,canRepair:!!pair.repairable};
    const bytes=await fs.readFile(pair.sidecar.path);
    if (bytes.length!==before.size || (await versions(pair)).stamp!==before.stamp) throw Error(stale);
    if (!this.active(scan)) throw Error(invalid);
    const repaired=info.repaired===true;
    pair.info={stamp:before.stamp,pages,bookmarks,repaired};
    return {status,pages,bookmarks,bytes,kind:pair.kind,repaired,labels:info.labels,reserved:info.reserved};
  }
  async save({previewId,selections,position,show,title,buttonLabel}) {
    const scan=this.scan;
    if (!scan || previewId!==scan.id || this.job || !this.active(scan)) throw Error(invalid);
    if (!Array.isArray(selections) || !selections.length || selections.length>100) throw Error(limit);
    if (!["append","prepend","replace"].includes(position)) throw Error(invalid);
    const used=new Set();
    let total=0;
    const files=selections.map(({token,items})=>{
      const pair=scan.entries.get(token);
      if (!pair?.info || used.has(pair.pdf.path)) throw Error(invalid);
      used.add(pair.pdf.path);
      if (!Array.isArray(items) || !items.length || (total+=items.length)>200000 ||
          items.length+(position==="replace"?0:pair.info.bookmarks)>200000)
        throw Error("书签数量无效（最多 200,000 条）");
      return {...pair,items};
    });
    const job=this.job={cancelled:false};
    const active=()=>this.active(scan) && !job.cancelled;
    const checkVersions=async()=>{
      for (const f of files) {
        if (!active()) throw Error(invalid);
        if ((await versions(f)).stamp!==f.info.stamp) throw Error(stale);
      }
    };
    try {
      await checkVersions();
      const parent=await this.owner.pickFolder(true,label(buttonLabel));
      if (!parent || !active()) return {saved:false};
      await checkVersions();
      return await publishCopies({
        parent,title:label(title)||"Folio",files,active,checkVersions,
        progress:(current,total)=>{if (active()) this.owner.progress({previewId,current,total});},
        write:async(output,i)=>{
          const {pdf,items,info}=files[i];
          const saved=await this.owner.request({command:"bookmark-binding",input:pdf.path,output,
            imported:items,repairXref:info.repaired,options:{position,show:show===true}});
          if (!saved.pdfCopy || saved.pages!==info.pages || saved.imported!==items.length ||
              saved.size!==(await fs.stat(output)).size) throw Error("批量书签校验失败");
        },
      });
    } catch(e) {
      if (job.cancelled) return {saved:false};
      throw e;
    } finally {this.job=null;}
  }
  release({previewId}) {
    if (!this.scan || this.scan.id!==previewId) return;
    if (this.job) this.job.cancelled=true;
    this.scan=null;
  }
}

module.exports = {BookmarkPairs};
