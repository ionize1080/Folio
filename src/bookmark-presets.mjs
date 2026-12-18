const keys=["page","label","pages","filename","text","selection"];
const zoomTypes=["default","inherit","current","actual","Fit","FitH","FitV","FitB"];
export const maxPresets=200;

export function validatePreset(item){
  const {title,zoom="default",style="default",color="",where="after"}=item||{};
  if(typeof title!=="string"||!title.trim()||title.length>1024||/[\x00-\x1f\x7f-\x9f]/.test(title)||
      !zoomTypes.includes(zoom)||!["default","plain","bold","italic","both"].includes(style)||
      typeof color!=="string"||color!==""&&!/^#[0-9a-f]{6}$/i.test(color)||
      !["after","child","append"].includes(where))throw Error("请检查标题模板、样式和插入位置");
  return {title:title.trim(),zoom,style,color:color.toLowerCase(),where};
}

export function readPresets(text){
  let data;
  try{data=JSON.parse(text.replace(/^\uFEFF/,""));}
  catch{throw Error("无法读取常用书签标题文件");}
  if(data?.format!=="folio-bookmark-presets"||data.version!==1||!Array.isArray(data.presets)||
      data.presets.length>maxPresets)throw Error("无法读取常用书签标题文件");
  return data.presets.map(validatePreset);
}

export function savePresets(items){
  if(items.length>maxPresets)throw Error("最多可保存 200 个常用标题");
  return JSON.stringify({format:"folio-bookmark-presets",version:1,presets:items.map(validatePreset)},null,2);
}

// A template is data. Expansion is a single pass so a filename or selected
// passage containing braces cannot inject a second substitution.
export function presetTitle(template,values){
  return template.replace(/\{\{|\}\}|\{([a-z]+)\}/g,(token,key)=>{
    if(token==="{{")return "{";
    if(token==="}}")return "}";
    if(!keys.includes(key))return token;
    return String(values[key]??"").replace(/[\x00-\x1f\x7f-\x9f\s]+/gu," ").trim().slice(0,1024);
  }).trim();
}

export function formatPreset(node,preset){
  if(preset.style!=="default"){
    node.bold=["bold","both"].includes(preset.style);
    node.italic=["italic","both"].includes(preset.style);
  }
  if(preset.color)node.color=preset.color;
  return node;
}

export async function firstTextLine(pdf,page){
  const p=await pdf.getPage(page);
  const {items}=await p.getTextContent();
  let line="";
  for(const item of items){
    if(typeof item.str!=="string")continue;
    line+=item.str;
    if((item.hasEOL&&line.trim())||line.length>=1024)break;
  }
  return line.trim().slice(0,1024);
}

export async function presetValues(S,selection,text){
  const pdf=S.pdf,page=selection?.page||S.page;
  const values={page,pages:S.info.pageCount,label:S.labels?.[page-1]||page,
    filename:S.name.replace(/\.pdf$/i,""),selection:selection?.text||""};
  if(text)values.text=await firstTextLine(pdf,page);
  return values;
}
