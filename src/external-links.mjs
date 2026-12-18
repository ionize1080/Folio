// Data-only link descriptors. The main process revalidates a web address and
// asks for approval at click time. No launch, script or chained action here.
const controls=/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;
export function webAddress(uri,base) {
  if(typeof uri!=="string"||!uri.trim()||uri.length>8192||controls.test(uri)||uri.includes("\\"))return null;
  try {
    const url=base?new URL(uri,base):new URL(uri);
    if(!["https:","http:"].includes(url.protocol)||!url.hostname||url.username||url.password||
      url.port==="0"||url.href.length>8192)return null;
    return url.href;
  } catch {return null;}
}

// A contact or FTP URI can be written to a bookmark, but cannot be
// handed to a local application by the document.
export function portableUri(uri) {
  if(webAddress(uri))return true;
  if(typeof uri!=="string"||uri.length>8192||controls.test(uri)||uri.includes("\\"))return false;
  try{
    const u=new URL(uri);
    if(u.protocol==="ftp:")return !!u.hostname&&!u.username&&!u.password;
    return (u.protocol==="mailto:"||u.protocol==="tel:")&&!u.host&&!!u.pathname;
  }catch{return false;}
}

export function relativeFile(file) {
  return typeof file==="string"&&file.length<=2048&&/\.pdf$/i.test(file)&&
    !/^[\\/]|[:*?"<>|]/.test(file)&&!controls.test(file);
}

export function validExternal(t,modes) {
  if(t.external!==true||t.page!=null||t.hasNext||t.named!=null)return false;
  if(t.actionType==="URI")return !t.remote&&portableUri(t.uri);
  if(t.actionType!=="GoToR"||t.uri||!relativeFile(t.remote?.file))return false;
  const {destination:d,newWindow}=t.remote;
  if(!d||typeof d!=="object"||(newWindow!=null&&typeof newWindow!=="boolean"))return false;
  if(d.bytes!=null)return d.legacy==null&&d.page==null&&Array.isArray(d.bytes)&&
    d.bytes.length>0&&d.bytes.length<=4096&&d.bytes.every(x=>Number.isInteger(x)&&x>=0&&x<=255);
  if(d.legacy!=null)return d.page==null&&typeof d.legacy==="string"&&/^[\x20-\x7e]{1,1024}$/.test(d.legacy)&&!d.legacy.includes("#");
  if(!Number.isInteger(d.page)||d.page<1||d.page>2**31||typeof d.mode!=="string"||
     !Object.hasOwn(modes,d.mode)||!Array.isArray(d.args)||d.args.length!==modes[d.mode]||
     d.args.some(v=>v!==null&&!Number.isFinite(v)))return false;
  if(d.mode==="FitR"&&(d.args.includes(null)||d.args[2]<=d.args[0]||d.args[3]<=d.args[1]))return false;
  return d.mode!=="XYZ"||d.args[2]===null||d.args[2]>=0;
}
