import { t } from "./i18n.mjs";
import { icon } from "./icons.mjs";
import { matchFiles } from "./bookmark-match.mjs";
import { registerSource } from "./native-source.mjs";

const pageCount=f=>f.pages===1?t("共 1 页"):t("共 {0} 页",[f.pages]);

export function matchFields({scope,level,select,check,input}){
  return select("matchTask","操作",[["match","关联已有书签"],["create","从文件和文件夹新建书签"]])+
    input("fileGroup","分组标题（可留空）","text",'maxlength="1024"')+
    check("folderGroups","保留文件夹层级")+check("keepExt","保留 PDF 扩展名")+
    scope+level+select("matchMode","匹配方式",[
    ["title","标题或文件名"],["loose","忽略编号、空格和短横线"],["order","按文件顺序"],["manual","手动指定"]])+
    select("replaceMode","已有目标",[
      ["local","替换页内跳转"],["empty","只填无动作书签"],["all","也替换外部链接"]])+
    '<div class="bp-long bp-files-head bp-match-pick"><button type="button" data-add-file>'+icon("plus")+'添加文件…</button>'+
    '<button type="button" data-add-folder>'+icon("folder")+'添加文件夹…</button>'+
    '<button type="button" data-clear-files>清空</button><span></span></div>'+
    check("matchPDF","仅添加 PDF")+check("recursive","包含子文件夹")+
    '<details class="bp-long"><summary>链接与分发选项</summary><div class="bp-subgrid">'+
    check("newWindow","在新窗口打开目标")+check("nameOnly","仅使用文件名")+'</div></details>';
}

function el(tag,cls,text){
  const item=document.createElement(tag);
  if(cls)item.className=cls;
  if(text)item.textContent=text;
  return item;
}
function choice(value,label){
  const item=el("option","",label);
  item.value=value;
  item.translate=false;
  return item;
}

