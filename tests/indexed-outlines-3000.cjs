const path=require("node:path"),fs=require("node:fs"),assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const python=process.env.FOLIO_PYTHON||path.resolve("native/runtime/python.exe");
const run=(...args)=>execFileSync(python,args,{windowsHide:true,encoding:"utf8"});

async function checkReadingDrafts(page,capture) {
  // Replay a detector that read the two quotation marks twice. The live
  // engine below tests the full document pipeline independently of this
  // deliberately ambiguous fixture.
  await page.evaluate(async()=>{
    const {reviewParagraph}=await import("./paragraph-ocr.mjs");
    const modal=document.querySelector("#modal");
    const glyphs=Array.from("“窗口”",(text,i)=>({
      text,x:10*i,y:10,w:9,h:10,baseline:19,reviewKey:"7".repeat(32),reviewCode:100+i,
    }));
    const quad=[[0,30],[40,30],[40,20],[0,20]];
    const model={text:"“窗口”",originalLayout:{glyphs}};
    const closeModal=()=>modal.close();
    reviewParagraph({
      closeModal,
      modal(title,body,buttons){
        modal.querySelector("#modal-title").textContent=title;
        modal.querySelector("#modal-body").innerHTML=body;
        const footer=modal.querySelector("#modal-footer");
        footer.replaceChildren(...buttons.map(b=>{
          const button=document.createElement("button");
          button.textContent=b.text;
          if(b.id)button.id=b.id;
          button.onclick=b.run;
          return button;
        }));
        modal.showModal();
      },
    },{
      blocks:[{text:"““窗口””",quad,confidence:.9}],
      diagnostics:{lineCandidate:{text:"“窗口”",needsReview:true,agreements:2,confidence:.94,quad}},
    },()=>{}, {model,pageBox:[0,0,40,40]});
  });
  const input=page.locator("#paragraph-text"), blocks=page.locator("#paragraph-blocks");
  const line=page.locator("#paragraph-line"), shapes=page.locator("#paragraph-shapes");
  const selected=()=>input.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd));
  assert.equal(await input.inputValue(),"“窗口”");
  assert.ok(await shapes.isChecked());
  await page.keyboard.press("F7");assert.equal(await selected(),"“");
  await page.keyboard.press("F7");assert.equal(await selected(),"”");
  await page.keyboard.press("Shift+F7");assert.equal(await selected(),"“");
  await page.keyboard.press("Control+End");await page.keyboard.insertText("复核");
  await blocks.click();assert.equal(await input.inputValue(),"““窗口””");
  await page.keyboard.press("Control+Home");await page.keyboard.insertText("原稿");
  await line.click();assert.equal(await input.inputValue(),"“窗口”复核");
  await page.keyboard.press("Control+z");assert.equal(await input.inputValue(),"“窗口”");
  await page.keyboard.press("Control+y");assert.equal(await input.inputValue(),"“窗口”复核");
  await page.keyboard.press("Control+z");assert.equal(await input.inputValue(),"“窗口”");
  await blocks.click();assert.equal(await input.inputValue(),"原稿““窗口””");
  await page.keyboard.press("Control+z");assert.equal(await input.inputValue(),"““窗口””");
  await line.click();await shapes.uncheck();
  await blocks.click();await line.click();assert.equal(await shapes.isChecked(),false);
  await shapes.check();await capture("separate-readings.png");
  await page.locator("#modal-footer button").first().click();
  await page.locator("#modal").waitFor({state:"hidden"});
  console.log("PASS OCR drafts, per-reading undo/redo and independent punctuation jumps");
}

