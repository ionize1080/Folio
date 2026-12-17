import { proofread, applyCorrections, dictionaries } from "./bookmark-proof.mjs";
import { t, getLanguage } from "./i18n.mjs";
import { icon } from "./icons.mjs";
import { nativeRequest } from "./native-source.mjs";

const request=(operation,language,words)=>nativeRequest({
  command:"bookmark-spelling", operation, language, words,
});
const category={punctuation:"重复标点",character:"异常字符",space:"多余空格",spelling:"疑似拼写错误"};
const el=(parent,name,css,text)=>{
  const node=document.createElement(name);
  if(css)node.className=css;
  if(text!=null)node.textContent=text;
  parent.append(node);
  return node;
};
const button=(parent,op,label,click,css="")=>{
  const b=el(parent,"button",css,label);
  b.type="button";b.dataset.proof=op;b.onclick=click;
  return b;
};
const visible=value=>value===""?t("删除此处"):value===" "?t("单个空格"):value.replaceAll(" ","·").replaceAll("\t","→").replaceAll("\u3000","□");

export async function proofLanguages(field,preferred) {
  const tags=window.desktop?.native?(await request("languages").catch(()=>({languages:[]}))).languages:[];
  const available=dictionaries(tags,navigator.language);
  if(!field.isConnected)return;
  const labels=new Intl.DisplayNames([getLanguage()],{type:"language"});
  for(const language of available) {
    const option=new Option(labels.of(language),language);
    option.translate=false;
    field.add(option);
  }
  field.value=preferred===""||available.includes(preferred)?preferred:available[0]||"";
  field.disabled=!available.length;
}

