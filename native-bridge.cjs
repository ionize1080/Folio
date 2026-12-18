const {storageBudget}=require('./storage-budget.cjs');
const { makeTemp } = require("./temp-store.cjs");
const fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto"),
  { spawn } = require("node:child_process"),
  { StringDecoder } = require("node:string_decoder");
class NativeBridge {
  constructor(root, python, sources = null, deadlines = {}) {
    this.sources = sources;
    this.deadlines = deadlines;
    this.sequence = 0;
    this.epoch = 0;
    this.backgroundCache = new Map();
    this.root = root;
    this.python =
      python ||
      (process.platform === "win32"
        ? path.join(root, "runtime/python.exe")
        : "python");
    this.queue = Promise.resolve();
    this.process = null;
    this.pending = null;
    this.cache = new Map();
    this.cacheRoot = null;
    // Requests accepted but not yet settled (running or queued).
    this.outstanding = 0;
  }
  get busy() {
    return this.outstanding > 0;
  }
  start() {
    if (this.process) return;
    const child = spawn(
      this.python,
      ["-u", path.join(this.root, "worker.py")],
      {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...this.environment, PYTHONUTF8: "1", PYTHONNOUSERSITE: "1" },
      },
    );
    this.process = child;
    if (this.priority != null) child.once('spawn', () => {
      try { os.setPriority(child.pid, this.priority); } catch {}
    });
    let details = "";
    child.stderr.on("data", (b) => (details = (details + b).slice(-16000)));
    const fail = (e) => {
      if (this.process !== child) return;
      this.process = null;
      this.epoch++;
      const pending = this.pending;
      this.pending = null;
      pending?.reject(e);
      child.kill();
    };
    // Writing a request to a worker that has just exited raises EPIPE/EOF on
    // stdin. Without a listener that error is an uncaught exception in main.
    child.stdin.on("error", (e) =>
      fail(Error("本地引擎连接中断：" + (e.code || e.message))),
    );
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    child.stdout.on("data", (chunk) => {
      if (this.process !== child) return;
      buffer += decoder.write(chunk);
      if (buffer.length > 128 * 1024 ** 2)
        return fail(Error("本地引擎响应超过预算"));
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        const p = this.pending;
        try {
          const m = JSON.parse(line);
          if (!p || m.requestId !== p.requestId || m.epoch !== p.epoch)
            throw Error("请求标识不匹配");
          const kind = ["progress", "result", "error"].filter((k) =>
            Object.hasOwn(m, k),
          );
          if (kind.length !== 1) throw Error("响应类型无效");
          if (kind[0] === "progress") {
            p.onProgress?.(m.progress);
            continue;
          }
          this.pending = null;
          kind[0] === "error"
            ? p.reject(Error(String(m.error)))
            : p.resolve(m.result);
        } catch (e) {
          fail(Error("本地引擎协议失效，已重启隔离：" + e.message));
          return;
        }
      }
    });
    child.on("error", () => fail(Error("无法启动本地引擎，请完整解压运行包")));
    child.on("exit", (code) =>
      fail(
        Error(
          code === null
            ? "任务已取消"
            : "本地引擎退出：" + details.slice(-4000),
        ),
      ),
    );
  }
  request(args, onProgress) {
    const epoch = this.epoch;
    const send = (params) =>
      new Promise((resolve, reject) => {
        if (epoch !== this.epoch) return reject(Error("任务已取消"));
        this.start();
        const context = `${args.command}${args.page ? " · 第 " + args.page + " 页" : ""}`;
        const requestId = ++this.sequence;
        const limit =
          this.deadlines[args.command] ??
          ({
            apply: 900000,
            ocr: 900000,
            layout: 600000,
            "flow-background": 900000,
            "image-preview": 300000,
          }[args.command] ||
            300000);
        const payload = JSON.stringify({ ...params, requestId, epoch }) + "\n";
        let timer;
        const finish = (fn, value) => {
          clearTimeout(timer);
          fn(value);
        };
        const pending = (this.pending = {
          requestId,
          epoch,
          resolve: (value) => finish(resolve, value),
          reject: (e) =>
            finish(
              reject,
              Object.assign(Error(context + "：" + e.message), { cause: e }),
            ),
          onProgress,
        });
        timer = setTimeout(() => {
          if (this.pending !== pending) return;
          this.pending = null;
          pending.reject(
            Error("本地任务超时，已停止工作进程；可重试，草稿仍保留"),
          );
          this.cancel();
        }, limit);
        this.process.stdin.write(
          payload,
          (e) => {
            if (e && this.pending === pending) {
              this.pending = null;
              pending.reject(e);
            }
          },
        );
      });
    const job = async () => {
      if (args.command !== "ocr" || !process.versions.electron) return send(args);
      const result = await send({...args, _readerAvailable:true});
      if (!result?.readerRequest) return result;
      if (epoch !== this.epoch) throw Error("任务已取消");
      const controller = this.renderController = new AbortController();
      try {
        const bitmap = await require("./ocr-pdfjs.cjs")(result.readerRequest, controller.signal);
        return await send({...args, _readerBitmap:bitmap});
      } finally {
        if (this.renderController===controller) this.renderController=null;
      }
    };
    this.outstanding++;
    const p = this.queue.then(job, job).finally(() => this.outstanding--);
    this.queue = p.catch(() => {});
    return p;
  }
  async run({ command, bytes, sourceHandle, ...options }, onProgress, savePDF) {
    if (command === "font-label-outlines") return this.request({command, faces:options.faces});
    if (command === "bookmark-list") return this.request({command, options:options.options});
    if (command === "bookmark-spelling") return this.request({
      command, operation: options.operation, language: options.language, words: options.words,
    });
    if(command==='font-tools') return this.request({command,action:options.action,options:options.options||{}});
    if (command === "table-export")
      return this.request({
        command,
        table: options.table,
        format: options.format,
      });
    if (
      [
        "font-catalog",
        "font-select",
        "font-data",
        "font-recommend",
        "font-fast",
      ].includes(command)
    ) {
      // These requests do not depend on the document. Avoid writing a full PDF
      // to a temporary directory for every font name in the chooser.
      return this.request({
        command,
        fontId: options.fontId,
        fontKey: options.fontKey,
        previewText: options.previewText,
        missing: options.missing,
        sample: options.sample,
      });
    }
    if(command==='studio-raster'&&typeof options.pdfData==='string')return this.request({command,pdfData:options.pdfData});
    if (
      ![
        "inspect",
        "vector-list", "studio-list", "studio-reference", "image-replace", "image-export", "document-assemble", "document-utilities",
      "image-preview",
        "apply",
        "fit-ink",
        "ocr",
        "layout",
        "heading-styles",
        "flow-background",
        "font-catalog",
        "font-select",
        "font-data",
        "table-render",
        "qpdf-status",
        "qpdf-decrypt",
        "qpdf-repair",
      ].includes(command) ||
      (!bytes && !sourceHandle) ||
      (bytes && bytes.length > 768 * 1024 * 1024)
    )
      throw Error("本地请求无效");
    const source = sourceHandle ? this.sources?.acquire(sourceHandle) : null;
    if (sourceHandle && !source) throw Error("原文句柄无效");
    try {
      const key = ["apply", "flow-background"].includes(command)
        ? crypto
            .createHash("sha256")
            .update(source ? source.hash : Buffer.from(bytes))
            .update(JSON.stringify(options))
            .digest("hex")
        : null;
      if (command === "flow-background" && this.backgroundCache.has(key))
        return this.backgroundCache.get(key);
      if (command === "apply" && this.cache.has(key)) {
        const entry = this.cache.get(key);
        storageBudget.touch(entry);
        this.cache.delete(key);
        this.cache.set(key, entry);
        try {
          onProgress?.({ stage: "cache", message: "复用已构建内容" });
          return { bytes: await fs.readFile(entry), cached: true };
        } catch {
          this.cache.delete(key);
        }
      }
      const dir = await makeTemp("folio-native-");
      try {
        const input = source ? source.file : path.join(dir, "input.pdf"),
          output = path.join(dir, "output.pdf");
        if (!source) await fs.writeFile(input, Buffer.from(bytes));
        const args = { ...options, command, input };
        // Only the host can vouch for the contents of a leased source. Never
        // let a caller select another document's cached page by supplying a hash.
        delete args.inspectionSourceHash;
        if (source && (command === "inspect" || command === "flow-background"))
          args.inspectionSourceHash = source.hash;
        for (const key of ["resolvedForms", "requestId", "epoch", "bytes", "cacheInput", "_readerBitmap", "_readerAvailable"])
          delete args[key];
        delete args.source;
        delete args.target;
        const copy = command === "document-utilities" && typeof savePDF === "function" &&
          ["bookmark-tools", "text-outlines"].includes(args.action);
        const reorder = !copy && command==="document-utilities" && args.action==="bookmark-tools" &&
          ["reorder","subset"].includes(args.options?.operation) && args.applyOrder===true;
        if (copy || reorder || ["apply", "qpdf-decrypt", "qpdf-repair"].includes(command)) args.output = output;
        else delete args.output;
        const result = await this.request(
          { ...args, progress: !!onProgress },
          onProgress,
        );
        if (reorder && result.pdfCopy===true) {
          if(result.size>768*1024**2)throw Error("当前版本单文件上限为 768 MB");
          return {pages:result.pages,signed:!!result.signed,bytes:await fs.readFile(output)};
        }
        if (copy && result.pdfCopy === true) {
          const saved = await savePDF(output, result.size);
          return { ...result, saved: !!saved };
        }
        if (command === "qpdf-decrypt" || command === "qpdf-repair")
          return result.needsPassword
            ? result
            : { ...result, bytes: await fs.readFile(output) };
        if (command === "apply") {
          if (!this.cacheRoot)
            this.cacheRoot = await makeTemp("folio-content-cache-");
          const file = path.join(this.cacheRoot, key + ".pdf");
          await fs.copyFile(output, file);
          this.cache.set(key, file);
          await storageBudget.add(file,{onEvict:()=>this.cache.delete(key)});
          while (this.cache.size > 2) {
            const [old, oldfile] = this.cache.entries().next().value;
            this.cache.delete(old);
            storageBudget.forget(oldfile);
            await fs.rm(oldfile, { force: true }).catch(() => {});
          }
          return { bytes: await fs.readFile(output), cached: false };
        }
        if (command === "flow-background") {
          this.backgroundCache.set(key, result);
          let total = [...this.backgroundCache.values()].reduce(
            (n, r) => n + ((r.pdf?.length || 0) + (r.contentPatch?.data?.length || 0)) * 2,
            0,
          );
          while (this.backgroundCache.size > 4 || total > 64 * 1024 ** 2) {
            const [k, v] = this.backgroundCache.entries().next().value;
            this.backgroundCache.delete(k);
            total -= ((v.pdf?.length || 0) + (v.contentPatch?.data?.length || 0)) * 2;
          }
        }
        return result;
      } finally {
        // A just-killed or cancelled worker may still hold input.pdf open on
        // Windows; retry briefly instead of silently leaking a full PDF copy.
        await fs
          .rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
          .catch((e) => console.warn("Native temp cleanup failed:", dir, e.code || e.message));
      }
    } finally {
      await source?.release();
    }
  }
  async clearCache() {
    for(const file of this.cache.values())storageBudget.forget(file);
    this.cache.clear();
    this.backgroundCache.clear();
    if (this.cacheRoot)
      await fs
        .rm(this.cacheRoot, { recursive: true, force: true })
        .catch(() => {});
    this.cacheRoot = null;
  }
  async replace(source, target) {
    try { return await this.request({ command: "replace", source, target }); }
    catch (e) {
      const code = /\(Windows (5|32|33|112)\)/.exec(e.message)?.[1];
      if (code) e.code = code==="5" ? "EACCES" : code==="112" ? "ENOSPC" : "EBUSY";
      throw e;
    }
  }
  cancel() {
    this.epoch++;
    this.renderController?.abort();
    const child = this.process;
    this.process = null;
    this.pending?.reject(Error("任务已取消"));
    this.pending = null;
    child?.kill();
  }
}
module.exports = { NativeBridge };
