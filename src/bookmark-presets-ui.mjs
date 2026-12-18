import {t,onLanguageChange} from "./i18n.mjs";
import {maxPresets,validatePreset,readPresets,savePresets,presetTitle,presetValues} from "./bookmark-presets.mjs";

const storageKey="folio-bookmark-presets",visibleKey=storageKey+"-visible";
const defaults=()=>[t("第 {0} 页",["{page}"]),"{text}","{selection}",t("摘要"),t("附录")].map(title=>validatePreset({title}));
const tokenNames={page:"物理页码",label:"页码标签",pages:"总页数",filename:"文件名",text:"页面首行",selection:"选中文字"};
const optionList=items=>items.map(([value,text])=>'<option value="'+value+'">'+text+'</option>').join("");
const quickName=item=>item.title.replace(/\{(page|label|pages|filename|text|selection)\}/g,(token,key)=>
  item.title===token?t(tokenNames[key]):({page:"#",label:t("页标签"),pages:t("总页数"),text:t("首行"),selection:t("选区"),filename:t("文件名")})[key]);

function decorate(el,item){
  const {style,color}=item;
  el.style.fontWeight=style==="bold"||style==="both"?"650":"";
  el.style.fontStyle=style==="italic"||style==="both"?"italic":"";
  el.classList.toggle("qm-tinted",!!color);
  el.style.setProperty("--qm-color",color||"transparent");
}

