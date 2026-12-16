import test from "node:test";
import assert from "node:assert/strict";
import {makeNode,validate} from "../src/model.mjs";
import {PdfEngine} from "../src/pdf-core.mjs";
import {PDFDocument,PDFName,PDFString,PDFHexString,PDFNull} from "../src/vendor/pdf-lib.js";
import {destinationNames} from "../src/named-destinations.mjs";
import {targetPlan,headingPlan,fromDestinations,groupedEntries,sectionRanges,bookmarkPageOrder,
        scopedBookmarks,structureHeadings,defaultBookmark} from "../src/bookmark-navigation.mjs";
const N=PDFName.of;
async function fixture() {
  const pdf=await PDFDocument.create(), c=pdf.context;
  const [a,b,d]=[pdf.addPage(),pdf.addPage(),pdf.addPage()];
  const array=c.obj([b.ref,N("XYZ"),PDFNull,730,1.25]);
  const leaf=c.register(c.obj({Names:[PDFString.of("Alpha"),array,PDFString.of("Same"),c.obj({D:[d.ref,N("FitH"),600]})]}));
  pdf.catalog.set(N("Names"),c.register(c.obj({Dests:c.register(c.obj({Kids:[leaf]})),
    EmbeddedFiles:c.obj({Names:[PDFString.of("data"),c.obj({Type:"Filespec",F:PDFString.of("data.txt")})]})})));
  pdf.catalog.set(N("Dests"),c.obj({Same:[a.ref,N("Fit")]}));
  const first=c.register(c.obj({Title:PDFString.of("Legacy"),Dest:N("Same")}));
  const second=c.register(c.obj({Title:PDFString.of("Modern"),Dest:PDFString.of("Same")}));
  const chain=c.register(c.obj({Title:PDFString.of("Chain"), A:{S:"GoTo",D:array,Next:{S:"Named",N:"NextPage"}}}));
  c.lookup(first).set(N("Next"),second);
  c.lookup(second).set(N("Next"),chain);
  pdf.catalog.set(N("Outlines"),c.register(c.obj({Type:"Outlines",First:first,Last:chain,Count:3})));
  return pdf.save();
}
test("name and byte-string lookups stay distinct through a 3-level tree, editing, undo and direct links",async()=>{
  const p=new PdfEngine(),{nodes}=await p.open(await fixture());
  assert.deepEqual(nodes.map(n=>n.target.page),[1,3,2]);
  const list=Array.from({length:4101},(_,i)=>makeNode(i===0?"Alpha":(i%3?"章节":"A")+i%9,i%3+1));
  list[1].target={kind:"dest",page:3,mode:"FitR",args:[5,10,300,400]};
  const initial=[...nodes,...list];
  const plan=targetPlan(initial,initial,"name",p.destinations());
  assert.equal(plan.skipped,3);
  const proposed=plan.apply();
  assert.equal(proposed[3].target.named,"Alpha (2)");
  const output=await p.save({nodes:proposed,incrementalResult:true});
  p.commitSave({sha256:"original"});
  const saved=new PdfEngine(),loaded=await saved.open(output.bytes);
  assert.equal(loaded.nodes.length,initial.length);
  assert.deepEqual(loaded.nodes.slice(0,3).map(n=>n.target.page),[1,3,2]);
  assert(loaded.nodes[2].target.hasNext);
  assert.equal(loaded.nodes[4].target.mode,"FitR");
  assert.deepEqual(loaded.nodes[4].target.args,[5,10,300,400]);
  const {entries,names}=destinationNames(saved);
  assert.equal(entries.length,list.length+2);
  for(let i=1;i<entries.length;i++) assert(Buffer.compare(entries[i-1].bytes,entries[i].bytes)<0);
  const tree=names.lookup(N("Dests"));
  assert.equal(tree.get(N("Limits")),undefined);
  assert.equal(tree.lookup(N("Kids")).lookup(0).lookup(N("Limits")).size(),2);
  assert.equal(names.lookup(N("EmbeddedFiles")).lookup(N("Names")).lookup(0).decodeText(),"data");
  assert.equal(loaded.nodes.at(-1).target.named,proposed.at(-1).target.named);
  assert(saved.sources.get(loaded.nodes[4].sourceRef).lookup(N("Dest")) instanceof PDFHexString);
  // After reopening, conversion removes /Dest strings but leaves named
  // targets usable for any existing link annotations referring to them.
  const direct=targetPlan(loaded.nodes,loaded.nodes,"direct").apply();
  const again=new PdfEngine(),reopened=await again.open(await saved.save({nodes:direct}));
  assert.equal(reopened.nodes[4].target.named,undefined);
  assert.equal(reopened.nodes[2].target.hasNext,true);
  assert.equal(again.destinations().length,entries.length);
  const restored=new PdfEngine(),undo=await restored.open(await p.save({nodes}));
  assert.equal(restored.destinations().length,2);
  assert.deepEqual(undo.nodes.map(n=>n.target.page),[1,3,2]);
});
test("do not repoint an existing target or discard an external action during conversion",async()=>{
  const p=new PdfEngine(),{nodes}=await p.open(await fixture());
  const bad=makeNode("Other",1);bad.target.named="Alpha";
  await assert.rejects(p.save({nodes:[bad]}),/同名目标/);
  const external=makeNode("Web");external.target={kind:"preserve",external:true,actionType:"URI"};
  assert.equal(targetPlan([external],[external],"direct").rows.length,0);
  const out=targetPlan(nodes,[nodes[2]],"clear").apply();
  const read=new PdfEngine(),v=await read.open(await p.save({nodes:out}));
  const edited=read.sources.get(v.nodes[2].sourceRef);
  assert(!edited.has(N("Dest")) && !edited.has(N("A")));
  assert.equal(v.nodes[2].target.kind,"none");
  assert.equal(v.nodes[0].target.page,1);
});
test("section printing and physical sorting keep front matter, child ranges and duplicate starts",()=>{
  const a=makeNode("Third",9),b=makeNode("First",3),c=makeNode("Second",6);
  const x=makeNode("Y",5,b.id),y=makeNode("X",3,b.id);
  const nodes=[a,b,x,y,c,makeNode("Same",6)];
  const range=(ids,whole=true)=>sectionRanges(nodes,new Set(ids),12,whole);
  assert.equal(range([b.id]),"3-5");
  assert.equal(range([b.id,x.id,a.id]),"3-5,9-12");
  assert.equal(range([b.id,x.id,a.id],false),"3,5,9");
  assert.equal(range([y.id]),"3-4");
  assert.equal(range([c.id]),"6-8");
  assert.equal(range([nodes[5].id]),"6-8");
  const order=bookmarkPageOrder(nodes,12);
  assert.deepEqual(order.pages,[1,2,9,10,11,12,3,4,5,6,7,8]);
  assert.equal(order.duplicates,1);
  assert.deepEqual(bookmarkPageOrder(nodes,12,2).pages,[1,2,5,3,4,6,7,8,9,10,11,12]);
});
test("number, remove leading numbers, group and filter a subtree without changing the source",()=>{
  const a=makeNode("第一章 甲",1),b=makeNode("1.2 乙",2,a.id),c=makeNode("2024年度",3,a.id);
  const nodes=[a,b,c];
  const branch=scopedBookmarks(nodes,"branch",new Set([a.id]),2);
  assert.equal(branch.length,2);
  const numbered=headingPlan(nodes,branch,"number").apply();
  assert.deepEqual(numbered.map(n=>n.title),["第一章 甲","1.1 乙","1.2 2024年度"]);
  assert.deepEqual(headingPlan(numbered,numbered,"strip").apply().map(n=>n.title),["甲","乙","2024年度"]);
  assert.equal(a.title,"第一章 甲");
  const rows=nodes.map(n=>({title:n.title,target:n.target,author:"Artist"}));
  const groups=groupedEntries(rows,"author");
  assert.equal(validate(groups,3).length,4);
  assert(groups.slice(1).every(n=>n.parent===groups[0].id));
  assert.equal(fromDestinations([{...a.target,name:"D"},{name:"Bad"}],3).length,1);
});
test("structured headings use marked content IDs, nested spans, fallback text and reading order",async()=>{
  const fonts={transform:[12,0,0,12,42,596],height:12};
  const doc={getPage:async page=>({
    getStructTree:async()=>({role:"Root",children:[
      {role:"P",children:[]},
      page===1?{role:"H1",children:[{role:"Span",children:[{type:"content",id:"p1R_mcid2"}]}]}:
        {role:"H2",alt:"第二节",children:[]},
    ]}),
    getTextContent:async options=>{
      assert.ok(options.includeMarkedContent);
      return {items:[
        {str:"Body"}, {type:"beginMarkedContentProps",id:"p1R_mcid2"},
        {str:"Part",hasEOL:true,...fonts},{type:"beginMarkedContent"},{str:"One",...fonts},
        {type:"endMarkedContent"},{type:"endMarkedContent"},{str:"Other text"},
      ]};
    }
  })};
  const nodes=await structureHeadings(doc,[1,2]);
  assert.deepEqual(nodes.map(n=>n.title),["Part One","第二节"]);
  assert.deepEqual(nodes[0].target.args,[42,613,null]);
  assert.equal(nodes[1].parent,nodes[0].id);
  assert.deepEqual(await structureHeadings(doc,[1,2],()=>false),[]);
});
test("bookmark creation preserves view offsets, style and explicit zoom choices",()=>{
  for(const [zoom,mode,args] of [
    ["FitH","FitH",[72]],["FitV","FitV",[37]],["Fit","Fit",[]],["current","XYZ",[37,72,2.125]],
    ["actual","XYZ",[37,72,1]],["inherit","XYZ",[37,72,null]],
  ]) {
    const settings={bookmarkZoom:zoom,bookmarkStyle:true,bookmarkColor:"#556677",bookmarkBold:true,bookmarkItalic:false};
    const n=defaultBookmark(makeNode("A"),settings,[37,72],2.125);
    assert.deepEqual(n.target,{kind:"dest",mode,page:1,args});
    assert.equal(n.color,settings.bookmarkColor);assert.ok(n.bold&&!n.italic);
  }
});

