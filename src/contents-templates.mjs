// Portable table-of-contents styles. Do not serialize a document title,
// page selection, user file name, bookmark targets or any PDF text.
import { t } from "./i18n.mjs";

const key="folio-toc-presets-v1";
const maxBytes=512*1024;
const fields={
  units:["mm","cm","pt","in"], paper:["a3","a4","a5","b5","source","letter","legal","custom"],
  orientation:["auto","portrait","landscape"], theme:["classic","plain","book","cool"],
  titleAlign:["left","center","right"], labelMode:["logical","physical","original","named","none"],
  leaderStyle:["dots","dashes","line","none"],numberStyle:["D","r","R","a","A"],
};
const booleans=["equalMargins","footer","repeatTitle","compactSpaces","useBookmarkStyles"];
const limits={size:[6,48],leading:[1.1,3],numberStart:[1,99999]};
const lengthKeys=["width","height","marginTop","marginBottom","marginLeft","marginRight","indent","itemGap"];

function valid(test){
  if (!test) throw Error(t("目录样式模板无效，请检查文件和数值范围"));
}
export function presetData(name,values,lengths,styles) {
  valid(typeof name==="string" && name.trim() && name.length<=64 && !/[\u0000-\u001f]/u.test(name));
  const style={},points={},parts={};
  valid(values && lengths && styles && Object.keys(styles).length<=10002);
  for(const [k,list] of Object.entries(fields)){
    valid(list.includes(values[k]));
    style[k]=values[k];
  }
  for(const k of booleans) {
    valid(typeof values[k]==="boolean");
    style[k]=values[k];
  }
  for(const [k,[min,max]] of Object.entries(limits)) {
    const n=values[k];
    valid(Number.isFinite(n) && n>=min && n<=max && (k!=="numberStart" || Number.isInteger(n)));
    style[k]=n;
  }
  valid(typeof values.labelPrefix==="string" && values.labelPrefix.length<=48);
  style.labelPrefix=values.labelPrefix;
  for(const k of lengthKeys){
    const n=lengths[k], min=k==="width"||k==="height"?72:0, max=({indent:144,itemGap:72})[k]||14400;
    valid(Number.isFinite(n)&&n>=min&&n<=max);
    points[k]=n;
  }
  if (style.equalMargins)
    for (const k of ["marginLeft","marginBottom","marginRight"])points[k]=points.marginTop;
  for(const [part,overrides] of Object.entries(styles)){
    valid(/^(?:title|numbers|level(?:[1-9]\d{0,3}|10000))$/.test(part));
    valid(overrides && typeof overrides==="object" && !Array.isArray(overrides));
    const obj=parts[part]={};
    for(const [k,v] of Object.entries(overrides)) {
      valid(k==="font"?typeof v==="string"&&/^(?:sans|serif|mono|noto|system:[a-f0-9]{32})$/.test(v):
        k==="size"?Number.isFinite(v)&&v>=6&&v<=96:
        k==="color"?typeof v==="string"&&/^#[0-9a-f]{6}$/i.test(v):
        (k==="italic"||k==="bold")&&typeof v==="boolean");
      obj[k]=v;
    }
  }
  return {kind:"FolioContentsStyle",version:1,name:name.trim(),values:style,lengths:points,styles:parts};
}

export function readPreset(data){
  valid(data?.kind==="FolioContentsStyle" && data.version===1);
  return presetData(data.name,data.values,data.lengths,data.styles);
}

export const presetFields=()=>'<details data-section="templates"><summary>目录样式模板</summary>'+
  '<div class="bp-subgrid"><label class="bp-long">已保存的样式<select data-preset-list></select></label>'+
  '<label class="bp-long">模板名称<input data-preset-name type="text" maxlength="64" autocomplete="off"></label>'+
  '<div class="bp-long bp-template-actions">'+
  '<button data-preset="use">套用</button><button data-preset="save">保存样式</button>'+
  '<button data-preset="delete">删除</button><button data-preset="undo" hidden>撤销</button></div>'+
  '<div class="bp-long bp-template-actions"><button data-preset="import">导入模板…</button>'+
  '<button data-preset="export">导出模板…</button><button data-preset="reset">恢复默认样式</button></div>'+
  '<p class="bp-caption bp-long" aria-live="polite" data-preset-status>只保存样式、纸张和页码设置。目录标题和书签范围保持不变。</p>'+
  '</div></details>';

