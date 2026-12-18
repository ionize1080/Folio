import { t } from "./i18n.mjs";
import { descendants } from "./model.mjs";
import { pruneMatches } from "./bookmark-filter.mjs";

const fields=["levels","children","action","view","style","color"];
const field=name=>document.getElementById("filter-"+name);

export function filterAttributes(reset=false) {
  const options={};
  for(const name of fields) {
    const input=field(name);
    if(reset)input.value="";
    const value=input.value.trim();
    if(value)options[name]=value;
  }
  const color=options.color?.replace(/^#/,"");
  const swatch=field("color").previousElementSibling;
  if (/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color||"")) swatch.style.setProperty("--bookmark-swatch","#"+color);
  else swatch.style.removeProperty("--bookmark-swatch");
  return options;
}

export function filterFeedback(count, error="", busy=false) {
  field("remove").disabled=!count || !!error || busy;
  field("count").textContent=busy ? t("正在筛选…") : error ? t(error) :
    count==null ? t("多个条件同时生效") : t("匹配 {0} 条书签",[count]);
  field("count").classList.toggle("error",!!error);
}

export function installAttributeFilter({state,settings,refresh,matched,modal,closeModal,commit}) {
  for(const name of fields) {
    const input=field(name);
    input.addEventListener(input.tagName==="SELECT"?"change":"input",refresh);
    input.addEventListener("keydown",e=>{
      if(e.key==="Enter" && !e.isComposing && input.tagName!=="SELECT") {
        e.preventDefault();
        field("close").click();
      }
    });
  }
  settings.addEventListener("toggle",()=>{
    if(!settings.open)return;
    const colors=new Set();
    for(const n of state.nodes) {
      colors.add(n.color.toUpperCase());
      if(colors.size===128)break;
    }
    field("colors").replaceChildren(...[...colors].sort().map(c=>new Option(c,c)));
    settings.querySelector(".filter-options").scrollTop=0;
  });
  field("close").onclick=()=>{
    settings.open=false;
    settings.querySelector("summary").focus();
  };
  field("reset").onclick=()=>{
    filterAttributes(true);
    field("page").value="";
    state.filterCase=state.filterRegex=false;
    for(const key of ["case","regex"])field(key).setAttribute("aria-pressed","false");
    refresh();
    field("page").focus();
  };
  field("remove").onclick=()=>{
    const matches=matched();
    if(!matches?.length || state.busy)return;
    settings.open=false;
    const nodes=state.nodes, ids=new Set(matches);
    const branchCount=descendants(nodes,ids).size;
    modal("删除匹配的书签",
      '<p id="filter-remove-info"></p><div class="filter-remove-preview"></div>'+
      '<label class="check"><input type="checkbox" id="filter-remove-branch"><span></span></label>'+
      '<p class="hint" id="filter-remove-hint"></p>',[
      {text:"取消",run:closeModal},
      {id:"filter-remove-apply",text:"删除",primary:true,run:()=>{
        if(state.nodes!==nodes || matched()!==matches)throw Error("书签或筛选条件已更改，请重新预览。");
        const kept=pruneMatches(nodes,ids,check.checked);
        commit(kept);
        closeModal();
        document.getElementById("clear-filter").click();
      }},
    ]);
    field("remove-info").textContent=t("匹配 {0} 条书签，正文页保持不变。",[ids.size]);
    const preview=document.querySelector(".filter-remove-preview");
    for(const id of matches.slice(0,80)) {
      const n=state.index.get(id), row=document.createElement("div");
      const label=document.createElement("span"), page=document.createElement("small");
      label.translate=false;label.dir="auto";label.textContent=n.title;
      page.textContent=n.target.page ? t("第 {0} 页",[n.target.page]) : "";
      row.append(label,page);
      preview.append(row);
    }
    if(ids.size>80)preview.append(t("仅预览前 80 条"));
    const check=field("remove-branch");
    check.parentElement.hidden=branchCount===ids.size;
    check.nextElementSibling.textContent=t("同时删除下级书签，共 {0} 条",[branchCount]);
    const update=()=>{
      field("remove-hint").textContent=check.checked ? t("删除整支书签，可撤销。") :
        t("未匹配的下级书签会移到上一级，可撤销。");
      field("remove-apply").textContent=t("删除 {0} 条",[check.checked?branchCount:ids.size]);
    };
    check.onchange=update;
    update();
  };
}