// A staged decision is local to this preview. Selecting the same spelling
// again never changes an earlier manual decision in the group.
export async function reviewTitles({nodes,all,field,out,draft,current,status,apply,preview,commit,ready}) {
  const language=field("dictionary").value;
  const capitals=field("capitals").checked;
  const format=field("punctuation").checked||!language;
  if(!nodes.length){status(t("没有符合条件的书签"));return;}
  const key=JSON.stringify([field("scope").value,language,capitals,format]);
  const restore=draft.key===key;
  const report=restore?draft.report:await proofread(nodes,{language,capitals,format},
    (tag,words)=>request("check",tag,words), current,
    (n,total)=>status(t("正在检查拼写 {0} / {1}",[n,total])));
  if(!report||!current())return;
  if(!restore)Object.assign(draft,{key,report,decisions:new Map(),index:0});
  const {issues,checked,unique}=report;
  const summary=t("已检查 {0} 个标题",[checked])+" · "+(language?
    t("{0} 个不同单词",[unique]):t("仅检查排版"));
  if(!issues.length) {
    el(out,"p","bp-note",summary);
    status(t("未发现待复核项"));
    return;
  }
  const groups=new Map(), decisions=draft.decisions, suggestions=new Map();
  for(const hit of issues){
    if(!groups.has(hit.key))groups.set(hit.key,[]);
    groups.get(hit.key).push(hit);
  }
  const controls=[field("scope"),field("dictionary"),field("punctuation"),field("capitals")];
  const editable=controls.filter(input=>!input.disabled);
  const card=el(out,"section","bp-review");
  const nav=el(card,"div","bp-review-nav");
  const progress=el(nav,"strong");
  progress.setAttribute("aria-live","polite");
  let index=draft.index,revision=0,changes=0;
  const go=step=>{index+=step;show();};
  let browsing=false;
  const toggle=button(nav,"list",t("复核清单"),()=>browse(!browsing));
  const previous=button(nav,"prev","",()=>go(-1));
  const next=button(nav,"next","",()=>go(1));
  for(const [b,name,label] of [[previous,"chevron-left","上一项"],[next,"chevron-right","下一项"]]){
    b.innerHTML=icon(name);
    b.title=b.ariaLabel=t(label);
  }
  const detail=el(card,"div","bp-review-item");
  const queue=reviewList(card,issues,decisions,i=>{
    index=i;browse(false);show();toggle.focus({preventScroll:true});
  });
  function browse(yes){
    browsing=detail.hidden=previous.hidden=next.hidden=yes;
    toggle.textContent=t(yes?"返回校对":"复核清单");
    toggle.setAttribute("aria-expanded",String(yes));
    if(yes)queue.show(index);
    else queue.hide();
    card.scrollIntoView({block:"nearest"});
  }
  const bar=el(out,"div","bp-review-foot");
  el(bar,"small","",summary);
  const resolved=new Map();
  for(const [hit,value] of decisions){
    resolved.set(hit.key,(resolved.get(hit.key)||0)+1);
    if(typeof value==="string")changes++;
  }
  const reset=button(bar,"reset",t("重置校对"),()=>{
    decisions.clear();resolved.clear();index=0;changes=0;browse(false);show();
  });
  function record(hit,value) {
    resolved.set(hit.key,(resolved.get(hit.key)||0)+Number(value!==undefined)-Number(decisions.has(hit)));
    if(typeof decisions.get(hit)==="string")changes--;
    if(value===undefined)decisions.delete(hit);else decisions.set(hit,value);
    if(typeof value==="string")changes++;
  }
  function decide(hit,text,multiple=false){
    for(const h of multiple?groups.get(hit.key):[hit]){
      if(h!==hit&&decisions.has(h))continue;
      record(h,text);
    }
    if(text!==undefined&&decisions.size<issues.length){
      do{index=(index+1)%issues.length;}while(decisions.has(issues[index]));
    }
    show();
  }
  function show(){
    draft.index=index;
    const hit=issues[index],node=hit.node,original=node.title,version=++revision;
    const code=decisions.get(hit);
    const approved=typeof code==="string",handled=code!==undefined;
    const count=groups.get(hit.key).length-(resolved.get(hit.key)||0)+Number(handled);
    const page=node.target?.page;
    const state=approved?"已修正":handled?"已忽略":category[hit.kind];
    progress.textContent=(index+1)+" / "+issues.length+" · "+t(state)+(page?" · "+t("第 {0} 页",[page]):"");
    previous.disabled=index===0;next.disabled=index===issues.length-1;
    detail.replaceChildren();
    const title=el(detail,"p","bp-review-title");
    title.translate=false;title.dir="auto";
    title.append(original.slice(0,hit.start));
    const mark=el(title,"mark","",hit.kind==="space"?visible(hit.value):hit.value);
    if(approved){
      mark.classList.add("bp-replaced");
      el(title,"ins","",code===""?t("删除此处"):code===" "?t("单个空格"):code);
    }
    title.append(original.slice(hit.end));
    // Scroll only the title, leaving the controls and dialog in place.
    title.scrollTop=Math.max(0,mark.offsetTop-title.clientHeight/2);
    const picks=el(detail,"div","bp-review-options");
    const entry=el(detail,"div","bp-review-edit");
    const input=el(entry,"input");
    input.type="text";input.maxLength=256;input.spellcheck=false;input.translate=false;
    input.ariaLabel=t("替换内容");input.placeholder=t("输入替换内容");
    input.dataset.proofEdit="";input.dir="auto";
    input.value=approved?code:hit.proposal??"";
    if(hit.proposal==="")input.placeholder=t("删除此处");
    const replace=button(entry,"replace",t("替换"),()=>decide(hit,input.value));
    const batch=button(entry,"replace-all",t("全部替换 ({0})",[count]),()=>decide(hit,input.value,true));
    batch.hidden=count<2;
    const options=el(detail,"div","bp-review-actions");
    const ignore=button(options,"ignore",t("忽略"),()=>decide(hit,null));
    const ignoreAll=button(options,"ignore-all",t("全部忽略 ({0})",[count]),()=>decide(hit,null,true));
    ignoreAll.hidden=count<2;
    const revert=button(options,"restore",t("还原本项"),()=>decide(hit,undefined));
    revert.hidden=!handled;
    ignore.disabled=handled&&!approved;
    const update=()=>{
      const empty=input.value===""&&hit.proposal!=="";
      const invalid=empty||input.value===hit.value||!original.slice(0,hit.start).trim()&&
        !original.slice(hit.end).trim()&&!input.value.trim();
      replace.disabled=invalid||input.value===code;
      batch.disabled=invalid;
    };
    let manual=false;
    input.oninput=()=>{manual=true;update();};
    input.onkeydown=e=>{
      if(e.key==="Enter"&&!e.isComposing){
        e.preventDefault();e.stopPropagation();
        if(!replace.disabled)replace.click();
      }
    };
    function offer(values) {
      if(!current()||version!==revision)return;
      picks.replaceChildren();
      if(values.length&&!manual&&!approved)input.value=values[0];
      for(const value of values){
        const b=button(picks,"suggest",visible(value),()=>{
          manual=true;input.value=value;update();input.focus();input.select();
        });
        b.translate=false;
      }
      if(!values.length)el(picks,"small","",t("请核对原文，可手动输入"));
      update();
    }
    update();
    if(hit.kind==="spelling"){
      el(picks,"small","",t("正在查找建议…"));
      if(!suggestions.has(hit.value)){
        suggestions.set(hit.value,request("suggest",language,[hit.value.normalize("NFC")])
          .then(r=>r.suggestions,()=>[]));
      }
      suggestions.get(hit.value).then(words=>offer([...new Set([hit.proposal,...words])].filter(v=>
        typeof v==="string"&&v&&v!==hit.value).slice(0,5)));
    } else offer(hit.proposal!=null?[hit.proposal]:[]);
    // Do not discard reviewed changes if the scope or language changes.
    for(const control of editable)control.disabled=changes>0;
    reset.hidden=!decisions.size;
    preview.hidden=true;
    apply.disabled=!changes;
    if(changes)ready(changes,()=>commit(applyCorrections(all,issues,decisions)));
    apply.textContent=changes?t("应用 {0} 处修正",[changes]):t("应用修正");
    status(decisions.size===issues.length?t("复核完成 · 已忽略 {0} 处",[decisions.size-changes]):
      t("还有 {0} 处待复核",[issues.length-decisions.size]));
  }
  show();
}

