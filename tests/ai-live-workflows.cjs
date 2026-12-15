const assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs");
const {execFileSync}=require("node:child_process");
const {validateImagePreviewIteration}=require('./ai-preview-evidence.cjs');
module.exports=async function workflows({app,host,chat,ask}){
  const out=path.resolve("tests/output"), validation={};
  const resolve=n=>path.resolve(out,n);
  async function open(file){
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]})},file);
    await host.evaluate(()=>window.desktop.openDocuments());
    const active=(await host.evaluate(()=>window.desktop.tabsState())).activeDocumentId;
    for(const p of app.context().pages())if(p.url().startsWith("folio://") && (await p.evaluate(()=>window.desktop.tabsState())).self===active)return p;
    throw Error("Editor not found");
  }
  async function save(p,name){
    const file=resolve(name);
    await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file})},file);
    await p.evaluate(()=>document.querySelector('[data-action="save-as"]').click());
    await p.waitForFunction(name=>document.querySelector('#doc-name').textContent===name,name,{timeout:90000});
    return file;
  }
  function verify(mode,file){
    validation[mode]=JSON.parse(execFileSync(process.env.FOLIO_PYTHON||"python",[path.resolve("tests/verify-ai-pixels.py"),mode,file],{encoding:"utf8"}).trim());
  }
  const enabled=key=>!process.env.FOLIO_DEV_CASE || process.env.FOLIO_DEV_CASE===key;
  if(enabled("paragraph")){
    const {PDFDocument}=await import("../src/vendor/pdf-lib.js");
    const document=await PDFDocument.create();
    for(let i=1;i<=2;i++){
      const page=document.addPage([480,640]);
      page.drawText("Route A / Route A",{x:38,y:510,size:15});
      page.drawText("Reference 1234",{x:38,y:410,size:15});
    }
    const file=resolve("route-card.pdf");
    fs.writeFileSync(file,await document.save());
    const doc=await open(file);
    await ask("请把第 2 页正文 Route A / Route A 中的第二个 Route A 改为 Route C，再把同页 Reference 1234 中的编号改为 9182。用一次可撤销的修改完成这两处替换，保留第 1 页和其余内容。请先预览，再实际应用并核对结果，不要保存文件。","folio_replace_text",trace=>{
      const edit=trace.filter(t=>t.name==="folio_replace_text"&&!t.error);
      assert(edit.some(t=>!t.arguments.apply));
      assert.equal(edit.filter(t=>t.arguments.apply).length,1);
      assert.equal(edit.find(t=>t.arguments.apply).arguments.changes.length,2);
    });
    const change=await doc.evaluate(async()=>{
      const {S}=await import("./app.mjs");
      return S.nativeEdits.map(e=>[e.page,e.model.text]);
    });
    assert.deepEqual(change.sort(),[[2,"Reference 9182"],[2,"Route A / Route C"]]);
    const output=await save(doc,"route-checked.pdf");
    const text=JSON.parse(execFileSync(process.env.FOLIO_PYTHON||"python",["-c",
      "import fitz,sys,json;print(json.dumps([p.get_text() for p in fitz.open(sys.argv[1])]))",output],
      {encoding:"utf8",windowsHide:true}));
    assert.match(text[0],/Route A \/ Route A/);assert.match(text[0],/Reference 1234/);
    assert.match(text[1],/Route A \/ Route C/);assert.match(text[1],/Reference 9182/);
    assert.doesNotMatch(text[1],/1234/);
    validation.paragraph={page:2,replacements:2,originalPagePreserved:true};
  }
  if(enabled("review")){
    const {PdfEngine}=await import("../src/pdf-core.mjs");
    const engine=new PdfEngine();
    await engine.open(new Uint8Array(fs.readFileSync(resolve("field-notes.pdf"))));
    const source=resolve("review-station.pdf");
    fs.writeFileSync(source,await engine.save({nodes:[],annotations:[
      {page:1,type:"note",rect:[57,160,75,178],text:"核对日期"},
      {page:2,type:"note",rect:[60,176,78,194],text:"核对样本编号 ORCHID-72"},
    ]}));
    const doc=await open(source);
    // The reviewer has typed the WRONG code. The page text is authoritative.
    await ask("找出第 2 页要求核对样本编号的批注，读取这一页的正文核对编号。以正文中 Specimen code 的值为准，在原批注下回复“已核对 ”加上正文中的完整样本编号，保留中间一个空格。不要改动其他内容。然后再检查一下回复是否挂在正确的页上。","folio_review_add",trace=>{
      const tools=trace.map(t=>t.name);
      assert(tools.indexOf("folio_review")>=0 && tools.indexOf("folio_review")<tools.indexOf("folio_review_add"));
      assert(trace.slice(0,tools.indexOf("folio_review_add")).some(t=>t.name==="folio_render" ||
        t.name==="folio_document" && ["text","image","search","brief","objects"].includes(t.arguments?.action)));
    });
    const notes=await doc.evaluate(async()=>(await import("./app.mjs")).S.annotations);
    assert.equal(notes.length,1);assert.equal(notes[0].text,"已核对 ORCHID-811");
    assert.equal(notes[0].page,2);assert.equal(notes[0].replyTo.index,0);
    const bytes=fs.readFileSync(await save(doc,"review-complete.pdf"));
    const check=new PdfEngine();
    await check.open(new Uint8Array(bytes));
    const rows=check.comments().rows;
    assert.equal(rows.length,3);
    assert.equal(rows[2].parent,rows[1].ref);assert.ok(rows[2].isReply);
    assert.equal(rows[2].text,notes[0].text);
    validation.review={page:rows[2].page,replies:1};
  }
  if(enabled("summary")){
    await open(path.resolve("tests/fixtures/NIST.FIPS.197-upd1.pdf"));
    await ask("请用中文概括当前 NIST 标准。请用带物理页码的原文证据说明 AES 的分组长度和三种密钥长度，并概括 2023 年修订内容。","folio_document",(trace,answer)=>{
      assert(trace.some(t=>['brief','text'].includes(t.arguments.action)));
      for(const size of ["128","192","256"])assert(answer.includes(size),answer);
      assert(/AES/i.test(answer)&&/页|page/i.test(answer),answer);
    });
  }
  if(enabled("bookmarks")){
    const p=await open(resolve("field-notes.pdf"));
    await ask("按实际标题 Station 加数字，在这个文档四页上批量生成一级书签，替换原有书签。每页一条，标题使用完整匹配行。","folio_bookmarks",()=>{});
    const nodes=await p.evaluate(async()=>(await import("./app.mjs")).S.nodes.map(n=>[n.title,n.target.page]));
    assert.deepEqual(nodes,[1,2,3,4].map(n=>["Station "+n,n]));
    validation.generatedBookmarks=nodes.length;
  }
  if(enabled("scan")){
    const scan=await open(resolve("faded-scan.pdf"));
    await ask("这张扫描件字迹发灰。先预览彩色扫描增强，再基于预览微调一条轻微 S 曲线并适度锐化，看过两次预览后应用。然后对当前页做本地 OCR，把识别文字层写入 PDF，让它可以检索。","folio_image",trace=>{
      const images=trace.filter(t=>t.name==="folio_image").map(t=>t.arguments);
      assert(images.filter(a=>a.action==="preview").length>=2 && images.some(a=>a.action==="apply"));
    });
    const file=await save(scan,"enhanced-scan.pdf");
    verify("scan",file);
    // Original source has a distinct tab after Save As.
  }
  if(enabled("replace")){
    const scan=await open(resolve("faded-scan.pdf"));
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]})},resolve("replacement-patch.png"));
    await ask("用我在文件选择器中提供的图片替换当前扫描图左上角四分之一宽、四分之一高的区域（归一化 [0,0,0.25,0.25]）。保留区域外像素。查看候选图后应用。","folio_image",trace=>{
      assert(trace.some(t=>t.arguments.action==="replace") && trace.some(t=>t.arguments.action==="apply"));
    });
    verify("patch",await save(scan,"patched-scan.pdf"));
  }
  if(enabled("color")){
    const doc=await open(resolve("color-proof.pdf"));
    await ask("给当前页的色彩校样做自然暖调。先查看整体预览，再基于预览使用暖色查找滤镜、轻微降低饱和度（adjustments.saturation 设为负值，不能只调整 vibrance）和一条温和的 RGB S 曲线。请用局部细节预览检查，再应用。保留原图分辨率和第二页。","folio_image",trace=>{
      validateImagePreviewIteration(trace);
    });
    const edits=await doc.evaluate(async()=>(await import("./app.mjs")).S.nativeEdits.map(({page,adjustments})=>({page,adjustments})));
    assert.equal(edits.length,1);assert.equal(edits[0].page,1);
    const a=edits[0].adjustments;
    assert(a.lookup==="warm"&&a.saturation<0&&a.curves?.length>=3,JSON.stringify(a));
    verify("color",await save(doc,"color-proof-edited.pdf"));
  }
  if(enabled("vector")){
    const doc=await open(resolve("field-notes.pdf"));
    await ask("在第1页嵌入一个可再编辑的矢量流程图：三个从上到下的步骤，英文标签依次为 Collect、Check、Release，用箭头相连。","folio_vector",trace=>assert(trace.some(t=>t.arguments.action==="create")));
    const first=await save(doc,"flow-first.pdf");
    await doc.evaluate(async()=>window.desktop.tabClose((await window.desktop.tabsState()).self)).catch(()=>{});
    const reopened=await open(first);
    await ask("编辑第1页已有的流程图，把最后一个节点的文字 Release 改成 Publish。保留其它节点和它们的连接。","folio_vector",trace=>assert(trace.some(t=>t.arguments.action==="update")));
    verify("vector",await save(reopened,"flow-updated.pdf"));
  }
  fs.writeFileSync(resolve("ai-workflows-210.json"),JSON.stringify(validation,null,2));
};
