// Prepare a portable folder using only previously granted files. No path,
// file name, native request, or destination is accepted from the renderer.
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");

function safeName(raw, fallback, limit=120) {
  let name = raw.replace(/[\\/:*?"<>|\0-\x1f]/g, "_").trim().slice(0,limit)
    .replace(/[\ud800-\udbff]$/, "").replace(/[ .]+$/, "") || fallback;
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) name = "_" + name;
  return name;
}

function portableNames(selected) {
  const used = new Set();
  return selected.map(({file,title})=>{
    const stem = safeName(file.slice(0,-4), "Document", 172);
    let result = stem + file.slice(-4), n = 1;
    const key = name => name.normalize("NFC").toLowerCase();
    while (used.has(key(result))) result = stem + " (" + (++n) + ")" + file.slice(-4);
    used.add(key(result));
    return {file:result, title};
  });
}

async function inspectBinding(selected, options, request, active) {
  const files = [], names = portableNames(selected);
  for (const [index, file] of selected.entries()) {
    if (!active()) throw Error("文件选择已失效，请重新添加 PDF");
    const info = await request({command:"bookmark-binding", input:file.path});
    if (!["ready","locked","signed","outline","invalid"].includes(info.status))
      throw Error("无法读取源文件，请重新选择 PDF");
    const {status, pages, bookmarks, previous} = info;
    files.push({...names[index], status, pages, bookmarks, update:options.update && previous!=null,
      renamed:names[index].file!==file.file});
  }
  const included = files.filter(f=>f.status!=="invalid").length;
  const ready = files.filter(f=>f.status==="ready").length;
  const differentFolders = new Set(selected.map(f=>path.dirname(f.path))).size > 1;
  return {files,included,ready,differentFolders,links:ready*Math.max(0,included-1)};
}

async function directoryId(dir) {
  const s = await fs.lstat(dir,{bigint:true});
  if (!s.isDirectory() || s.isSymbolicLink()) throw Error("输出文件夹已更改");
  return [s.dev,s.ino,s.birthtimeNs].join("/");
}

async function publishBinding({cache, parent, request, checkVersions, active, progress}) {
  const {selected,opts,result} = cache;
  const sources = selected.filter((_,i)=>result.files[i].status!=="invalid");
  const entries = result.files.filter(f=>f.status!=="invalid");
  if (entries.length<2 || !result.ready) throw Error("请至少添加两份 PDF，其中一份可编辑");
  const files = entries.map(({file,title})=>({file,title}));
  const published = await publishCopies({parent,title:opts.title,files,checkVersions,active,progress,
    async write(output,index) {
      const source = sources[index];
      if (entries[index].status==="ready") {
        const saved = await request({command:"bookmark-binding", input:source.path, output,
          files, index, options:opts});
        if (!saved.pdfCopy || saved.links!==files.length-1 ||
            saved.pages!==entries[index].pages || saved.size!==(await fs.stat(output)).size ||
            saved.updated!==entries[index].update) throw Error("跨文件书签校验失败");
      } else {
        // Signed, encrypted or structurally ambiguous inputs remain usable
        // destinations. Keep every byte, including previous revisions.
        await fs.copyFile(source.path,output,constants.COPYFILE_EXCL);
      }
    }
  });
  return {...published,links:result.links};
}

async function publishCopies({parent,title,files,checkVersions,active,progress,write}) {
  const base = path.resolve(parent);
  const folder = safeName(title, "Folio");
  const pending = await fs.mkdtemp(path.join(base,".folio-nav-"));
  const id = await directoryId(pending);
  const intact = async()=>path.dirname(pending)===base && await directoryId(pending)===id;
  let finished = false;
  const ensure = async()=>{
    if (!active()) throw Error("任务已取消");
    if (!await intact()) throw Error("输出文件夹已更改");
  };
  try {
    for (const [index, entry] of files.entries()) {
      await ensure();
      const output = path.join(pending,entry.file);
      if (path.dirname(output)!==pending) throw Error("文件名无效");
      await write(output,index);
      progress(index+1,files.length);
    }
    await checkVersions();
    await ensure();
    // Never merge into a preexisting folder. Publish the complete set in
    // one rename on the same volume and leave a cancelled job unpublished.
    for(let i=1;;i++){
      const name = i===1 ? folder : folder+" ("+i+")";
      const target = path.join(base,name);
      if(path.dirname(target)!==base)throw Error("文件名无效");
      try {await fs.lstat(target);continue;}
      catch(e){if(e.code!=="ENOENT")throw e;}
      await ensure();
      try {await fs.rename(pending,target);}
      catch(e){if(["EEXIST","ENOTEMPTY"].includes(e.code))continue;throw e;}
      finished=true;
      return {saved:true, folder:name, count:files.length};
    }
  } finally {
    if (!finished && await intact().catch(()=>false)) {
      for (const {file} of files) {
        const full = path.join(pending,file);
        if (path.dirname(full)===pending) await fs.unlink(full).catch(()=>{});
      }
      await fs.rmdir(pending).catch(()=>{});
    }
  }
}

module.exports = {inspectBinding,publishBinding,publishCopies,portableNames};
