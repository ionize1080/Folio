// Contents settings are independent of the document. Only explicit export
// adds pages or links, and it always targets a new copy.
import { nativeRequest } from "./native-source.mjs";
import { presetFields, setupPresets } from "./contents-templates.mjs";
import { bundleFields } from "./contents-bundle.mjs";
import { t } from "./i18n.mjs";

const units={mm:72/25.4,cm:72/2.54,in:72,pt:1};
const lengths=["width","height","marginLeft","marginRight","marginTop","marginBottom","indent","itemGap"];
export const fonts=[["noto","思源黑体"],["sans","无衬线体"],["serif","衬线体"],["mono","等宽字体"]];
const parts=[["title","目录标题"],["level1","第 1 级"],["level2","第 2 级"],["level3","第 3 级"],["numbers","页码"]];
const options={
  classic:["#194b99","#194b99","#192639","#46586e","noto"],
  plain:["#181818","#202020","#292929","#424242","sans"],
  book:["#683625","#683625","#2b2520","#665749","serif"],
  cool:["#075b55","#075b55","#172f37","#456268","sans"],
};

export function contentsFields(scope,total,{input,select,check}) {
  const measure=(key,label,value,min=0,max=5000,step="any")=>
    input(key,label,"number",'required min="'+min+'" max="'+max+'" step="'+step+'" value="'+value+'"');
  const section=(key,label,body)=>'<details data-section="'+key+'"><summary>'+label+
    '</summary><div class="bp-subgrid">'+body+'</div></details>';
  return '<div class="bp-long bp-subgrid">'+
    input("title","目录标题","text",'maxlength="160"')+
    select("position","目录位置",[["before","指定页之前"],["current","当前页之前"],["end","文档末尾"],["update","更新已有目录"],
      ...(window.desktop?.contentsBundle?[["bundle","独立或跨文件总目录"]]:[])])+
    bundleFields({check})+
    measure("minLevel","起始层级",1,1,10000,1)+measure("depth","结束层级（0 为全部）",0,0,10000,1)+
    scope+
    select("updateGroup","要更新的目录",[["auto","自动识别已有目录"]])+
    measure("insertAt","插入到此页之前",1,1,total+1,1)+
    select("invalid","无本地跳转的书签",[["skip","跳过"],["heading","仅保留标题"]])+
    check("includeBookmark","添加目录书签")+
    '<p class="bp-caption bp-long" data-toc-update hidden></p></div>'+
    section("paper","纸张与页边距",
      select("paper","纸张",[["a4","A4"],["source","与原文首页相同"],["a3","A3"],["a5","A5"],["b5","B5"],
        ["letter","Letter"],["legal","Legal"],["custom","自定义"]])+
      select("orientation","方向",[["auto","保持纸张方向"],["portrait","纵向"],["landscape","横向"]])+
      measure("width","宽度",210)+measure("height","高度",297)+
      select("units","尺寸单位",Object.keys(units).map(k=>[k,k]))+
      check("equalMargins","四边等距")+
      measure("marginTop","上边距",16)+measure("marginBottom","下边距",14)+
      measure("marginLeft","左边距",17)+measure("marginRight","右边距",17))+
    section("text","文字与层级样式",
      select("theme","配色与字体",[["classic","经典蓝"],["plain","黑白"],["book","暖棕"],["cool","松石绿"]])+
      measure("size","基础字号（pt）",11,6,48)+
      select("stylePart","样式对象",parts)+select("styleFont","字体",fonts)+
      measure("styleSize","字号（pt）",24,6,96)+input("styleColor","文字颜色","color")+
      check("styleBold","粗体")+check("styleItalic","斜体")+
      select("titleAlign","标题对齐",[["left","左对齐"],["center","居中"],["right","右对齐"]])+
      measure("leading","行距倍数",1.48,1.1,3)+
      measure("indent","每级缩进",5.6,0,144)+measure("itemGap","段后间距",1.4,0,72)+
      check("repeatTitle","重复目录标题")+check("compactSpaces","合并连续空格")+
      check("useBookmarkStyles","沿用书签颜色和字形"))+
    section("labels","页码与引导线",
      select("labelMode","条目显示",[["logical","逻辑页码"],["physical","插入后的页序"],["original","原始页序"],
        ["named","命名目标或逻辑页码"],["none","不显示页码"]])+
      select("leaderStyle","引导线",[["dots","点线"],["dashes","虚线"],["line","实线"],["none","无"]])+
      '<p class="bp-long bp-caption">以下设置用于目录页本身的页码标签。</p>'+
      input("labelPrefix","标签前缀","text",'maxlength="48" value="TOC-"')+
      select("numberStyle","标签编号",[["D","1, 2, 3"],["r","i, ii, iii"],["R","I, II, III"],["a","a, b, c"],["A","A, B, C"]])+
      measure("numberStart","起始编号",1,1,99999,1)+check("footer","显示目录页脚"))+presetFields();
}

