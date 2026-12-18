import { batesScanner, batesSuggestions, batesTitle, applyBates } from "./bookmark-bates.mjs";
import { extractLines } from "./text-lines.mjs";
import { localTarget } from "./model.mjs";
import { t } from "./i18n.mjs";

const reasons={empty:"未找到编号",ambiguous:"请选择编号",repeated:"不同页面重号",ocr:"请核对 OCR",
  single:"仅此页匹配",ready:"",error:"页面读取失败",manual:"手动指定"};

export function batesFields({scope,level,select,input,check}) {
  return scope+level+
    select("region","编号位置",[["edges","页眉和页脚"],["top","页眉"],["bottom","页脚"],["all","整个页面"],["labels","逻辑页码"]])+
    select("side","横向范围",[["any","整行"],["left","左半页"],["right","右半页"]])+
    input("digits","最少数字位数","number",'min="1" max="20" step="1" required value="6"')+
    input("margin","页边范围（%）","number",'min="1" max="50" step="1" required value="15"')+
    input("starts","编号前缀（可选）","text",'maxlength="80" placeholder="CASE-"')+
    input("ends","编号后缀（可选）","text",'maxlength="80" placeholder="-A"')+
    input("template","标题格式","text",'required maxlength="512" value="{bates} · {title}"')+
    check("nameTargets","用编号创建命名目标")+
    '<p class="bp-caption bp-long">{bates} 编号 · {title} 原标题 · {page} 页序 · {label} 逻辑页码</p>';
}

function element(tag,text,raw=false) {
  const el=document.createElement(tag);
  if (raw)el.translate=false;
  if (text!=null)el.textContent=text;
  return el;
}

