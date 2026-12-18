// Read navigation data without executing actions. Never follow nested, script,
// launch or embedded-file actions when displaying or indexing a document.
import {PDFName,PDFDict,PDFArray,PDFNumber,PDFNull,PDFHexString,PDFString} from "./vendor/pdf-lib.js";
import {byteKey} from "./named-destinations.mjs";
import {decodePdfText,pdfStringBytes} from "./pdf-text-string.mjs";
import {MODES} from "./model.mjs";
import {validExternal,webAddress} from "./external-links.mjs";

const N=PDFName.of;
const string=v=>v instanceof PDFString || v instanceof PDFHexString;
const text=v=>string(v)?decodePdfText(v):"";
const number=v=>v instanceof PDFNumber?v.asNumber():NaN;

export function navigationView({page,mode,args},count) {
  if (!Number.isSafeInteger(page) || page<1 || page>count ||
      typeof mode!=="string" || !Object.hasOwn(MODES,mode) ||
      !Array.isArray(args) || args.length!==MODES[mode] ||
      args.some(x=>x!==null&&!Number.isFinite(x)))return null;
  if (mode==="FitR" && (args.includes(null)||args[2]<=args[0]||args[3]<=args[1]))return null;
  if (mode==="XYZ" && args[2]!==null && args[2]<0)return null;
  return {page,mode,args};
}

export function uriText(v) {
  if(!string(v))return "";
  const bytes=pdfStringBytes(v);
  if(bytes[0]===254&&bytes[1]===255)return text(v);
  try{return new TextDecoder("utf-8",{fatal:true}).decode(bytes);}
  catch{return text(v);}
}

export function actionUri(engine,action) {
  if(!(action instanceof PDFDict)||action.lookup(N("S"))!==N("URI")||
    action.has(N("Next"))||action.lookup(N("IsMap"))?.asBoolean?.())return null;
  const source=uriText(action.lookup(N("URI"))).replace(/\0+$/,"").trim();
  const base=engine.doc.catalog.lookup(N("URI"));
  const root=base instanceof PDFDict?webAddress(uriText(base.lookup(N("Base")))):null;
  return webAddress(source)||webAddress(source,root);
}

const hexBytes=bytes=>PDFHexString.of(Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join(""));

export function externalAction(ctx,t) {
  if(!validExternal(t,MODES))throw Error("跳转目标无效");
  if(t.actionType==="URI")
    return ctx.obj({S:"URI",URI:hexBytes(new TextEncoder().encode(t.uri))});
  const {file,destination:d,newWindow}=t.remote;
  const F=/^[\x20-\x7e]+$/.test(file)?hexBytes(new TextEncoder().encode(file)):PDFHexString.fromText(file);
  const D=d.bytes?hexBytes(d.bytes):d.legacy?N(d.legacy):[d.page-1,N(d.mode),...d.args];
  return ctx.obj({S:"GoToR",F:{Type:"Filespec",F,UF:PDFHexString.fromText(file)},D,
    ...(typeof newWindow==="boolean"?{NewWindow:newWindow}:{})});
}

export function remoteGoTo(action) {
  if(!(action instanceof PDFDict)||action.lookup(N("S"))!==N("GoToR")||action.has(N("Next")))return null;
  const spec=action.lookup(N("F"));
  if(spec instanceof PDFDict && (spec.has(N("FS")) || spec.has(N("EF")) || spec.has(N("RF"))))return null;
  const file=spec instanceof PDFDict?text(spec.lookup(N("UF")))||text(spec.lookup(N("F"))):text(spec);
  if(file.length>2048 || !/\.pdf$/i.test(file) || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(file))return null;
  const d=action.lookup(N("D"));
  const newWindow=action.lookup(N("NewWindow"))?.asBoolean?.();
  const other=typeof newWindow==="boolean"?{newWindow}:{};
  if(d instanceof PDFName)return {file,destination:{legacy:d.decodeText()},...other};
  if(string(d)){
    const bytes=pdfStringBytes(d);
    if(!bytes.length||bytes.length>4096)return null;
    return {file,destination:{bytes:Array.from(bytes)},...other};
  }
  if(!(d instanceof PDFArray)||d.size()<2)return null;
  const mode=d.lookup(1);
  if(!(mode instanceof PDFName)||!Object.hasOwn(MODES,mode.decodeText()))return null;
  const args=[];
  for(let i=0;i<MODES[mode.decodeText()];i++){
    const v=i+2<d.size()?d.lookup(i+2):null;
    args.push(v==null||v===PDFNull?null:number(v));
  }
  const destination=navigationView({page:number(d.lookup(0))+1,mode:mode.decodeText(),args},Number.MAX_SAFE_INTEGER);
  return destination?{file,destination,...other}:null;
}

export function remoteDestination(engine,request) {
  if(!request || typeof request!=="object")return null;
  if(typeof request.legacy==="string"){
    const raw=engine.legacyDests.get(request.legacy);
    return raw?engine.parseDest(raw):null;
  }
  if(request.bytes){
    const bytes=request.bytes;
    if(!Array.isArray(bytes)||!bytes.length||bytes.length>4096||
        !bytes.every(v=>Number.isInteger(v)&&v>=0&&v<=255))return null;
    const raw=engine.byteDests.get(byteKey(Uint8Array.from(bytes)));
    return raw?engine.parseDest(raw):null;
  }
  return navigationView(request,engine.pages.length);
}

function positions(values) {
  if(!(values instanceof PDFArray)||values.size()>8192)return [];
  const coords=Array.from({length:values.size()},(_,i)=>number(values.lookup(i)));
  return coords.every(Number.isFinite)?coords:[];
}

export function pageLinks(engine,page,includeWeb=false) {
  const list=engine.pages[page-1]?.node.lookup(N("Annots"));
  if(!(list instanceof PDFArray))return [];
  const rows=[];
  for(let i=0;i<list.size()&&rows.length<5000;i++){
    try{
      const link=list.lookup(i);
      if(!(link instanceof PDFDict)||link.lookup(N("Subtype"))!==N("Link")||
          (number(link.lookup(N("F")))&(1|2|32))||link.has(N("OC")))continue;
      const rect=positions(link.lookup(N("Rect")));
      if(rect.length!==4||rect[0]===rect[2]||rect[1]===rect[3])continue;
      const a=link.lookup(N("A"));
      let target;
      if(a!=null){
        if(!(a instanceof PDFDict)||a.has(N("Next")))continue;
        if(a.lookup(N("S"))===N("GoTo"))target=engine.parseDest(a);
        else {
          const remote=remoteGoTo(a);
          if(remote)target={remote};
          else if(includeWeb&&!link.has(N("Dest"))){
            const uri=actionUri(engine,a);
            if(uri)target={actionType:"URI",uri,web:true};
          }
        }
      } else if(link.has(N("Dest")))target=engine.parseDest(link.get(N("Dest")));
      if(!target)continue;
      const quad=positions(link.lookup(N("QuadPoints")));
      rows.push({rect,quad:quad.length%8===0?quad:[],target,label:text(link.lookup(N("Contents"))).slice(0,256)});
    }catch{/* One malformed annotation must not hide the remaining links. */}
  }
  return rows;
}