let catalog;
export async function appendSystemFonts(select) {
  catalog??=nativeRequest({command:"font-catalog"}).catch(error=>{catalog=null;throw error;});
  const {fonts}=await catalog;
  if (!select.isConnected || select.querySelector("optgroup"))return;
  const group=document.createElement("optgroup");
  group.label=t("本机字体");
  for (const f of fonts) {
    const option=new Option(f.name,"system:"+f.id);
    option.translate=false;
    group.append(option);
  }
  select.append(group);
}

export function contentsEditor({fieldsBox,field,value,yes,show,depth,stored,page,total,writeFile,loadGroups}) {
  const styles=structuredClone(stored?.styles||{});
  let factor=units[value("units")] || 1;
  const lengthValues={};
  const preset=part=>{
    const [title,heading,body,numbers,font]=options[value("theme")] || options.classic;
    const size=Number(value("size"))||11;
    const large=part==="title", first=part==="level1";
    return {font,color:large?title:first?heading:part==="numbers"?numbers:body,
      size:large?24:size+Number(first),bold:value("theme")!=="classic"&&(large||first),italic:false};
  };
  const partSelect=field("stylePart");
  for (let i=4;i<=depth;i++) {
    const option=new Option(t("第 {0} 级",[i]),"level"+i);
    partSelect.add(option,partSelect.options.length-1);
  }
  partSelect.value=stored?.part||"title";
  const fontSelect=field("styleFont");
  let loading;
  const populate=()=>loading??=(async()=>{
    try {
      await appendSystemFonts(fontSelect);
      if (fontSelect.isConnected)drawStyle();
    } catch { loading=null; }
  })();
  const textGroup=fieldsBox.querySelector('[data-section="text"]');
  textGroup.addEventListener("toggle",()=>{if(textGroup.open)populate();});
  const styleFields={styleFont:"font",styleSize:"size",styleBold:"bold",styleItalic:"italic",styleColor:"color"};
  function drawStyle() {
    const part=partSelect.value;
    const style={...preset(part),...styles[part]};
    for (const [key,name] of Object.entries(styleFields)) {
      const el=field(key);
      if (el.type==="checkbox") el.checked=style[name];
      else el.value=style[name];
    }
  }
  function updateLength(key,read=false) {
    const el=field(key);
    if (read) lengthValues[key]=Number(el.value)*factor;
    else el.value=Number((lengthValues[key]/factor).toFixed(4));
    el.min=["width","height"].includes(key)?72/factor:0;
    el.max=({indent:144,itemGap:72}[key]||14400)/factor;
    el.nextElementSibling.textContent=value("units");
  }
  for(const key of lengths) {
    const el=field(key),unit=document.createElement("span");
    unit.className="bp-unit";
    unit.translate=false;
    el.after(unit);
    updateLength(key,true);
    if (stored?.lengths && Number.isFinite(stored.lengths[key])) {
      lengthValues[key]=stored.lengths[key];
      updateLength(key);
    }
  }
  drawStyle();
  const updateNote=fieldsBox.querySelector("[data-toc-update]");
  let groups;
  async function inventory(){
    if(groups)return;
    groups=loadGroups();
    updateNote.textContent=t("正在查找已有目录…");
    try{
      const {groups:items}=await groups;
      if(!updateNote.isConnected)return;
      const list=field("updateGroup");
      if (items.length){
        list.replaceChildren();
        for(const g of items){
          const opt=new Option(t("第 {0} 页 · {1}",[g.start,g.title]),g.id);
          opt.translate=false;
          list.add(opt);
        }
        if(items.some(g=>g.id===stored?.group))list.value=stored.group;
        else if(items.length>1){
          list.add(new Option(t("请选择目录"),"auto"),0);
          list.value="auto";
        }
      }
      updateNote.textContent=t(items.length?"只更新 Folio 生成的目录及其链接，正文和原件保留。":"未找到可更新的 Folio 目录，请选择其他插入位置");
    }catch(e){
      groups=null;
      updateNote.textContent=e.message;
    }
  }
  function visibility() {
    const update=value("position")==="update";
    show("scope",value("position")!=="bundle");
    show("includeBookmark",value("position")!=="bundle");
    show("insertAt",value("position")==="before");
    show("updateGroup",update);
    updateNote.hidden=!update;
    if(update)inventory();
    show("leaderStyle",value("labelMode")!=="none");
    for (const key of ["width","height"]) show(key,value("paper")==="custom");
    const sync=yes("equalMargins");
    for (const key of ["marginLeft","marginRight","marginBottom"]) field(key).disabled=sync;
    const inherited=yes("useBookmarkStyles") && value("stylePart")?.startsWith("level");
    for(const key of ["styleColor","styleBold","styleItalic"]) field(key).disabled=!!inherited;
  }
  function change(key) {
    if (key==="units") {
      factor=units[value("units")];
      for(const k of lengths)updateLength(k);
    } else if(lengths.includes(key)) updateLength(key,true);
    if (yes("equalMargins") && ["equalMargins","marginTop"].includes(key)) {
      for (const k of ["marginLeft","marginRight","marginBottom"]) {
        lengthValues[k]=lengthValues.marginTop;
        updateLength(k);
      }
    }
    if (key==="theme") {
      for(const style of Object.values(styles)) {
        for(const attr of ["color","font","bold","italic"])delete style[attr];
      }
    }
    if (Object.hasOwn(styleFields,key)) {
      const style=styles[partSelect.value]??={};
      const el=field(key);
      style[styleFields[key]]=el.type==="checkbox"?el.checked:el.type==="number"?el.valueAsNumber:el.value;
    }
    if (key==="stylePart" || key==="theme" || key==="size")drawStyle();
    visibility();
  }
  const setStyle=async item=>{
    const incoming=structuredClone(item.styles);
    let substituted=false;
    if (Object.values(incoming).some(s=>s.font?.startsWith("system:"))) {
      await populate();
      if(!fontSelect.isConnected)return false;
      const available=new Set([...fontSelect.options].map(o=>o.value));
      for(const style of Object.values(incoming))if(style.font && !available.has(style.font)){
        style.font="noto";
        substituted=true;
      }
    }
    for(const [key,v] of Object.entries(item.values)){
      if (typeof v==="boolean")field(key).checked=v;
      else field(key).value=v;
    }
    for(const k of Object.keys(styles))delete styles[k];
    Object.assign(styles,incoming);
    Object.assign(lengthValues,item.lengths);
    factor=units[value("units")];
    for (const k of lengths)updateLength(k);
    drawStyle();
    visibility();
    return substituted;
  };
  setupPresets({fieldsBox,field,styles,lengthValues,setStyle,writeFile});
  return {change,visibility,
    store:()=>({styles,part:partSelect.value,lengths:lengthValues,group:value("updateGroup")}),
    read() {
      const resolved={};
      const keys=new Set(["title","level1","numbers",...Object.keys(styles)]);
      if (value("theme")!=="classic")
        for(let i=2;i<=depth;i++)keys.add("level"+i);
      for(const k of keys)resolved[k]={...preset(k),...styles[k]};
      const insertAt=({end:total+1,current:page})[value("position")]||Number(value("insertAt"));
      return {operation:"contents",title:value("title"),insertAt,styles:resolved,
        ...(value("position")==="update"?{updateGroup:value("updateGroup")||"auto"}:{}),
        ...lengthValues,size:Number(value("size")),leading:Number(value("leading")),
        paper:value("paper"),orientation:value("orientation"),titleAlign:value("titleAlign"),
        labelMode:value("labelMode"),leaderStyle:value("leaderStyle"),numberStyle:value("numberStyle"),
        labelPrefix:value("labelPrefix"),numberStart:Number(value("numberStart")),
        includeBookmark:yes("includeBookmark"),footer:yes("footer"),repeatTitle:yes("repeatTitle"),
        compactSpaces:yes("compactSpaces"),useBookmarkStyles:yes("useBookmarkStyles")};
    }};
}
