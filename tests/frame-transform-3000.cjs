// The chain controls content scaling independently from the Ctrl ratio lock.
// Drive actual desktop grips, verify in PDF space and edit the reopened result.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const {execFileSync}=require("node:child_process");

(async()=>{
  const {app,page,out,errors,frames,capture,openPDF,close}=await require("./ui-audit-support.cjs")("frame-transform-3000");
  page.setDefaultTimeout(24000);
  const pdf=path.join(out,"river.pdf"),first=path.join(out,"rotated.pdf"),second=path.join(out,"proof.pdf");
  const field=key=>page.locator("#pe-t-"+key);
  const value=async key=>Number(await field(key).inputValue());
  const frame=page.locator(".page-edit-frame");
  const input=page.locator(".page-edit-input");
  const rotate=page.locator(".page-edit-rotate");
  const link=page.locator(".page-edit-bind");
  const near=(a,b,t=.12)=>assert.ok(Math.abs(a-b)<t,a+" vs "+b);
  async function pose() {
    return page.evaluate(()=>Object.fromEntries([...document.querySelectorAll("[data-measure]")]
      .map(i=>[i.dataset.measure,Number(i.value)])));
  }
  const titleSize=async()=>Number(await page.locator("#pe-size").inputValue());
  const centre=async loc=>{
    const b=await loc.boundingBox();
    return {x:b.x+b.width/2,y:b.y+b.height/2};
  };
  async function drag(loc,dx,dy,key) {
    const p=await centre(loc);
    await page.mouse.move(p.x,p.y);
    if (key) await page.keyboard.down(key);
    await page.mouse.down();
    await page.mouse.move(p.x+dx,p.y+dy,{steps:7});
    await page.mouse.up();
    if (key) await page.keyboard.up(key);
    await frames();
  }
  async function undo(redone=false) {
    await input.press(redone?"Control+y":"Control+z");
    await frames();
  }
  async function begin(title) {
    await page.locator('[data-action="flow-edit"]').first().click();
    const hit=page.locator('.page-edit-hit[title*="'+title+'"]').first();
    await hit.click();
    await page.waitForFunction(text=>{
      const i=document.querySelector(".page-edit-input");
      return i?.value===text && !i.disabled && !document.querySelector("#pe-transform").disabled;
    },title);
    await frame.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    await frames();
  }
  async function set(key,n) {
    const loc=field(key);
    await loc.fill(String(n));
    await loc.press("Tab");
    await frames();
  }
  async function save(file) {
    await app.evaluate(({dialog},filePath)=>{
      dialog.showSaveDialog=async()=>({canceled:false,filePath});
    },file);
    await page.locator("#pe-done").click();
    await page.waitForFunction(()=>!editState.busy && editState.nativeEdits.length>0);
    await page.keyboard.press(file===second ? "Control+Shift+s" : "Control+s");
    await page.waitForFunction(name=>editState.name===name && !editState.busy && !editState.dirty &&
      !document.querySelector(".page-edit-frame"),path.basename(file));
    assert.ok(fs.statSync(file).size);
  }
  try {
    const {PDFDocument,StandardFonts,rgb}=await import("../src/vendor/pdf-lib.js");
    const doc=await PDFDocument.create(), sheet=doc.addPage([460,490]);
    const font=await doc.embedFont(StandardFonts.Helvetica);
    const bold=await doc.embedFont(StandardFonts.HelveticaBold);
    const navy=rgb(.09,.17,.28),teal=rgb(.01,.42,.41);
    sheet.drawText("FIELD NOTES     /     07",{font:bold,x:52,y:440,size:10,color:teal});
    sheet.drawText("River survey",{font:bold,x:50,y:405,size:27,color:navy});
    sheet.drawLine({start:{x:52,y:385},end:{x:408,y:385},color:teal,thickness:.7});
    sheet.drawText("Station 07",{font,x:132,y:280,size:18.5,color:navy});
    sheet.drawLine({start:{x:52,y:150},end:{x:408,y:150},color:rgb(.8,.84,.85),thickness:.7});
    sheet.drawText("First reading",{font:bold,x:52,y:122,size:13,color:teal});
    sheet.drawText("The water level is measured at the eastern bank.",{font,x:52,y:101,size:11,color:navy});
    fs.writeFileSync(pdf,await doc.save());
    const source=fs.readFileSync(pdf);
    await page.evaluate(async()=>{
      window.editState=(await import("./app.mjs")).S;
      const value=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),
        saveSummary:false,protect:true});
      localStorage.setItem("folio-settings",value);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue:value}));
    });
    await openPDF(pdf);
    await page.locator("#zoom").selectOption("1.5");
    await frames();
    await begin("Station 07");
    await capture("initial.png");
    const before=await pose(),size=await titleSize();
    {
      const panel=page.locator(".pe-transform-panel");
      const openPanel=async()=>{
        if (!await panel.isVisible()) await page.locator("#pe-transform").click();
        await panel.waitFor({state:"visible"});
      };
      await openPanel();
      const units=page.locator("#pe-t-unit");
      for (const [unit,scale] of [["mm",25.4/72],["cm",2.54/72],["in",1/72],["pt",1]]) {
        await units.selectOption(unit);
        near(await value("width"),before.width*scale,.002);
        near(await value("height"),before.height*scale,.002);
      }
      const heading=panel.locator("strong");
      const home=await centre(heading);
      await drag(heading,-104,-24);
      near((await centre(heading)).x,home.x-104,2);
      await heading.dblclick();
      near((await centre(heading)).x,home.x,1);
      await field("skew").press("Alt+ArrowUp");
      near(await value("skew"),.1,.001);
      await field("skew").press("Shift+ArrowDown");
      near(await value("skew"),-9.9,.001);
      await page.locator("#pe-t-reset").click();
      near(await value("skew"),0,.001);
      const snap=page.locator("#pe-t-guides");
      await snap.click();
      assert.equal(await snap.getAttribute("aria-pressed"),"true");
      await page.locator("#pe-transform-close").click();
      const move=page.locator(".page-edit-move");
      const origin=await centre(move),zoom=(await frame.boundingBox()).width/before.width;
      const dx=(230-before.x)*zoom+2,dy=(245-before.y)*zoom+2;
      await page.mouse.move(origin.x,origin.y);
      await page.mouse.down();
      await page.mouse.move(origin.x+dx,origin.y+dy,{steps:5});
      await frames();
      const visibleGuides=page.locator(".page-edit-guide:not([hidden])");
      assert.equal(await visibleGuides.count(),2);
      near((await pose()).x,230,.01);
      near((await pose()).y,245,.01);
      await capture("guides.png");
      await page.mouse.up();
      assert.equal(await visibleGuides.count(),0);
      await undo();
      near((await pose()).x,before.x);
      await drag(move,dx,dy,"Alt");
      assert.ok(Math.abs((await pose()).x-230)>.4);
      await undo();
      await openPanel();
      await snap.click();
      await page.locator("#pe-transform-close").click();
      console.log("PASS units, panel positioning, numeric steps, smart guides and Alt override");
    }
    const corner=page.locator('.page-edit-grip[data-edge="se"]');
    assert.equal(await link.getAttribute("aria-pressed"),"false");
    await drag(corner,42,15);
    const free=await pose();
    near(free.width,before.width+28,.8);
    near(free.height,before.height+10,.8);
    near(await titleSize(),size);
    await undo();
    near((await pose()).width,before.width);
    await drag(corner,52,11,"Control");
    const constrained=await pose();
    near(constrained.width/constrained.height,before.width/before.height,.001);
    near(await titleSize(),size);
    await undo();
    await link.click();
    assert.equal(await link.getAttribute("aria-pressed"),"true");
    await drag(corner,59,28,"Control");
    const enlarged=await pose();
    near(enlarged.width/enlarged.height,before.width/before.height,.001);
    near(enlarged.scaleX,enlarged.scaleY,.001);
    near(await titleSize(),size*enlarged.scaleY/100,.02);
    assert.ok(enlarged.scaleX>125);
    const pivot=await centre(frame),r=await centre(rotate);
    const dx=r.x-pivot.x,dy=r.y-pivot.y,a=Math.PI*32/180;
    await drag(rotate,dx*(Math.cos(a)-1)-dy*Math.sin(a),dy*(Math.cos(a)-1)+dx*Math.sin(a),"Shift");
    near(await value("angle"),30);
    await capture("turn.png");
    await undo();
    near(await value("angle"),0);
    await undo(true);
    near(await value("angle"),30);
    console.log("PASS independent resize, Ctrl proportions, linked text, Shift rotation and single-step undo");
    const transform=page.locator("#pe-transform");
    await transform.click();
    await page.locator(".pe-transform-panel").waitFor({state:"visible"});
    await capture("panel.png");
    await page.locator('[data-pivot="nw"]').click();
    const pin=await pose();
    await set("angle",24);
    near(await value("x"),pin.x); near(await value("y"),pin.y);
    await set("skew",9);
    near(await value("x"),pin.x); near(await value("y"),pin.y);
    await set("scaleX",158);
    await set("scaleY",130);
    await capture("skew.png");
    await page.locator('[data-pivot="c"]').click();
    await page.locator('[data-place="x"]').click();
    near(await value("x"),230);
    await page.locator("#pe-t-reset").click();
    near(await value("angle"),0);
    near(await value("skew"),0);
    near(await titleSize(),size);
    await undo();
    near(await value("angle"),24);
    near(await value("skew"),9);
    const prepared=await pose();
    await page.locator("#pe-transform-close").click();
    await input.press("End");
    await input.press("Backspace");
    await page.keyboard.insertText("8");
    assert.equal(await input.inputValue(),"Station 08");
    await save(first);
    assert.deepEqual(fs.readFileSync(pdf),source);
    await capture("saved.png");
    await begin("Station 08");
    const reopened=await pose();
    for (const k of Object.keys(prepared)) near(prepared[k],reopened[k],.01);
    await capture("reopened.png");
    await input.press("End");
    await input.press("Backspace");
    await page.keyboard.insertText("9");
    await save(second);
    assert.deepEqual(fs.readFileSync(pdf),source);
    console.log("PASS nine-point placement, rotation, shear, independent scaling, reset, text update and two saves");
    const python=process.env.FOLIO_PYTHON||path.resolve("native/runtime/python.exe");
    const inspect=String.raw`
import fitz, math, sys
def read(path,title):
    with fitz.open(path) as doc:
        page=doc[0]; words=''.join(page.get_text().split())
        assert title.replace(' ','') in words, words
        assert 'Firstreading' in words and 'Riversurvey' in words
        text=[s for s in page.get_texttrace() if 150 < s["bbox"][1] < 300]
        assert text
        angle=math.degrees(math.atan2(text[0]["dir"][1],text[0]["dir"][0]))
        assert abs(angle-24)<.01, angle
        return [g[2] for span in text for g in span['chars'] if not chr(g[0]).isspace()]
a,b=read(sys.argv[1],"Station 08"),read(sys.argv[2],"Station 09")
assert len(a)==len(b)==9, (a,b)
assert max(math.dist(x,y) for x,y in zip(a,b))<.005,(a,b)
with fitz.open(sys.argv[3]) as original,fitz.open(sys.argv[2]) as doc:
    for rect in [(0,0,460,145),(0,315,460,490)]:
        assert original[0].get_pixmap(clip=rect).samples==doc[0].get_pixmap(clip=rect).samples
`;
    execFileSync(python,["-c",inspect,first,second,pdf],{encoding:"utf8",windowsHide:true,env:{...process.env,PYTHONUTF8:"1"}});
    assert.deepEqual(errors,[]);
  } catch(error) {
    console.error("errors",errors,"pose",await pose().catch(()=>null));
    await capture("failed.png").catch(()=>{});
    console.error(await page.evaluate(()=>[...document.querySelectorAll("#toast,#pe-status,#modal[open]")]
      .map(i=>i.textContent.slice(0,200))).catch(()=>[]));
    throw error;
  } finally { await close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