(async()=>{
  const {app,page,out,openPDF,errors,capture,close}=await require("./ui-audit-support.cjs")("indexed-outlines-3000");
  page.setDefaultTimeout(40000);
  const file=path.join(out,"unlabelled.pdf"),dest=path.join(out,"readable-"+Date.now()+".pdf");
  const expected="文字识别测试";
  try{
    await checkReadingDrafts(page,capture);
    run("tests/indexed-outlines-3000.py",file);
    const original=fs.readFileSync(file);
    await page.evaluate(async()=>{
      const newValue=JSON.stringify({...JSON.parse(localStorage.getItem("folio-settings")||"{}"),saveSummary:false});
      localStorage.setItem("folio-settings",newValue);
      dispatchEvent(new StorageEvent("storage",{key:"folio-settings",newValue}));
      window.testState=(await import("./app.mjs")).S;
    });
    await openPDF(file);
    await page.locator("[data-action=flow-edit]").first().click();
    const rows=page.locator('.page-edit-hit[title*="核对原字形"]');
    await rows.first().waitFor();
    assert.equal(await rows.count(),2);
    const input=page.locator(".page-edit-input"),text=page.locator("#paragraph-text");
    const shapes=page.locator("#paragraph-shapes"),apply=page.locator("#paragraph-apply");
    await rows.first().click();await text.waitFor();
    const recognized=await text.inputValue();
    assert.ok(recognized.length>0);
    if(recognized!==expected){
      await text.fill(expected);
      await shapes.check();
    }
    assert.equal(await shapes.isChecked(),true);
    await capture("original-shapes.png");
    await page.keyboard.press("Escape");
    await text.waitFor({state:"hidden"});
    assert.equal(await page.evaluate(()=>window.testState.nativeEdits.length),0);
    await rows.first().click();
    await text.waitFor();
    await text.fill("另一个新标题");
    assert.equal(await shapes.isChecked(),false);
    const jump=page.locator("#paragraph-difference"),compare=page.locator("#paragraph-previous");
    const selection=()=>text.evaluate(el=>[el.selectionStart,el.selectionEnd]);
    const zoom=page.locator("#paragraph-zoom");
    await zoom.click();
    assert.equal(await zoom.getAttribute("aria-pressed"),"true");
    await text.fill("文字识别");
    assert.ok(await shapes.isHidden());
    await jump.click();
    assert.deepEqual(await selection(),[0,4]);
    await text.fill("文字识别文测");
    assert.ok(await shapes.isHidden());
    await jump.click();
    assert.deepEqual(await selection(),[4,5]);
    const proof=page.locator(".paragraph-original .proof-mark");
    await proof.waitFor();
    const mark=await proof.boundingBox();
    assert.ok(mark.width>8&&mark.height>8);
    await capture("locate-conflict.png");
    await compare.click();
    assert.deepEqual(await selection(),[0,1]);
    const earlier=await proof.boundingBox();
    assert.ok(earlier.x<mark.x&&Math.abs(earlier.y-mark.y)<mark.height/3);
    await zoom.click();
    assert.equal(await zoom.getAttribute("aria-pressed"),"false");
    assert.equal(await text.inputValue(),"文字识别文测");
    await text.fill(expected);
    assert.ok(await jump.isHidden()&&await compare.isHidden()&&await proof.isHidden());
    await shapes.check();
    await apply.click();
    await page.waitForFunction(()=>document.activeElement?.matches(".page-edit-input:enabled") &&
      !document.querySelector("#modal").open);
    assert.equal(await input.inputValue(),expected);
    await page.waitForFunction(()=>window.testState.flowDraftDirty&&!document.querySelector("#pe-done").disabled);
    await capture("shape-layout.png");
    await page.locator("#pe-done").click();
    await page.locator(".page-edit-bar").waitFor({state:"detached"});
    const state=await page.evaluate(()=>{
      const m=window.testState.nativeEdits[0].model;
      return {resolution:m.fontResolution,raw:m.originalLayout.glyphs.some(g=>g.reviewKey),n:m.originalLayout.glyphs.length};
    });
    assert.deepEqual(state,{resolution:"embedded",raw:false,n:6});
    await page.keyboard.press("Control+z");
    await page.waitForFunction(()=>window.testState.nativeEdits.length===0);
    await page.keyboard.press("Control+y");
    await page.waitForFunction(()=>window.testState.nativeEdits.length===1);
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},dest);
    await page.keyboard.press("Control+Shift+s");
    await page.waitForFunction(name=>!window.testState.busy&&window.testState.name===name,path.basename(dest));
    run("-c",String.raw`
import fitz,sys,pikepdf
sys.path.insert(0,'native')
import worker
with pikepdf.open(sys.argv[2]) as saved:
    fonts = saved.pages[0].Resources.Font
    assert '/ToUnicode' not in fonts.F1
    assert fonts.FolioRead0.FontDescriptor.objgen==fonts.F1.FontDescriptor.objgen
    assert b'beginbfchar' in fonts.FolioRead0.ToUnicode.read_bytes()
with fitz.open(sys.argv[1]) as before, fitz.open(sys.argv[2]) as after:
    assert sys.argv[3] in "".join(after[0].get_text().split())
    assert before[0].get_pixmap(matrix=fitz.Matrix(2,2)).samples==after[0].get_pixmap(matrix=fitz.Matrix(2,2)).samples
    def glyphs(doc):
        return [c for s in doc[0].get_texttrace() for c in s['chars'] if c[2][1]<180]
    a,b=glyphs(before),glyphs(after)
    assert len(a)==len(b)==6,(len(a),len(b))
    assert max(abs(v-w) for x,y in zip(a,b) for v,w in zip(x[2],y[2]))<.02
r=worker.run({'command':'inspect','input':sys.argv[2],'page':1})
first,second=r['objects']
assert first.get('flowText')==sys.argv[3] and first.get('fontKey')
assert second['fontResolution']=='unresolved' and not second.get('fontKey')
assert all(g.get('reviewKey') for g in second['glyphs'])
`,file,dest,expected);
    // Now change the actual words. The original print must not be
    // relabelled to say something different without changing its ink.
    if(!await page.locator(".page-edit-bar").count())
      await page.locator("[data-action=flow-edit]").first().click();
    await page.locator('.page-edit-hit[title="'+expected+'"]').first().click();
    await page.waitForFunction(()=>document.activeElement?.matches(".page-edit-input:enabled") &&
      !document.querySelector("#modal").open);
    assert.equal(await input.inputValue(),expected);
    await page.keyboard.press("End");
    assert.equal(await input.evaluate(e=>e.selectionEnd),expected.length);
    await page.keyboard.press("Backspace");
    assert.equal(await input.inputValue(),expected.slice(0,-1));
    await page.waitForFunction(()=>window.testState.flowDraftDirty&&!document.querySelector("#pe-done").disabled);
    await page.locator("#pe-done").click();
    await page.locator(".page-edit-bar").waitFor({state:"detached"});
    const revised=path.join(out,"revised-"+Date.now()+".pdf");
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},revised);
    await page.keyboard.press("Control+Shift+s");
    await page.waitForFunction(name=>!window.testState.busy&&window.testState.name===name,path.basename(revised));
    run("-c",String.raw`
import fitz,sys
with fitz.open(sys.argv[1]) as before,fitz.open(sys.argv[2]) as after:
    a,b=before[0],after[0]
    text="".join(b.get_text().split())
    assert sys.argv[3][:-1] in text and sys.argv[3] not in text
    for rect,same in [((0,0,420,180),False),((0,180,420,480),True)]:
        pix=lambda page:page.get_pixmap(clip=rect,matrix=fitz.Matrix(2,2)).samples
        assert (pix(a)==pix(b))==same
`,dest,revised,expected);
    assert.deepEqual(fs.readFileSync(file),original);
    assert.deepEqual(errors,[]);
    console.log("PASS OCR review, undo, redo, original glyphs, save, reopen and edit shared-font text again");
  }catch(e){
    await capture("failure.png").catch(()=>{});
    console.error(await page.evaluate(()=>({status:document.querySelector("#pe-status")?.textContent,
      modal:document.querySelector("#modal-error")?.textContent,notice:document.querySelector(".transcription-choice p")?.textContent,
      toast:document.querySelector("#toast")?.textContent})).catch(()=>{}),errors);
    throw e;
  }finally{await close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
