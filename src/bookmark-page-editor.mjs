import { t } from "./i18n.mjs";

export const pageEditorMarkup =
  '<div class="bx-editor" id="xchg-editor" role="dialog" aria-labelledby="xchg-edit-title" hidden>'+
  '<b id="xchg-edit-title">指定目标页</b><div class="bx-subject" translate="no"></div>'+
  '<small id="xchg-source" dir="auto"></small><div id="xchg-candidates"></div>'+
  '<label class="bx-page-input">实际页码<input id="xchg-page" type="number" min="1" step="1" required></label>'+
  '<small role="status" id="xchg-target"></small>'+
  '<label class="bx-filter"><input id="xchg-same" type="checkbox"><span></span></label>'+
  '<div class="bx-actions"><button id="xchg-unset">恢复自动匹配</button>'+
  '<button id="xchg-close">取消</button><button class="primary" id="xchg-set">应用</button></div></div>';

export function pageEditor({S,input,selection,overrides,refresh}) {
  const pane=document.getElementById("xchg-editor");
  const $=q=>pane.querySelector(q);
  pane.popover="auto";
  pane.hidden=false;
  const entry=$("#xchg-page"),same=$("#xchg-same"),apply=$("#xchg-set"),reset=$("#xchg-unset");
  const count=S.info.pageCount;
  entry.max=count;
  let index, anchor, group;
  function validate(){
    const v=entry.valueAsNumber;
    const ok=Number.isSafeInteger(v) && v>=1 && v<=count;
    apply.disabled=!ok;
    const output=$("#xchg-target");
    output.classList.toggle("bx-invalid",!ok);
    output.textContent=ok ?
      t("第 {0} / {1} 页",[v,count])+(S.labels?.[v-1] ? "  ·  "+S.labels[v-1] : "") :
      t("请输入 1 到 {0} 之间的整数",[count]);
    entry.setAttribute("aria-invalid",String(!ok));
  }
  function done(change=false,clear=false){
    pane.hidePopover();
    if (change) {
      const targets=same.checked ? group : [index];
      for(const i of targets){
        if(clear) overrides.delete(i);
        else overrides.set(i,entry.valueAsNumber);
      }
      refresh(true);
    }
    const button=document.getElementById(anchor.id);
    (button || document.getElementById("xchg-only")).focus({preventScroll:true});
  }
  entry.oninput=validate;
  reset.onclick=()=>done(true,true);
  apply.onclick=()=>{validate();if(!apply.disabled)done(true);};
  $("#xchg-close").onclick=()=>done();
  pane.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==="Escape"){e.preventDefault();e.stopPropagation();done();}
    else if(e.key==="Enter" && e.target===entry){
      e.preventDefault();e.stopPropagation();apply.click();
    }
  };
  return (i,button,current)=>{
    index=i;anchor=button;
    const node=input.nodes[i],page=node.target.page;
    const label=page ? (input.labels?.[page-1] ?? String(page)) : "";
    $(".bx-subject").textContent=node.title||t("无标题");
    $("#xchg-source").textContent=page ?
      t("来源第 {0} 页",[page])+(label && label!==String(page) ? "  ·  "+label : "") :
      t("将创建本地跳转");
    group=[];
    if(page) input.nodes.forEach((n,j)=>{
      if(selection.enabled[j] && n.target.page===page)group.push(j);
    });
    same.checked=false;
    same.parentElement.hidden=group.length<2;
    same.nextElementSibling.textContent=t("同时调整同一来源页的 {0} 个已选书签",[group.length]);
    same.onchange=()=>{reset.hidden=!(same.checked ? group.some(k=>overrides.has(k)) : overrides.has(i));};
    same.onchange();
    const choices=$("#xchg-candidates");
    choices.replaceChildren();
    if(label && S.labels && label.trim()){
      const key=label.normalize("NFC");
      for(let j=0;j<S.labels.length && choices.childElementCount<8;j++){
        if(S.labels[j]?.normalize("NFC")!==key)continue;
        const option=document.createElement("button");
        option.type="button";
        option.textContent=t("第 {0} 页",[j+1]);
        option.onclick=()=>{entry.value=j+1;validate();entry.focus();entry.select();};
        choices.append(option);
      }
    }
    entry.value=current ?? (choices.childElementCount ? "" : S.page);
    validate();
    pane.showPopover();
    const r=button.getBoundingClientRect(), p=pane.getBoundingClientRect();
    const bound=(v,max)=>Math.max(8,Math.min(v,max-8));
    pane.style.left=bound(r.right-p.width/2,innerWidth-p.width)+"px";
    pane.style.top=bound(r.bottom+6+p.height<=innerHeight-8 ? r.bottom+6 : r.top-p.height-6,
      innerHeight-p.height)+"px";
    entry.focus();entry.select();
  };
}