export function installBookmarkPresets({S,session,surface,actions,add,guarded,modal,closeModal,choose,writeFile,toast}){
  const q=s=>document.querySelector(s);
  const panel=q("#bookmark-presets"),list=q("#qm-buttons"),toggle=q('[data-action="bookmark-presets"]');
  let items=defaults(),pending=false;
  function load(){
    try{
      const raw=localStorage.getItem(storageKey);
      items=raw?readPresets(raw):defaults();
    }catch{items=defaults();}
  }
  async function insert(item){
    if(!S.pdf||pending||S.busy)return;
    const capture=session.capture(),page=S.page;
    const selected=item.title.includes("{selection}")?surface.selection():null;
    if(item.title.includes("{selection}")&&!selected?.text){toast(t("请先选中页面文字"));return;}
    const point=selected?.point||surface.point();
    const scale=S.scale;
    pending=true;
    try{
      const values=await presetValues(S,selected,item.title.includes("{text}"));
      session.assert(capture);
      if(page!==S.page){toast(t("页面已切换，请在目标页重试"));return;}
      const title=presetTitle(item.title,values);
      if(!title){toast(t("当前页没有可用文字，请先执行 OCR 或选择其他模板"));return;}
      add(item.where,{page:values.page,text:title,point,scale},item);
      toast(t("已添加书签，可撤销"));
    }finally{pending=false;}
  }
  function render(){
    list.replaceChildren();
    for(const item of items){
      const button=document.createElement("button");
      button.type="button";button.title=item.title;
      button.translate=false;button.textContent=quickName(item);
      decorate(button,item);
      // Keep a PDF text range alive until the click has consumed it.
      button.onmousedown=e=>{if(!e.button&&item.title.includes("{selection}"))e.preventDefault();};
      button.onclick=()=>guarded(async()=>{
        await insert(item);
        if(button.isConnected)button.focus({preventScroll:true});
      });
      list.append(button);
    }
    q("#qm-empty").hidden=items.length>0;
  }
  function show(visible){
    panel.hidden=!visible;
    toggle.setAttribute("aria-expanded",String(visible));
    if(visible){load();render();}
    try{localStorage.setItem(visibleKey,visible?"1":"0");}catch{}
  }

  function manage(){
    const selected=surface.selection(),capture=session.capture();
    let draft=items.map(x=>({...x})),at=0,firstLine;
    modal("管理常用书签标题",
      '<div id="qm-editor"><div class="qm-library"><div id="qm-list" role="group" aria-label="常用标题"></div>'+
      '<div class="qm-move"><button id="qm-add" title="新增模板"><i data-icon="plus"></i></button>'+
      '<button id="qm-up" title="上移"><i data-icon="up"></i></button><button id="qm-down" title="下移"><i data-icon="down"></i></button>'+
      '<button id="qm-delete" title="删除模板"><i data-icon="trash"></i></button></div></div>'+
      '<div class="qm-form"><label>标题模板<input id="qm-pattern" maxlength="1024" autocomplete="off"></label>'+
      '<div id="qm-insert">'+Object.entries(tokenNames).map(([key,label])=>'<button data-insert="'+key+'">'+label+'</button>').join("")+'</div>'+
      '<div class="qm-options"><label>插入位置<select id="qm-place">'+optionList([["after","同级之后"],["child","作为子书签"],["append","根级末尾"]])+'</select></label>'+
      '<label>跳转缩放<select id="qm-zoom">'+optionList([["default","跟随偏好"],["inherit","继承缩放"],["current","当前缩放"],["actual","实际大小"],["Fit","适合页面"],["FitH","适合宽度"],["FitV","适合高度"],["FitB","适合内容"]])+'</select></label>'+
      '<label>字形<select id="qm-style">'+optionList([["default","跟随偏好"],["plain","常规"],["bold","粗体"],["italic","斜体"],["both","粗斜体"]])+'</select></label>'+
      '<div class="qm-color"><label><input type="checkbox" id="qm-tinted">指定颜色</label><input type="color" id="qm-color" aria-label="文字颜色"></div></div>'+
      '<div class="qm-sample"><small>当前页预览</small><bdi id="qm-example" translate="no"></bdi></div></div></div>'+
      '<div class="qm-manage"><button id="qm-load">导入模板…</button><button id="qm-export">导出模板…</button><button id="qm-default">恢复默认</button></div>'+
      '<p id="qm-status" role="status" class="hint">选择左侧标题进行编辑，点击变量插入到光标处。保存后在书签侧栏一键使用。</p>',
      [{text:"取消",run:closeModal},{id:"qm-save",text:"保存模板",primary:true,run:()=>{
        const data=savePresets(draft);
        localStorage.setItem(storageKey,data);
        items=readPresets(data);
        closeModal();render();
      }}]);
    const editor=q("#qm-editor"),pattern=q("#qm-pattern"),menu=q("#qm-list"),sample=q("#qm-example"),
      status=q("#qm-status"),place=q("#qm-place"),zoom=q("#qm-zoom"),style=q("#qm-style"),
      tint=q("#qm-tinted"),color=q("#qm-color");
    const live=()=>editor.isConnected&&editor.closest("dialog").open;
    async function preview(){
      const item=draft[at];
      if(!item){sample.textContent="—";return;}
      const needLine=item.title.includes("{text}");
      if(needLine)firstLine??=presetValues(S,selected,true);
      try{
        const values=await (needLine?firstLine:presetValues(S,selected,false));
        if(!live()||draft[at]!==item)return;
        session.assert(capture);
        const missing=item.title.includes("{selection}")&&!values.selection;
        sample.textContent=missing?t("请先选中页面文字"):presetTitle(item.title,values)||"—";
        decorate(sample,item);
      }catch{if(live())sample.textContent="—";}
    }
    function row(button,index){
      const item=draft[index];
      button.textContent=item.title||t("未命名");button.title=button.textContent;
      button.setAttribute("aria-pressed",String(index===at));
      decorate(button,item);
    }
    function draw(){
      const item=draft[at];
      menu.replaceChildren(...draft.map((_,i)=>{
        const button=document.createElement("button");
        button.translate=false;
        row(button,i);
        button.onclick=()=>{at=i;draw();menu.children[i].focus();};
        return button;
      }));
      menu.children[at]?.scrollIntoView({block:"nearest"});
      pattern.value=item?.title||"";
      place.value=item?.where||"after";
      zoom.value=item?.zoom||"default";
      style.value=item?.style||"default";
      tint.checked=!!item?.color;color.value=item?.color||"#215cb4";
      for(const node of editor.querySelectorAll(".qm-form :is(input,select,button)"))node.disabled=!item;
      color.disabled=!item||!tint.checked;
      q("#qm-up").disabled=!at;
      q("#qm-down").disabled=at>=draft.length-1;
      q("#qm-delete").disabled=q("#qm-export").disabled=!item;
      q("#qm-add").disabled=draft.length>=maxPresets;
      preview();
    }
    function update(){
      color.disabled=!tint.checked;
      draft[at]={title:pattern.value,zoom:zoom.value,style:style.value,
        color:tint.checked?color.value:"",where:place.value};
      row(menu.children[at],at);preview();
    }
    editor.querySelector(".qm-form").oninput=update;
    for(const button of editor.querySelectorAll("[data-insert]")){
      button.onclick=()=>{
        pattern.setRangeText("{"+button.dataset.insert+"}",pattern.selectionStart,pattern.selectionEnd,"end");
        pattern.focus();update();
      };
    }
    function move(offset){
      const next=at+offset;
      [draft[next],draft[at]]=[draft[at],draft[next]];
      at=next;draw();
    }
    q("#qm-up").onclick=()=>move(-1);
    q("#qm-down").onclick=()=>move(1);
    q("#qm-delete").onclick=()=>{draft.splice(at,1);at=Math.max(0,Math.min(at,draft.length-1));draw();};
    q("#qm-add").onclick=()=>{
      at=draft.length;
      draft.push(validatePreset({title:t("新书签")}));
      draw();pattern.focus();pattern.select();
    };
    q("#qm-default").onclick=()=>{draft=defaults();at=0;draw();};
    q("#qm-load").onclick=()=>guarded(async()=>{
      const file=await choose("json");
      if(!file||!live())return;
      if(file.bytes.byteLength>2*1024*1024)throw Error("无法读取常用书签标题文件");
      const loaded=readPresets(new TextDecoder().decode(file.bytes));
      const existing=new Set(draft.map(item=>JSON.stringify(item)));
      const additions=new Map(loaded.map(item=>[JSON.stringify(item),item]));
      const extra=[...additions].filter(([key])=>!existing.has(key)).map(([,item])=>item);
      if(draft.length+extra.length>maxPresets)throw Error("最多可保存 200 个常用标题");
      const added=extra.length;
      if(added){at=draft.length;draft.push(...extra);draw();}
      status.textContent=t("已合并 {0} 个新模板，保存后生效。",[added]);
    });
    q("#qm-export").onclick=()=>guarded(async()=>{
      if(await writeFile("Folio-bookmark-presets.json",new TextEncoder().encode(savePresets(draft)),"json"))
        status.textContent=t("已导出书签模板");
    });
    draw();
  }
  actions["bookmark-presets"]=()=>{
    const open=panel.hidden||!panel.getClientRects().length;
    if(open)actions["left-expand"]();
    show(open);
  };
  actions["bookmark-presets-edit"]=()=>{actions["left-expand"]();show(true);manage();};
  q("#qm-manage").onclick=()=>guarded(manage);
  q("#qm-manage").onmousedown=e=>{if(!e.button)e.preventDefault();};
  window.addEventListener("storage",e=>{if(e.key===storageKey&&!panel.hidden){load();render();}});
  onLanguageChange(()=>{if(!panel.hidden){load();render();}});
  try{if(localStorage.getItem(visibleKey)==="1")show(true);}catch{}
}