export async function reviewBates({S,surface,nodes,selected,value,yes,out,active,ready,status,note,apply,commit,toast,inventory}) {
  const pattern=value("template"), region=value("region"), enableNames=yes("nameTargets");
  if(!pattern.includes("{bates}"))throw Error("标题格式需要包含 {bates}");
  const scan=batesScanner({region,side:value("side"),margin:Number(value("margin")),digits:Number(value("digits")),
    prefix:value("starts"),suffix:value("ends")});
  const local=selected.filter(n=>localTarget(n.target,S.info.pageCount));
  if(!local.length){status(t("当前范围没有可用的本地跳转书签"));return;}
  const targets=[...new Set(local.map(n=>n.target.page))];
  const found=new Map(), failed=new Set();
  for (const [i,page] of targets.entries()) {
    if(!active())return;
    status(t("正在检查落点页 {0} / {1}",[i+1,targets.length]));
    try {
      if(region==="labels")found.set(page,scan([{text:S.labels?.[page-1]??"",source:"label"}]));
      else {
        const lines=await extractLines(S.pdf,page,surface.rotation(page),{ocr:S.ocr});
        for(const line of lines) {
          const ocr=line.segments?.filter(s=>s.source==="OCR");
          if(ocr?.length) {
            line.source="OCR";line.confidence=ocr.reduce((v,s)=>Math.min(v,s.confidence??0),1);
          }
        }
        found.set(page,scan(lines));
      }
    } catch {failed.add(page);found.set(page,[]);}
    if (i%16===15)await new Promise(resolve=>setTimeout(resolve,0));
  }
  if(!active())return;
  const names=enableNames?await inventory():null;
  if(!active())return;
  const suggestions=batesSuggestions(found);
  const update=row=>{
    const n=row.node;
    row.after=batesTitle(n.title,row.code,row.page,S.labels?.[row.page-1],pattern);
    row.same=n.title===row.after;
    row.long=row.after.length>32768;
    row.enabled=!!row.after&&!row.long&&(!row.same||enableNames&&!n.target.hasNext&&!n.target.named);
    if (!row.enabled)row.checked=false;
  };
  const rows=local.map(node=>{
    const page=node.target.page,s=suggestions.get(page);
    const row={node,page,code:s.value,choices:s.options,checked:s.safe,reason:failed.has(page)?"error":s.reason};
    update(row);
    return row;
  });

  const panel=element("div"), bar=element("div"), list=element("ol"), picker=element("input");
  panel.className="bates-review";
  const allLabel=element("label");picker.type="checkbox";picker.dataset.batesAll="";
  allLabel.append(picker,document.createTextNode(t("全选可用编号")));
  const prev=element("button",t("上一组")), next=element("button",t("下一组")), index=element("span");
  bar.append(allLabel,prev,index,next);panel.append(bar,list);out.replaceChildren(panel);
  const size=40;
  let start=0;
  const select=()=>{
    const enabled=rows.reduce((n,r)=>n+Number(r.enabled),0);
    const count=rows.reduce((n,r)=>n+Number(r.checked),0);
    picker.checked=!!enabled&&enabled===count;picker.indeterminate=!!count&&enabled!==count;
    picker.disabled=!enabled;
    apply.disabled=!count;
    if(count)ready(count,()=>{
      const plan=applyBates(nodes,rows,names);
      if(plan.count)commit(plan.nodes);
      toast(t("已更新 {0} 条书签",[plan.count])+(names?" · "+t("新增 {0} 个命名目标",[plan.created]):""));
    });
    status(t("已选 {0} / {1} 项 · {2} 个落点页",[count,rows.length,targets.length]));
  };
  function draw(){
    list.replaceChildren();
    const end=Math.min(start+size,rows.length);
    prev.disabled=!start;next.disabled=end>=rows.length;
    index.textContent=(start+1)+"–"+end+" / "+rows.length;
    for(let i=start;i<end;i++){
      const r=rows[i],li=element("li"), mark=element("input"),code=element("input"),base=element("div");
      const title=element("bdi","",true), desc=element("small",r.node.title,true),reason=element("small");
      const number=element("span",String(r.page));
      mark.type="checkbox";mark.ariaLabel=t("选择第 {0} 项",[i+1]);
      code.type="text";code.translate=false;code.value=r.code;code.maxLength=160;code.spellcheck=false;
      code.placeholder=t("填写编号");code.ariaLabel=t("第 {0} 页的编号",[r.page]);
      const field=element("div");field.append(code);
      if(r.choices.length>1) {
        const candidates=element("select");candidates.ariaLabel=t("选择候选编号");
        candidates.add(new Option(t("选择候选编号"),""));
        for (const value of r.choices) {
          const option=new Option(value,value);option.translate=false;candidates.add(option);
        }
        candidates.add(new Option(t("手动输入…"),"__manual"));
        candidates.value=r.code;
        const choose=element("button","⌄");
        choose.type="button";choose.title=choose.ariaLabel=t("选择候选编号");
        const manual=on=>{
          code.hidden=choose.hidden=!on;candidates.hidden=on;
          field.classList.toggle("bates-manual",on);
        };
        candidates.onchange=()=>{
          if (candidates.value==="__manual") {
            manual(true);code.focus();code.select();return;
          }
          code.value=candidates.value;code.oninput();
        };
        choose.onclick=()=>{
          if (!r.choices.includes(r.code)&&r.code) {
            let option=candidates.querySelector("[data-custom]");
            if(!option){option=new Option();option.translate=false;option.dataset.custom="";candidates.add(option,1);}
            option.value=option.textContent=r.code;
          }
          candidates.value=r.code;manual(false);candidates.focus();
        };
        field.append(choose,candidates);manual(!!r.code&&!r.choices.includes(r.code));
      }
      base.append(title,desc,reason);li.append(mark,number,base,field);
      function render(){
        mark.checked=r.checked;mark.disabled=!r.enabled;
        title.textContent=title.title=r.after||r.node.title;
        desc.hidden=!r.after||r.same;desc.title=r.node.title;
        reason.textContent=r.long?t("标题无效或过长"):r.same?t("标题已含此编号"):t(reasons[r.reason]);
        reason.hidden=!reason.textContent;
        li.classList.toggle("bates-picked",r.checked);
      }
      mark.onchange=()=>{r.checked=mark.checked;render();select();};
      code.oninput=()=>{
        r.code=code.value.trim();r.reason=r.code?"manual":"empty";
        r.checked=!!r.code;update(r);render();select();
      };
      render();list.append(li);
    }
    list.scrollTop=0;select();
  }
  picker.onchange=()=>{for(const r of rows)r.checked=r.enabled&&picker.checked;draw();};
  prev.onclick=()=>{start-=size;draw();};next.onclick=()=>{start+=size;draw();};
  draw();
  const warnings=[];
  if(selected.length>local.length)warnings.push(t("已跳过 {0} 项",[selected.length-local.length]));
  if(rows.some(r=>r.reason!=="ready"))warnings.push(t("待核对项默认不选，可在右侧选择或填写编号。"));
  if(names)warnings.push(t("已有命名目标、重名冲突和连续动作保持原样。"));
  note(warnings.join(" "));
  if(window.innerHeight<830)out.scrollIntoView({block:"nearest"});
}
