import * as pdfjs from "./vendor/pdf.mjs";
import { pdfLoadingOptions } from "./pdf-loading.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.mjs",import.meta.url).href;
window.rasterizePage = async ({pdf,width,height}) => {
  const data = Uint8Array.fromBase64 ? Uint8Array.fromBase64(pdf) :
    Uint8Array.from(atob(pdf),c=>c.charCodeAt(0));
  const task = pdfjs.getDocument({
    ...pdfLoadingOptions, data, stopAtErrors:true, maxImageSize:40000000,
  });
  const canvas = document.createElement("canvas");
  try {
    const doc = await task.promise;
    if (doc.numPages!==1) throw Error("Expected one OCR page");
    const page = await doc.getPage(1);
    // Account for CropBox, page rotation and UserUnit. Map both rounded
    // device dimensions back to the same PDFium coordinates used for OCR.
    const viewport = page.getViewport({scale:1});
    const x = width/viewport.width, y = height/viewport.height;
    if (!(x>0 && y>0) || !Number.isFinite(x+y) ||
        Math.abs(height - viewport.height*x)>1+viewport.height/viewport.width)
      throw Error("OCR viewport mismatch");
    canvas.width = width;
    canvas.height = height;
    await page.render({
      canvasContext:canvas.getContext("2d", {alpha:false}), viewport,
      // An isolated WebContentsView is never attached to a display, so do
      // not depend on requestAnimationFrame to advance the render queue.
      intent:"print",
      transform:[x,0,0,y,0,0], background:"white",
      annotationMode:pdfjs.AnnotationMode.DISABLE,
    }).promise;
    return canvas.toDataURL("image/png").split(",")[1];
  } finally {
    canvas.width = canvas.height = 1;
    await task.destroy();
  }
};