async function withTargets(pdf,entries) {
  const c=pdf.context, root=c.obj({Type:"Outlines",Count:entries.length}), parent=c.register(root);
  const refs=entries.map((entry,i)=>c.register(c.obj({Title:PDFString.of("Item "+i),Parent:parent,...entry})));
  refs.forEach((ref,i)=>{
    if(i) c.lookup(ref).set(N("Prev"),refs[i-1]);
    if(i+1<refs.length) c.lookup(ref).set(N("Next"),refs[i+1]);
  });
  root.set(N("First"),refs[0]);
  root.set(N("Last"),refs.at(-1));
  pdf.catalog.set(N("Outlines"),parent);
  return pdf.save();
}

test("structure destinations search page content in order, prefer valid SD and fall back to D", async()=>{
  const pdf=await PDFDocument.create(), c=pdf.context;
  const [p1,p2,p3]=[pdf.addPage(),pdf.addPage(),pdf.addPage()];
  const empty=c.register(c.obj({Type:"StructElem",S:"P",K:[]}));
  const cycle=c.register(c.obj({Type:"StructElem",S:"P"}));
  c.lookup(cycle).set(N("K"),c.obj([cycle,empty]));
  const leaf=c.register(c.obj({Type:"StructElem",S:"H1",Pg:p3.ref,K:0}));
  const group=c.register(c.obj({Type:"StructElem",S:"Sect",Pg:p1.ref,K:[cycle,empty,leaf]}));
  const obj=c.register(c.obj({Type:"Annot",P:p2.ref}));
  const linked=c.register(c.obj({Type:"StructElem",S:"Link",K:{Type:"OBJR",Obj:obj}}));
  const mark=c.register(c.obj({Type:"StructElem",S:"P",Pg:p1.ref,K:[{Type:"MCR",Pg:p2.ref,MCID:9}]}));
  const D=[p1.ref,N("Fit")], SD=[group,N("FitH"),208];
  pdf.catalog.set(N("Dests"),c.obj({Chap:{D,SD}}));
  const input=await withTargets(pdf,[
    {Dest:SD},{A:{S:"GoTo",D,SD}},{Dest:N("Chap")},
    {Dest:[linked,N("Fit")]},{Dest:[mark,N("Fit")]},{Dest:[cycle,N("Fit")]},
    {A:{S:"GoTo",D:[p2.ref,N("Fit")],SD:[p3.ref,N("Fit")]}},
    {A:{S:"GoToR",F:PDFString.of("other.pdf"),D:[0,N("Fit")],SD:[PDFString.of("ID"),N("Fit")]}}
  ]);
  const engine=new PdfEngine(), {nodes}=await engine.open(input);
  assert.deepEqual(nodes.map(n=>n.target.page),[3,3,3,2,2,1,2,undefined]);
  assert.equal(nodes[2].target.named,"Chap");
  assert.deepEqual(nodes[1].target.args,[208]);
  assert(nodes[7].target.external);
  nodes[1].title="Edited heading";
  const saved=new PdfEngine(), reread=await saved.open(await engine.save({nodes}));
  assert.deepEqual(reread.nodes.map(n=>n.target.page),nodes.map(n=>n.target.page));
  for(const i of [1,6,7])assert(saved.sources.get(reread.nodes[i].sourceRef).lookup(N("A")).has(N("SD")));
});

