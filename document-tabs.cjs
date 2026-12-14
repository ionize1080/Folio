const { BaseWindow, WebContentsView } = require("electron");
const { randomUUID } = require("node:crypto");
const path = require("node:path");

// Each editor retains its own PDF.js worker, history, selection and unapplied edits.
// Inactive editors stay alive. New editors paint in a hidden native host before
// joining the visible window; the first editor also hosts Home.
class DocumentTabs {
  constructor(win, options, configure, readFile, measure) {
    Object.assign(this, {win, options, configure, readFile});
    this.entries = new Map();
    this.measure = measure;
    this.order = [];
    this.queue = [];
    this.running = new Set();
    this.preferred = null;
    this.waiting = new Map();
    this.operations = Promise.resolve();
    this.home = this.register(win.webContents);
    this.active = this.home;
    win.on("resize", () => this.layout());
    win.on("closed", () => {
      this.closed = true;
      for (const tab of this.queue.splice(0)) tab.finish();
      for (const tab of this.entries.values()) tab.view?.webContents.close();
      this.preparationWindow?.destroy();
    });
  }
  register(wc, view, tab = {id: randomUUID(), name:"", dirty:false}) {
    Object.assign(tab, {wc, view});
    this.entries.set(wc, tab);
    this.configure(wc);
    this.resetReady(tab);
    wc.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        tab.gone = false;
        this.resetReady(tab);
      }
    });
    // A crashed renderer never replies. Without this, request() waits forever
    // and the shared operations queue (open/close/window close) stalls behind it.
    wc.on("render-process-gone", () => {
      tab.gone = true;
      this.rejectWaiting(tab, "Document process exited");
      tab.resolveReady?.();
      tab.resolveReady = null;
    });
    wc.once("destroyed", () => {
      tab.gone = true;
      tab.resolveReady?.();
      tab.resolveReady = null;
      this.entries.delete(wc);
      this.rejectWaiting(tab, "Document closed");
    });
    return tab;
  }
  rejectWaiting(tab, message) {
    for (const [id, pending] of this.waiting) {
      if (pending.tab === tab) {
        this.waiting.delete(id);
        pending.reject(Error(message));
      }
    }
  }
  resetReady(tab) {
    if (!tab.resolveReady) tab.initialized = new Promise(resolve => { tab.resolveReady = resolve; });
  }
  ready(wc) {
    const tab = this.entries.get(wc);
    if (!tab) return;
    tab.resolveReady?.();
    tab.resolveReady = null;
    this.onReady?.(tab);
  }
  documents() {
    // An import, recovery or a new file can name Home without going through open().
    if (this.home.name && !this.order.includes(this.home)) this.order.unshift(this.home);
    return this.order.slice();
  }
  snapshot() {
    return {activeDocumentId:this.active.id, requestedDocumentId:this.preferred?.loading ? this.preferred.id : null, documents:this.documents().map(t => ({
      documentId:t.id, name:t.name, dirty:t.dirty, loading:!!t.loading
    }))};
  }
  publish() {
    if (this.closed) return;
    const state = this.snapshot();
    for (const t of this.entries.values())
      if (!t.wc.isDestroyed()) t.wc.send("tabs-state", {...state, self:t.id});
  }
  byId(id) {
    const tab = this.documents().find(t => t.id === id);
    if (!tab) throw Error("Document is closed or unknown");
    return tab;
  }
  layout() {
    const [width,height] = this.win.getContentSize();
    this.preparationWindow?.setContentSize(width, height);
    for (const tab of this.entries.values())
      if (tab.view && (tab === this.active || tab.loading))
        tab.view.setBounds({x:0,y:0,width,height});
  }
  select(tab, attention = false) {
    if (this.closed) return;
    if (attention) {
      tab.attention = true;
      // Two password dialogs can arrive together. Keep the current one usable.
      if (this.active !== tab && this.active.attention) { this.publish(); return; }
      tab.returnTo = this.active;
    }
    this.preferred = tab;
    if (tab.loading && !tab.attention) { this.publish(); this.pump(); return; }
    if (this.active === tab) { this.publish(); return; }
    const previous = this.active;
    this.active = tab;
    // Attach a prepared frame before detaching the old view. There is never an
    // intermediate frame exposing the home editor or an unstyled blank page.
    this.layout();
    if (tab.view) {
      this.preparationWindow?.contentView.removeChildView(tab.view);
      this.win.contentView.addChildView(tab.view, 0);
      tab.view.setVisible(true);
    }
    if (previous.view) this.win.contentView.removeChildView(previous.view);
    tab.wc.focus();
    this.publish();
    this.onSelect?.(tab);
  }
  enqueue(fn) {
    const work = this.operations.then(fn);
    this.operations = work.catch(() => {});
    return work;
  }
  // Reserve in input order before touching disk. Separate drops, Open dialogs
  // and shell requests share these slots, never a tail of sequential awaits.
  async open(paths) {
    if (this.closed) return;
    const pending = new Set();
    const known = new Map(this.documents().map(t => [t.key, t]));
    let target;
    for (const file of paths) {
      if (!/\.(pdf|folio)$/i.test(file)) continue;
      const key = process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file);
      target = known.get(key);
      if (!target) {
        const tab = this.home.name ? {id:randomUUID(),dirty:false} : this.home;
        Object.assign(tab, {key,file,name:path.basename(file),loading:true,bytes:0,loadGen:(tab.loadGen||0)+1});
        tab.done = new Promise(resolve => { tab.finish = resolve; });
        this.order.push(tab);
        this.queue.push(tab);
        known.set(key, tab);
        target = tab;
        if (this.measure) {
          tab.bytes = null;
          this.measure(file).catch(() => 0).then(size => {
            if (tab.key !== key || !tab.loading) return;
            tab.bytes = size;
            this.pump();
          });
        }
      }
      if (target.loading) pending.add(target.done);
    }
    if (!target) return;
    this.select(target);
    this.pump();
    const errors = (await Promise.all(pending)).filter(Boolean);
    if (errors.length && !this.closed && !this.active.wc.isDestroyed())
      this.active.wc.send("tabs-error", errors.join("\n"));
  }
  pump() {
    if (this.closed) return;
    // A large PDF has multiple live buffers in IPC, PDF.js and the save
    // worker. Never start two heavy parses together; a small one may pass.
    const heavy = t => t.bytes >= 96 * 1024 ** 2;
    while (this.queue.length && this.running.size < 2) {
      const blocked = [...this.running].some(heavy);
      const eligible = t => t.bytes !== null && !(blocked && heavy(t));
      const tab = this.queue.includes(this.preferred) && eligible(this.preferred)
        ? this.preferred : this.queue.find(eligible);
      if (!tab) break;
      this.queue.splice(this.queue.indexOf(tab), 1);
      this.running.add(tab);
      // A failed Home load can be reused before its previous promise settles.
      const finish = tab.finish;
      this.prepare(tab).then(finish).finally(() => {
        this.running.delete(tab);
        this.pump();
      });
    }
  }
  async prepare(tab) {
    const file = tab.file, gen = tab.loadGen;
    const stale = () => this.closed || !tab.loading || tab.loadGen !== gen;
    try {
      if (tab !== this.home) {
        const view = new WebContentsView({webPreferences:{...this.options, backgroundThrottling:false}});
        this.register(view.webContents, view, tab);
        this.preparationWindow ||= new BaseWindow({show:false, frame:false, skipTaskbar:true});
        this.preparationWindow.contentView.addChildView(view);
        this.layout();
      }
      const [payload] = await Promise.all([
        this.readFile(file),
        tab.view ? tab.wc.loadURL("folio://app/index.html") : Promise.resolve(),
      ]);
      if (stale()) return;
      if (!await this.request(tab, "load", payload)) { if (!stale()) this.remove(tab); return; }
      if (stale()) return;
      if (tab.view) {
        // Submit the prepared frame without reading back the entire viewport.
        await tab.wc.capturePage({x:0,y:0,width:1,height:1}, {stayHidden:true, stayAwake:true});
        if (stale()) return;
        tab.wc.setBackgroundThrottling(this.options.backgroundThrottling !== false);
      }
      tab.loading = false;
      tab.attention = false;
      tab.returnTo = null;
      if (this.preferred === tab) this.select(tab);
      else this.publish();
    } catch (e) {
      if (stale()) return;
      this.remove(tab);
      return path.basename(file) + " — " + e.message;
    }
  }
  async request(tab, action, file) {
    await tab.initialized;
    if (tab.gone || tab.wc.isDestroyed()) throw Error("Document process exited");
    return new Promise((resolve,reject) => {
      const id = randomUUID();
      this.waiting.set(id, {tab,resolve,reject});
      tab.wc.send("tabs-request", {id,action,file});
    });
  }
  reply(wc, {id,result,error}) {
    const pending = this.waiting.get(id);
    if (pending?.tab.wc !== wc) return;
    this.waiting.delete(id);
    if (error) pending.reject(Error(error));
    else pending.resolve(result);
  }
  remove(tab) {
    const order = this.documents(), index = order.indexOf(tab);
    if (index < 0) return;
    this.order.splice(index, 1);
    const waiting = this.queue.indexOf(tab);
    if (waiting !== -1) { this.queue.splice(waiting, 1); tab.finish(); }
    this.onRemove?.(tab);
    const ready = t => t && t.name && (!t.loading || t.attention) && !t.gone;
    const previous = tab.returnTo;
    Object.assign(tab, {name:"",file:null,key:null,dirty:false,busy:false,loading:false,attention:false,returnTo:null});
    if (this.preferred === tab) this.preferred = null;
    if (this.active === tab) {
      const next = [previous,...order.slice(index+1),...order.slice(0,index).reverse()].find(ready);
      const pending = this.preferred || this.order.find(t => t.loading);
      this.select(next || this.home);
      if (pending && pending.loading) this.preferred = pending;
    }
    if (!tab.wc) { this.publish(); this.pump(); return; }
    if (tab.view) {
      this.preparationWindow?.contentView.removeChildView(tab.view);
      if (this.win.contentView.children.includes(tab.view)) this.win.contentView.removeChildView(tab.view);
      this.entries.delete(tab.wc);
      tab.wc.close();
    } else {
      tab.id = randomUUID();
      this.resetReady(tab);
      tab.wc.reload();
    }
    this.publish();
  }
  async closeOne(id) {
    const tab = this.byId(id);
    // Unsaved state died with the renderer; there is nothing left to confirm.
    if (tab.gone || (tab.loading && tab !== this.active && !tab.attention && !tab.dirty)) {
      this.remove(tab);
      return true;
    }
    if (tab.dirty || tab.busy) this.select(tab);
    if (!await this.request(tab, "confirm-close")) return false;
    this.remove(tab);
    return true;
  }
  async confirmWindow() {
    for (const tab of this.documents()) {
      if (tab.gone || (!tab.dirty && !tab.busy)) continue;
      this.select(tab);
      if (!await this.request(tab, "confirm-close")) return false;
    }
    return true;
  }
}
module.exports = { DocumentTabs };
