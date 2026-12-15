// Last-resort OCR rendering for a single JPEG 2000 page. The isolated view
// has neither the editor's preload nor a filesystem API. Never pass a PDF
// URL or a full document path into it.
module.exports = async function rasterize({pdf,width,height}, signal) {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      Math.min(width,height)<1 || Math.max(width,height)>16384 ||
      width*height>40020000 || typeof pdf!=="string" ||
      pdf.length>32*1024**2 || /[^a-zA-Z0-9+/=]/.test(pdf))
    throw Error("备用识别图像无效");
  if (signal.aborted) throw Error("任务已取消");
  const {WebContentsView} = require("electron");
  const view = new WebContentsView({webPreferences:{
    sandbox:true, contextIsolation:true, nodeIntegration:false,
    backgroundThrottling:false, webSecurity:true,
  }});
  const wc = view.webContents;
  wc.setWindowOpenHandler(()=>({action:"deny"}));
  wc.on("will-navigate", event => event.preventDefault());
  const url = "folio://app/ocr-raster.html";
  let abort;
  const stopped = new Promise((_,reject) => {
    abort = () => reject(Error("备用渲染已停止"));
    wc.once("destroyed",abort);
    wc.once("render-process-gone",abort);
  });
  const timer = setTimeout(abort,60000);
  signal.addEventListener("abort",abort,{once:true});
  try {
    await Promise.race([wc.loadURL(url), stopped]);
    if (wc.getURL()!==url) throw Error("备用渲染器未加载");
    const png = await Promise.race([wc.executeJavaScript(
      "window.rasterizePage("+JSON.stringify({pdf,width,height})+")",
    ),stopped]);
    if (typeof png!=="string" || !png.startsWith("iVBOR") || png.length>64*1024**2)
      throw Error("备用识别图像无效");
    return png;
  } catch (e) {
    if (signal.aborted) throw Error("任务已取消");
    throw Error("此页的 JPEG 2000 图像无法解码，原件未更改。可单独重试此页。",{cause:e});
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort",abort);
    wc.removeListener("destroyed",abort);
    wc.removeListener("render-process-gone",abort);
    if (!wc.isDestroyed()) wc.close();
  }
};