test("a name and two byte strings with identical display names retain three independent destinations",async()=>{
  const pdf=await PDFDocument.create(), c=pdf.context;
  const [p1,p2,p3]=[pdf.addPage(),pdf.addPage(),pdf.addPage()];
  const plain=PDFString.of("A"),unicode=PDFHexString.fromText("A");
  pdf.catalog.set(N("Dests"),c.obj({A:[p1.ref,N("Fit")]}));
  pdf.catalog.set(N("Names"),c.obj({Dests:{Names:[plain,[p2.ref,N("Fit")],unicode,[p3.ref,N("Fit")]]}}));
  const raw=await withTargets(pdf,[{Dest:N("A")},{Dest:PDFHexString.of("41")},{Dest:unicode}]);
  const engine=new PdfEngine(),{nodes}=await engine.open(raw);
  assert.deepEqual(nodes.map(n=>n.target.page),[1,2,3]);
  const list=fromDestinations(engine.destinations({includeAliases:true}),3);
  assert.deepEqual(list.map(n=>n.target.page),[1,2,3]);
  const extra=makeNode("Bookmark",2);extra.target.named="New";
  const check=new PdfEngine(),reread=await check.open(await engine.save({nodes:[...nodes,extra]}));
  assert.deepEqual(reread.nodes.map(n=>n.target.page),[1,2,3,2]);
  assert.deepEqual(destinationNames(check).entries.map(e=>[...e.bytes]),[[65],[78,101,119],[254,255,0,65]]);
});

