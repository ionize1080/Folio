const {storageBudget}=require('./storage-budget.cjs');
const { cleanupTemps } = require("./temp-store.cjs");
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  protocol,
  net,
  session,
  Menu,
  screen,
} = require("electron");
const path = require("node:path"),
  fs = require("node:fs/promises"),
  { pathToFileURL } = require("node:url");
if(process.env.FOLIO_TEST_PROFILE)app.setPath('userData',process.env.FOLIO_TEST_PROFILE);
const graphicsFile = path.join(app.getPath("userData"), "graphics.json");
let softwareGraphics = false;
try {
  softwareGraphics =
    JSON.parse(require("node:fs").readFileSync(graphicsFile, "utf8"))
      .software === true;
} catch {}
if (softwareGraphics) app.disableHardwareAcceleration();
protocol.registerSchemesAsPrivileged([
  {
    scheme: "folio",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);
let uiLanguage = "en";
let tabs;
const { AsyncLocalStorage } = require("node:async_hooks");
const editorCall = new AsyncLocalStorage();
const sender = () => editorCall.getStore();
let win,
  dirty = false,
  allowClose = false;
const { FileStore } = require("./file-store.cjs");
const { NativeBridge } = require("./native-bridge.cjs");
const { SourceStore } = require("./source-store.cjs");
const sourceStore = new SourceStore();
const native = new NativeBridge(
  app.isPackaged
    ? path.join(process.resourcesPath, "native")
    : path.join(__dirname, "native"),
  undefined,
  sourceStore,
);
const qpdfNative = new NativeBridge(native.root, native.python);
// Windows atomic save replacement. It must not queue behind the first editor's
// long apply/OCR/layout requests, nor be rejected by that editor's Cancel.
const replaceNative = new NativeBridge(native.root, native.python);
let replaceIdle;
app.on("before-quit", () => { clearTimeout(replaceIdle); replaceNative.cancel(); });
// app.quit() (including installation) does not emit window-all-closed.
// Stop the primary worker as well, so its DLLs cannot lock the portable folder.
app.on("before-quit", () => native.cancel());
app.on("before-quit", () => qpdfNative.cancel());
const fontNative = new NativeBridge(native.root, native.python);
app.on("before-quit", () => fontNative.cancel());
const fontMatchNative = new NativeBridge(native.root, native.python);
// Cold application CJK fonts must not queue ahead of a paragraph's tiny
// embedded subsets. This low-priority worker exits after preparing the faces.
const builtinFontNative = new NativeBridge(native.root, native.python);
builtinFontNative.priority = require('node:os').constants.priority.PRIORITY_LOW;
let builtinFontIdle, builtinFontPending = 0;
const { FontWarmup } = require('./font-warmup.cjs');
const fontWarmup = new FontWarmup(native.root, native.python, sourceStore);
app.on('before-quit', () => { fontWarmup.close(); fontMatchNative.cancel();clearTimeout(builtinFontIdle);builtinFontNative.cancel(); });
const backgroundNative = new NativeBridge(
  native.root,
  native.python,
  sourceStore,
);
app.on("before-quit", () => {
  backgroundNative.cancel();
  backgroundNative.clearCache();
  sourceStore.close();
});
let fileStore;
const { LargeFiles } = require("./large-files.cjs");
const largeFiles = new LargeFiles(native.root, native.python, async (name) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: name,
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  return r.canceled ? null : r.filePath;
});
app.on("before-quit", () => largeFiles.close());
const root = path.join(__dirname, "src");
function check(e) {
  if (
    !tabs?.entries.has(e.sender) || e.senderFrame !== e.sender.mainFrame ||
    !e.senderFrame.url.startsWith("folio://app/")
  )
    throw Error("Invalid sender");
}
// Cheap shape guard for generic channels whose payload is spread or destructured.
function objectPayload(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("无效的" + label + "请求");
  return value;
}
function ipc(name, fn) {
  ipcMain.handle(name, async (e, ...args) => {
    check(e);
    return editorCall.run(e.sender, () => fn(...args));
  });
}
const {readCreativeAsset,readCreativeUIFonts}=require('./creative-studio.cjs');
const creativeRoot=app.isPackaged?path.join(process.resourcesPath,'creative'):path.join(__dirname,'.creative-web');
ipc('creative-studio',async a=>{
  a=objectPayload(a,'素材');
  const owner=sender();
  if(a.action==='ui-fonts')return readCreativeUIFonts(a.language);
  if(a.action!=='asset')throw Error('编辑命令应由 Folio 内的画布执行');
  if(a.pick){
    const r=await dialog.showOpenDialog(BrowserWindow.fromWebContents(owner),{properties:['openFile'],filters:[{name:a.kind==='photo'?'图像与图层工程':'矢量与图形工程',extensions:a.kind==='photo'?['pcraft','psd','psb','png','jpg','jpeg','webp','tif','tiff','exr','hdr','bmp']:['vectorcraft','svg','svgz','pdf','ai','eps','dxf','png','jpg','webp']}]});
    if(r.canceled)return {cancelled:true};a={...a,path:r.filePaths[0]};
  }
  return readCreativeAsset(a.path);
});
app.setName("Folio PDF Studio");
app.setAppUserModelId("studio.folio.pdf");
// Explorer can send each PDF in a separate process. Forward only local
// document arguments to the editor that owns this profile.
function launchFiles(argv, cwd) {
  return argv.slice(process.defaultApp ? 2 : 1)
    .filter(arg => !arg.startsWith("-") && /\.(pdf|folio)$/i.test(arg))
    .map(arg => path.resolve(cwd, arg));
}
const startupFiles = launchFiles(process.argv, process.cwd());
const primary = app.requestSingleInstanceLock({ files: startupFiles });
let openInWindow;
app.on("second-instance", (_event, _argv, _cwd, data) => {
  const files = Array.isArray(data?.files) ? data.files.filter(file =>
    typeof file === "string" && path.isAbsolute(file) && /\.(pdf|folio)$/i.test(file)) : [];
  if (openInWindow) openInWindow(files);
  else startupFiles.push(...files);
});
if (!primary) app.quit();
else app.whenReady().then(async () => {
  cleanupTemps().catch(error => console.warn("Temporary store cleanup failed:", error));
  await storageBudget.configure(path.join(app.getPath("userData"),"storage-budget.json"));
  protocol.handle("folio", (request) => {
    const url = new URL(request.url);
    if (url.host !== "app") return new Response("", { status: 403 });
    let file,base=root;
    try {
      const pathname=decodeURIComponent(url.pathname);
      if(pathname.startsWith('/creative/')){
        base=creativeRoot;file=path.resolve(base,'.'+pathname.slice('/creative'.length));
      }else file = path.resolve(root, "." + pathname);
    } catch {
      return new Response("", { status: 400 });
    }
    if (!file.startsWith(base + path.sep))
      return new Response("", { status: 403 });
    return net.fetch(pathToFileURL(file).href);
  });
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const editorOptions = {
      backgroundThrottling: process.env.FOLIO_TEST_BACKGROUND !== "1",
      preload: path.join(__dirname, "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
  };
  const availableScreen=screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    frame: process.platform !== 'win32',
    show: process.env.FOLIO_TEST_BACKGROUND !== "1",
    // Stay clearly inside the work area so Restore is visibly different from Maximize and edges remain draggable.
    width: Math.min(1500,Math.round(availableScreen.width*0.88)),
    height: Math.min(970,Math.round(availableScreen.height*0.9)),
    center: true,
    minWidth: Math.min(800,availableScreen.width),
    minHeight: Math.min(520,availableScreen.height),
    backgroundColor: "#f4f6fa",
    title: "Folio PDF Studio",
    autoHideMenuBar: true,
    icon: path.join(__dirname, "assets/icon.png"),
    webPreferences: editorOptions,
  });
  const sources = new Map();
  const workers = new Map();
  app.on("before-quit", () => {
    for (const group of workers.values())
      for (const bridge of Object.values(group)) { bridge.cancel(); void bridge.clearCache(); }
    workers.clear();
  });
  function editorWorker(kind) {
    if (sender() === win.webContents) return {native, background:backgroundNative, qpdf:qpdfNative}[kind];
    let group = workers.get(sender());
    if (!group) { group = {}; workers.set(sender(),group); }
    return group[kind] ||= new NativeBridge(native.root,native.python,sourceStore);
  }
  function configureEditor(wc) {
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    // Folio has already confirmed every dirty document before setting allowClose.
    // Nested artwork editors must not veto that explicit save/discard decision.
    wc.on("will-prevent-unload", event => { if (allowClose) event.preventDefault(); });
    wc.on("will-navigate", e => e.preventDefault());
    sources.set(wc, new Set());
    const clear = () => {
      const owned = sources.get(wc) || [];
      sources.set(wc,new Set());
      for (const handle of owned) { fontWarmup.forget(handle);void sourceStore.release(handle).catch(() => {}); }
      const group = workers.get(wc);
      if (group) for (const bridge of Object.values(group)) { bridge.cancel(); void bridge.clearCache(); }
      workers.delete(wc);
    };
    wc.on("did-navigate", clear);
    wc.on("render-process-gone", clear);
    wc.once("destroyed", () => { clear(); sources.delete(wc); });
  }
  const {DocumentTabs} = require("./document-tabs.cjs");
  tabs = new DocumentTabs(win, editorOptions, configureEditor, readDocument, async file => (await fs.stat(file)).size);
  const windowState=()=>({custom:process.platform==='win32',maximized:win.isMaximized(),fullscreen:win.isFullScreen()});
  ipc('window-state',windowState);
  ipc('print-document',options=>{
    if(sender()!==tabs.active.wc)throw Error('请切换到要打印的文档');
    return require('./printing.cjs').printDocument({...options,BrowserWindow,parent:win,owner:sender(),saveDialog:options=>dialog.showSaveDialog(win,options)});
  });
  ipc('list-printers',async()=>{
    if(sender()!==tabs.active.wc)throw Error('请切换到要打印的文档');
    return (await sender().getPrintersAsync()).map(p=>({name:p.name,displayName:p.displayName,isDefault:p.isDefault}));
  });
  ipc('window-command',action=>{
    if(sender()!==tabs.active.wc)return;
    if(action==='minimize')win.minimize();
    else if(action==='maximize'){if(win.isMaximized())win.unmaximize();else win.maximize();}
    else if(action==='close')win.close();
    else throw Error('未知窗口操作');
    return win.isDestroyed()?null:windowState();
  });
  for(const event of ['maximize','unmaximize','enter-full-screen','leave-full-screen'])win.on(event,()=>{for(const entry of tabs.entries.values())if(!entry.wc.isDestroyed())entry.wc.send('window-state',windowState());});
  const requireActive = () => sender() === tabs.active.wc;
  Menu.setApplicationMenu(null);
  const aiHost = require("./ai-host.cjs").installAIHost({app, win, ipc, tabs, sender, requireActive});
  let closing = false, closeStarted = 0, closeFallback = false;
  win.on("close", e => {
    if (allowClose) return;
    if (![...tabs.entries.values()].some(t => t.dirty || t.busy)) { allowClose = true; return; }
    e.preventDefault();
    if (closing) {
      if(Date.now()-closeStarted>8000&&!closeFallback){
        closeFallback=true;
        void dialog.showMessageBox(win,{type:'warning',message:'关闭仍在等待文档响应',detail:'可以继续等待。强制退出会丢失尚未保存的修改；已保存文件不会改变。',buttons:['继续等待','强制退出'],defaultId:0,cancelId:0,noLink:true}).then(({response})=>{if(response===1&&!win.isDestroyed()){allowClose=true;win.destroy();app.quit();}}).finally(()=>{closeFallback=false;});
      }
      return;
    }
    closing = true;closeStarted=Date.now();
    tabs.enqueue(async () => {
      try {
        if (await tabs.confirmWindow()) { allowClose = true; win.close(); }
      } finally { closing = false; }
    }).catch(error => { if(!win.isDestroyed()) void dialog.showMessageBox(win,{type:"error",message:"无法完成关闭",detail:error.message,buttons:["返回文档"]}); });
  });
  ipc("tabs-state", () => ({...tabs.snapshot(), self:tabs.entries.get(sender()).id}));
  let offeredRecovery = false;
  ipc("offer-recovery", () => {
    if (offeredRecovery || sender() !== win.webContents) return false;
    offeredRecovery = true;
    return true;
  });
  ipc("tabs-ready", () => tabs.ready(sender()));
  ipc("tabs-select", id => tabs.select(tabs.byId(id)));
  ipc("tabs-close", id => tabs.enqueue(() => tabs.closeOne(id)));
  ipc("tabs-reply", value => tabs.reply(sender(), value));
  ipc("follow-web",uri=>{
    const owner=sender(),lifetime=sources.get(owner),{shell,clipboard}=require("electron");
    return require("./follow-pdf.cjs").followWeb({uri,dialog,shell,clipboard,win,language:uiLanguage,lifetime,
      current:()=>!owner.isDestroyed()&&tabs.active?.wc===owner&&sources.get(owner)===lifetime});
  });
  ipc("follow-pdf",({handle,remote})=>{
    const owner=sender(),lifetime=sources.get(owner);
    return require("./follow-pdf.cjs").followPdf({owner,handle,remote,tabs,store:fileStore,
      dialog,win,language:uiLanguage,lifetime,current:()=>!owner.isDestroyed()&&sources.get(owner)===lifetime});
  });
  ipc("tabs-open", async paths => {
    if (paths === undefined) {
      const pick = await dialog.showOpenDialog(win, {properties:["openFile","multiSelections"], filters:[{name:"PDF / Folio", extensions:["pdf","folio"]}]});
      if (pick.canceled) return;
      paths = pick.filePaths;
    }
    if (!Array.isArray(paths) || paths.some(p => typeof p !== "string")) throw Error("Invalid documents");
    return tabs.open(paths);
  });
  ipc("tabs-meta", ({name,busy,handle,attention}) => {
    const tab = tabs.entries.get(sender());
    // Password/recovery prompts in a preparing editor must be reachable.
    if (attention === true && tab.loading) tabs.select(tab, true);
    if (typeof busy === "boolean") tab.busy = busy;
    const file = fileStore?.handles.get(handle);
    if (file) tab.key = process.platform === "win32" ? file.toLowerCase() : file;
    if (name && name !== tab.name) { tab.name = path.basename(name); tabs.publish(); }
  });
  ipc("system-languages", () => app.getPreferredSystemLanguages());
  ipc("ui-language", (value) => {
    uiLanguage = ["en", "zh-Hans", "zh-Hant"].includes(value) ? value : "en";
    updater.language = uiLanguage;
    return uiLanguage;
  });
  ipc("dirty", (value) => {
    const tab = tabs.entries.get(sender());
    if (tab.dirty !== !!value) { tab.dirty = !!value; tabs.publish(); }
  });
  ipc("close", () => {
    allowClose = true;
    win.close();
  });
  const { UpdateManager } = require("./update-manager.cjs");
  const updater = new UpdateManager({
    releaseChannel: require("./package.json").releaseChannel || "",
    app,
    session: session.fromPartition("folio-updates"),
    dirty: () => [...tabs.entries.values()].some(t => t.dirty || t.busy),
    notify: (r) => {
      if (!win.isDestroyed()) for (const t of tabs.entries.values()) t.wc.send("update-state", r);
    },
  });
  await updater.init();
  ipc("update-info", () => updater.readInstallResult());
  ipc("update-configure", (v) => updater.configure(v));
  ipc("update-check", () => updater.check());
  ipc("update-download", () => updater.download());
  ipc("update-cancel", () => updater.cancel());
  ipc("update-install", () => updater.install());
  ipc("update-started", async () => {
    const arg = process.argv.find((x) =>
      x.startsWith("--folio-update-health="),
    );
    if (!arg) return;
    const file = path.resolve(arg.slice("--folio-update-health=".length));
    if (
      path.dirname(file) !== updater.home ||
      !/^install-[\da-f-]+\.json\.health\.json$/.test(path.basename(file))
    )
      return;
    // The authenticated renderer signals after its modules have initialized.
    // Minimization/occlusion is not a startup failure and must not roll back an
    // otherwise healthy upgrade.
    if (!win.isDestroyed()) {
      await fs.writeFile(
        file + ".tmp",
        JSON.stringify({ version: updater.current, pid: process.pid }),
      );
      await fs.rename(file + ".tmp", file);
    }
  });
  app.on("before-quit", () => updater.cancel());
  if (updater.settings.autoCheck)
    setTimeout(() => updater.check().catch(() => {}), 5000);
  fileStore = new FileStore(
    async (name, kind, title) => {
      const r = await dialog.showSaveDialog(win, {
        ...(title ? {title} : {}),
        defaultPath: name,
        filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
      });
      return r.canceled ? null : r.filePath;
    },
    process.platform === "win32"
      ? (source, target) => {
          clearTimeout(replaceIdle);
          return replaceNative.replace(source, target).finally(() => {
            if (replaceNative.busy) return;
            replaceIdle = setTimeout(() => { if (!replaceNative.busy) replaceNative.cancel(); }, 30000);
            replaceIdle.unref?.();
          });
        }
      : undefined,
  );
  win.webContents.setVisualZoomLevelLimits(1, 1);
  ipc("fullscreen", () => {
    win.setFullScreen(!win.isFullScreen());
    return win.isFullScreen();
  });
  const recentFile = path.join(app.getPath("userData"), "recent-files.json");
  async function readRecentFiles() {
    try {
      const raw = JSON.parse(await fs.readFile(recentFile, "utf8"));
      return Array.isArray(raw) ? raw.filter((x) => x && typeof x.path === "string").slice(0, 12) : [];
    } catch {
      return [];
    }
  }
  // Serialize all read/modify/write cycles when several editors open together.
  let recentWrites = Promise.resolve();
  function updateRecents(fn) {
    const result = recentWrites.then(fn);
    recentWrites = result.catch(() => {});
    return result;
  }
  function recordRecentFile(file, size = 0) {
    return updateRecents(() => addRecentFile(file, size));
  }
  async function addRecentFile(file, size) {
    if (typeof file !== "string" || !/\.(pdf|folio)$/i.test(file)) return;
    try { app.addRecentDocument?.(file); } catch {}
    const list = await readRecentFiles();
    const key = process.platform === "win32" ? file.toLowerCase() : file;
    const next = [
      { path: file, name: path.basename(file), dir: path.dirname(file), size, openedAt: Date.now() },
      ...list.filter((x) => (process.platform === "win32" ? x.path.toLowerCase() : x.path) !== key),
    ].slice(0, 12);
    await fs.writeFile(recentFile, JSON.stringify(next, null, 2)).catch(() => {});
  }
  ipc("recent-files", () => recentWrites.then(readRecentFiles));
  ipc("recent-files-remove", file => updateRecents(async () => {
    const list = await readRecentFiles();
    const key = process.platform === "win32" ? String(file || "").toLowerCase() : String(file || "");
    const next = file === "*" ? [] : list.filter((x) => (process.platform === "win32" ? x.path.toLowerCase() : x.path) !== key);
    await fs.writeFile(recentFile, JSON.stringify(next, null, 2)).catch(() => {});
    return next;
  }));
  ipc("open", async (kind = "pdf") => {
    const exts =
      kind === "pdf"
        ? ["pdf", "folio"]
        : kind === "office" ? ["doc","docx","xls","xlsx","ppt","pptx","odt","ods","odp","rtf","txt","csv","md","html"]
        : kind === "outline-pdf" ? ["pdf"]
        : kind === "xml" ? ["xml"]
        : kind === "xcbkm" ? ["xcbkm"]
        : kind === "csv" ? ["csv","tsv"]
        : kind === "json"
          ? ["json"]
          : ["txt", "tsv"];
    const r = await dialog.showOpenDialog(win, {
      properties: ["openFile"],
      filters: [{ name: kind === "outline-pdf" ? "PDF" : kind.toUpperCase(), extensions: exts }],
    });
    if (r.canceled) return null;
    const file = r.filePaths[0],
      s = await fs.stat(file);
    if (kind === "outline-pdf") {
      if (!s.isFile() || !/\.pdf$/i.test(file)) throw Error("仅支持 PDF 文件");
      if (s.size > 768 * 1024 ** 2) throw Error("当前版本单文件上限为 768 MB");
      return {name:path.basename(file), bytes:await fs.readFile(file)};
    }
    if (["xcbkm","csv","xml"].includes(kind) && s.size > 64 * 1024 ** 2)
      throw Error("书签文件过大，请分支导出");
    if (kind === "pdf") void recordRecentFile(file, s.size);
    if (/\.pdf$/i.test(file) && s.size > 768 * 1024 ** 2)
      return largeFiles.register(file);
    if (s.size > (/\.folio$/i.test(file) ? 1024 : 768) * 1024 * 1024)
      throw Error("当前版本单文件上限为 768 MB");
    const bytes = await fs.readFile(file);
    return {
      name: path.basename(file),
      bytes,
      handle: await fileStore.grantRead(file, bytes),
    };
  });
  async function readDocument(file) {
    if (typeof file !== "string" || !/\.(pdf|folio)$/i.test(file))
      throw Error("仅支持 PDF 与 Folio 文件");
    const stat = await fs.stat(file);
    void recordRecentFile(file, stat.size);
    if (stat.isFile() && /\.pdf$/i.test(file) && stat.size > 768 * 1024 ** 2)
      return largeFiles.register(file);
    if (
      !stat.isFile() ||
      stat.size > (/\.folio$/i.test(file) ? 1024 : 768) * 1024 ** 2
    )
      throw Error("文件无效或超过 768 MB");
    const bytes = await fs.readFile(file);
    return {
      name: path.basename(file),
      bytes,
      handle: await fileStore.grantRead(file, bytes),
    };
  }
  ipc("open-drop", readDocument);
  ipc("pick-image", async () => {
    const result=await dialog.showOpenDialog(win,{properties:["openFile"],filters:[{name:"Image",extensions:["png","jpg","jpeg","webp"]}]});
    if(result.canceled) return null;
    const file=result.filePaths[0];
    if((await fs.stat(file)).size>32*1024**2) throw Error("Image exceeds 32 MiB");
    return (await fs.readFile(file)).toString("base64");
  });
  ipc("web-pdf", data => require("./web-pdf.cjs").render(objectPayload(data, "网页"), aiHost.reviewConversion));
  ipc("merge-files", async () => {
    const r=await dialog.showOpenDialog(win,{properties:['openFile','multiSelections'],filters:[{name:'Documents and images',extensions:['pdf','doc','docx','xls','xlsx','ppt','pptx','odt','ods','odp','rtf','txt','csv','md','html','png','jpg','jpeg','webp','bmp','tif','tiff','gif']}]});
    if(r.canceled)return [];
    if(r.filePaths.length>100)throw Error('每批最多 100 个文件');
    let total=0;const files=[];
    for(const file of r.filePaths){total+=(await fs.stat(file)).size;if(total>100*1024**2)throw Error('本批输入超过 100 MB');files.push({name:path.basename(file),bytes:await fs.readFile(file)});}
    return files;
  });
  ipc("save", (data) => {const owner=sender();return fileStore.saveFromEditor(data,progress=>{if(!owner.isDestroyed())owner.send('save-progress',progress);});});
  ipc('bookmark-links',items=>require('./bookmark-links.cjs').checkLinks(items,(url,options)=>require('electron').net.fetch(url,options)));
  const bundles=new WeakMap();
  ipc("contents-bundle",data=>{
    const owner=sender(),lifetime=sources.get(owner);
    if(!lifetime)throw Error("文件选择已失效，请重新添加 PDF");
    if(!bundles.has(lifetime)){
      const {ContentsBundle}=require("./contents-bundle.cjs");
      const worker=editorWorker("native");
      bundles.set(lifetime,new ContentsBundle({
        active:()=>!owner.isDestroyed() && sources.get(owner)===lifetime,
        store:fileStore,acquire:handle=>{
          if(!lifetime.has(handle))throw Error("原文句柄无效");
          return sourceStore.acquire(handle);
        },
        request:payload=>fontWarmup.foregroundTask(()=>worker.request(payload)),
        progress:info=>owner.send("bookmark-binding-progress",info),
        pickFolder:async(output,label)=>{
          const choice=await dialog.showOpenDialog(win,{
            properties:output?["openDirectory","createDirectory"]:["openDirectory"],
            ...(typeof label==="string"?{buttonLabel:label.slice(0,60)}:{})});
          return choice.canceled?null:choice.filePaths[0];
        },
        pick:async(extensions=["pdf"])=>{
          const choice=await dialog.showOpenDialog(win,{properties:["openFile","multiSelections"],
            filters:[{name:extensions.length===1?"PDF":uiLanguage==="en"?"Documents":uiLanguage==="zh-Hant"?"文件":"文档",extensions}]});
          return choice.canceled?[]:choice.filePaths;
        }
      }));
    }
    return bundles.get(lifetime).run(data);
  });
  ipc("save-prepare", (data) => fileStore.prepare(data));
  ipc("edit-text-field", command => {
    const target = sender();
    switch (command) {
      case "cut": return target.cut();
      case "copy": return target.copy();
      case "paste": return target.paste();
      case "selectAll": return target.selectAll();
      default: throw Error("Unknown text editing command");
    }
  });
  ipc("copy-text", (text) => {
    if (typeof text !== "string" || text.length > 16000000)
      throw Error("复制文字过长");
    require("electron").clipboard.writeText(text);
    return true;
  });
  const { OCRJobs } = require("./ocr-jobs.cjs");
  const ocrJobs = new OCRJobs(
    native.root,
    path.join(app.getPath("userData"), "ocr-jobs"),
  );
  ipc("ocr-job", async (data) => {
    objectPayload(data, " OCR ");
    if (typeof data.action !== "string") throw Error("未知 OCR 操作");
    const result=await ocrJobs.run(data);
    // Housekeeping must not turn a completed start/collect into a reported failure.
    if(["start","stop","history","remove","collect"].includes(data.action))
      await ocrJobs.prune(Math.max(0,storageBudget.limit-storageBudget.status().bytes)).catch(error=>console.warn("OCR cache prune failed:",error));
    return result;
  });
  ipc("storage-budget",async value=>{if(value!==undefined)await storageBudget.setLimit(value);const ocr=await ocrJobs.prune(Math.max(0,storageBudget.limit-storageBudget.status().bytes));return {...storageBudget.status(),ocrBytes:ocr.bytes,pinnedOverBudget:ocr.pinnedOverBudget};});
  app.on("before-quit", () => ocrJobs.stop());
  ipc("qpdf", (data) => {
    if (!["qpdf-status", "qpdf-decrypt", "qpdf-repair"].includes(data?.command))
      throw Error("无效的 qpdf 请求");
    return editorWorker("qpdf").run({
      command: data.command,
      bytes: data.bytes,
      password: data.password,
      allowReview: data.command === "qpdf-repair" && data.allowReview === true,
    });
  });
  ipc("qpdf-cancel", () => editorWorker("qpdf").cancel());
  ipc("save-stream-begin", (data) => fileStore.beginStream(data));
  ipc("save-stream-append", (data) => fileStore.appendStream(data));
  ipc("save-stream-finish", (id) => fileStore.finishStream(id));
  ipc("save-stream-abort", (id) => fileStore.abortStream(id));
  app.on("before-quit", () => fileStore.close());
  ipc("large-source",async handle=>(await largeFiles.entry(handle)).file);
  ipc("large-read", (data) => largeFiles.read(data));
  ipc("large-info", (data) => largeFiles.info(data));
  ipc("large-page", (data) => largeFiles.page(data));
  ipc("large-save", (data) => {const owner=sender();return largeFiles.save(data,progress=>{if(!owner.isDestroyed())owner.send("large-save-progress",progress);});});
  ipc("large-release", (handle) => largeFiles.release(handle));
  ipc("large-cancel", handle => largeFiles.cancel(handle));
  ipc("source-register", async bytes => {
    const owned = sources.get(sender());
    const registered = await sourceStore.register(bytes);
    const {handle} = registered;
    if (sources.get(sender()) !== owned) { await sourceStore.release(handle); throw Error("Document closed"); }
    owned.add(handle);
    return registered;
  });
  ipc("source-release", handle => {
    if (!sources.get(sender()).delete(handle)) return;
    fontWarmup.forget(handle);
    return sourceStore.release(handle);
  });
  ipc("native", (data) => {
    const owner = sender();
    objectPayload(data, "本地");
    if (typeof data.command !== "string") throw Error("本地请求无效");
    const options = { ...data };
    if (options.command === 'flow-prime-preview') {
      // Let the writer import its font and PDF modules while the inspection
      // worker finds text. Never put startup on the first Save's critical path.
      void flowLayout.prime().catch(() => {});
      return editorWorker('background').request({ command: 'flow-prime-preview' });
    }
    if (options.command === 'font-warm-document') {
      if (!sources.get(owner)?.has(options.sourceHandle)) throw Error('原文句柄无效');
      return fontWarmup.add(options.sourceHandle, options.page);
    }
    if (options.command === 'font-recommend')
      return fontWarmup.foregroundTask(() => fontMatchNative.run(options));
    if (options.command==='font-fast' && ['builtin-latin','builtin-cjk'].includes(options.fontKey)) {
      clearTimeout(builtinFontIdle);
      builtinFontPending++;
      return builtinFontNative.run(options).finally(()=>{
        if (--builtinFontPending) return;
        builtinFontIdle=setTimeout(()=>builtinFontNative.cancel(),15000);
        builtinFontIdle.unref?.();
      });
    }
    if (
      [
        "font-catalog",
        "font-select",
        "font-data",
        "font-fast",
      ].includes(options.command)
    )
      return fontWarmup.foregroundTask(() => fontNative.run(options));
    delete options.ocrFile;
    if (options.ocrReference) {
      options.ocrFile = ocrJobs.resolveReference(options.ocrReference);
      delete options.ocr;
    }
    delete options.ocrReference;
    const copy=options.saveCopy;
    delete options.saveCopy;
    if (options.sourceHandle && !sources.get(owner)?.has(options.sourceHandle))
      throw Error("原文句柄无效");
    const lifetime=sources.get(owner);
    const savePDF=copy && typeof copy.name==="string"
      ? (file,size) => fileStore.saveGeneratedPDF(file,size,copy,
          ()=>!owner.isDestroyed() && lifetime===sources.get(owner))
      : undefined;
    return fontWarmup.foregroundTask(() => (
      editorWorker(options.command === "flow-background" ? "background" : "native")
    ).run(options, (progress) => {
      if (!owner.isDestroyed()) owner.send("native-progress", progress);
    },savePDF));
  });
  const { FlowLayout } = require("./flow-layout.cjs");
  const flowLayout = new FlowLayout(native.root, native.python);
  ipc("flow-layout", (data) => fontWarmup.foregroundTask(() => flowLayout.render(data)));
  app.on("before-quit", () => flowLayout.close());
  win.on("closed", () => flowLayout.close());
  ipc("native-cancel", () => editorWorker("native").cancel());
  ipc("graphics", async (value) => {
    if (typeof value === "boolean") {
      await fs.mkdir(path.dirname(graphicsFile), { recursive: true });
      await fs.writeFile(graphicsFile, JSON.stringify({ software: value }));
    }
    return softwareGraphics;
  });
  win.loadURL("folio://app/index.html");
  openInWindow = files => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (process.env.FOLIO_TEST_BACKGROUND !== "1") win.focus();
    if (files.length) void tabs.open(files);
  };
  if (startupFiles.length) openInWindow(startupFiles.splice(0));
});
app.on("window-all-closed", async () => {
  native.cancel();
  await native.clearCache();
  app.quit();
});
