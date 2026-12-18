// A PDF can propose a relative document name. Only explicit user approval
// allows a new file to be read, and it always opens inside a Folio tab.
const fs=require("node:fs/promises");
const path=require("node:path");
const key=file=>process.platform==="win32"?path.resolve(file).toLowerCase():path.resolve(file);
function relativePdf(base,file){
  if(!base||typeof file!=="string"||file.length>2048||!/\.pdf$/i.test(file)||
     /^[\\/]/.test(file)||/[\0-\x1f\x7f:*?"<>|\u202a-\u202e\u2066-\u2069]/.test(file))return null;
  if(process.platform==="win32"&&/^[\\/]{2}/.test(base))return null;
  const parts=file.split(/[\\/]/);
  if(parts.some(p=>!p||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)||
     (p!=="."&&p!==".."&&/[ .]$/.test(p))))return null;
  return path.resolve(path.dirname(base),...parts);
}
const copy={
  "zh-Hans":["打开关联的 PDF？","打开 PDF","重新定位…","取消","选择关联的 PDF","链接指向的文件不可用，请选择对应的 PDF"],
  "zh-Hant":["開啟連結的 PDF？","開啟 PDF","重新定位…","取消","選取連結的 PDF","找不到連結的檔案，請選取對應的 PDF"],
  en:["Open the linked PDF?","Open PDF","Locate…","Cancel","Select the linked PDF","The linked file is unavailable. Select the corresponding PDF."],
};
const approvals=new WeakMap();
const pending=new WeakSet();
async function followPdf({owner,handle,remote,tabs,store,dialog,win,language,lifetime,current}){
  if(!lifetime||!current()||owner!==tabs.active.wc||pending.has(lifetime))return false;
  const base=store.handles.get(handle);
  const source=base&&key(base)===tabs.active.key?base:null;
  const {file,destination}=remote||{};
  if(typeof file!=="string"||file.length>2048||!/\.pdf$/i.test(file)||!destination)return false;
  const [message,open,locate,cancel,title,unavailable]=copy[language]||copy.en;
  const target=relativePdf(source,file);
  // Limit remembered choices to this source in this tab until reload.
  let approved=approvals.get(lifetime);
  if(!approved||approved.handle!==handle){
    approved={handle,grants:new Map()};
    approvals.set(lifetime,approved);
  }
  const {grants}=approved;
  const valid=()=>current()&&owner===tabs.active.wc&&(!source||key(source)===tabs.active.key);
  pending.add(lifetime);
  try{
    let selected=grants.get(file);
    if(!selected&&target){
      const choice=await dialog.showMessageBox(win,{type:"question",message,detail:target,
        noLink:true,buttons:[open,locate,cancel],cancelId:2,defaultId:0});
      if(!valid()||choice.response===2)return false;
      if(choice.response===0)selected=target;
    }
    let missing=false;
    if(selected) {
      // Do not probe even the existence of a file until consent is given.
      try{if(!(await fs.stat(selected)).isFile())missing=true;}
      catch{missing=true;}
      if(missing){selected=null;grants.delete(file);}
    }
    if(!valid())return false;
    if(!selected){
      const pick=await dialog.showOpenDialog(win,{properties:["openFile"],filters:[{name:"PDF",extensions:["pdf"]}],
        title:missing?unavailable:title});
      if(pick.canceled||!valid())return false;
      selected=pick.filePaths[0];
    }
    if(!selected||!/\.pdf$/i.test(selected)||!path.isAbsolute(selected))return false;
    const destKey=key(selected);
    await tabs.open([selected]);
    const tab=tabs.active;
    if(!current()||tab?.key!==destKey||tab.gone||tab.loading)return false;
    if(grants.size<512)grants.set(file,selected);
    return await tabs.request(tab,"destination",destination);
  }finally{pending.delete(lifetime);}
}
const webCopy={
  "zh-Hans":["用默认浏览器打开网页？","取消","打开网页","复制网址"],
  "zh-Hant":["用預設瀏覽器開啟網頁？","取消","開啟網頁","複製網址"],
  en:["Open this link in the default browser?","Cancel","Open link","Copy URL"],
};
async function followWeb({uri,dialog,shell,clipboard,win,language,lifetime,current}){
  if(!lifetime||!current()||pending.has(lifetime))return false;
  pending.add(lifetime);
  try{
    const {webAddress}=await import("./src/external-links.mjs");
    const url=webAddress(uri);
    if(!url||!current())return false;
    const [message,...buttons]=webCopy[language]||webCopy.en;
    const choice=await dialog.showMessageBox(win,{type:"question",message,detail:url,
      noLink:true,buttons,defaultId:0,cancelId:0});
    if(!current())return false;
    if(choice.response===2){clipboard.writeText(url);return true;}
    if(choice.response!==1)return false;
    await shell.openExternal(url);
    return true;
  }finally{pending.delete(lifetime);}
}
module.exports={relativePdf,followPdf,followWeb};
