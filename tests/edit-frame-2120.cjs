// Measure the composited desktop frame, including the rows adjacent to the
// rule. Checking computed CSS alone cannot detect stacked outlines or a halo.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");

async function check(scale) {
  const {app,page,out,errors,frames,openPDF,close}=
    await require("./ui-audit-support.cjs")("edit-frame-2120-"+scale,{scale});
  try {
    const {PDFDocument,StandardFonts,rgb}=await import("../src/vendor/pdf-lib.js");
    const doc=await PDFDocument.create(), sheet=doc.addPage([400,460]);
    const font=await doc.embedFont(StandardFonts.Helvetica);
    const file=path.join(out,"proof.pdf");
    sheet.drawText("Station 07",{font,x:81.35,y:348.4,size:18.5,color:rgb(.07,.17,.27)});
    sheet.drawText("First reading",{font,x:81.35,y:252,size:14});
    fs.writeFileSync(file,await doc.save());
    await openPDF(file);
    await page.locator("#zoom").selectOption("1");
    await frames();
    await page.locator('[data-action="flow-edit"]').first().click();
    const hit=page.locator('.page-edit-hit[title*="Station 07"]').first();
    await hit.hover();
    const hover=await hit.evaluate(el=>[getComputedStyle(el).borderTopWidth,getComputedStyle(el).borderRadius]);
    assert.equal(hover[1],"0px");
    await hit.click();
    const frame=page.locator(".page-edit-frame");
    await frame.waitFor({state:"visible"});
    await page.waitForFunction(()=>!document.querySelector(".page-edit-input")?.disabled);
    await page.mouse.move(20,300);
    for (const zoom of ["1","0.75","1.25","2"]) {
      await page.locator("#zoom").selectOption(zoom);
      await frame.scrollIntoViewIfNeeded();
      await frames();
      await page.waitForTimeout(260);
      await frames();
      const geom=await frame.evaluate(el=>{
        const {x,y,width:w,height:h}=el.getBoundingClientRect(),css=getComputedStyle(el,"::before");
        return {x,y,w,h,dpr:devicePixelRatio,offset:parseFloat(css.left),rule:parseFloat(css.borderTopWidth),
          viewport:innerWidth,shadow:getComputedStyle(el).boxShadow,outline:getComputedStyle(el).outlineStyle};
      });
      assert.equal(geom.shadow,"none");
      assert.equal(geom.outline,"none");
      assert.ok(Math.abs(geom.dpr-scale)<.02,JSON.stringify(geom));
      assert.ok(Math.abs(geom.rule*geom.dpr-1)<.04,JSON.stringify(geom));
      const shot=path.join(out,"zoom-"+zoom+".png");
      // capturePage rounds odd DIP widths at 175% and resamples the native
      // pixels. Ask the renderer for its original compositor surface instead.
      await page.screenshot({path:shot,scale:"device"});
      const scans=await app.evaluate(({nativeImage},{shot,g})=>{
        const im=nativeImage.createFromPath(shot),{width}=im.getSize(),data=im.toBitmap();
        const f=width/g.viewport, left=g.x+g.offset, top=g.y+g.offset,
          right=g.x+g.w-g.offset, bottom=g.y+g.h-g.offset;
        const scan=(x,y,dx,dy)=>Array.from({length:9},(_,i)=>{
          const p=4*((Math.round(y*f)+dy*(i-4))*width+Math.round(x*f)+dx*(i-4));
          return [data[p+2],data[p+1],data[p]];
        });
        return [scan(g.x+.74*g.w,top,0,1),scan(g.x+.74*g.w,bottom,0,1),
          scan(left,g.y+.79*g.h,1,0),scan(right,g.y+.79*g.h,1,0)];
      },{shot,g:geom});
      const ink=scans.map(row=>row.filter(([r,g,b])=>b-r>8 && b-g>5));
      for (const line of ink) {
        assert.equal(line.length,1,JSON.stringify({geom,zoom,scans}));
        assert.ok(line[0][2]-line[0][0]>140,JSON.stringify(line));
      }
      console.log("PASS scale",scale,"zoom",zoom,"four crisp edges",ink[0][0].join(","));
    }
    assert.deepEqual(errors,[]);
  } finally { await close(); }
}
(async()=>{
  const scales=process.argv.slice(2).map(Number);
  for (const scale of scales.length?scales:[1,1.5,2]) await check(scale);
})().catch(error=>{console.error(error);process.exitCode=1;});