export function setupPresets({fieldsBox,field,styles,lengthValues,setStyle,writeFile}) {
  const el=fieldsBox.querySelector('[data-section="templates"]');
  const list=el.querySelector("[data-preset-list]"),name=el.querySelector("[data-preset-name]");
  const button=op=>el.querySelector('[data-preset="'+op+'"]');
  const say=message=>{el.querySelector("[data-preset-status]").textContent=message;};
  const selectKeys=Object.keys(fields),numberKeys=Object.keys(limits);
  const snapshot=(title,factory=false)=>{
    const data={};
    for(const k of selectKeys)data[k]=factory?field(k).options[0].value:field(k).value;
    for(const k of booleans)data[k]=factory?["footer","repeatTitle","compactSpaces"].includes(k):field(k).checked;
    for(const k of numberKeys)data[k]=factory?Number(field(k).defaultValue):field(k).valueAsNumber;
    data.labelPrefix=factory?field("labelPrefix").defaultValue:field("labelPrefix").value;
    const points=factory?Object.fromEntries(lengthKeys.map(k=>[k,Number(field(k).defaultValue)*72/25.4])):lengthValues;
    return presetData(title,data,points,factory?{}:styles);
  };
  function saved() {
    try {
      const items=JSON.parse(localStorage.getItem(key)||"[]");
      if(!Array.isArray(items))return [];
      return items.flatMap(item=>{try{return [readPreset(item)];}catch{return [];}});
    } catch {return [];}
  }
  let undo,items=saved();
  function refresh(selected){
    list.replaceChildren();
    for(const item of items){
      const opt=new Option(item.name,item.name);
      opt.translate=false;list.add(opt);
    }
    if(!items.length)list.add(new Option(t("尚无已保存的样式"),""));
    if(selected)list.value=selected;
    list.disabled=button("use").disabled=button("delete").disabled=!items.length;
    button("undo").hidden=!undo;
    button("import").hidden=!window.desktop?.open;
  }
  function store(next,select){
    const encoded=JSON.stringify(next);
    if(new TextEncoder().encode(encoded).length>2*1024*1024)throw Error(t("样式模板过多，请先导出或删除部分模板"));
    localStorage.setItem(key,encoded);
    undo=items;items=next;
    refresh(select);
  }
  async function apply(item) {
    name.value=item.name;
    const substituted=await setStyle(item);
    if (!el.isConnected) return;
    fieldsBox.dispatchEvent(new Event("input",{bubbles:true}));
    say(substituted?t("本机缺少模板中的字体，已使用思源黑体替代"):t("已套用目录样式"));
  }
  el.addEventListener("input",e=>e.stopPropagation());
  list.onchange=()=>{name.value=list.value;};
  refresh();
  async function run(op) {
    if (["save","delete","undo","use"].includes(op)) {
      const fresh=saved();
      if (JSON.stringify(fresh)!==JSON.stringify(items)) {
        items=fresh;undo=null;refresh(list.value);
        if(op!=="save"){say(t("模板列表已更新，请重新选择"));return;}
      }
    }
    const active=items.find(s=>s.name===list.value);
    if(op==="use"&&active) return apply(active);
    if(op==="reset") {
      await apply(snapshot(t("默认目录样式"),true));
      name.value="";
    } else if(op==="delete"&&active){
      store(items.filter(s=>s!==active));
      name.value="";say(t("已删除样式模板"));
    } else if(op==="save"){
      if(!name.value.trim()){name.focus();say(t("请填写模板名称"));return;}
      const item=snapshot(name.value);
      const fresh=items.slice();
      const index=fresh.findIndex(s=>s.name===item.name);
      if(index<0)fresh.push(item);else fresh[index]=item;
      store(fresh,item.name);
      name.value=item.name;
      say(t(index<0?"已保存目录样式":"已更新同名样式"));
    } else if(op==="undo" && undo){
      localStorage.setItem(key,JSON.stringify(undo));
      items=undo;undo=null;name.value="";refresh();say(t("已撤销模板更改"));
    } else if(op==="export"){
      const item=snapshot(name.value.trim()||t("目录样式"));
      const bytes=new TextEncoder().encode(JSON.stringify(item,null,2));
      valid(bytes.length<=maxBytes);
      const safe=item.name.replace(/[\\/:*?"<>|]/g,"_");
      if(await writeFile(safe+".json",bytes,"json"))say(t("已导出目录样式"));
    } else if(op==="import"){
      const file=await window.desktop.open("json");
      if(!file || !el.isConnected)return;
      valid(file.bytes?.length>0 && file.bytes.length<=maxBytes);
      let item;
      try { item=readPreset(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(file.bytes))); }
      catch {throw Error(t("目录样式模板无效，请检查文件和数值范围"));}
      await apply(item);
    }
  }
  for(const b of el.querySelectorAll("[data-preset]"))b.onclick=()=>run(b.dataset.preset).catch(e=>say(e.message));
}
