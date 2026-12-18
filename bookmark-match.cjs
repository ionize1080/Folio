// A short-lived selection for linking existing outline entries. Renderers
// only receive display names and tokens, never capabilities for arbitrary paths.
const fs=require("node:fs/promises");
const path=require("node:path");
const {randomUUID}=require("node:crypto");
const {makeTemp}=require("./temp-store.cjs");
const {folderFiles}=require("./pdf-folders.cjs");

const documents=["pdf","doc","docx","xls","xlsx","ppt","pptx","odt","ods","odp","rtf","txt","csv","md",
  "jpg","jpeg","png","tif","tiff","webp","bmp","gif"];
const key=s=>process.platform==="win32"?s.toLowerCase():s;
const isPDF=f=>/\.pdf$/i.test(f);
const allowed=(f,types)=>types.includes(path.extname(f).slice(1).toLowerCase())&&
  !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(f);
const stale="文件选择已失效，请重新添加文件";
const changed="源文件已更改，请重新预览";
const limit="一次最多关联 1,000 份文件";

class BookmarkMatch {
  constructor(bundle,{identify,state,unchanged}) {
    Object.assign(this,{bundle,identify,state,unchanged});
    this.grants=new Map();
    this.generation=0;
  }
  release(tokens){
    this.generation++;
    for(const token of tokens||[])this.grants.delete(token);
  }
  async pick({folder,recursive,pdfOnly}) {
    const b=this.bundle,epoch=this.generation;
    const active=()=>b.active()&&epoch===this.generation;
    const types=pdfOnly===false?documents:["pdf"];
    const paths=new Set(Array.from(this.grants.values(),g=>key(g.path)));
    const selected=[];
    const add=(file,relative)=>{
      if(!path.isAbsolute(file)||!allowed(file,types))return;
      const absolute=path.resolve(file);
      if(paths.has(key(absolute)))return;
      paths.add(key(absolute));
      if(paths.size>1000)throw Error(limit);
      const name=path.basename(file);
      const display=relative||[path.basename(path.dirname(absolute)),name].filter(Boolean).join("/");
      selected.push({path:absolute,relative:display,name,token:randomUUID()});
    };
    if(folder){
      const root=await b.pickFolder(false);
      if(!root||!active())return [];
      for await(const f of folderFiles(root,recursive===true,active))add(f.path,f.relative);
      selected.sort((a,b)=>a.relative.localeCompare(b.relative,undefined,{numeric:true}));
    }else{
      for(const file of await b.pick(types)||[])add(file);
    }
    if(!active()||!selected.length)return [];
    const versions=await this.state(selected);
    const pdfs=selected.filter(f=>isPDF(f.name));
    // Read page counts only from granted PDFs. Other files are never executed
    // or even parsed. Their standard Launch entries have no arguments.
    if(pdfs.length){
      const info=await b.request({command:"bookmark-match",mode:"inspect",files:pdfs.map(f=>f.path)});
      pdfs.forEach((f,i)=>Object.assign(f,info.files[i]));
    }
    await this.unchanged(selected,versions,changed);
    if(!active())return [];
    return selected.map((f,i)=>{
      this.grants.set(f.token,{...f,version:versions[i]});
      return {token:f.token,name:f.name,relative:f.relative,pdf:isPDF(f.name),
        pages:f.pages||0,locked:!!f.locked,invalid:!!f.invalid};
    });
  }
  async save({sourceHandle,handle,copyTitle,name,rows,total,nameOnly,newWindow,append,folders,group}) {
    const b=this.bundle,epoch=this.generation,active=()=>b.active()&&epoch===this.generation;
    const creating=append===true;
    const validTitle=s=>typeof s==="string"&&s.length<=1024&&!/[\x00-\x1f\x7f-\x9f]/.test(s);
    if(!Array.isArray(rows)||!rows.length||!Number.isSafeInteger(total)||total<0||total>200000||
        (creating?(rows.length>1000||!validTitle(group)):rows.length>total))
      throw Error(stale);
    const selected=[],indices=new Map(),seen=new Set();
    const targets=rows.map(({index,token,page,title})=>{
      const f=this.grants.get(token);
      if(!f||f.invalid||!Number.isInteger(index)||index<0||index>=(creating?1000:total)||seen.has(index)||
          typeof title!=="string"||title.length>32768||!Number.isInteger(page)||page<1||page>(f.pages||1))
        throw Error(stale);
      if(creating&&(!validTitle(title)||!title.trim()||indices.has(token)))throw Error(stale);
      seen.add(index);
      if(!indices.has(token)){indices.set(token,selected.length);selected.push(f);}
      return {index,fileIndex:indices.get(token),page,title};
    });
    if(nameOnly&&new Set(selected.map(f=>key(f.name))).size!==selected.length)
      throw Error("文件名重复，请改用相对路径或重命名文件");
    const versions=selected.map(f=>f.version);
    const verify=()=>this.unchanged(selected,versions,changed);
    await verify();
    if(!active())return {saved:false};
    const lease=b.acquire(sourceHandle);
    let dir;
    try{
      dir=await makeTemp("folio-native-");
      const output=path.join(dir,"linked.pdf");
      const title=typeof name==="string"&&/^[^\\/:*?"<>|\0]{1,190}\.pdf$/i.test(name)?name:"Linked.pdf";
      const result=await b.store.saveGeneratedPDF(output,0,{name:title,handle,copyTitle},active,async target=>{
        if(!isPDF(target))throw Error("请选择 PDF 文件");
        const existing=await this.identify(target).catch(e=>{if(e.code!=="ENOENT")throw e;});
        const files=selected.map(f=>{
          const relative=nameOnly?f.name:path.relative(path.dirname(target),f.path);
          if(key(f.path)===key(target)||existing?.id===f.version.id||
              nameOnly&&key(f.name)===key(path.basename(target)))
            throw Error("原文件保护已开启，请选择不同的副本文件名");
          if(path.isAbsolute(relative))throw Error("请将副本保存到关联文件所在磁盘，或仅使用文件名");
          if(!allowed(relative,documents)||relative.length>2048)throw Error("关联文件路径无效或过长");
          const entry={file:relative.split(path.sep).join("/"),pages:f.pages||1};
          // Only use the labels exposed by the picker, never the user's
          // absolute directory or the relative traversal to the destination.
          if(creating&&folders===true)entry.folders=f.relative.split("/").slice(0,-1);
          return entry;
        });
        await verify();
        await fs.rm(output,{force:true});
        const generated=await b.request({command:"bookmark-match",mode:"save",input:lease.file,output,files,
          targets,total,newWindow:newWindow===true,append:creating,group:creating?group.trim():""});
        if(generated.count!==targets.length)throw Error("关联数量校验失败");
        await verify();
        return generated.size;
      });
      return {saved:!!result};
    }finally{
      await lease.release();
      if(dir)await fs.rm(dir,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
    }
  }
}
module.exports={BookmarkMatch};
