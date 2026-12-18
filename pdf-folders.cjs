const fs = require("node:fs/promises");
const path = require("node:path");

const natural = new Intl.Collator(undefined, {numeric:true});
const limit = "请选择 1 至 100 份 PDF";

// Only descend into real children of the granted directory. Avoid symlinks,
// junctions and aliases to the same directory while traversing deep trees.
async function* folderFiles(root, recursive, active) {
  const base = await fs.realpath(root);
  const stack = [base], seen = new Set();
  while (stack.length) {
    const dir = stack.pop();
    if (!active()) return;
    const info = await fs.lstat(dir, {bigint:true});
    if (!info.isDirectory() || info.isSymbolicLink()) continue;
    const id = info.ino ? info.dev + "/" + info.ino : dir;
    if (seen.has(id)) continue;
    seen.add(id);
    const handle = await fs.opendir(dir);
    for await (const item of handle) {
      if (!active()) return;
      if (item.isSymbolicLink()) continue;
      const file = path.join(dir, item.name);
      if (item.isDirectory() && recursive) stack.push(file);
      else if (item.isFile()) yield {path:file, name:item.name, relative:path.relative(base,file).split(path.sep).join("/")};
    }
  }
}

async function folderPdfs(root, recursive, active) {
  const list = [];
  for await (const file of folderFiles(root,recursive,active)) {
    if (!/\.pdf$/i.test(file.name)) continue;
    if (list.length >= 100) throw Error(limit);
    list.push(file);
  }
  if (!list.length && active()) throw Error("所选文件夹中没有 PDF");
  return list.sort((a,b)=>natural.compare(a.relative,b.relative));
}

module.exports = {folderFiles,folderPdfs,limit};