test("bad local destinations are preserved on title edits and can be explicitly cleared",async()=>{
  const pdf=await PDFDocument.create(),c=pdf.context,pg=pdf.addPage();
  const dest=(mode,...args)=>({Dest:[pg.ref,N(mode),...args]});
  pdf.catalog.set(N("Dests"),c.obj({Circle:N("Circle")}));
  const raw=await withTargets(pdf,[
    {Dest:N("Unresolved")},{Dest:N("Circle")},dest("constructor"),dest("toString"),dest("FitR",0,0,1,PDFNull),
    dest("FitR",1,2,0,1),dest("XYZ",10,20,-1),dest("FitH",PDFString.of("30")),
    dest("XYZ",PDFNull,8,0),{}
  ]);
  const e=new PdfEngine(),{nodes}=await e.open(raw);
  assert(nodes.slice(0,8).every(n=>n.target.kind==="preserve" && n.target.page==null));
  assert.equal(nodes[8].target.page,1);
  assert.equal(nodes[9].target.kind,"none");
  nodes[0].title="Still unresolved";
  const next=new PdfEngine(), reread=await next.open(await e.save({nodes}));
  assert.equal(next.sources.get(reread.nodes[0].sourceRef).get(N("Dest")).decodeText(),"Unresolved");
  const plan=targetPlan(reread.nodes,[...reread.nodes.slice(0,8),reread.nodes[9]],"clear");
  assert.equal(plan.skipped,1);
  const output=await new PdfEngine().open(await next.save({nodes:plan.apply()}));
  assert(output.nodes.slice(0,8).every(n=>n.target.kind==="none"));
  assert.equal(output.nodes[8].target.page,1);
  const invalid=makeNode("Invalid",1);
  invalid.target={kind:"dest",page:1,mode:["Fit"],args:[]};
  assert.throws(()=>validate([invalid],1),/跳转模式/);
});
