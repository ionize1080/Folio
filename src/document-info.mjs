import {t} from "./i18n.mjs";

const element=(tag,text,cls)=>{
  const el=document.createElement(tag);
  if(text!=null)el.textContent=String(text);
  if(cls)el.className=cls;
  return el;
};
function button(text,click){
  const el=element("button",text);
  el.type="button";
  el.onclick=click;
  return el;
}
const programs={program:"已嵌入",type3:"内置字形",missing:"未嵌入",invalid:"需核对"};
const yesNo=v=>t(v?"是":"否");
const ranges=f=>f.ranges.map(([a,b])=>a===b?String(a):a+"–"+b).join(", ")+(f.moreRanges?"…":"");
const fontType=f=>[f.subtype,f.descendant].filter(Boolean).join(" / ");

export function fontCSV(rows){
  const cell=value=>{
    let s=String(value??"");
    if(/^[\t\r\n]|^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/u.test(s))s="'"+s;
    return '"'+s.replace(/"/g,'""')+'"';
  };
  const lines=[[t("字体名称"),t("字体类型"),t("嵌入状态"),t("字体程序"),t("编码"),
    "ToUnicode",t("子集前缀"),t("使用页数"),t("所在页"),t("资源名"),t("对象引用")]];
  for(const f of rows)lines.push([f.name,fontType(f),t(programs[f.status]),f.program,f.encoding,
    yesNo(f.toUnicode),yesNo(f.subsetTag),f.pageCount,ranges(f),f.resource,f.ref]);
  return "\ufeff"+lines.map(line=>line.map(cell).join(",")).join("\r\n")+"\r\n";
}

function properties(rows,raw=false){
  const dl=element("dl",null,"di-properties");
  if(raw)dl.translate=false;
  for(const [name,value] of rows){
    const dd=element("dd",value);
    dd.translate=false;
    dl.append(element("dt",name),dd);
  }
  return dl;
}

function fontPanel(box,info,{goPage,closeDialog,writeFile,docName}){
  const fonts=info.fonts||[];
  const tools=element("div",null,"di-controls"),search=element("input"),filter=element("select");
  search.type="search";
  search.placeholder=t("搜索字体、编码或对象编号");
  search.ariaLabel=search.placeholder;
  filter.ariaLabel=t("字体筛选");
  for(const [value,label] of [["all","全部字体"],["missing","未嵌入"],["program","已嵌入"],
    ["type3","Type 3"],["invalid","需核对"],["no-map","无 ToUnicode 流"]])
    filter.add(new Option(t(label),value));
  const status=element("span"),table=element("table",null,"di-fonts");
  const head=table.createTHead().insertRow(), body=table.createTBody();
  for(const label of ["字体与编码","嵌入状态","所在页"])head.append(element("th",t(label)));
  const pane=element("div",null,"di-scroll");
  pane.tabIndex=0;
  pane.append(table);
  const footer=element("div",null,"di-page");
  const prev=button(t("上一组"),()=>{offset-=size;draw();});
  const next=button(t("下一组"),()=>{offset+=size;draw();});
  const feedback=element("span");
  feedback.setAttribute("role","status");
  const save=button(t("导出 CSV"),async()=>{
    save.disabled=true;
    const file=(docName||"document").replace(/\.pdf$/i,"")+"-fonts.csv";
    try{
      const saved=await writeFile(file,new TextEncoder().encode(fontCSV(matches)),"csv");
      feedback.textContent=t(saved?"已导出字体清单":"已取消保存");
    }catch(e){feedback.textContent=e.message;}
    finally{save.disabled=!matches.length;}
  });
  const controls=element("div",null,"di-export");
  controls.append(save,feedback);
  tools.append(search,filter);
  footer.append(status,prev,next);
  const actions=element("div",null,"di-actions");
  actions.append(controls,footer);
  box.append(tools,pane,actions);
  if(info.moreFonts)box.append(element("p",t("清单过长，另有 {0} 项未列入明细和导出。",[info.moreFonts]),"di-note"));
  box.append(element("p",t("按资源字典统计，包含表单和批注外观。页码表示资源所在页。缺少 ToUnicode 流时，仍可能通过标准编码提取文字。"),"di-note"));
  let matches=[],offset=0;
  const size=30;
  function draw(){
    body.replaceChildren();
    const end=Math.min(offset+size,matches.length);
    for(const f of matches.slice(offset,end)){
      const tr=body.insertRow(),label=tr.insertCell(),state=tr.insertCell(),location=tr.insertCell();
      const name=element("b",f.name),details=element("small",[fontType(f),f.encoding].filter(Boolean).join(" · "));
      name.title=[f.name,f.resource,f.ref].filter(Boolean).join(" · ");
      details.title=details.textContent;
      label.translate=false;
      label.append(name,details);
      const kind=element("span",t(programs[f.status]));
      kind.className="di-"+f.status;
      const desc=element("small",f.status==="invalid"&&f.subtype==="Type3"
        ?t("字形字典为空或无效"):f.toUnicode?"ToUnicode":t("无 ToUnicode 流"));
      state.append(kind,desc);
      state.title=[f.program,f.subsetTag?t("子集前缀"):"",f.ref].filter(Boolean).join(" · ");
      if(f.firstPage){
        const jump=button(ranges(f),()=>{closeDialog();goPage(f.firstPage);});
        jump.title=ranges(f);
        jump.ariaLabel=t("跳转到第 {0} 页",[f.firstPage])+" · "+f.name;
        location.append(jump);
      }else location.textContent=t("表单资源");
    }
    if(!matches.length){
      const cell=body.insertRow().insertCell();
      cell.colSpan=3;cell.textContent=t("没有匹配的字体");
    }
    pane.scrollTop=0;
    status.textContent=(end?offset+1:0)+"–"+end+" / "+matches.length;
    prev.disabled=!offset;next.disabled=end>=matches.length;
    prev.hidden=next.hidden=matches.length<=size;
    save.disabled=!matches.length;
  }
  function find(){
    const term=search.value.trim().toLowerCase();
    const key=filter.value;
    matches=fonts.filter(f=>(key==="all"||(key==="no-map"?!f.toUnicode:key===f.status))&&
      (!term||[f.name,f.subtype,f.descendant,f.ref,f.program,f.resource,f.encoding].join(" ").toLowerCase().includes(term)));
    offset=0;feedback.textContent="";draw();
  }
  search.oninput=find;
  search.onkeydown=e=>{
    if(e.key==="Escape"&&search.value&&!e.isComposing){
      e.preventDefault();e.stopPropagation();search.value="";find();
    }
  };
  filter.onchange=find;
  find();
}

export function showDocumentInfo(box,r,ctx){
  const st=r.standards||{},nav=element("div",null,"di-nav"),view=element("div");
  const tabs=[["overview",t("概览")],["fonts",t("字体 ({0})",[st.fontsTotal||0])],["metadata",t("元数据")]];
  nav.setAttribute("role","tablist");
  nav.ariaLabel=t("文档信息");
  view.id="di-panel";view.setAttribute("role","tabpanel");
  box.replaceChildren(nav);
  if(st.inspectionPartial||st.fontsPartial)box.append(element("p",t("部分资源无法检查，下列统计可能不完整。"),"di-note di-invalid"));
  box.append(view);
  function select(key){
    for(const b of nav.children){
      const current=b.dataset.infoTab===key;
      b.ariaSelected=String(current);b.tabIndex=current?0:-1;
      if(current)view.setAttribute("aria-labelledby",b.id);
    }
    view.replaceChildren();
    if(key==="fonts")return fontPanel(view,st,ctx);
    if(key==="metadata"){
      const fields=Object.entries(r.metadata||{});
      view.append(fields.length?properties(fields,true):element("p",t("没有文档属性"),"di-note"));
      return;
    }
    // The summary and untrusted Info dictionary must never share a namespace.
    const rows=[[t("页数"),r.pages],[t("PDF 版本"),st.pdfVersion||"—"],
      [t("快速 Web 查看"),yesNo(r.linearized)],[t("加密状态"),yesNo(r.encrypted)],
      [t("标签化 (Tagged)"),yesNo(st.tagged)],[t("结构树"),yesNo(st.structureTree)],
      [t("字体嵌入"),(st.fontsEmbedded||0)+" / "+(st.fontsTotal||0)],
      [t("含 ToUnicode 流"),st.fontsWithMap||0]];
    for(const [label,field] of [["页码标签分段","pageLabelRanges"],["嵌入附件","attachments"],["数字签名","signatures"],
      ["页面批注","annotations"],["表单字段","formFields"],["表单控件","widgets"]])
      if(st[field])rows.push([t(label),st[field]]);
    view.append(properties(rows));
    if(st.fontsTotal){
      const actions=element("div",null,"di-export");
      actions.append(button(t("查看字体明细"),()=>{select("fonts");nav.children[1].focus();}));
      view.append(actions);
    }
  }
  for(const [key,text]of tabs){
    const b=button(text,()=>select(key));
    b.id="di-"+key;b.dataset.infoTab=key;
    b.setAttribute("role","tab");b.setAttribute("aria-controls",view.id);
    nav.append(b);
  }
  nav.onkeydown=e=>{
    const at=[...nav.children].indexOf(e.target);
    const i=({ArrowLeft:(at+2)%3,ArrowRight:(at+1)%3,Home:0,End:2})[e.key];
    if(!Number.isInteger(i))return;
    e.preventDefault();e.stopPropagation();select(tabs[i][0]);nav.children[i].focus();
  };
  select("overview");
}
