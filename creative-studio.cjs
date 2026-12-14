// Editors execute inside Folio. The host only reads explicitly imported assets.
const fs=require('node:fs/promises'),path=require('node:path');
const ALLOWED_ASSET_EXT=new Set(['.png','.jpg','.jpeg','.webp','.gif','.bmp','.tif','.tiff','.avif','.exr','.hdr','.svg','.svgz','.psd','.psb','.ora','.kra','.pdf','.ai','.eps','.dxf','.pcraft','.vectorcraft','.json']);
const MAX_ASSET_BYTES=128*1024*1024;
async function readCreativeAsset(file){
  if(typeof file!=='string'||!path.isAbsolute(file))throw Error('请提供素材的完整路径');
  const ext=path.extname(file).toLowerCase();
  if(!ALLOWED_ASSET_EXT.has(ext))throw Error('不支持的素材文件类型：'+(ext||'(无扩展名)'));
  const st=await fs.stat(file);
  let data;
  if(st.isDirectory()){
    if(ext!=='.pcraft')throw Error('仅支持 .pcraft 工程目录');
    const entries=new Map();let total=0;
    async function walk(dir,prefix=''){
      for(const e of await fs.readdir(dir,{withFileTypes:true})){
        const full=path.join(dir,e.name);
        if(e.isDirectory())await walk(full,prefix+e.name+'/');
        else if(e.isFile()){
          const buf=new Uint8Array(await fs.readFile(full));
          total+=buf.byteLength;if(total>MAX_ASSET_BYTES)throw Error('素材工程超过 128 MB 上限');
          entries.set(prefix+e.name,buf);
        }
      }
    }
    await walk(file);const {zipBlob}=await import('./src/zip-store.mjs');data=Buffer.from(await zipBlob(entries).arrayBuffer());
  }else{
    if(!st.isFile()||st.size>MAX_ASSET_BYTES)throw Error('素材文件无效或超过 128 MB 上限');
    data=await fs.readFile(file);
  }
  return {data:data.toString('base64'),name:path.basename(file),extension:ext.slice(1),bytes:data.length};
}
const uiFontCache=new Map();
// Only host interface faces are readable here. User supplied font/file paths are
// never accepted, and Windows font files stay on the user's own computer.
async function readCreativeUIFonts(language='en'){
  const locale=language==='zh-Hant'?'zh-Hant':'zh-Hans';
  if(uiFontCache.has(locale))return uiFontCache.get(locale);
  const pending=(async()=>{
    const directory=path.join(process.env.WINDIR||'C:\\Windows','Fonts'),fonts=[];
    for(const [name,file,index] of [['regular','segoeui.ttf',0],['semibold','seguisb.ttf',0],['mono','consola.ttf',0],['cjk',locale==='zh-Hant'?'msjh.ttc':'msyh.ttc',1]]){
      try{const data=await fs.readFile(path.join(directory,file));if(data.length<=32*1024*1024)fonts.push({name,index,data:data.toString('base64')});}catch{}
    }
    if(!fonts.some(f=>f.name==='cjk')){try{const data=await fs.readFile(path.join(__dirname,'src/vendor/folio-ui.ttf'));fonts.push({name:'cjk',index:0,data:data.toString('base64')});}catch{}}
    return {fonts,source:'host-interface',language:locale};
  })();uiFontCache.set(locale,pending);return pending;
}
module.exports={readCreativeAsset,readCreativeUIFonts};
