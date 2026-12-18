import {SaxesParser} from "./vendor/saxes.mjs";
import {depths,exchangeLink,localTarget,makeNode,MODES,validate} from "./model.mjs";
import {exchangeBudget} from "./bookmark-transfer.mjs";

const invalid=()=>Error("书签 XML 格式无效，请检查根节点、层级和字段");
const limit=()=>Error("书签文件过大，请分支导出");
const numeric=/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
const rgb=values=>"#"+values.map(v=>Math.round(v*255).toString(16).padStart(2,"0")).join("");
function numbers(text){
  const values=text.trim().split(/\s+/);
  if(values.length!==3||!values.every(v=>numeric.test(v)&&+v>=0&&+v<=1))throw invalid();
  return values.map(Number);
}

function view(text,remote=false){
  const [number,key="XYZ",...rest]=text.trim().split(/\s+/);
  const page=Number(number)+(remote?1:0),mode=key.replace(/^\//,"");
  if(!/^\d+$/.test(number)||!Object.hasOwn(MODES,mode)||rest.length>MODES[mode])return;
  const args=Array.from({length:MODES[mode]},(_,i)=>{
    const v=rest[i];
    return v===undefined||v==="null"?null:numeric.test(v)?Number(v):NaN;
  });
  const target={kind:"dest",page,mode,args};
  if(localTarget(target))return target;
}

const decodeName=value=>value.replace(/\\([0-7]{3}|.)/g,(_,s)=>
  s.length===3?String.fromCharCode(parseInt(s,8)):s);
function readLink(a) {
  if(a.Next!=null||a.Code!=null||a.IsMap!=null||a.JS!=null)return;
  const base={kind:"external",external:true,actionType:a.Action};
  if(a.Action==="URI"&&!a.File&&!a.FolioPath&&!a.Page&&!a.Named&&!a.NamedN)
    return exchangeLink({...base,uri:a.URI});
  if(a.Action!=="GoToR"||a.URI||!!a.File===!!a.FolioPath||[a.Page,a.Named,a.NamedN].filter(Boolean).length!==1)return;
  const remote={file:a.File};
  if(a.FolioPath){
    if(a.FolioPath.length>24576)return;
    try{remote.file=decodeURIComponent(a.FolioPath);}catch{return;}
  }
  if(a.NewWindow!=null){
    if(!/^(true|false)$/.test(a.NewWindow))return;
    remote.newWindow=a.NewWindow==="true";
  }
  if(a.Page){
    // SimpleBookmark uses PDF's zero-based remote page index, unlike GoTo.
    const v=view(a.Page,true);
    if(!v)return;
    remote.destination={page:v.page,mode:v.mode,args:v.args};
  }else{
    const raw=a.Named||a.NamedN;
    if(raw.length>8192)return;
    const name=decodeName(raw);
    if(!/^[\x20-\x7e]+$/.test(name))return;
    remote.destination=a.Named?{bytes:Array.from(name,c=>c.charCodeAt(0))}:{legacy:name};
  }
  return exchangeLink({...base,remote});
}

const attrText=value=>safeText(value).replace(/"/g,"&quot;");
function writeLink(attrs,target){
  const t=exchangeLink(target);
  if(!t)return;
  if(t.actionType==="URI"){
    attrs.push('Action="URI"','URI="'+attrText(t.uri)+'"');
    return;
  }
  const {file,destination:d,newWindow}=t.remote;
  // iText 5 creates /F in PDFDocEncoding and silently drops e.g. CJK
  // characters. Without File it skips the action instead of opening a wrong
  // path. Keep Unicode paths in an optional ASCII extension for round trips.
  const path=/^[\x20-\x7e]+$/.test(file)?'File="'+attrText(file)+'"':
    'FolioPath="'+encodeURIComponent(file)+'"';
  attrs.push('Action="GoToR"',path);
  if(newWindow!=null)attrs.push('NewWindow="'+newWindow+'"');
  if(d.page){
    const values=[d.page-1,d.mode,...d.args.map(v=>v===null?"null":v)];
    attrs.push('Page="'+values.join(" ")+'"');
  }else{
    const name=d.legacy||String.fromCharCode(...d.bytes);
    attrs.push((d.legacy?"NamedN":"Named")+'="'+attrText(name.replace(/\\/g,"\\\\"))+'"');
  }
}

function setTarget(data,n,index,attr){
  n.target={kind:"none"};
  const action=attr.Action;
  if(!action&&!attr.Page&&!attr.Named&&!attr.NamedN&&!attr.File&&!attr.URI&&!attr.Code)return;
  if(action==="GoTo"&&!attr.File&&!attr.FolioPath&&!attr.URI&&!attr.Code&&!attr.Next){
    if(attr.Page&&!attr.Named&&!attr.NamedN){
      const dest=view(attr.Page);
      if(dest){n.target=dest;return;}
    }else if(attr.Named&&!attr.NamedN&&!attr.Page){
      // iText escapes backslashes and control bytes in destination names.
      const name=decodeName(attr.Named);
      if(name.length<=1024&&name.trim()&&!/[\x00-\x1f]/.test(name))
        data.references.push({index,name});
    }
  }
  if(action==="URI"||action==="GoToR"){
    const target=readLink(attr);
    if(target)(data.links??=[]).push({index,target});
  }
  data.skippedAt.push(index);
}

// Resolve name-only entries only against an unambiguous target in the
// destination PDF. Folder imports never bind names to an unrelated file.
export function resolveXMLNames(data,reserved){
  if(!data.references?.length)return;
  const targets=new Map(),resolved=new Set();
  for(const d of reserved){
    const name=d.name??d.named;
    if(!name)continue;
    const found=localTarget(d)?{kind:"dest",page:d.page,mode:d.mode,args:[...d.args],named:name}:null;
    if(!targets.has(name))targets.set(name,found);
    else if(JSON.stringify(targets.get(name))!==JSON.stringify(found))targets.set(name,null);
  }
  for(const {index,name}of data.references){
    const target=targets.get(name);
    if(target){data.nodes[index].target=target;resolved.add(index);}
  }
  data.skippedAt=data.skippedAt.filter(i=>!resolved.has(i));
  data.skipped=data.skippedAt.length;
}

// EverMap's published BOOKMARKS example uses a flat list of ITEMs with
// zero-based INDENT, PDF style flags and fixed-point color components.
// Source paths and document permissions are descriptive, never instructions.
function flatItem(values,levels,data){
  const title=values.NAME,indent=values.INDENT??"0",flags=values.FLAGS??"0";
  if(title==null||title.length>32768||!/^\d+$/.test(indent)||+indent>levels.length||
     !/^\d+$/.test(flags)||!Number.isSafeInteger(+flags))throw invalid();
  levels.length=+indent;
  const n=makeNode(title,1,levels.at(-1)??null);
  n.bold=!!(+flags&2);n.italic=!!(+flags&1);n.open=!/^(?:false|0)$/i.test(values.OPEN||"");
  const components=[0,1,2].map(i=>values["COMPONENT"+i]);
  if(values.COLORSPACE==="1"&&components.every(v=>v!=null&&/^\d+$/.test(v)&&+v<=65536))
    n.color=rgb(components.map(v=>Number(v)/65536));
  else if(values.COLORSPACE==="0"&&/^\d+$/.test(components[0])&&+components[0]<=65536)
    n.color=rgb(Array(3).fill(Number(components[0])/65536));
  n.target={kind:"none"};
  // Do not guess undocumented action codes or a source's page numbering.
  if(values.PAGE&&/^GoTo$/i.test(values.ACTION||"")&&!values.FILE&&!values.URI&&
     !/^false$/i.test(values.VALID||"")&&view(values.PAGE))n.target=view(values.PAGE);
  else data.skippedAt.push(data.nodes.length);
  levels.push(n.id);
  data.nodes.push(n);
}

export function readBookmarkXML(xml){
  if(typeof xml!=="string"||xml.length>exchangeBudget)throw limit();
  const data={nodes:[],skippedAt:[],references:[]},stack=[],levels=[];
  let flat=false,item,units=0,elements=0;
  const parser=new SaxesParser({xmlns:false});
  parser.on("doctype",()=>{throw Error("书签 XML 不允许文档类型或外部实体");});
  parser.on("processinginstruction",()=>{throw invalid();});
  parser.on("error",()=>{throw invalid();});
  parser.on("opentag",({name,attributes:a})=>{
    const parent=stack.at(-1),frame={name,text:""};
    if(stack.length>1024||++elements>3000000||Object.keys(a).length>64)throw limit();
    if(!parent){
      if(name!=="Bookmark"&&name!=="BOOKMARKS")throw invalid();
      flat=name==="BOOKMARKS";
    }else if(!flat){
      if(name!=="Title"||data.nodes.length>=200000)throw invalid();
      if(parent.node)parent.children=true;
      const n=makeNode("",1,parent.node?.id??null);
      const styles=(a.Style||"").toLowerCase().trim().split(/\s+/);
      n.italic=styles.includes("italic");n.bold=styles.includes("bold");
      n.open=String(a.Open??"true").toLowerCase()!=="false";
      if(a.Color)n.color=rgb(numbers(a.Color));
      setTarget(data,n,data.nodes.length,a);
      data.nodes.push(n);frame.node=n;frame.layout=a.FolioLayout;
    }else if(stack.length===1){
      if(name==="ITEM"){
        if(data.nodes.length>=200000)throw limit();
        item=Object.create(null);
      }else if(name!=="SOURCEDOCUMENT")throw invalid();
    }else if(name==="ITEM"||name==="SOURCEDOCUMENT")throw invalid();
    stack.push(frame);
  });
  const text=chunk=>{
    const frame=stack.at(-1);
    if(!frame||(!flat&&!frame.node)||(flat&&stack.length===1)){
      if(chunk.trim())throw invalid();
      return;
    }
    if((units+=chunk.length)>exchangeBudget||frame.text.length+chunk.length>65536)throw limit();
    frame.text+=chunk;
  };
  parser.on("text",text);
  parser.on("cdata",text);
  parser.on("closetag",()=>{
    const frame=stack.pop();
    if(frame.node){
      // Pretty-printed iText adds a newline and indentation around children.
      // Scan the trailing run once, even for a long title containing many newlines.
      let title=frame.text;
      if(frame.children){
        let cut=title.length;
        for(let i=title.length-1;i>=0&&/[ \r\n\t]/.test(title[i]);i--)if(title[i]==="\n")cut=i;
        title=title.slice(0,cut);
      }
      if(title.length>32768)throw invalid();
      frame.node.title=recoverTitle(title,frame.layout);
    }else if(flat&&item){
      if(frame.name==="ITEM"){
        flatItem(item,levels,data);item=null;
      }else if(stack.length===2||stack.at(-1)?.name==="COLOR"){
        if(Object.hasOwn(item,frame.name))throw invalid();
        item[frame.name]=frame.name==="NAME"?frame.text:frame.text.trim();
      }
    }
  });
  parser.write(xml).close();
  validate(data.nodes);
  data.skipped=data.skippedAt.length;
  return data;
}

const escaped={"&":"&amp;","<":"&lt;",">":"&gt;","\r":"&#13;"};
const illegal=/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff\ud800-\udfff]/gu;
const optional=/[\s\x00-\x1f\ufffe\uffff\ud800-\udfff]|[\u{10000}-\u{10ffff}]/gu;
const astral=/[\u{10000}-\u{10ffff}]/gu;
const normalized=s=>s.replace(/\s+/gu," ").trim();
const safeText=s=>s.replace(illegal,"").replace(/[&<>\r]/g,c=>escaped[c]);

// XML 1.0 cannot express every PDF string. iText 5 also collapses spaces
// and drops supplementary characters on XML export. An optional attribute
// describes only these runs, never a second copy of the visible title.
// A renamed title that no longer matches the public text wins.
function textKey(plain){
  let hash=2166136261;
  for(let i=0;i<plain.length;i++)hash=Math.imul(hash^plain.charCodeAt(i),16777619);
  return (hash>>>0).toString(16);
}
function titleLayout(title){
  if(!/^\s|\s$|\s\s|[\x00-\x1f\ufffe\uffff\ud800-\udfff]|[\u{10000}-\u{10ffff}]/u.test(title))return "";
  const pieces=[];
  let at=-1,base=0;
  for(const ch of title){
    if(ch.replace(optional,"")){base++;continue;}
    if(at!==base){pieces.push(base.toString(16)+":");at=base;}
    for(let i=0;i<ch.length;i++)pieces[pieces.length-1]+=ch.charCodeAt(i).toString(16).padStart(4,"0");
  }
  return textKey(title.replace(optional,""))+"."+pieces.join(".");
}
function recoverTitle(visible,layout){
  if(!layout||layout.length>245760||layout.length<7)return visible;
  const base=visible.replace(optional,"");
  let result="",i=0;
  const prefix=textKey(base)+".";
  if(!layout.startsWith(prefix))return visible;
  const pieces=layout.slice(prefix.length).split(".");
  for(const part of pieces){
    const m=/^([a-f0-9]{1,4}):([a-f0-9]+)$/.exec(part);
    if(!m||m[2].length%4)return visible;
    const pos=parseInt(m[1],16);
    if(pos<i||pos>base.length||result.length+pos-i+m[2].length/4>32768)return visible;
    result+=base.slice(i,pos);i=pos;
    for(let j=0;j<m[2].length;j+=4)result+=String.fromCharCode(parseInt(m[2].slice(j,j+4),16));
  }
  result+=base.slice(i);
  if(result.length>32768||result.replace(optional,"")!==base)return visible;
  const publicText=result.replace(illegal,"");
  if(visible===publicText)return result;
  if(normalized(publicText)===normalized(visible)||
     normalized(publicText.replace(astral,""))===normalized(visible))return result;
  return visible;
}

// Use SimpleBookmark's direct page view. An exported name on its own
// cannot be resolved by a reader that does not have the original PDF.
export function writeBookmarkXML(nodes){
  validate(nodes);
  const d=depths(nodes),parts=['<?xml version="1.0" encoding="UTF-8"?>\n<Bookmark>\n'];
  let size=0,open=0;
  for(const n of nodes){
    const depth=d.get(n.id);
    if(depth>1023)throw Error("书签层级过深，请分支导出 XML");
    while(open>depth){parts.push("</Title>");open--;}
    if(depth===0&&size)parts.push("\n");
    const color=[1,3,5].map(i=>+(parseInt(n.color.slice(i,i+2),16)/255).toFixed(7));
    const style=[n.bold?"bold":"",n.italic?"italic":""].filter(Boolean).join(" ");
    const attrs=['Color="'+color.join(" ")+'"'];
    if(style)attrs.push('Style="'+style+'"');
    const layout=titleLayout(n.title);
    if(layout)attrs.push('FolioLayout="'+layout+'"');
    if(n.open===false)attrs.push('Open="false"');
    const t=n.target;
    if(localTarget(t)&&!t.hasNext){
      const page=[t.page,t.mode,...t.args.map(v=>v===null?"null":String(v))];
      attrs.push('Action="GoTo"','Page="'+page.join(" ")+'"');
    }else if(t.kind==="external")writeLink(attrs,t);
    const chunk="<Title "+attrs.join(" ")+">"+safeText(n.title);
    if((size+=chunk.length+8)>exchangeBudget)throw limit();
    parts.push(chunk);open++;
  }
  while(open-->0)parts.push("</Title>");
  parts.push("\n</Bookmark>\n");
  const xml=parts.join("");
  if(new TextEncoder().encode(xml).byteLength>exchangeBudget)throw limit();
  return xml;
}
