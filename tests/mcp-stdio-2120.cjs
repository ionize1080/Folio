// Exercise the SDK transport, named pipe, live renderer, native writer and
// desktop save. The test replaces only the external chat front end.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");

(async () => {
  const h = await require("./ui-audit-support.cjs")("mcp-stdio-2120");
  const {app,page,out,openPDF,capture} = h;
  const python = process.env.FOLIO_PYTHON || path.resolve("native/runtime/python.exe");
  const file = path.join(out,"source.pdf"), saved = path.join(out,"edited.pdf");
  const {PDFDocument,PDFName,PDFNumber,degrees} = await import("../src/vendor/pdf-lib.js");
  const {PdfEngine} = await import("../src/pdf-core.mjs");
  let approve = true;
  page.on("dialog",dialog=>approve ? dialog.accept() : dialog.dismiss());
  page.setDefaultTimeout(90000);
  try {
    const doc = await PDFDocument.create();
    for (let i=1;i<=2;i++){
      const p=doc.addPage([480,640]);
      p.drawText("Route A / Route A",{x:38,y:510,size:15});
      p.drawText("Reference 1234",{x:38,y:410,size:15});
    }
    for (const rotation of [0,90,180,270]) {
      const p=doc.addPage([600,760]);
      p.setCropBox(15,21,525,679);
      p.setRotation(degrees(rotation));
      p.node.set(PDFName.of("UserUnit"),PDFNumber.of(2));
      p.drawText("View "+rotation,{x:96,y:410,size:13});
    }
    const engine = new PdfEngine();
    await engine.open(await doc.save());
    fs.writeFileSync(file,await engine.save({nodes:[],annotations:[
      {type:"note",page:2,text:"Check the route",rect:[30,46,54,70]},
      {type:"note",page:1,text:"Do not change",rect:[30,46,54,70]},
    ]}));
    await openPDF(file);
    await app.evaluate(({app,dialog},args)=>{
      const req=process.getBuiltinModule("node:module").createRequire(app.isPackaged ? process.resourcesPath+"/app.asar/ai-host.cjs" : args.host);
      const path=req("node:path");
      const {AIDock}=req("./ai-dock.cjs");
      dialog.showSaveDialog=async()=>({canceled:false,filePath:args.saved});
      AIDock.prototype.open=async({pipe,token,root})=>{
        const sdk=path.join(root,"node_modules/@modelcontextprotocol/sdk/dist/cjs/client");
        const {Client}=req(path.join(sdk,"index.js"));
        const {StdioClientTransport}=req(path.join(sdk,"stdio.js"));
        const client=new Client({name:"Folio QA",version:"1.0.0"});
        const transport=new StdioClientTransport({command:process.execPath,
          args:[app.isPackaged ? path.join(root,"stdio.cjs") : args.bridge],stderr:"pipe",
          env:{ELECTRON_RUN_AS_NODE:"1",NODE_PATH:path.join(root,"node_modules"),
            FOLIO_MCP_PIPE:pipe,FOLIO_MCP_TOKEN:token}});
        globalThis.testClient=client;
        await client.connect(transport);
        return true;
      };
    },{saved,host:path.resolve("ai-host.cjs"),bridge:path.resolve("integrations/chatbox/stdio.cjs")});
    await page.evaluate(()=>window.desktop.aiOpen());
    console.log("SDK connected");
    const tools=await app.evaluate(async()=> (await globalThis.testClient.listTools()).tools);
    for(const name of ["folio_review","folio_review_add","folio_paragraphs","folio_replace_text"])
      assert(tools.find(t=>t.name===name)?.outputSchema,name);
    const guide=await app.evaluate(async()=> {
      const c=globalThis.testClient, resources=await c.listResources();
      return (await c.readResource({uri:resources.resources[0].uri})).contents[0].text;
    });
    assert(JSON.parse(guide));
    const call=async(name,args,expectedError=false)=>{
      const reply=await app.evaluate(async(_,{name,args})=>globalThis.testClient.callTool({name,arguments:args}),{name,args});
      console.log("Tool",name,reply.isError?"declined":"completed");
      if(expectedError) {assert(reply.isError,JSON.stringify(reply).slice(0,350));return reply.content[0].text;}
      assert(!reply.isError,reply.content?.[0]?.text);
      if(name==="folio_fonts")return JSON.parse(reply.content[0].text);
      assert.deepEqual(JSON.parse(reply.content[0].text),reply.structuredContent);
      return reply.structuredContent;
    };
    const image=async args=>{
      const reply=await app.evaluate(async(_,args)=>globalThis.testClient.callTool({name:"folio_render",arguments:args}),args);
      assert.ok(!reply.isError,reply.content[0].text);
      assert.equal(reply.content[1].mimeType,"image/png");
      const info=JSON.parse(reply.content[0].text),png=Buffer.from(reply.content[1].data,"base64");
      assert.deepEqual([info.width,info.height],[png.readUInt32BE(16),png.readUInt32BE(20)]);
      return info;
    };
    const matrices=[[.5,0,0,-.5,15,700],[0,.5,.5,0,15,21],[-.5,0,0,.5,540,21],[0,-.5,-.5,0,540,700]];
    for (const [i,expected] of matrices.entries()) {
      const rendered=await image({page:i+3,dpi:72});
      assert.deepEqual(rendered.imageToPdf,expected);
    }
    const clip=await image({page:4,dpi:144,region:[.25,.2,.5,.4]});
    assert.deepEqual(clip.imageToPdf,[0,.25,.25,0,120,190.75]);
    console.log("PASS MCP rotated full and clipped pixel-to-PDF mappings with crop and UserUnit");
    const review=await call("folio_review",{page:2});
    assert.equal(review.rows.length,1);
    const comment={replyTo:review.rows[0].id,text:"Checked\u2028in review\u2029第二段 😀"};
    await call("folio_review_add",{revision:review.revision,items:[comment]});
    await call("folio_review_add",{revision:review.revision,items:[comment]},true);
    const all=await call("folio_review",{page:2});
    assert.equal(all.rows.length,2);
    assert.equal(all.rows.find(r=>r.draft).text,comment.text);
    const get=query=>call("folio_paragraphs",{page:2,query});
    const rows=await get("Route A");
    assert.equal(rows.total,1);
    const args={page:2,revision:rows.revision,changes:[{id:rows.items[0].id,before:"Route A",after:"Route B"}]};
    assert.match(await call("folio_replace_text",args,true),/occurrence/);
    args.changes[0].occurrence=2;
    approve=false;
    await call("folio_replace_text",{...args,apply:true},true);
    approve=true;
    const preview=await call("folio_replace_text",args);
    assert(!preview.applied);
    assert.equal(preview.revision,rows.revision);
    assert.equal((await get("Route B")).total,0);
    const first=await call("folio_replace_text",{...args,apply:true});
    assert(first.applied);
    await call("folio_replace_text",{...args,apply:true},true);
    const result=await get("Route B");
    assert.equal(first.preview[0].currentId,result.items[0].id);
    assert.equal(result.items[0].text,"Route A / Route B");
    assert(result.items[0].edited);
    const next=await get("Reference");
    const changes=[
      {id:result.items[0].id,before:"Route B",after:"Route C"},
      {id:next.items[0].id,before:"1234",after:"9182"},
    ];
    await call("folio_replace_text",{page:2,revision:next.revision,changes,apply:true});
    assert.equal((await get("Route C")).total,1);
    assert.equal((await get("9182")).total,1);
    const count=()=>page.evaluate(async()=>(await import("./app.mjs")).S.nativeEdits.length);
    assert.equal(await count(),2);
    await page.keyboard.press("Control+z");
    await page.waitForFunction(async()=>(await import("./app.mjs")).S.nativeEdits.length===1);
    assert.equal((await get("Route B")).total,1);
    assert.equal((await get("9182")).total,0);
    await page.keyboard.press("Control+y");
    await page.waitForFunction(async()=>(await import("./app.mjs")).S.nativeEdits.length===2);
    await page.waitForFunction(async()=>!(await import("./app.mjs")).S.busy);
    // Font and text tools share draft models. Neither may duplicate the
    // original source, lose a previous replacement, or bypass stale revisions.
    const fonts=await call("folio_fonts",{action:"paragraphs",page:2});
    const route=fonts.paragraphs.find(p=>p.text.includes("Route C"));
    assert(route?.edited);
    const state=()=>page.evaluate(async()=>(await import("./app.mjs")).S.nativeEdits.map(e=>
      [e.id,e.model.text,e.model.size,e.model.fontKey]));
    const prior=await state();
    const applyFont={action:"apply",page:2,revision:fonts.revision,
      options:{paragraphId:route.id,fontKey:"builtin-latin",size:13,frame:{width:240,height:36}}};
    await call("folio_fonts",{...applyFont,revision:rows.revision},true);
    await call("folio_fonts",{...applyFont,options:{...applyFont.options,frame:{width:0}}},true);
    assert.deepEqual(await state(),prior);
    const changed=await call("folio_fonts",applyFont);
    assert(changed.applied);
    const afterFont=await state();
    assert.equal(afterFont.length,2);
    assert.deepEqual(afterFont.map(e=>e.slice(0,2)),prior.map(e=>e.slice(0,2)));
    assert.equal(afterFont.find(e=>e[1].includes("Route C"))[2],13);
    await call("folio_fonts",applyFont,true);
    await page.keyboard.press("Control+z");
    await page.waitForFunction(async()=>(await import("./app.mjs")).S.nativeEdits.find(e=>e.model.text.includes("Route C"))?.model.size!==13);
    assert.deepEqual(await state(),prior);
    await page.keyboard.press("Control+y");
    await page.waitForFunction(async()=>(await import("./app.mjs")).S.nativeEdits.find(e=>e.model.text.includes("Route C"))?.model.size===13);
    assert.deepEqual(await state(),afterFont);
    const afterRows=await get("Route C");
    await call("folio_replace_text",{page:2,revision:afterRows.revision,
      changes:[{id:afterRows.items[0].id,before:"Route C",after:"Route D"}],apply:true});
    const again=await state();
    assert.equal(again.length,2);
    assert.deepEqual(again.find(e=>e[1].includes("Route D")).slice(2),[13,changed.fontKey]);
    const last=await call("folio_fonts",{action:"paragraphs",page:2});
    assert.equal(last.paragraphs.filter(p=>p.text.includes("Route D")).length,1);
    assert.equal(changed.currentId,afterRows.items[0].id);
    console.log("PASS repeated text, font and text edits share a single live paragraph");
    console.log("Saving after redo");
    await page.keyboard.press("Control+Shift+s");
    await page.waitForFunction(()=>document.querySelector("#doc-name").textContent==="edited.pdf");
    const text=JSON.parse(execFileSync(python,["-c","import fitz,sys,json;print(json.dumps([p.get_text() for p in fitz.open(sys.argv[1])]))",saved],{encoding:"utf8",windowsHide:true}));
    assert.match(text[0],/Route A \/ Route A/);
    assert.match(text[0],/1234/);
    assert.match(text[1],/Route A \/ Route D/);
    assert.match(text[1],/9182/);
    assert.doesNotMatch(text[1],/1234|Route B|Route C/);
    const after=new PdfEngine();
    await after.open(new Uint8Array(fs.readFileSync(saved)));
    const comments=after.comments().rows;
    assert.equal(comments.length,3);
    assert.equal(comments.find(r=>r.isReply).text,comment.text);
    assert.equal(comments.find(r=>r.isReply).parent,comments.find(r=>r.text==="Check the route").ref);
    await capture("mcp-saved.png");
    assert.deepEqual(h.errors,[]);
    console.log("MCP SDK, resources, structured output, revision, rejection, preview, re-edit, undo/redo, saved text and reply passed");
  } finally {
    await app.evaluate(async()=>globalThis.testClient?.close()).catch(()=>{});
    await h.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
