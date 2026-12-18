const fs=require("node:fs/promises");
const path=require("node:path");
const { randomUUID }=require("node:crypto");
const { makeTemp }=require("./temp-store.cjs");
const { inspectBinding, publishBinding }=require("./bookmark-binding.cjs");

const key=file=>process.platform==="win32"?file.toLowerCase():file;
const {folderPdfs,limit}=require("./pdf-folders.cjs");
const {BookmarkPairs}=require("./bookmark-pairs.cjs");
const stale="源文件已更改，请重新预览总目录";
const invalid="文件选择已失效，请重新添加 PDF";

async function identify(file) {
  const s=await fs.stat(file,{bigint:true});
  if(!s.isFile())throw Error(invalid);
  return {id:s.ino ? [s.dev,s.ino].join("/") : key(file),
    stamp:[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join("/")};
}
async function state(files) {
  return Promise.all(files.map(async f=>{
    try {return await identify(f.path);}
    catch {throw Error("无法读取源文件，请重新选择 PDF");}
  }));
}
async function unchanged(files,versions,message=stale) {
  const now=await state(files);
  if(now.some(({stamp},i)=>stamp!==versions[i].stamp))throw Error(message);
}

class ContentsBundle {
  constructor({pick,request,store,active,pickFolder,acquire,progress=()=>{}}) {
    this.acquire=acquire;
    this.pick=pick;
    this.pickFolder=pickFolder;
    this.progress=progress;
    this.request=request;
    this.store=store;
    this.active=active;
    this.files=new Map();
    this.previews=new Map();
    this.epoch=0;
    this.pairs=new BookmarkPairs(this);
    const {BookmarkMatch}=require("./bookmark-match.cjs");
    this.match=new BookmarkMatch(this,{identify,state,unchanged});
  }
  release(tokens) {
    this.epoch++;
    this.previews.clear();
    for(const token of tokens)this.files.delete(token);
  }
  async add(folder=false,recursive=false) {
    const epoch=this.epoch;
    let paths;
    const relative=new Map();
    if(folder){
      const dir=await this.pickFolder(false);
      if(!dir)return [];
      const list=await folderPdfs(dir,recursive,()=>this.active()&&epoch===this.epoch);
      paths=list.map(item=>item.path);
      if(recursive)for(const item of list)relative.set(item.path,item.relative);
    }else paths=await this.pick();
    if(!paths?.length||!this.active()||epoch!==this.epoch)return [];
    if(paths.length>100)throw Error(limit);
    const known=new Set(Array.from(this.files.values(),f=>key(f.path)));
    const fresh=[];
    for(const name of paths) {
      if(!/\.pdf$/i.test(name)||!path.isAbsolute(name))throw Error("请选择 PDF 文件");
      const file=path.resolve(name);
      if(known.has(key(file)))continue;
      known.add(key(file));
      fresh.push({path:file,name:path.basename(file),token:randomUUID()});
    }
    if(known.size>100)throw Error(limit);
    await state(fresh);
    if(!this.active()||epoch!==this.epoch)return [];
    for(const item of fresh)this.files.set(item.token,item);
    return fresh.map(({name,token,path})=>relative.has(path)?{name,token,relative:relative.get(path)}:{name,token});
  }
  selection(files) {
    if(!Array.isArray(files)||!files.length||files.length>100)throw Error(limit);
    const used=new Set();
    return files.map(({token,title})=>{
      const source=this.files.get(token);
      if(!source||used.has(token))throw Error(invalid);
      used.add(token);
      return {path:source.path,file:source.name,
        title:typeof title==="string"&&title.trim()?title.trim().slice(0,256).replace(/[\ud800-\udbff]$/,""):
          source.name.replace(/\.pdf$/i,"").trim()||source.name};
    });
  }
  async preview({files,options,page}) {
    const selected=this.selection(files);
    const opts={...options,preview:false};
    if(opts.nameOnly && new Set(selected.map(f=>key(f.file))).size!==files.length)
      throw Error("文件名重复，请改用相对路径或重命名文件");
    const epoch=this.epoch;
    // Cache the actual selection and options, never trust new save-time values.
    const versions=await state(selected);
    const result=await this.request({command:"contents-bundle",files:selected,
      options:{...opts,preview:true,previewPage:page}});
    await unchanged(selected,versions);
    if(epoch!==this.epoch||!this.active())throw Error(invalid);
    const previewId=randomUUID();
    if(this.previews.size>=4)this.previews.delete(this.previews.keys().next().value);
    this.previews.set(previewId,{selected,versions,opts});
    return {...result,previewId};
  }
  async save({previewId,copyTitle,name,handle}) {
    const cached=this.previews.get(previewId);
    if(!cached||cached.binding||!this.active())throw Error(invalid);
    const active=()=>this.active() && cached===this.previews.get(previewId);
    const {selected,versions,opts}=cached;
    const dir=await makeTemp("folio-native-");
    const output=path.join(dir,"index.pdf");
    try {
      const title=typeof name==="string" && /^[^\\/:*?"<>|\0]{1,190}\.pdf$/i.test(name)?name:"Index.pdf";
      const result=await this.store.saveGeneratedPDF(output,0,{name:title,copyTitle,handle},active,async target=>{
        if(!/\.pdf$/i.test(target))throw Error("请选择 PDF 文件");
        const existing=await identify(target).catch(e=>{
          if(e.code!=="ENOENT")throw e;
        });
        if(selected.some((f,i)=>key(f.path)===key(target)||existing?.id===versions[i].id))
          throw Error("原文件保护已开启，请选择不同的副本文件名");
        const base=path.dirname(target);
        const files=selected.map(f=>{
          const relative=opts.nameOnly?f.file:path.relative(base,f.path);
          if(path.isAbsolute(relative))throw Error("请将总目录保存到源文件所在磁盘，或选择仅使用文件名");
          const file=relative.split(path.sep).join("/");
          if(opts.nameOnly&&key(file)===key(path.basename(target)))
            throw Error("总目录与源文件同名，请更换总目录文件名");
          return {...f,file};
        });
        await unchanged(selected,versions);
        await fs.rm(output,{force:true});
        const generated=await this.request({command:"contents-bundle",files,options:opts,output});
        await unchanged(selected,versions);
        return generated.size;
      });
      return {saved:!!result};
    } finally {
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
    }
  }
  async prepareBinding({files,options}) {
    const selected=this.selection(files);
    if(selected.length<2)throw Error("请至少添加两份 PDF，其中一份可编辑");
    const title=typeof options?.title==="string"?options.title.trim().slice(0,128).replace(/[\ud800-\udbff]$/,""):"";
    if(!title)throw Error("请输入导航标题");
    const opts={title,newWindow:options.newWindow===true,show:options.show===true,
      last:options.last===true,update:options.update===true};
    const epoch=this.epoch;
    const active=()=>this.active()&&epoch===this.epoch;
    const versions=await state(selected);
    const result=await inspectBinding(selected,opts,this.request,active);
    await unchanged(selected,versions,"源文件已更改，请重新预览");
    if(!active())throw Error(invalid);
    const previewId=randomUUID();
    if(this.previews.size>=4)this.previews.delete(this.previews.keys().next().value);
    this.previews.set(previewId,{binding:true,selected,versions,opts,result});
    return {...result,previewId};
  }
  async bind({previewId,buttonLabel}) {
    const cache=this.previews.get(previewId);
    if(!cache?.binding||this.binding||!this.active())throw Error(invalid);
    const job=this.binding={previewId,cancelled:false};
    const active=()=>this.active() && !job.cancelled && cache===this.previews.get(previewId);
    const checkVersions=()=>unchanged(cache.selected,cache.versions,"源文件已更改，请重新预览");
    try{
      await checkVersions();
      if(!active())throw Error(invalid);
      const parent=await this.pickFolder(true,buttonLabel);
      if(!parent||!active())return {saved:false};
      await checkVersions();
      return await publishBinding({cache,parent,active,checkVersions,request:this.request,
        progress:(current,total)=>{if(active())this.progress({previewId,current,total});}});
    }catch(error){
      if(job.cancelled)return {saved:false};
      throw error;
    }finally{this.binding=null;}
  }
  async run(payload) {
    if(!this.active())throw Error(invalid);
    switch(payload?.op){
      case "pick-match":return this.match.pick(payload);
      case "save-match":return this.match.save(payload);
      case "release-match":return this.match.release(payload.tokens);
      case "pick-pairs":return this.pairs.pick(payload);
      case "read-pair":return this.pairs.read(payload);
      case "save-pairs":return this.pairs.save(payload);
      case "release-pairs":return this.pairs.release(payload);
      case "add":return this.add();
      case "folder":return this.add(true,payload.recursive===true);
      case "inspect-binding":return this.prepareBinding(payload);
      case "bind":return this.bind(payload);
      case "cancel-binding":
        if(this.binding && this.binding.previewId===payload.previewId)this.binding.cancelled=true;
        return;
      case "release":return this.release(Array.isArray(payload.tokens)?payload.tokens:[]);
      case "preview":return this.preview(payload);
      case "save":return this.save(payload);
      default:throw Error(invalid);
    }
  }
}

module.exports={ ContentsBundle };