export function matchEditor({fieldsBox,out,value,yes,status,note,ready,apply,refresh,toast,
      sourceBytes,S,checkSession}){
  let files=[],filter="",mode="all",offset=0,closed=false,busy=false;
  const manual=new Map(),edits=new Map();
  let previousTask;
  const api=data=>window.desktop.contentsBundle(data);
  const release=list=>api({op:"release-match",tokens:list.map(f=>f.token)}).catch(()=>{});
  const clients=()=>fieldsBox.querySelector(".bp-match-pick");
  const updateHead=()=>{
    const head=clients();
    if(!head)return;
    head.querySelector("span").textContent=files.length===1?t("1 份文件"):t("{0} 份文件",[files.length]);
    head.querySelector("[data-clear-files]").hidden=!files.length;
    for(const b of head.querySelectorAll("button"))b.disabled=busy;
  };
  async function pick(folder){
    if(busy)return;
    busy=true;updateHead();apply.disabled=true;
    const head=clients();
    status(t("正在读取文件信息…"));
    let message,added=false;
    try{
      const selected=await api({op:"pick-match",folder,recursive:yes("recursive"),pdfOnly:yes("matchPDF")});
      if(closed||!head.isConnected){if(selected.length)void release(selected);return;}
      files.push(...selected);
      if(selected.length){added=true;offset=0;mode="all";filter="";}
    }catch(e){message=e.message;}
    finally{
      busy=false;updateHead();
      if(!closed&&clients()){
        await refresh();
        if(message)status(message);
        if(added&&out.firstChild)out.scrollIntoView({block:"nearest"});
      }
    }
  }
  function bind(){
    const head=clients();
    head.querySelector("[data-add-file]").onclick=()=>pick(false);
    head.querySelector("[data-add-folder]").onclick=()=>pick(true);
    head.querySelector("[data-clear-files]").onclick=()=>{
      void release(files);files=[];manual.clear();edits.clear();offset=0;filter="";mode="all";updateHead();refresh();
    };
    updateHead();
  }
  function review(selected){
    const create=value("matchTask")==="create";
    if(create!==previousTask){filter="";mode="all";offset=0;previousTask=create;}
    const usable=files.filter(f=>!f.invalid);
    const flags=[];
    if(!files.length){status(t("请先添加要关联的文件"));return;}
    if(!create&&!selected.length){status(t("没有符合条件的书签"));return;}
    const skipped=files.length-usable.length;
    if(skipped)flags.push(skipped===1?t("已跳过 1 份无法读取的文件。"):t("已跳过 {0} 份无法读取的文件。",[skipped]));
    if(usable.some(f=>!f.pdf))flags.push(t("非 PDF 文件将写为打开文件动作。Folio 不会启动这些文件。"));
    if(usable.some(f=>f.locked))flags.push(t("加密文件只能关联到首页。"));
    const {rows,kept}=create?{rows:usable.map((source,index)=>{
      const edit=edits.get(source.token)||{};
      const name=yes("keepExt")?source.name:source.name.replace(/\.pdf$/i,"")||source.name;
      return {source,index,title:edit.title??name,page:edit.page??1,file:edit.skip?null:source};
    })}:matchFiles(S.nodes,selected,usable,{mode:value("matchMode"),policy:value("replaceMode"),manual});
    if(kept)flags.push(t("保留了 {0} 条已有动作。",[kept]));
    if(yes("nameOnly"))flags.push(t("分发时请把关联文件和副本放在同一文件夹。"));
    note(flags.join(" "));
    if(!rows.length||!usable.length){status(t("没有可关联的书签或文件"));return;}
    const filesById=new Map(usable.map(f=>[f.token,f]));
    const seen=new Set(),duplicates=new Set();
    for(const f of usable){
      if(seen.has(f.relative))duplicates.add(f.relative);
      seen.add(f.relative);
    }
    const display=new Map(usable.map((f,i)=>[f.token,duplicates.has(f.relative)?(i+1)+" · "+f.relative:f.relative]));
    const bar=el("div","bp-match-bar");
    const search=el("input");
    search.type="search";search.placeholder=search.ariaLabel=t("筛选标题或文件名");search.value=filter;
    const select=el("select");
    select.ariaLabel=t("显示范围");
    for(const [key,label]of create?[["all","全部"],["linked","已选文件"],["missing","已排除"]]:
        [["all","全部"],["missing","未匹配"],["duplicate","重名"],["linked","已关联"]])
      select.append(choice(key,t(label)));
    select.value=mode;
    const reset=el("button","",t(create?"重置选择与标题":"重新匹配"));
    reset.onclick=()=>{(create?edits:manual).clear();offset=0;filter="";mode="all";refresh();};
    bar.append(search,select,reset);
    const list=el("ol","bp-match-list"),pager=el("div","bp-match-pages");
    const head=el("div","bp-file-head"),all=el("input");
    all.type="checkbox";
    all.title=all.ariaLabel=t("选择当前筛选结果中的全部文件");
    if(create)head.append(all);
    head.append(el("span","",t(create?"源文件":"书签标题")),
      el("span","",t(create?"书签标题":"关联文件")),el("span","",t("页码")));
    out.replaceChildren(bar,head,list,pager);
    const perPage=30;
    let filtered=[];
    function updateAll(){
      const selected=filtered.filter(r=>r.file).length;
      all.disabled=!filtered.length;
      all.checked=!!selected&&selected===filtered.length;
      all.indeterminate=!!selected&&selected!==filtered.length;
    }
    all.onchange=()=>{
      for(const row of filtered){
        row.file=all.checked?row.source:null;
        edits.set(row.source.token,{...edits.get(row.source.token),skip:!all.checked});
      }
      draw();state();
    };
    function state(){
      const changed=rows.filter(r=>r.file);
      const duplicates=rows.filter(r=>r.ambiguous).length;
      const invalid=changed.some(r=>!Number.isInteger(r.page)||r.page<1||r.page>(r.file.pages||1));
      apply.disabled=true;
      if(create&&changed.some(r=>!r.title.trim())){status(t("请填写所选文件的书签标题"));return;}
      if(invalid){status(t("请检查 PDF 目标页码"));return;}
      if(changed.length&&!busy)ready(changed.length,async()=>{
        const bytes=await sourceBytes();
        const src=await registerSource(bytes);
        checkSession();
        const name=S.name.replace(/\.pdf$/i,"")+"-linked.pdf";
        const result=await api({op:"save-match",name,handle:S.handle,copyTitle:t("无法写入原位置，请另存副本"),
          sourceHandle:src.handle,total:S.nodes.length,nameOnly:yes("nameOnly"),newWindow:yes("newWindow"),
          append:create,folders:create&&yes("folderGroups"),group:create?value("fileGroup"):"",
          rows:changed.map(r=>({index:r.index,title:create?r.title.trim():r.title,token:r.file.token,page:r.page}))});
        if(result.saved)toast(t("已另存副本"));
        return result.saved;
      });
      status(t(create?"将新增 {0} / {1} 条文件书签":"已关联 {0} / {1} 条",[changed.length,rows.length])+
        (duplicates?" · "+t("{0} 条重名",[duplicates]):""));
    }
    function newRow(row){
      const f=row.source,entry=el("li","bp-file-entry");
      const check=el("input"),name=el("bdi","",display.get(f.token)),box=el("div");
      name.translate=false;name.title=name.textContent;
      const caption=el("small","",!f.pdf?t("打开文件"):f.locked?t("加密文件"):pageCount(f));
      box.append(name,caption);
      check.type="checkbox";check.checked=!!row.file;
      check.ariaLabel=t("包含文件 · {0}",[f.relative]);
      const title=el("input"),page=el("input");
      title.type="text";title.maxLength=1024;title.value=row.title;title.required=true;
      title.ariaLabel=t("书签标题 · {0}",[f.relative]);
      page.type="number";page.min="1";page.max=String(f.pages||1);
      page.ariaLabel=t("目标页 · {0}",[f.name]);
      page.value=f.pdf&&Number.isFinite(row.page)?String(row.page):"";
      function drawState(){
        page.disabled=!row.file||!f.pdf||!f.pages;
        title.disabled=!row.file;
        entry.classList.toggle("bp-skipped",!row.file);
      }
      function update({target}){
        const details=edits.get(f.token)||{};
        if(target===title)details.title=row.title=title.value;
        if(target===page)details.page=row.page=page.valueAsNumber;
        details.skip=!check.checked;
        row.file=check.checked?f:null;
        edits.set(f.token,details);
        if(target===check&&mode!=="all")draw();
        else{drawState();updateAll();}
        state();
      }
      title.oninput=page.oninput=check.onchange=update;
      entry.append(check,box,title,page);
      drawState();
      return entry;
    }
    function rowView(row){
      const line=el("li");
      const title=el("bdi","",row.title||t("无标题"));
      title.translate=false;title.title=title.textContent;
      const file=el("select");
      file.ariaLabel=t("关联文件 · {0}",[row.title]);file.translate=false;
      const page=el("input");
      page.type="number";page.step="1";page.min="1";
      page.ariaLabel=t("目标页 · {0}",[row.title]);
      const detail=el("small");
      const box=el("div");
      box.append(title,detail);
      const render=()=>{
        line.classList.toggle("bp-ambiguous",row.ambiguous);
        const f=row.file;
        page.disabled=!f?.pdf||!f.pages;
        page.max=String(f?.pages||1);page.value=f?.pdf&&Number.isFinite(row.page)?String(row.page):"";
        file.title=display.get(f?.token)||"";
        detail.textContent=!f?t(row.ambiguous?"重名，请选择":"保持不变"):
          f.locked?t("加密文件"):!f.pdf?t("打开文件"):pageCount(f);
      };
      const fill=()=>{
        file.replaceChildren(choice("",t("保持不变")));
        for(const f of usable)file.append(choice(f.token,display.get(f.token)));
        file.value=row.file?.token||"";
      };
      if(usable.length<=100)fill();
      else{
        file.append(choice(row.file?.token||"",display.get(row.file?.token)||t("保持不变")));
        const expand=()=>{if(file.options.length===1)fill();};
        file.addEventListener("pointerdown",expand);file.onfocus=expand;
      }
      file.onchange=()=>{
        row.file=filesById.get(file.value)||null;row.ambiguous=false;row.page=1;
        manual.set(row.id,{token:file.value,page:1});render();state();
      };
      page.oninput=()=>{
        row.page=page.valueAsNumber;
        manual.set(row.id,{token:file.value,page:row.page});state();
      };
      line.append(box,file,page);
      render();
      return line;
    }
    function draw(){
      const term=filter.trim().toLowerCase();
      filtered=rows.filter(r=>(!term||r.title.toLowerCase().includes(term)||(r.source||r.file)?.relative.toLowerCase().includes(term))&&
        (mode==="all"||mode==="linked"&&r.file||mode==="missing"&&!r.file||mode==="duplicate"&&r.ambiguous));
      if(create)updateAll();
      if(offset>=filtered.length)offset=0;
      list.replaceChildren(...filtered.slice(offset,offset+perPage).map(create?newRow:rowView));
      list.scrollTop=0;
      pager.replaceChildren();
      if(!filtered.length)pager.append(el("span","",t("没有符合条件的书签")));
      if(filtered.length<=perPage)return;
      const prev=el("button","",t("上一页")),next=el("button","",t("下一页"));
      prev.disabled=offset===0;next.disabled=offset+perPage>=filtered.length;
      prev.onclick=()=>{offset-=perPage;draw();};
      next.onclick=()=>{offset+=perPage;draw();};
      pager.append(prev,el("span","",String(offset+1)+"–"+Math.min(offset+perPage,filtered.length)+" / "+filtered.length),next);
    }
    search.oninput=()=>{filter=search.value;offset=0;draw();};
    search.onkeydown=e=>{
      if(e.key!=="Escape"||!filter||e.isComposing)return;
      e.preventDefault();e.stopPropagation();search.value="";search.oninput();
    };
    select.onchange=()=>{mode=select.value;offset=0;draw();};
    state();draw();
  }
  return {bind,review,close(){
    closed=true;
    if(files.length)void release(files);
    files=[];
  }};
}
