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
    // Use the PDF advance, not the rightmost ink bound. Helvetica has
    // 4,503 units for these ten glyphs, including the final side bearing.
    const endX=81.35+font.widthOfTextAtSize("Station 07",18.5);
    assert.ok(Math.abs(endX-164.6555)<.0001);
    sheet.drawText("Station 07",{font,x:81.35,y:348.4,size:18.5,color:rgb(.07,.17,.27)});
    sheet.drawText("First reading",{font,x:81.35,y:252,size:14});
    fs.writeFileSync(file,await doc.save());
    if(scale===2) {
      const settings=page.locator('[data-action=settings]').first();
      const radio=value=>page.locator('.frame-weights label').filter({has:page.locator('input[value="'+value+'"]')});
      const current=()=>page.evaluate(()=>Number(document.documentElement.dataset.frameWeight));
      const show=async()=>{
        await settings.click();
        await radio(1).waitFor();
        await frames();
      };
      assert.equal(await current(),1);
      await show();
      await radio(2).click();
      await frames();
      assert.equal(await current(),2);
      await page.screenshot({path:path.join(out,"weight-preview.png"),scale:"device"});
      await page.keyboard.press("Escape");
      await page.locator("#modal").waitFor({state:"hidden"});
      assert.equal(await current(),1);
      await show();
      await radio(1).locator("input").focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(await current(),2);
      await page.locator("#modal-footer .primary").click();
      await page.locator("#modal").waitFor({state:"hidden"});
      await page.reload();
      await settings.waitFor();
      await frames();
      assert.equal(await current(),2);
      await show();
      assert.ok(await radio(2).locator("input").isChecked());
      await radio(1).click();
      await page.locator("#modal-footer .primary").click();
      await page.locator("#modal").waitFor({state:"hidden"});
      assert.equal(await current(),1);
      console.log("PASS live stroke preview, cancel, keyboard, persisted setting and restore");
    }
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
    const input=page.locator(".page-edit-input");
    await input.press("End");
    await page.mouse.move(20,300);
    async function checkCaret() {
      await page.waitForFunction(()=>{
        const layer=document.querySelector(".page-edit-layer");
        const base=layer?.querySelector(".page-edit-background");
        if(!base)return false;
        // The raster has its own six-megapixel memory ceiling. Frame and
        // caret remain on the full-resolution compositor at every scale.
        const z=layer.getBoundingClientRect().width/400;
        const raster=Math.min(z*Math.min(3,devicePixelRatio),Math.sqrt(6_000_000/(400*460)));
        return Math.abs(base.width-400*raster)<1.1 && Math.abs(base.height-460*raster)<1.1;
      });
      const state=await frame.evaluate(el=>{
        const layer=el.parentElement;
        const {x,y,width}=layer.getBoundingClientRect(), z=width/400;
        const caret=layer.querySelector(".page-edit-caret").getBoundingClientRect();
        const field=layer.querySelector(".page-edit-input");
        return {z,dpr:devicePixelRatio,offset:field.selectionEnd,
          x:(caret.x-x)/z,y:(caret.y-y)/z,h:caret.height/z,
          inputX:parseFloat(field.style.left)/z,inputY:parseFloat(field.style.top)/z};
      });
      assert.equal(state.offset,10);
      assert.ok(Math.abs(state.inputX-endX)<.005,JSON.stringify(state));
      const tolerance=.54/(state.z*state.dpr)+.035;
      for (const [key,value] of [["x",endX],["y",95.875],["h",18.5]]) {
        assert.ok(Math.abs(state[key]-value)<=tolerance,JSON.stringify(state));
      }
      assert.ok(Math.abs(state.x-state.inputX)<=tolerance && Math.abs(state.y-state.inputY)<=tolerance,
        JSON.stringify(state));
    }
    for(const weight of [2,1]){
      // A second Folio window can change a preference during an edit.
      const original=await frame.boundingBox();
      await page.evaluate(editFramePixels=>{
        const key="folio-settings";
        const newValue=JSON.stringify({...JSON.parse(localStorage.getItem(key)||"{}"),editFramePixels});
        localStorage.setItem(key,newValue);
        dispatchEvent(new StorageEvent("storage",{key,newValue}));
      },weight);
      await frames();
      assert.deepEqual(await frame.boundingBox(),original);
      for (const zoom of ["1","0.75","1.25","2"]) {
        await page.locator("#zoom").selectOption(zoom);
        await frame.scrollIntoViewIfNeeded();
        await frames();
        await page.waitForTimeout(260);
        await frames();
        await checkCaret();
        const geom=await frame.evaluate(el=>{
          const {x,y,width:w,height:h}=el.getBoundingClientRect(),css=getComputedStyle(el,"::before");
          return {x,y,w,h,dpr:devicePixelRatio,offset:parseFloat(css.left),rule:parseFloat(css.borderTopWidth),
            viewport:innerWidth,shadow:getComputedStyle(el).boxShadow,outline:getComputedStyle(el).outlineStyle};
        });
        assert.equal(geom.shadow,"none");
        assert.equal(geom.outline,"none");
        assert.ok(Math.abs(geom.dpr-scale)<.02,JSON.stringify(geom));
        assert.ok(Math.abs(geom.rule*geom.dpr-weight)<.04,JSON.stringify(geom));
        const shot=path.join(out,(weight===2?"bold-":"")+"zoom-"+zoom+".png");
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
          assert.equal(line.length,weight,JSON.stringify({geom,zoom,weight,scans}));
          assert.ok(line.every(p=>p[2]-p[0]>140),JSON.stringify(line));
        }
        console.log("PASS scale",scale,"zoom",zoom,"pixels",weight,"four crisp edges",ink[0][0].join(","));
      }
    }
    if (scale===1) {
      const read=()=>frame.boundingBox();
      await frame.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
      await frames();
      await page.waitForTimeout(240);
      await frame.evaluate(el=>{
        const b=el.getBoundingClientRect();
        el.dispatchEvent(new WheelEvent("wheel",{ctrlKey:true,deltaY:-135,cancelable:true,bubbles:true,
          clientX:b.x+b.width/2,clientY:b.y+b.height/2}));
      });
      await page.waitForFunction(()=>document.querySelector(".page-edit-layer").getBoundingClientRect().width>1010);
      await checkCaret();
      await page.locator("#zoom").selectOption("2");
      await page.waitForFunction(()=>Math.abs(document.querySelector(".page-edit-layer").getBoundingClientRect().width-800)<1);
      await checkCaret();
      // Keep the zoom/scroll anchor intact. The handle, rather than the
      // whole page, should move when the toolbar would cover it.
      const placement=async block=>{
        await frame.evaluate((el,block)=>el.scrollIntoView({block,behavior:"instant"}),block);
        await frames();
        return frame.evaluate(el=>{
          const button=el.querySelector(".page-edit-rotate");
          const r=button.getBoundingClientRect(),f=el.getBoundingClientRect();
          return {above:r.bottom<f.top,below:r.top>f.bottom,
            hit:document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===button};
        });
      };
      assert.deepEqual(await placement("start"),{above:false,below:true,hit:true});
      assert.deepEqual(await placement("center"),{above:true,below:false,hit:true});
      await frame.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
      await frames();
      const before=await read();
      const drag=async (target,dx,dy,u=.5,v=.5)=>{
        const b=await target.boundingBox(), x=b.x+b.width*u, y=b.y+b.height*v;
        await page.mouse.move(x,y);
        await page.mouse.down();
        await page.mouse.move(x+dx,y+dy,{steps:5});
        await page.mouse.up();
        await frames();
      };
      assert.equal(await frame.locator(".page-edit-grip:visible").count(),8);
      for(const edge of ["nw","n","ne","e","se","s","sw","w"]){
        const dx=edge.includes("w")?-18:18,dy=edge.includes("n")?-12:12;
        await drag(frame.locator('[data-edge="'+edge+'"]'),dx,dy);
        const end=await read();
        const expected={x:before.x+(edge.includes("w")?dx:0),y:before.y+(edge.includes("n")?dy:0),
          width:before.width+(/[ew]/.test(edge)?18:0),height:before.height+(/[ns]/.test(edge)?12:0)};
        for (const key in expected)
          assert.ok(Math.abs(expected[key]-end[key])<1.5,JSON.stringify({edge,expected,end}));
        await input.press("Control+z");
        await frames();
        const restored=await read();
        for (const key in before) assert.ok(Math.abs(restored[key]-before[key])<.5,key+" undo "+edge);
      }
      await drag(frame.locator('[data-side="n"]'),22,13,.25);
      const shifted=await read();
      assert.ok(Math.abs(shifted.x-before.x-22)<1 && Math.abs(shifted.y-before.y-13)<1,JSON.stringify({before,shifted}));
      await page.keyboard.press("Control+z");
      await frames();
      assert.ok(Math.abs((await read()).x-before.x)<1);
      await input.press("Control+y");
      await frames();
      assert.ok(Math.abs((await read()).x-shifted.x)<1);
      const saveFile=path.join(out,"moved.pdf");
      await page.evaluate(async()=>{
        window.editState=(await import("./app.mjs")).S;
        const value=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),
          saveSummary:false,protect:true});
        localStorage.setItem("folio-settings",value);
        dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
      });
      await app.evaluate(({dialog},filePath)=>{
        dialog.showSaveDialog=async()=>({canceled:false,filePath});
      },saveFile);
      const original=fs.readFileSync(file);
      await page.locator("#pe-done").click();
      await page.waitForFunction(()=>!editState.busy && editState.nativeEdits.length===1);
      await page.keyboard.press("Control+s");
      await page.waitForFunction(()=>!editState.busy && !editState.dirty);
      assert.deepEqual(fs.readFileSync(file),original);
      assert.ok(fs.statSync(saveFile).size);
      const result=await page.evaluate(async()=>{
        const p=await editState.pdf.getPage(1);
        return (await p.getTextContent()).items.filter(x=>x.str).map(x=>[x.str,...x.transform.slice(-2)]);
      });
      const title=result[0];
      assert.equal(result.map(x=>x[0]).join("").replace(/\s/g,""),"Station07Firstreading");
      const body=result.find(x=>x[0].startsWith("First"));
      assert.ok(body && Math.abs(body[1]-81.35)<.01 && Math.abs(body[2]-252)<.01);
      assert.ok(title && Math.abs(title[1]-92.35)<.02 && Math.abs(title[2]-341.9)<.02,JSON.stringify(result));
      console.log("PASS eight grips, border movement, undo/redo and Save As with PDF coordinate checks");
    }
    assert.deepEqual(errors,[]);
  } finally { await close(); }
}
(async()=>{
  const scales=process.argv.slice(2).map(Number);
  for (const scale of scales.length?scales:[1,1.5,2]) await check(scale);
})().catch(error=>{console.error(error);process.exitCode=1;});
