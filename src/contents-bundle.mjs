// Keep grants in the current tool dialog. A file name is only a display
// string, never an authority to open a file in the main process.
import { icon } from "./icons.mjs";
import { t } from "./i18n.mjs";

export function bundleFields({check}) {
  return '<div class="bp-long bp-subgrid bp-bundle" hidden>'+
    '<div class="bp-files-head bp-long"><button type="button" data-bundle-add>'+
    icon("plus")+'添加 PDF…</button><span></span><button type="button" data-bundle-clear>清空</button></div>'+
    '<ol class="bp-long" aria-label="源文件"></ol>'+
    check("fileHeadings","按文件分组")+check("masterOutline","同步生成书签树")+
    check("newWindow","在新窗口打开目标")+check("nameOnly","仅使用文件名")+
    '<p class="bp-caption bp-long" data-bundle-info></p></div>';
}

export function fileSelection({context,yes,value,fieldsBox,status,write}) {
  let files=[],box,items,head,add,clear;
  const api=data=>window.desktop.contentsBundle(data);
  const release=selected=>api({op:"release",tokens:selected.map(f=>f.token)}).catch(()=>{});
  const notify=()=>fieldsBox.dispatchEvent(new Event("input",{bubbles:true}));
  const focusRow=i=>{
    const row=items.children[i];
    (row?.querySelector("input")||add).focus({preventScroll:true});
    row?.scrollIntoView({block:"nearest"});
  };
  function draw(){
    items.replaceChildren();
    items.hidden=clear.hidden=!files.length;
    head.textContent=t("{0} 份文件",[files.length]);
    files.forEach((f,i)=>{
      const li=document.createElement("li");
      const n=document.createElement("span");
      n.textContent=i+1;
      const detail=document.createElement("div");
      const title=document.createElement("input");
      title.type="text";title.maxLength=256;title.translate=false;
      title.placeholder=f.name.replace(/\.pdf$/i,"");
      title.value=f.title;
      title.ariaLabel=t("第 {0} 份文件的标题",[i+1]);
      title.oninput=()=>{f.title=title.value;};
      const caption=document.createElement("small");
      caption.textContent=caption.title=f.name;
      caption.translate=false;
      detail.append(title,caption);li.append(n,detail);
      for(const [op,symbol,label,step] of [
        ["up","arrow-up","上移",-1],["down","arrow-down","下移",1],["remove","trash","移除文件",0]
      ]) {
        const b=document.createElement("button");
        b.type="button";b.dataset.move=op;b.innerHTML=icon(symbol);
        b.title=b.ariaLabel=t(label);
        b.disabled=i+step<0||i+step>=files.length;
        b.onclick=()=>{
          files.splice(i,1);
          if(step)files.splice(i+step,0,f);
          else void release([f]);
          draw();notify();focusRow(Math.min(i+step,files.length-1));
        };
        li.append(b);
      }
      items.append(li);
    });
  }
  return {
    bind(){
      box=fieldsBox.querySelector(".bp-bundle");
      items=box.querySelector("ol");
      head=box.querySelector(".bp-files-head span");
      add=box.querySelector("[data-bundle-add]");
      clear=box.querySelector("[data-bundle-clear]");
      const target=box;
      add.onclick=async()=>{
        const button=add;
        button.disabled=true;
        try{
          const selected=await api({op:"add"});
          if(!target.isConnected){void release(selected);return;}
          if(!selected.length)return;
          const start=files.length;
          files.push(...selected.map(f=>({...f,title:f.name.replace(/\.pdf$/i,"")})));
          draw();notify();focusRow(start);
        }catch(e){if(target.isConnected)status(e.message);}
        finally{button.disabled=false;}
      };
      clear.onclick=()=>{
        void release(files);files=[];draw();notify();add.focus();
      };
      draw();
    },
    sync(on) {
      box.hidden=!on;
      if(!on)return;
      box.querySelector("[data-bundle-info]").textContent=yes("nameOnly")?
        t("分发时请将所有源文件和总目录放在同一文件夹。"):
        t("链接相对于总目录保存。移动文件时请保留文件夹结构。");
    },
    preview(options,page) {
      if(!files.length)throw Error(t("请先添加要编入总目录的 PDF"));
      return api({op:"preview",files:files.map(({token,title})=>({token,title})),page,options:{
        ...options,minLevel:Number(value("minLevel")),depth:Number(value("depth")),
        invalid:value("invalid"),nameOnly:yes("nameOnly"),fileHeadings:yes("fileHeadings"),
        includeBookmark:yes("masterOutline"),newWindow:yes("newWindow"),
      }});
    },
    describe(result) {
      result.files.forEach((stats,i)=>{
        const label=items.children[i]?.querySelector("small");
        if(!label)return;
        const text=stats.firstOnly?t("链接到首页"):t("共 {0} 项",[stats.items]);
        label.textContent=label.title=text+" · "+files[i].name;
      });
    },
    async save(previewId) {
      const name=(value("title")||t("跨文件总目录")).replace(/[\\/:*?"<>|\0]/g,"_")+".pdf";
      const result=await api({op:"save",previewId,name,handle:context.handle,copyTitle:t("无法写入原位置，请另存副本")});
      if(result.saved)write();
      return result.saved;
    },
    close(){if(files.length)void release(files);files=[];},
  };
}
