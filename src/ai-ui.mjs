import {installDocumentUtilities} from "./document-utilities-ui.mjs";
import {installCreativeTools} from './creative-tools.mjs';
import {installCreativeUI} from './creative-ui.mjs';
import {installRibbon} from './ribbon.mjs';
import {installPageOrganizer} from './page-organizer.mjs';
import {installLiveContext} from './live-context.mjs';
import {installEngineeringTools,compactUtilityResult} from './ai-engineering.mjs';
import {installFontTools} from './font-tools-ui.mjs';
import {installOfficeImport} from "./office-import-ui.mjs";
import {installToolLibrary} from "./tool-library.mjs";
import {installWebPDF} from "./web-pdf-ui.mjs";
import {installImageTools} from "./ai-images.mjs";
import {installAIResize} from "./ai-resize.mjs";
import {reviewTools} from "./ai-review.mjs";
import {paragraphTools} from "./ai-paragraphs.mjs";
import {installGraphicsUI} from "./graphics-ui.mjs";
import {installDocumentAssembly} from "./document-assembly-ui.mjs";
import {vectorTool} from "./ai-vectors.mjs";
import { selectBookmarkIds, calibrationPages, calibrationPlan, pageResult } from "./ai-efficient.mjs";
import { extractTocPage } from "./smart-toc-extract.mjs";
import { recognizeTocPages, resolveTocEntries, entriesToNodes, calibrationLines } from "./smart-toc.mjs";
import { icon } from "./icons.mjs";
import { catalog, guide, treeOperation } from "./ai-tools.mjs";
import { ocrPage, pendingOCRReview, correctOCRBlocks } from "./ocr-data.mjs";
import { extractLines } from "./text-lines.mjs";
import { matchTargets } from "./calibrate-worker.mjs";
import { nativeRequest, releaseSource } from "./native-source.mjs";
function treeWorker(data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./ai-worker.mjs", import.meta.url), {
      type: "module",
    });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(Error("操作计算超时，未应用修改"));
    }, 15000);
    const finish = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    worker.onmessage = (e) => {
      finish();
      e.data.error ? reject(Error(e.data.error)) : resolve(e.data.result);
    };
    worker.onerror = (e) => {
      finish();
      reject(Error(e.message));
    };
    worker.postMessage(data);
  });
}
export function installAI({
  S,
  surface,
  commit,
  undo,
  redo,
  session,
  exportPDF,
  applyContent,
  getLargeDocument,
  writeFile,
  saveProject,
  getViewContext,
  replaceDocument,
  readComments,
  paintComments,
}) {
  const desktop = window.desktop;
  if (!desktop?.aiOpen) return;
  installAIResize(desktop);
  let overlay = false;
  const updateOverlay = () => {
    const next = !!document.querySelector("dialog[open]:not(.large-workspace), details[open], [popover]:popover-open, #context-menu:not([hidden])");
    if (next !== overlay) {
      overlay = next;
      desktop.aiOverlay(next);
    }
  };
  document.addEventListener('beforetoggle',e=>{if(e.target.matches?.('[popover]')&&e.newState==='open'){overlay=true;desktop.aiOverlay(true);}},true);
  document.addEventListener('toggle',e=>{if(e.target.matches?.('[popover]'))updateOverlay();},true);
  new MutationObserver((records) => {
    // PDF text layers and virtual bookmark rows mutate continuously while scrolling.
    // MutationObserver already batches a turn of DOM changes.
    const relevant = records.some(r => r.type === "attributes"
      ? r.target.matches?.("dialog, details, #context-menu")
      : [...r.addedNodes, ...r.removedNodes].some(n => n.nodeType === 1 &&
          (n.matches?.("dialog, details, #context-menu") || n.querySelector?.("dialog, details, #context-menu"))));
    // Publish menu visibility before the browser paints the overlay, including in occluded windows.
    if (relevant) updateOverlay();
  }).observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ["open", "hidden"],
    childList: true,
  });
  let auto = false,
    queue = Promise.resolve();
  const ocrJobs = new Map();
  let cacheRevision, snapshot;
  const lineCache=new Map(), ocrCache=new Map();
  const bar = document.createElement("div");
  bar.className = "toolgroup";
  document.querySelector(".toolbar").append(bar);
  const open = document.createElement("button");
  open.innerHTML = icon("spark") + "<span>AI</span>";
  open.className = "folio-ai-open";
  open.title = "AI 助手 · Chatbox";
  open.setAttribute("aria-pressed", "false");
  bar.append(open);
  let opening = false,
    displayMode = "sidebar";
  open.onclick = async () => {
    if (opening) return;
    opening = true;
    open.disabled = true;
    try {
      await desktop.aiOpen();
    } catch (e) {
      alert(e.message);
    } finally {
      opening = false;
      open.disabled = false;
    }
  };
  const setApproval = (enabled) => {
    if (enabled && !auto) {
      if (
        !confirm(
          "启用自动审批？AI 将可以修改当前文档，并按需将文字和页面图像发送给所选模型。",
        )
      )
        return false;
      if (
        !confirm(
          "再次确认：本次会话自动执行 AI 操作，包括外部图像辅助。可随时切回手动审批。",
        )
      )
        return false;
    }
    auto = enabled;
    open.style.color = "";
    open.dataset.autoApproval = String(!!auto);
    open.title = auto ? "AI 助手 · 自动审批已开启" : "AI 助手 · Chatbox";
    desktop.aiApproval(auto);
    return true;
  };
  desktop.onAIState((state) => {
    displayMode = state.mode;
    if (typeof state.auto === "boolean") {
      auto = state.auto;
      open.dataset.autoApproval = String(!!auto);
      open.title = auto ? "AI 助手 · 自动审批已开启" : "AI 助手 · Chatbox";
    }
    open.setAttribute("aria-pressed", String(state.open));
    document.body.classList.toggle(
      "ai-sidebar-open",
      state.open && state.mode === "sidebar",
    );
    requestAnimationFrame(dockBounds);
  });
  let lastBounds = "";
  const dockBounds = () => {
    const dock=document.body.classList.contains('studio-active')?document.querySelector('.studio-ai-dock'):document.querySelector('.inspector');
    const r = dock.getBoundingClientRect();
    const key = [r.x, r.y, r.width, r.height].join(",");
    if (key === lastBounds) return;
    lastBounds = key;
    desktop.aiBounds({ x: r.x, y: r.y, width: r.width, height: r.height });
  };
  new ResizeObserver(dockBounds).observe(document.querySelector("main"));
  new ResizeObserver(dockBounds).observe(document.querySelector(".inspector"));
  const rev = () => {
    const {id, revision} = session.capture();
    return id + "/" + revision;
  };
  const liveContext=installLiveContext({S,view:getViewContext});
  const paragraphs = paragraphTools({
    S,rev,large:getLargeDocument,apply:applyContent,
    approve:({page,changes,apply})=>{
      if (auto) return true;
      const action = !changes ? "读取可编辑段落" : apply ? "替换正文" : "预览正文替换";
      const details = changes ? changes.map(c=>
        c.id+(c.occurrence ? " · "+c.occurrence : "")+"\n"+JSON.stringify(c.before)+" → "+JSON.stringify(c.after)
      ).join("\n\n") : "匹配的段落文字将发送给当前对话模型。";
      return confirm("AI · "+S.name+" · 第 "+page+" 页 · "+action+"\n\n"+details);
    },
  });
  const review = reviewTools({
    S,rev,read:readComments,large:getLargeDocument,
    rotation:page=>surface.rotation(page),
    apply:annotations=>{commit(S.nodes,{annotations});paintComments();},
    approve:request=>auto || confirm("AI · "+S.name+" · "+request.action+"\n"+
      (request.items ? request.items.map(item=>"第 "+item.page+" 页"+(item.replyTo?" · 回复 "+item.replyTo:"")+"\n"+item.text).join("\n\n") :
        "批注文字将发送给当前对话模型。")),
  });
  function currentSelection() {
    const ids = [...S.selected];
    const live=liveContext();
    const active=document.body.classList.contains('studio-active')&&studio.embedded.sessions.get(studio.embedded.activeId);
    return {
      creativeEditor:active?{sessionId:active.id,kind:active.kind,title:active.title,dimensions:active.dimensions,background:active.background||{mode:'checker'},tool:'folio_studio',usage:'Use this sessionId for inspect, commands, execute and preview. View/background changes do not move artwork in the PDF; apply is the explicit PDF write.'}:null,
      ...live, pageLabel:S.labels?.[live.currentPage-1] ?? String(live.currentPage),
      tool:document.querySelector("[data-select-mode][aria-pressed=true]")?.dataset.selectMode,
      selectedPageCount:S.selectedPages?.size || 0, selectedPages:[...(S.selectedPages || [])].slice(0,200),
      selectedBookmarkCount:ids.length,
      selectedBookmarks:ids.slice(0,100).map(id => S.index.get(id)).filter(Boolean).map(({id,title,target}) => ({id,title,target})),
      textSelection:live.textSelection,
      objectSelection:S.objectSelection?.selection() || null
    };
  }
  const graphicsContext={S,rev,applyContent,approve:a=>auto || confirm("AI · "+S.name+" · "+a.action+"\n"+JSON.stringify(a).slice(0,2200))};
  const imageTool=installImageTools(graphicsContext);
  const uiContext={...graphicsContext,approve:()=>true};
  const uiImage=installImageTools(uiContext);
  const enqueueUI=fn=>{const work=queue.then(fn);queue=work.catch(()=>{});return work;};
  installGraphicsUI({...uiContext,imageTool:a=>a.action==='generate_new'?uiImage(a):enqueueUI(()=>uiImage(a)),vectorTool:a=>enqueueUI(()=>vectorTool(a,uiContext,Infinity)),applyContent:(edits,ocr)=>{const revision=rev();return enqueueUI(()=>{if(rev()!==revision)throw Error('文档已变化，请刷新');return applyContent(edits,ocr);});}});
  const documentUtilities=installDocumentUtilities({S,exportPDF,session,writeFile,goPage:p=>surface.go(p)});
  installPageOrganizer({S,session,run:documentUtilities,exportPDF,replaceDocument});
  const studio=installCreativeTools({...uiContext,writeFile,exportPDF});
  installCreativeUI({S,surface,rev,studio,run:a=>enqueueUI(()=>studio(a))});
  new ResizeObserver(dockBounds).observe(document.querySelector('.studio-ai-dock'));
  window.addEventListener('folio-studio-visibility',()=>requestAnimationFrame(dockBounds));
  const engineering=installEngineeringTools({S,exportPDF,session,writeFile,rev,approve:graphicsContext.approve,liveContext,documentUtilities,applyContent});
  const webPDF=installWebPDF({writeFile});
  const officeImport=installOfficeImport({writeFile});
  const assembly=installDocumentAssembly({S,exportPDF,session,writeFile});
  const projectButton=document.createElement('button');projectButton.id='save-project';projectButton.dataset.doc='';projectButton.innerHTML=icon('layers')+'保存工程';projectButton.title='保存 .folio · 保留完整图层与可编辑源文件';projectButton.onclick=saveProject;document.querySelector('.more-tools-menu').append(projectButton);
  installFontTools();installToolLibrary();installRibbon();
  async function perform({ name, arguments: a = {} }, deadline = Infinity) {
    const timely = () => {
      if (Date.now() > deadline) throw Error("请求已过期，未应用修改");
    };
    timely();
    if (name==="folio_paragraphs" || name==="folio_replace_text") return paragraphs(name,a,timely);
    if (name==="folio_review" || name==="folio_review_add") return review(name,a,timely);
    if(name==='folio_studio'){if(!graphicsContext.approve(a))throw Error('用户取消操作');return studio({...a,...(a.action==='open'?{visible:a.visible===true}:{})});}
    if(name==='folio_organize'){if(a.revision!==rev())throw Error('请获取最新文档修订');if(!graphicsContext.approve(a))throw Error('用户取消操作');return documentUtilities({action:'organize-pages',options:a.options});}
    if(['folio_fonts','folio_render','folio_structure'].includes(name))return engineering(name,a,false,timely);
    if(name==="folio_document_utilities"){if(!graphicsContext.approve(a))throw Error("用户拒绝操作");if(a.revision!==rev())throw Error("Stale document revision");return compactUtilityResult(await documentUtilities(a));}
    if(name==="folio_web_pdf"){if(!graphicsContext.approve(a))throw Error("用户拒绝操作");return webPDF(a);}
    if(name==="folio_import_office"){if(!graphicsContext.approve(a))throw Error("用户拒绝操作");return officeImport();}
    if(name==='folio_document'&&['merge','split'].includes(a.action)) {
      if(!graphicsContext.approve(a))throw Error('用户拒绝操作');
      if(a.revision!==rev())throw Error('Stale document revision');
      return assembly(a);
    }
    if(name==="folio_image") return imageTool(a,deadline);
    if(name==="folio_vector") return vectorTool(a,graphicsContext,deadline);
    if (name === "folio_document" && a.action === "list") {
      const {documents,activeDocumentId} = await desktop.tabsState();
      return {documents,activeDocumentId};
    }
    const direct = {folio_calibrate:"bookmark.calibrate",folio_whitespace:"bookmark.whitespace"};
    if (direct[name] || name === "folio_bookmarks" || name === "folio_document") {
      let op=direct[name];
      if(name==="folio_bookmarks")op="bookmark."+a.action;
      if(name==="folio_document")op=({search:"document.search",brief:"document.brief",context:"document.context",describe:"document.describe",snapshot:"document.snapshot",toc:"document.toc",text:"page.text",ocr:"ocr.local",image:"page.image",objects:"page.objects"})[a.action];
      const {revision,selector,action,options,documentId,...rest}=a;
      return perform({name:"folio_operation",arguments:{operation:op,revision,options:{...options,...rest,...(name==="folio_document"&&action==="text"&&!a.detail?{passages:true}:{}),...(selector?{selector}:{}),...(name==="folio_calibrate"?{apply:a.apply!==false}:{}),...(name==="folio_bookmarks"&&action==="read"?{detail:a.detail||"compact"}:{})}}},deadline);
    }
    if (name === "folio_ui") {
      setApproval(!auto);
      return { auto };
    }
    if (name === "pdf_help") {
      const { tools } = await desktop.aiPdf({ action: "list" });
      if(a.operation) {const tool=tools.find(t=>t.name===a.operation);if(!tool)throw Error("未知PDF工具");return tool;}
      const terms=String(a.query||"").toLowerCase().split(/\s+/).filter(Boolean);
      const matches=tools.map(tool=>({tool,score:terms.reduce((n,q)=>n+((tool.name+" "+tool.description).toLowerCase().includes(q)?1:0),0)+(terms.includes(tool.name.toLowerCase())?terms.length+1:0)}))
        .filter(item=>!terms.length||item.score>0).sort((a,b)=>b.score-a.score).map(item=>item.tool);
      return pageResult(matches.map(t=>({name:t.name,description:t.description.split("\n")[0].slice(0,220)})),{offset:a.offset,limit:a.limit||20});
    }
    if (name === "pdf_operation") {
      if(a.resultId)return desktop.aiPdf({action:"result",resultId:a.resultId,offset:a.offset,limit:a.limit});
      if (
        !auto &&
        !confirm(
          "开源 PDF MCP 操作：" +
            a.operation +
            "\n" +
            JSON.stringify(a.options || {}, null, 2) +
            "\n可能读取或写入指定文件。外部模型仅通过Chatbox调用。",
        )
      )
        throw Error("用户拒绝操作");
      timely();
      return desktop.aiPdf({
        action: "call",
        name: a.operation,
        options: a.options,
      });
    }
    if (name === "folio_help") {
      if (a.operation) {
        if (/^folio_image(?:[.:/]|$)/.test(a.operation)) return {actions:['generate_new','insert','inspect','update','move','delete','preview','apply','replace','generate'],example:{action:'update',id:'returned id',page:2,revision:'latest revision',geometry:{rotation:25,width:180,height:150},opacity:.7},adjustments:await imageTool({action:"help"},deadline)};
        if (/^folio_vector(?:[.:/]|$)/.test(a.operation)) return {actions:["list","read","create","update","move","delete"],flow:{nodes:[{id:"start",label:"Start"}],edges:[]},geometry:'box=[x,y,width,height], rotation in degrees, opacity 0..1, targetPage for moves'};
        if(a.operation==="folio_bookmarks")return {actions:Object.keys(catalog).filter(k=>k.startsWith("bookmark.")),generate:catalog["bookmark.generate"][1]};
        const lookup=String(a.operation).replace(/^folio_bookmarks[.:/]/,"bookmark.").replace(/^folio_document[.:/]/,"document.");
        const operation = ({generate:"bookmark.generate",patch:"bookmark.patch",context:"document.context",brief:"document.brief",image:"page.image", "folio_document.image":"page.image", text:"page.text", toc:"document.toc", calibrate:"bookmark.calibrate", whitespace:"bookmark.whitespace"})[a.operation] || (catalog[lookup]?lookup:catalog["bookmark."+lookup]?"bookmark."+lookup:lookup);
        if (!catalog[operation]) throw Error("未知操作。使用 folio_document 的 action=describe/text/toc/ocr/image/objects/snapshot；书签使用 folio_bookmarks；或不传 operation 查询操作名。");
        return {operation,definition:catalog[operation]};
      }
      return {
            operations: Object.fromEntries(
              Object.entries(catalog).map(([k, v]) => [k, v[0]]),
            ),
            guide,
          };
    }
    if (name !== "folio_operation") throw Error("未知工具");
    const op = a.operation,
      p = {...(a.options || {})};
    if(p.selector)p.ids=selectBookmarkIds(S.nodes,p.selector,S.selected);
    if(op==="bookmark.generate" && Array.isArray(p.rules)){
      p.rules=p.rules.map(rule=>({enabled:true,level:1,offset:0,template:"$0",...rule}));
      if(!p.pages && S.info?.pageCount<=100)p.pages=Array.from({length:S.info.pageCount},(_,i)=>i+1);
      if(!p.pages)throw Error("Specify pages in batches of up to 100");
    }
    if(op==="bookmark.calibrate" && !p.ids)p.ids=S.nodes.map(n=>n.id);
    const progress=text=>desktop.aiProgress?.(text).catch(()=>{});
    if (!Object.hasOwn(catalog, op))
      throw Error(
        "缺少或未知必填字段 operation：" +
          String(op) +
          '。必须与options同级传入，例如 {operation:"page.image",revision:"最新版本",options:{page:1,purpose:"classify"}}。查询folio_help只提供说明，不会记住下一次操作。',
      );
    const large = getLargeDocument?.();
    if (large) {
      const state = large.aiDescribe();
      if (op === "document.describe" || op === "document.context")
        return {
          ...state,
          path: state.hasUnsavedChanges
            ? null
            : await desktop.largeSource(state.handle),
          next: "大文件使用pdf_help/pdf_operation按文件处理，输出新副本；当前大文件工作区修改须先保存。",
        };
      throw Error(
        "当前为大文件工作区，请使用document.describe返回的path和pdf_help/pdf_operation，不操作后台普通文档",
      );
    }
    if (!S.pdf) throw Error("请先打开PDF");
    if (op === "document.describe")
      return {
        name: S.name,
        documentId:(await desktop.tabsState()).self,
        currentPage:S.page,
        pageBox:(await S.pdf.getPage(S.page)).view,
        pageCount: S.info.pageCount,
        bookmarkCount: S.nodes.length,
        busy: !!S.busy,
        revision: rev(),
      };
    const read = [
      "document.brief",
      "document.search",
      "document.context",
      "bookmark.read",
      "page.objects",
      "page.text",
      "page.image",
      "document.snapshot",
      ...(p.apply ? [] : ["bookmark.calibrate", "document.toc"]),
      ...(p.apply ? [] : ["ocr.local"]),
    ].includes(op);
    const before = rev(),
      session = S.sessionId,
      bytes = S.bytes;
    if(cacheRevision!==before){cacheRevision=before;lineCache.clear();ocrCache.clear();snapshot=null;}
    if ((!read || a.revision !== undefined) && a.revision !== before)
      throw Error("文档版本已变化，请重新读取document.describe");
    if (
      !auto &&
      !confirm(
        "AI 请求：" + S.name + " · " +
          op +
          "\n" +
          JSON.stringify(p, null, 2).slice(0, 5000) +
          (op === "page.image" ? "\n页面图像会发送给当前对话模型。" : ""),
      )
    )
      throw Error("用户拒绝操作");
    timely();
    if (S.busy) throw Error("文档正在处理");
    const fresh = () => {
      timely();
      if (S.sessionId !== session || S.bytes !== bytes || rev() !== before)
        throw Error("文档已变化，结果未应用");
    };

    if (["page.text","page.image","page.objects","ocr.local"].includes(op)) p.page ??= liveContext().currentPage;
    const idSet = p.ids && new Set(p.ids);
    const selectedNodes = idSet ? S.nodes.filter(n => idSet.has(n.id)) : S.nodes;
    const pages = p.pages || (op==="bookmark.calibrate" ? calibrationPages(selectedNodes,S.info.pageCount,p.radius??2) : (p.page !== undefined ? [p.page] : [S.page]));
    if (
      !Array.isArray(pages) ||
      pages.length > (op==="bookmark.calibrate"?1000:100) ||
      pages.some((n) => !Number.isInteger(n) || n < 1 || n > S.info.pageCount)
    )
      throw Error("页码无效或超过100页预算");
    if (op === "bookmark.read") {
      const offset = p.offset ?? 0,
        limit = p.limit ?? 500;
      if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 5000
      )
        throw Error("分页无效");
      return {
        revision: before,
        total: selectedNodes.length,
        nodes: selectedNodes.slice(offset, offset + limit).map(n=>p.detail==="compact"?{id:n.id,title:n.title,parent:n.parent,page:n.target?.page,bold:n.bold,italic:n.italic}:n),
        nextOffset: offset + limit < selectedNodes.length ? offset + limit : null,
      };
    }
    const localOcr = async page => {
      if(!ocrCache.has(page)) {progress(`正在本地识别第 ${page} 页文字`);const source=(S.nativeEdits.length || S.ocr.length) ? await S.pdf.getData() : S.bytes;
        try {
          const result=await nativeRequest({command:"ocr",bytes:source,page,profile:"v6",skipText:false});
          fresh();ocrCache.set(page,result);lineCache.delete(page);
        } finally { if(source!==S.bytes) await releaseSource(source); }
      }
      return ocrCache.get(page);
    };
    const effectiveOCR=page=>{const saved=ocrPage(S.ocr,page);return saved.length?saved:(ocrCache.get(page)?.blocks||[])};
    const lines = async (pageList=pages) => {
      const out=[];
      for (let i=0;i<pageList.length;i++) {
        const page=pageList[i];
        progress(`正在读取第 ${page} 页（${i+1}/${pageList.length}）`);
        if(!lineCache.has(page) && lineCache.size>=64)lineCache.delete(lineCache.keys().next().value);
        if(!lineCache.has(page))lineCache.set(page,await extractLines(S.pdf,page,S.rotation[page]??(await S.pdf.getPage(page)).rotate,{ocr:effectiveOCR(page)}));
        out.push(...lineCache.get(page));fresh();
        if(out.length>250000)throw Error("文字行超过预算，请缩小页范围");
      }
      return out;
    };
    if(op==="document.context"){
      const context=currentSelection();
      if(p.includeText) context.pageText=(await lines([context.currentPage])).map(l=>l.text).join("\n").slice(0,7000);
      return {...context,documentId:(await desktop.tabsState()).self,name:S.name,revision:before};
    }
    if(op==="document.search"){
      const query=String(p.query||"").trim().toLocaleLowerCase();
      if(!query || query.length>200)throw Error("Supply a literal search query of 1–200 characters");
      const start=p.offset??0, max=p.limit??12, count=S.info.pageCount;
      if(!Number.isInteger(start)||start<0||start>=count||!Number.isInteger(max)||max<1||max>50)throw Error("Invalid search offset or limit");
      const hits=[];let i=start;
      for(;i<Math.min(start+100,count)&&hits.length<max;i++){
        const content=(await lines([i+1])).map(l=>l.text).join(" ");
        const pos=content.toLocaleLowerCase().indexOf(query);
        if(pos>=0)hits.push({page:i+1,text:content.slice(Math.max(0,pos-160),pos+query.length+300)});
      }
      return {revision:before,hits,nextOffset:i<count?i:null};
    }
    if(op==="document.brief"){
      const count=S.info.pageCount;
      const picked=p.pages || [...new Set([1,Math.min(2,count),Math.min(3,count),Math.min(4,count),Math.max(1,count-1),...Array.from({length:8},(_,i)=>1+Math.round((count-1)*i/7))])].sort((a,b)=>a-b);
      if(!picked.length || picked.length>24)throw Error("Use 1–24 evidence pages per brief");
      const evidence=[];
      for(const page of picked){
        const content=(await lines([page])).map(l=>l.text).join(" ");
        evidence.push({page,text:content.slice(0,1200),truncated:content.length>1200,needsOCR:!content.trim()});
      }
      return {name:S.name,revision:before,pageCount:count,coverage:{pages:picked,complete:picked.length===count&&evidence.every(e=>!e.truncated&&!e.needsOCR)},outline:S.nodes.filter(n=>!n.parent).slice(0,32).map(n=>({title:n.title,page:n.target?.page})),evidence};
    }
    if (op === "document.snapshot") {
      if(!snapshot){const bytes = await exportPDF();fresh();snapshot=await desktop.aiSnapshot(bytes);}
      return {...snapshot, revision: before };
    }
    if (op === "page.text") {
      const all=await lines(), result=pageResult(all,p);
      if(p.passages){
        const grouped=new Map();let size=0,consumed=0;
        for(const l of result.items){
          const text=l.text.slice(0,8000);
          if(consumed && size+text.length>14000)break;
          if(!grouped.has(l.page))grouped.set(l.page,[]);
          grouped.get(l.page).push(text);size+=text.length;consumed++;
        }
        return {revision:before,total:all.length,offset:result.offset,nextOffset:result.offset+consumed<all.length?result.offset+consumed:null,passages:[...grouped].map(([page,parts])=>({page,text:parts.join("\n")}))};
      }
      return {revision:before,...result,items:undefined,lines:result.items.map(l=>p.detail==="full"?l:{page:l.page,text:l.text,x:l.x,y:l.y,top:l.top,bottom:l.bottom,height:l.height})};
    }
    if(op==="document.toc") {
      const extracted=[];
      for(const page of pages){
        progress(`正在本地识别第 ${page} 页目录`);
        const rotation=S.rotation[page]??(await S.pdf.getPage(page)).rotate;
        let result=await extractTocPage(S.pdf,page,rotation,effectiveOCR(page));
        if(!result.fragments.length){await localOcr(page);result=await extractTocPage(S.pdf,page,rotation,effectiveOCR(page));}
        extracted.push(result);fresh();
      }
      const found=recognizeTocPages(extracted), entries=found.flatMap(r=>r.entries);
      const bodyPages=p.bodyPages||Array.from({length:Math.min(S.info.pageCount,100)},(_,i)=>i+1);
      if(!Array.isArray(bodyPages)||bodyPages.length>100||bodyPages.some(n=>!Number.isInteger(n)||n<1||n>S.info.pageCount))throw Error("正文页范围无效，最多100页");
      const byPage={};for(const l of await lines(bodyPages))(byPage[l.page]??=[]).push(l);
      for(const page of Object.keys(byPage))byPage[page]=calibrationLines(byPage[page]);
      const resolved=resolveTocEntries(entries,byPage,S.info.pageCount,(await S.pdf.getPageLabels())||[],pages);
      const accepted=resolved.filter(e=>e.selected&&!e.needsReview),review=resolved.filter(e=>!e.selected||e.needsReview);
      fresh();
      if(p.apply && accepted.length)commit(p.replace?entriesToNodes(resolved.map(e=>({...e,selected:e.selected&&!e.needsReview})),S.info.pageCount):[...S.nodes,...entriesToNodes(resolved.map(e=>({...e,selected:e.selected&&!e.needsReview})),S.info.pageCount)]);
      return {revision:rev(),applied:!!p.apply,recognized:entries.length,accepted:accepted.length,review:pageResult(review,p),scannedPages:bodyPages,hasMorePages:S.info.pageCount>bodyPages.length,next:"复核review条目；扫描件先ocr.local，低置信度再请求page.image；不要猜测印刷页与PDF页偏移"};
    }
    if (op === "ocr.local") {
      const threshold =
        p.threshold ??
        Number(localStorage.getItem("folio-ai-ocr-threshold") || 0.95);
      if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1)
        throw Error("置信度须在0到1之间");
      if (!Number.isInteger(p.page) || p.page < 1 || p.page > S.info.pageCount)
        throw Error("页码无效");
      const result=await localOcr(p.page);
      if(p.apply && !result.blocks.some(pendingOCRReview)) {
        if(!result.blocks?.length)return {applied:false,revision:before,blockCount:0};
        fresh();
        await applyContent(S.nativeEdits,[...S.ocr.filter(b=>b.page!==p.page),...result.blocks]);
        return {applied:true,revision:rev(),page:p.page,blockCount:result.blocks.length};
      }
      const jobId = crypto.randomUUID();
      if(ocrJobs.size>=8)ocrJobs.delete(ocrJobs.keys().next().value);
      ocrJobs.set(jobId, {
        revision: before,
        blocks: structuredClone(result.blocks),
      });
      return {
        revision: before,
        ...(p.detail==="full"?result:{page:p.page,blockCount:result.blocks.length}),
        jobId,
        threshold,
        applied: false,
        review: result.blocks.map((b,index)=>({...b,index})).filter(pendingOCRReview),
        lowConfidence: result.blocks.map((b,index)=>({...b,index})).filter(b=>(b.confidence??b.score??0)<threshold || pendingOCRReview(b)),
        next: "尚未写入PDF。使用folio_render裁剪复核review和lowConfidence；随后folio_operation operation=ocr.apply options={jobId,corrections:[{index,text}]}，确认原文也传text；不写入的条目传{index,excluded:true}。不要重复识别或猜测参数。page.text可读取本次全部文字。",
      };
    }
    if (op === "page.objects") {
      if (!Number.isInteger(p.page) || p.page < 1 || p.page > S.info.pageCount)
        throw Error("页码无效");
      const result = await nativeRequest({
        command: "inspect",
        bytes: S.bytes,
        page: p.page,
      });
      fresh();
      const objects=Array.isArray(result.objects)?result.objects:[];
      const selected=p.objectIndexes?objects.filter(o=>p.objectIndexes.includes(o.index)):objects;
      const paged=pageResult(selected,{offset:p.offset,limit:p.limit||30});
      return {revision:before,...result,objects:paged.items.map(o=>p.detail==="full"?o:Object.fromEntries(Object.entries(o).filter(([k])=>!["glyphs","clipBounds"].includes(k)))),total:paged.total,nextOffset:paged.nextOffset,next:"编辑前按objectIndexes读取detail=full；不要重复整页对象。"};
    }
    if (op === "page.edit") {
      if (!Array.isArray(p.edits) || p.edits.length > 1000)
        throw Error("编辑列表无效");
      fresh();
      await applyContent([...S.nativeEdits, ...p.edits], S.ocr);
      return { applied: true, revision: rev() };
    }
    if (op === "ocr.apply") {
      const job = ocrJobs.get(p.jobId);
      if (!job || job.revision !== before)
        throw Error("OCR任务已过期，请重新识别");
      const blocks = correctOCRBlocks(job.blocks, p.corrections);
      const review=blocks.map((b,index)=>({...b,index})).filter(pendingOCRReview);
      if(review.length) {
        job.blocks = blocks;
        return {applied:false,revision:before,jobId:p.jobId,review,next:"已保留本次校对，尚未修改PDF。请查看剩余疑点的页面图像，再使用同一jobId提交corrections:[{index,text}]（确认原文也传text），或用{index,excluded:true}明确排除条目。"};
      }
      fresh();
      const pages = new Set(blocks.map((b) => b.page));
      await applyContent(S.nativeEdits, [
        ...S.ocr.filter((b) => !pages.has(b.page)),
        ...blocks,
      ]);
      ocrJobs.delete(p.jobId);
      return { applied: true, revision: rev() };
    }
    if (op === "page.image") return engineering("folio_render",{page:p.page,region:p.region,dpi:p.scale?72*p.scale:({classify:96,toc:144,locate:216}[p.purpose||"classify"]),revision:before},true);
    if (op === "bookmark.calibrate") {
      const all=await lines(), byPage={};
      for(const l of all)(byPage[l.page]??=[]).push(l);
      const candidates=matchTargets({...p,radius:p.radius??2,searchAll:true,nodes:selectedNodes,pages:byPage});
      const plan=calibrationPlan(candidates,p.threshold??0.95);
      if(p.apply && plan.accepted.length) {
        const result=await treeWorker({op:"bookmark.patch",args:{changes:plan.accepted.map(c=>({id:c.id,patch:{target:c.target}}))},nodes:S.nodes,pageCount:S.info.pageCount});
        fresh();commit(result.nodes);
      }
      return {revision:rev(),applied:!!p.apply,scannedPages:pages,matched:plan.accepted.length,changed:p.apply?plan.accepted.length:0,review:plan.review,...(!p.apply?{accepted:plan.accepted}:{}),next:"仅复核review。低置信度候选未修改；先局部文字/OCR，必要时page.image裁剪，再bookmark.patch批量应用。"};
    }
    if (op === "history.undo" || op === "history.redo") {
      fresh();
      await (op.endsWith("undo") ? undo() : redo());
      return { applied: true, revision: rev() };
    }
    const context = { pages: S.info.pages, rotations: S.rotation };
    if (op === "bookmark.generate") context.lines = await lines();
    const result = await treeWorker({
      op,
      args: p,
      nodes: S.nodes,
      pageCount: S.info.pageCount,
      context,
    });
    fresh();
    const nextIds = new Set(result.nodes.map(n => n.id));
    const changed = result.nodes.filter(n => JSON.stringify(n) !== JSON.stringify(S.index.get(n.id))).length
      + S.nodes.filter(n => !nextIds.has(n.id)).length;
    if(changed)commit(result.nodes);
    if(op==="bookmark.generate")return {revision:rev(),changeCount:changed,bookmarkCount:S.nodes.length,ignored:result.ignored,conflicts:result.conflicts,examples:result.nodes.slice(-5).map(n=>({title:n.title,page:n.target?.page}))};
    const { nodes, changes, ...details } = result;
    return {
      ...details,
      node: details.id ? nodes.find((n) => n.id === details.id) : undefined,
      bookmarkCount: nodes.length,
      changeCount: changed,
      applied: true,
      revision: rev(),
    };
  }
  desktop.onAIRequest(async (message) => {
    const independent = message.params.name === 'folio_image' && message.params.arguments?.action === 'generate_new';
    const work = independent ? perform(message.params, message.deadline) : queue.then(() => perform(message.params, message.deadline));
    if (!independent) queue = work.catch(() => {});
    try {
      await desktop.aiReply({ id: message.id, result: await work });
    } catch (e) {
      await desktop.aiReply({ id: message.id, error: e.message });
    }
  });
  return {
    openUtility: documentUtilities.open,
    getSettings: () => ({
      auto,
      display: displayMode,
      threshold:
        Number(localStorage.getItem("folio-ai-ocr-threshold") || 0.95) * 100,
    }),
    applySettings: ({ threshold, auto: enabled, display }) => {
      if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100)
        throw Error("OCR 复核阈值应为 0 至 100%");
      if (!setApproval(enabled)) return false;
      localStorage.setItem("folio-ai-ocr-threshold", String(threshold / 100));
      if (display !== displayMode) desktop.aiDisplay(display);
      return true;
    },
  };
}
