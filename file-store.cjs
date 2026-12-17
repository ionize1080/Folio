const { storageBudget } = require("./storage-budget.cjs");
const { setImmediate: nextTurn } = require("node:timers/promises");
const fs = require("node:fs/promises"),
  syncFS = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
// Renderer receives opaque capabilities, never arbitrary writable filesystem paths.
const changedFile = message => Object.assign(new Error(message), {code:"EFILECHANGED"});
const copyErrors = new Set(["EPERM","EBUSY","EACCES","EROFS","ENOENT","ENOSPC","EFILECHANGED"]);
function offerCopy(error) {
  if (!copyErrors.has(error.code)) throw error;
  return {offerCopy:error.code==="EFILECHANGED"?"changed":error.code==="ENOSPC"?"full":"unavailable"};
}
class FileStore {
  constructor(pick, replace = fs.rename) {
    this.replace = replace;
    this.pick = pick;
    this.handles = new Map();
    this.openVersions = new Map();
    this.writers = new Map();
    this.tickets = new Map();
    this.streams = new Map();
    this.versions = process.platform === "win32"
      ? new (class extends Map {
          #k(k) { return typeof k === "string" ? path.resolve(k).toLowerCase() : k; }
          get(k) { return super.get(this.#k(k)); }
          set(k, v) { return super.set(this.#k(k), v); }
          has(k) { return super.has(this.#k(k)); }
          delete(k) { return super.delete(this.#k(k)); }
        })()
      : new Map();
    this.versionOrder = new WeakMap();
    this.versionSequence = 0;
  }
  recordVersion(file, stat, sha256, order = ++this.versionSequence) {
    // Async reads can finish out of order. A later open or completed save
    // owns the path's version, even if an older, larger read finishes last.
    const current = this.versions.get(file);
    const version = { identity: this.identity(stat), sha256 };
    if (current && this.versionOrder.get(current) > order) return version;
    this.versionOrder.set(version, order);
    this.versions.set(file, version);
    return version;
  }
  async grantRead(file, bytes) {
    if (!Buffer.isBuffer(bytes)) throw new TypeError("Expected a file buffer");
    file = path.resolve(file);
    const order = ++this.versionSequence;
    const stat = await fs.stat(file, { bigint: true });
    const hash = crypto.createHash("sha256");
    // The IPC caller owns the buffer until this resolves. Hash views into the
    // original read instead of copying it or reopening a possibly changed file.
    const chunk = 2 * 1024 ** 2;
    for (let at = 0; at < bytes.length; at += chunk) {
      if (at) await nextTurn();
      hash.update(bytes.subarray(at, at + chunk));
    }
    const id = crypto.randomUUID();
    this.openVersions.set(id,this.recordVersion(file, stat, hash.digest("hex"), order));
    this.handles.set(id, file);
    return id;
  }
  grant(file, bytes) {
    const id = crypto.randomUUID();
    file = path.resolve(file);
    if (bytes || !this.versions.has(file)) {
      const stat = syncFS.statSync(file, {bigint:true});
      const hash = crypto.createHash("sha256");
      if (bytes) hash.update(bytes);
      else {
        const fd = syncFS.openSync(file, "r"),
          chunk = Buffer.alloc(1024 * 1024);
        try {
          let n;
          while ((n = syncFS.readSync(fd, chunk)))
            hash.update(chunk.subarray(0, n));
        } finally {
          syncFS.closeSync(fd);
        }
      }
      this.recordVersion(file, stat, hash.digest("hex"));
    }
    this.handles.set(id,file);
    this.openVersions.set(id,this.versions.get(file));
    return id;
  }
  identity(s) {
    return [s.dev, s.ino, s.size].join(":");
  }
  changeStamp(s) {
    return [s.mtimeNs, s.ctimeNs].join(":");
  }
  async version(file,onProgress) {
    let f;
    try {
      f = await fs.open(file, "r");
      const stat=await f.stat({bigint:true}),before = this.identity(stat),
        hash = crypto.createHash("sha256");
      const stamp = this.changeStamp(stat), size = Number(stat.size);
      const chunk = Buffer.alloc(1024 * 1024);
      let n,total=0;
      while ((n = (await f.read(chunk)).bytesRead)){
        hash.update(chunk.subarray(0, n));total+=n;
        if(total%(8*1024**2)===0||total===size)onProgress?.({stage:'校验原文件',completed:total,total:size});
      }
      const after = await f.stat({bigint:true});
      if (before !== this.identity(after) || stamp !== this.changeStamp(after))
        throw changedFile("文件正在被其他程序修改，请另存副本");
      const value={identity:before,sha256:hash.copy().digest('hex')};
      Object.defineProperties(value,{hashState:{value:hash},stamp:{value:stamp}});return value;
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    } finally {
      await f?.close();
    }
  }
  async checkVersion(file, expected,onProgress) {
    const actual=await this.version(file,onProgress);
    // Shell bookkeeping and backup software can change timestamps while the
    // same file still contains every byte we opened. The hash covers content
    // and the device/file ID keeps an identical replacement distinguishable.
    if (actual?.identity !== expected?.identity || actual?.sha256 !== expected?.sha256)
      throw changedFile(
        "目标文件已被其他程序修改、替换或删除。请另存副本，或重新打开文件后再保存。",
      );
    return actual;
  }
  async savedVersion(file, sha256, handle) {
    const version=this.recordVersion(file, await fs.stat(file, {bigint:true}), sha256);
    // A second tab (or a background re-open) can own the same path. Only the
    // handle which wrote these bytes advances to this version.
    if (handle) this.openVersions.set(handle,version);
  }
  async withWriter(file, operation) {
    // A second check must see the first writer's completed revision, not
    // race its check-and-append or rollback. Other files remain concurrent.
    const key=process.platform==="win32"?file.toLowerCase():file;
    const previous=this.writers.get(key);
    let release;
    const turn=new Promise(resolve=>{release=resolve;});
    this.writers.set(key,turn);
    try {
      if (previous) await previous;
      return await operation();
    } finally {
      if (this.writers.get(key)===turn) this.writers.delete(key);
      release();
    }
  }
  async prepare({
    name,
    kind,
    handle,
    forceAs = false,
    protect = true,
    working = false,
    copyOnly = false,
    copyTitle,
    retryCopy = false,
  }) {
    if (
      typeof name !== "string" ||
      name.length > 260 ||
      ![
        "pdf",
        "json",
        "txt",
        "png",
        "html",
        "md",
        "folio",
        "csv",
        "xcbkm",
        "xlsx",
        "docx",
        "zip",
        "xml",
        "ttf",
        "otf",
        "attachment",
      ].includes(kind)
    )
      throw Error("Invalid save request");
    let file =
      kind === "pdf" && handle && !forceAs && !copyOnly && (!protect || working)
        ? this.handles.get(handle)
        : null;
    if (!file) {
      const title = copyOnly && typeof copyTitle === "string" ? copyTitle.slice(0,160) : undefined;
      let suggested = path.basename(name), extension = kind;
      if (kind === "attachment") {
        // A PDF can supply any file name. Keep the original name for data
        // files and add a neutral extension to other types at extraction.
        suggested = suggested.replace(/[\u202a-\u202e\u2066-\u2069]/g, "").replace(/[. ]+$/, "");
        extension = path.extname(suggested).slice(1).toLowerCase();
        if (!/^(?:pdf|csv|tsv|txt|md|json|xml|xsd|rtf|docx?|xlsx?|pptx?|od[tsp]|jpe?g|png|bmp|gif|tiff?|webp|heic|avif|zip|7z|rar|gz|tar|mp[34]|mov|wav|ogg|ttf|otf|icc|icm|bin)$/u.test(extension)) {
          extension = "bin";
          suggested = (suggested || "attachment") + ".bin";
        }
      }
      file = await this.pick(suggested, extension, title);
      if (!file) return null;
    }
    file = path.resolve(file);
    // Full content verification happens immediately before writing. Checking a
    // second time here doubled disk reads on every incremental save.
    const source = kind==="pdf" && handle && this.handles.get(handle);
    const reuse = source && (process.platform==="win32"
      ? file.toLowerCase()===source.toLowerCase() : file===source);
    if (reuse && copyOnly && retryCopy) return {offerCopy:"original"};
    if (reuse && (copyOnly || (protect && !working)))
      throw Error("原文件保护已开启，请选择不同的副本文件名");
    let expected;
    try {
      expected = reuse ? this.openVersions.get(handle) : await this.version(file);
    } catch (error) {
      if (copyOnly && retryCopy) return offerCopy(error);
      throw error;
    }
    const ticket = crypto.randomUUID();
    for (const [id, v] of this.tickets)
      if (Date.now() - v.time > 3600000) this.tickets.delete(id);
    this.tickets.set(ticket, { file, kind, expected, handle:reuse?handle:null, time: Date.now() });
    return { ticket, name: path.basename(file), baseHash: expected?.sha256 };
  }
  async beginStream({ ticket, kind, total }) {
    const grant = this.tickets.get(ticket?.ticket);
    if (
      !grant ||
      grant.kind !== kind ||
      Date.now() - grant.time > 3600000 ||
      !Number.isSafeInteger(total) ||
      total < 0 ||
      total > 1024 ** 3
    )
      throw Error("保存位置或文件大小无效");
    for (const [id, entry] of this.streams)
      if (Date.now() - entry.time > 3600000) await this.abortStream(id);
    if (this.streams.size >= 2) throw Error("已有文件正在写入");
    this.tickets.delete(ticket.ticket);
    const id = crypto.randomUUID(),
      tmp = grant.file + ".folio-" + id + ".tmp",
      f = await fs.open(tmp, "wx");
    this.streams.set(id, {
      f,
      tmp,
      file: grant.file,
      handle: grant.handle,
      expected: grant.expected,
      hash: crypto.createHash("sha256"),
      total,
      offset: 0,
      time: Date.now(),
    });
    return id;
  }
  async appendStream({ id, offset, bytes }) {
    const e = this.streams.get(id);
    const buf = bytes ? Buffer.from(bytes) : null;
    if (
      !e ||
      e.writing ||
      offset !== e.offset ||
      !buf ||
      buf.length > 4 * 1024 ** 2 ||
      e.offset + buf.length > e.total
    )
      throw Error("文件写入序列无效");
    e.writing = true;
    try {
      await e.f.writeFile(buf);
      await storageBudget.add(e.tmp, { pinned: true });
      e.hash.update(buf);
      e.offset += buf.length;
      e.time = Date.now();
      return e.offset;
    } catch (err) {
      await this.abortStream(id);
      throw err;
    } finally {
      e.writing = false;
    }
  }
  async finishStream(id) {
    const e = this.streams.get(id);
    if (!e || e.writing || e.offset !== e.total)
      throw Error("文件尚未完整写入");
    e.writing = true;
    return this.withWriter(e.file,()=>this.writeStream(id,e));
  }
  async writeStream(id,e) {
    try {
      await e.f.sync();
      await e.f.close();
      await this.checkVersion(e.file, e.expected);
      await this.replace(e.tmp, e.file);
      storageBudget.forget(e.tmp);
      await storageBudget.trim();
      await this.savedVersion(e.file, e.hash.digest("hex"), e.handle);
      this.streams.delete(id);
      return {
        name: path.basename(e.file),
        handle: this.grant(e.file),
        working: true,
      };
    } catch (err) {
      await this.abortStream(id);
      throw Object.assign(Error("保存 " + path.basename(e.file) + " 失败：" + err.message),{code:err.code});
    }
  }
  async abortStream(id) {
    const e = this.streams.get(id);
    if (e) {
      this.streams.delete(id);
      await e.f.close().catch(() => {});
      await fs.rm(e.tmp, { force: true }).catch(() => {});
      storageBudget.forget(e.tmp);
      await storageBudget.trim();
    }
  }
  async close() {
    for (const id of [...this.streams.keys()]) await this.abortStream(id);
  }
  async saveGeneratedPDF(file,size,{ name,handle,copyTitle },active=()=>true,generate=null) {
    // A completed, validated tool result stays on disk through save-as,
    // cancellation and destination conflicts. Never return its path to IPC.
    const verify=async()=>{
      if (!Number.isSafeInteger(size) || size<5 || size>1024**3 ||
          (await fs.stat(file)).size!==size) throw Error("保存文件大小无效");
    };
    if (!generate) await verify();
    let retry=false;
    while (active()) {
      const ticket=await this.prepare({
        name,kind:"pdf",handle,copyOnly:true,retryCopy:true,
        copyTitle:retry ? copyTitle : undefined,
      });
      if (!ticket) return null;
      if (ticket.offerCopy) {retry=true;continue;}
      if (!active()) {
        this.tickets.delete(ticket.ticket);
        return null;
      }
      let id;
      try {
        // A standalone index contains relative paths, so a change of destination
        // must also change the generated bytes. Only main-process code sees it.
        if (generate) {
          size=await generate(this.tickets.get(ticket.ticket).file);
          await verify();
          if (!active()) return null;
        }
        id=await this.beginStream({ticket,kind:"pdf",total:size});
        let offset=0;
        for await (const bytes of syncFS.createReadStream(file,{highWaterMark:2*1024**2})) {
          if (!active()) {await this.abortStream(id);return null;}
          offset=await this.appendStream({id,offset,bytes});
        }
        if (!active()) {await this.abortStream(id);return null;}
        return await this.finishStream(id);
      } catch (err) {
        if (id) await this.abortStream(id);
        // Keep the generated PDF available for a second location when the
        // first is locked, changed since selection, or out of disk space.
        if (!copyErrors.has(err.code)) throw err;
        retry=true;
      } finally {
        this.tickets.delete(ticket.ticket);
      }
    }
    return null;
  }
  async saveFromEditor(options,onProgress) {
    try {
      return await this.save(options,onProgress);
    } catch (e) {
      // Only the interactive editor has a retained full revision to export.
      // A failed rollback, invalid ticket or bad payload is not recoverable here.
      if (!options.offerCopy || options.kind !== "pdf") throw e;
      return offerCopy(e);
    }
  }
  async save(options,onProgress) {
    const { bytes, kind } = options;
    if (
      !bytes ||
      !Number.isSafeInteger(bytes.length) ||
      bytes.length > 1024 ** 3
    )
      throw Error("保存文件大小无效");
    const prepared = options.ticket || (await this.prepare(options));
    if (!prepared) return null;
    const id = prepared.ticket,
      grant = this.tickets.get(id);
    if (!grant || grant.kind !== kind || Date.now() - grant.time > 3600000)
      throw Error("保存位置已失效，请重新选择");
    this.tickets.delete(id);
    return this.withWriter(grant.file,()=>this.writePrepared(grant,options,onProgress));
  }
  async writePrepared(grant,options,onProgress) {
    const {bytes,kind}=options;
    const file = grant.file;
    if(options.append){
      if(kind!=='pdf'||!Number.isSafeInteger(options.baseLength)||options.baseLength<1||options.baseHash!==grant.expected?.sha256)
        throw Error('增量保存的原文件版本不匹配，请重新保存');
      const checked=await this.checkVersion(file,grant.expected,onProgress);
      let handle,started=false;
      try{
        handle=await fs.open(file,'r+');
        const stat=await handle.stat({bigint:true});
        if(stat.size!==BigInt(options.baseLength)||this.identity(stat)!==checked.identity||
           this.changeStamp(stat)!==checked.stamp)throw changedFile('文件已被修改，请另存副本');
        let at=0;started=true;
        const chunk=Buffer.from(bytes);
        while(at<chunk.length){const {bytesWritten}=await handle.write(chunk,at,Math.min(4*1024**2,chunk.length-at),options.baseLength+at);if(!bytesWritten)throw Error('增量写入中断');at+=bytesWritten;onProgress?.({stage:'写入修改',completed:at,total:chunk.length});}
        await handle.sync();await handle.close();handle=null;
        await this.savedVersion(file,checked.hashState.update(chunk).digest('hex'),grant.handle);
        return {name:path.basename(file),handle:this.grant(file),working:true,sha256:this.versions.get(file).sha256,incremental:true};
      }catch(err){
        if(handle&&started){
          // Roll back the partial append. If rollback itself fails, report both:
          // the original write error alone would hide that the file is now extended.
          try{await handle.truncate(options.baseLength);await handle.sync();}
          catch(rollback){throw Error(`增量保存失败（${err.message}），且无法恢复原长度（${rollback.message}）；请另存副本并检查原文件`,{cause:err});}
        }
        throw err;
      }
      finally{await handle?.close();}
    }
    // Flush a same-directory temporary file before replacing. Failed replacement leaves original intact.
    const tmp = file + ".folio-" + crypto.randomUUID() + ".tmp";
    let f;
    try {
      f = await fs.open(tmp, "wx");
      const data=Buffer.from(bytes);
      for(let at=0;at<data.length;){const {bytesWritten}=await f.write(data,at,Math.min(4*1024**2,data.length-at),at);if(!bytesWritten)throw Error('文件写入中断');at+=bytesWritten;onProgress?.({stage:'写入文件',completed:at,total:data.length});}
      await f.sync();
      await f.close();
      f = null;
      await storageBudget.add(tmp, { pinned: true });
      await this.checkVersion(file, grant.expected,onProgress);
      await this.replace(tmp, file);
      await this.savedVersion(
        file,
        crypto.createHash("sha256").update(Buffer.from(bytes)).digest("hex"),
        grant.handle,
      );
    } catch (err) {
      await f?.close().catch(() => {});
      await fs.unlink(tmp).catch(() => {});
      const labels = {
        EPERM: "目标文件只读、被占用或没有替换权限",
        EACCES: "没有目标目录的写入权限",
        EBUSY: "目标文件被占用",
        ENOSPC: "磁盘空间不足",
      };
      throw Object.assign(new Error(
        `保存 ${path.basename(file)} 失败：${labels[err.code] || err.message}`,
        {cause:err},
      ),{code:err.code});
    } finally {
      storageBudget.forget(tmp);
      await storageBudget.trim();
    }
    return {
      name: path.basename(file),
      handle: this.grant(file),
      working: true,
      sha256: this.versions.get(file).sha256,
    };
  }
}
module.exports = { FileStore };