// Show a page at a time. A search or filter can never broaden a batch
// replacement, and the user can return to the current item without losing input.
function reviewList(card,issues,decisions,select){
  const root=el(card,"section","bp-review-queue");
  root.hidden=true;
  const head=el(root,"div","bp-queue-tools");
  const search=el(head,"input");
  search.type="search";search.placeholder=t("搜索标题或修正内容");
  search.ariaLabel=search.placeholder;
  const filter=el(head,"select");
  filter.ariaLabel=t("复核状态");
  for(const [value,label] of [["all","全部"],["todo","待复核"],["done","已修正"],["skip","已忽略"]]){
    filter.add(new Option(t(label),value));
  }
  const list=el(root,"div","bp-queue-list");
  const foot=el(root,"div","bp-queue-foot");
  const total=el(foot,"span");
  let matches=[],first=0,active=0;
  const pageSize=8;
  const prev=button(foot,"back",t("上一页"),()=>{first-=pageSize;paint();});
  const next=button(foot,"more",t("下一页"),()=>{first+=pageSize;paint();});
  const state=hit=>!decisions.has(hit)?"todo":decisions.get(hit)===null?"skip":"done";
  function paint(){
    list.replaceChildren();
    list.scrollTop=0;
    const end=Math.min(first+pageSize,matches.length);
    prev.disabled=first===0;next.disabled=end===matches.length;
    total.textContent=matches.length?(first+1)+" – "+end+" / "+matches.length:t("没有匹配项");
    for(const index of matches.slice(first,end)){
      const hit=issues[index], text=hit.node.title, value=decisions.get(hit);
      const row=button(list,"jump","",()=>select(index));
      row.setAttribute("aria-current",String(active===index));
      el(row,"small","",String(index+1));
      const label=el(row,"bdi");
      label.translate=false;
      label.append(text.slice(Math.max(0,hit.start-10),hit.start));
      el(label,"mark","",visible(hit.value));
      label.append(text.slice(hit.end,hit.end+50));
      label.title=text;
      const flag=el(row,"span");
      if(state(hit)==="done"){
        flag.translate=false;flag.textContent="→ "+visible(value);flag.title=flag.textContent;
      }else flag.textContent=t(state(hit)==="skip"?"已忽略":category[hit.kind]);
    }
  }
  function scan(keep) {
    first=0;matches=[];
    const term=search.value.trim().toLowerCase();
    for(let j=0;j<issues.length;j++){
      const hit=issues[j];
      if(filter.value!=="all"&&state(hit)!==filter.value)continue;
      if(term&&!hit.node.title.toLowerCase().includes(term)&&
         !decisions.get(hit)?.toLowerCase().includes(term))continue;
      if(keep&&active===j)first=Math.floor(matches.length/pageSize)*pageSize;
      matches.push(j);
    }
    paint();
  }
  search.oninput=filter.onchange=()=>scan(false);
  return {
    show(index){active=index;root.hidden=false;scan(true);search.focus({preventScroll:true});},
    hide(){root.hidden=true;},
  };
}
