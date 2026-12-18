// EverMap control files use indentation for hierarchy. This parser only
// reads data. File paths, menu commands and JavaScript are never executed.
// https://evermap.com/AutoBookmark/BookmarksFromTextFile.htm
import {makeNode,validate,localTarget,exchangeLink} from "./model.mjs";
import {exchangeBudget} from "./bookmark-transfer.mjs";

const separators={comma:",",tab:"\t",semicolon:";",space:" "};
const colors={red:"#ff0000",green:"#00ff00",blue:"#0000ff"};
const views={
  fitpage:["Fit",[]],fitwidth:["FitH",[null]],fitvisible:["FitBH",[null]],
  actualsize:["XYZ",[null,null,1]],inheritzoom:["XYZ",[null,null,null]],
};
const invalid=()=>Error("请检查控制文件的分隔符和字段");
const num=/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
function scalar(text){
  const s=text.trim();
  if(/^null$/i.test(s))return null;
  if(!num.test(s)||!Number.isFinite(Number(s)))return NaN;
  return Number(s)===-32768?null:Number(s);
}
function view(key){
  if(Object.hasOwn(views,key))return views[key];
  if(!key.startsWith("{")||!key.endsWith("}"))return;
  const parts=key.slice(1,-1).split(/[;,]/).map(x=>x.trim());
  if(parts.length!==6)return;
  // In a control file the order is left, right, top, bottom, zoom.
  // In a PDF rectangle the order is left, bottom, right, top.
  const [left,right,top,bottom,zoom]=parts.slice(1).map(scalar);
  if([left,right,top,bottom,zoom].some(Number.isNaN))return;
  switch(parts[0].replace(/^\//,"")){
    case "xyz":return ["XYZ",[left,top,zoom]];
    case "fit":return ["Fit",[]];
    case "fith":return ["FitH",[top]];
    case "fitv":return ["FitV",[left]];
    case "fitr":return ["FitR",[left,bottom,right,top]];
    case "fitb":return ["FitB",[]];
    case "fitbh":return ["FitBH",[top]];
    case "fitbv":return ["FitBV",[left]];
  }
}

function fields(line,delimiter){
  const out=[];
  let start=0,braces=false,quoted=false,prefix=true;
  for(let i=0;i<=line.length;i++){
    const c=line[i];
    if(i<line.length){
      if(c==='"'){
        if(quoted&&line[i+1]==='"'){i++;continue;}
        if(quoted||prefix)quoted=!quoted;
      }
      if(!quoted){
        if(out.length&&prefix&&c==="{")braces=true;
        if(c==="}")braces=false;
      }
      if(prefix&&c.trim())prefix=false;
      if(quoted||braces||c!==delimiter)continue;
    }
    let s=line.slice(start,i).trim();
    if(s.startsWith('"')&&s.endsWith('"')&&s.length>1)s=s.slice(1,-1).replace(/""/g,'"');
    out.push(s);
    if(out.length>128)throw invalid();
    if(delimiter===" ")while(line[i+1]===" ")i++;
    start=i+1;prefix=true;
  }
  if(quoted||braces)throw invalid();
  return out;
}

function labelLookup(labels,pageCount){
  let map;
  return function(label){
    if(labels===false)return;
    if(!Array.isArray(labels)||!labels.length){
      if(/^[1-9]\d*$/.test(label)&&+label<=pageCount)return Number(label);
      return;
    }
    if(!map){
      map=new Map();
      for(const [index,v]of labels.entries()){
        if(typeof v!=="string"||!v.trim())continue;
        const id=v.normalize("NFC");
        map.set(id,map.has(id)?null:index+1);
      }
    }
    return map.get(label.normalize("NFC"));
  };
}

function attributes(node,values,lookup){
  let page,shift=0,hasShift=false,byLabel=false,fit,remote,windowMode,uri,reference,blocked=false;
  if(/^\d+$/.test(values[0]))page=Number(values.shift());
  for(const attr of values){
    if(!attr)continue;
    const key=attr.toLowerCase();
    if(Object.hasOwn(colors,key)){node.color=colors[key];continue;}
    if(/^#[a-f0-9]{6}$/.test(key)){node.color=key;continue;}
    if(key==="bold"||key==="italic"){node[key]=true;continue;}
    if(key==="open"||key==="close"){node.open=key==="open";continue;}
    if(key==="newwindowyes"||key==="newwindowno"){windowMode=key==="newwindowyes";continue;}
    if(/^[-+]\d+$/.test(key)&&!hasShift){hasShift=true;shift=Number(key);continue;}
    if(key.startsWith("plabel:")&&page===undefined){
      byLabel=true;
      page=lookup(attr.slice(7).trim());
      if(!page)blocked=true;
      continue;
    }
    if(key.startsWith("@")&&reference===undefined){
      reference=attr.slice(1).trim();
      if(!reference||reference.length>1024||/[\x00-\x1f]/.test(reference))blocked=true;
      continue;
    }
    if(key.startsWith("file://")&&remote===undefined){
      remote=attr.slice(7).trim();
      if(!remote)blocked=true;
      continue;
    }
    if((key.startsWith("uri:")||/^https?:\/\//.test(key))&&uri===undefined){
      uri=key.startsWith("uri:")?attr.slice(4).trim():attr;
      if(!uri)blocked=true;
      continue;
    }
    const v=view(key);
    if(v&&!fit){fit=v;continue;}
    // Unknown directives and chained actions are never silently remapped to
    // whichever page or external link also happens to occur on this line.
    blocked=true;
  }
  if(blocked||(hasShift&&page===undefined)||reference&&page!==undefined)return {skip:true};
  const external={kind:"external",external:true};
  if(uri){
    if(remote||reference||page!==undefined||fit||windowMode!==undefined)return {skip:true};
    if(/^https?:\/\//i.test(uri))return {skip:true,link:exchangeLink({...external,actionType:"URI",uri})};
    const pdf=/^([^?#]+\.pdf)(?:#(?:page=(\d+)|([a-zA-Z0-9._-]+)))?$/i.exec(uri);
    if(!pdf)return {skip:true};
    remote=pdf[1];reference=pdf[3];
    if(pdf[2])page=Number(pdf[2]);
  }
  if(page!==undefined){
    if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(shift))return {skip:true};
    page+=shift;
    if(!Number.isSafeInteger(page)||page<1)return {skip:true};
  }
  if(reference&&fit)return {skip:true};
  if(remote){
    if(byLabel)return {skip:true};
    if(reference&&!/^[\x20-\x7e]+$/.test(reference))return {skip:true};
    const [mode,args]=fit||views[page?"inheritzoom":"fitpage"];
    const destination=reference?{bytes:Array.from(reference,c=>c.charCodeAt(0))}:{page:page??1,mode,args:[...args]};
    const target={...external,actionType:"GoToR",remote:{file:remote,destination,newWindow:windowMode}};
    return {skip:true,link:exchangeLink(target)};
  }
  if(windowMode!==undefined)return {skip:true};
  if(reference)return {skip:true,reference};
  if(!page&&fit)return {skip:true};
  if(page){
    const [mode,args]=fit||views.inheritzoom;
    const target={kind:"dest",page,mode,args:[...args]};
    if(!localTarget(target))return {skip:true};
    node.target=target;
  }
  return {};
}

export function readBookmarkControl(text,{separator="comma",labels,pageCount=Infinity}={}){
  if(typeof text!=="string"||!Object.hasOwn(separators,separator))throw invalid();
  if(text.length>exchangeBudget)throw Error("书签文件过大，请分支导出");
  const lookup=labelLookup(labels,pageCount);
  const nodes=[],stack=[],skippedAt=[],links=[],references=[];
  let bad=0;
  for(const [original] of text.replace(/^\ufeff/,"").matchAll(/[^\r\n]+/g)){
    if(original.length>131072)throw invalid();
    if(!original.trim())continue;
    const line=original.trimStart();
    let indent=0;
    for(let i=0;i<original.length-line.length;i++)indent+=original[i]==="\t"?4:1;
    while(stack.length&&stack.at(-1).indent>=indent)stack.pop();
    const [title,...values]=fields(line,separators[separator]);
    if(!title.trim()){bad++;continue;}
    if(nodes.length>=200000)throw Error("书签数量无效（最多 200,000 条）");
    const index=nodes.length,node=makeNode(title,1,stack.at(-1)?.id??null);
    node.target={kind:"none"};
    const {reference,link,skip}=attributes(node,values,lookup);
    if(skip)skippedAt.push(index);
    if(reference)references.push({index,name:reference});
    if(link)links.push({index,target:link});
    nodes.push(node);stack.push({id:node.id,indent});
  }
  validate(nodes);
  return {nodes,skippedAt,skipped:skippedAt.length,bad,links,references};
}
