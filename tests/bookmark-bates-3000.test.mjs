import test from "node:test";
import assert from "node:assert/strict";
import { batesScanner,batesSuggestions,batesTitle,applyBates } from "../src/bookmark-bates.mjs";
import { makeNode } from "../src/model.mjs";

const line=(text,y=755,x=480)=>({text,left:x,top:y,right:x+86,bottom:y+14,width:600,height:800,source:"PDF"});

test("Bates candidate matching uses page geometry, literal affixes, NFKC and exact digit counts",()=>{
  const lines=[line("ABC-000113"),line("ACME—０００１１７",36),line("ACME-000114",400),
    line("ACME-000123",740,40),line("ACME-0011"),line("ACME-000117",50)];
  const get=opts=>batesScanner(opts)(lines).map(v=>v.value);
  assert.deepEqual(get({}),["ABC-000113","ACME-000117","ACME-000123"]);
  assert.deepEqual(get({side:"right",prefix:"ACME-"}),["ACME-000117"]);
  assert.deepEqual(get({region:"bottom",prefix:"acme"}),["ACME-000123"]);
  assert.deepEqual(get({region:"all",side:"right",prefix:"ACME"}),["ACME-000117","ACME-000114"]);
  assert.deepEqual(get({region:"bottom",digits:4,side:"right"}),["ABC-000113","ACME-0011"]);
  const special=batesScanner({prefix:"Ex.[1]+",suffix:"-A"});
  assert.deepEqual(special([line("Ex.[1]+000012-A, EX-2000002-A")]).map(v=>v.value),["Ex.[1]+000012-A"]);
  assert.deepEqual(batesScanner({region:"labels"})([{text:"A000014 0005360"}]).map(v=>v.value),["A000014","0005360"]);
  assert.throws(()=>batesScanner({digits:0}),/位数/);
  assert.throws(()=>batesScanner({margin:51}),/范围/);
});

test("only supported series auto-select and ambiguous, repeated, low OCR and isolated matches need review",()=>{
  const scan=batesScanner(), data=new Map();
  const entries=["CASE-000101","CASE-000102  INC-003589","REF-000073","Data","ABC-001000 ABC-003000",
    "CASE-000101","000000000000000000101","000000000000000000102"];
  for (const [i,s] of entries.entries())data.set(i+1,scan([line(s)]));
  data.set(9,batesScanner({prefix:"case"})([{...line("CASE-000109"),source:"OCR",confidence:.62}]));
  data.set(10,batesScanner({region:"labels"})([{text:"卷-000234"}]));
  const result=batesSuggestions(data);
  assert.equal(result.get(1).reason,"repeated");
  assert.equal(result.get(2).value,"CASE-000102");assert.equal(result.get(2).safe,true);
  assert.equal(result.get(3).reason,"single");assert.equal(result.get(4).reason,"empty");
  assert.equal(result.get(5).reason,"ambiguous");assert.equal(result.get(5).value,"");
  assert.equal(result.get(7).safe,true);assert.equal(result.get(8).safe,true);
  assert.equal(result.get(9).reason,"ocr");assert.equal(result.get(9).safe,false);
  assert.equal(result.get(10).value,"卷-000234");assert.equal(result.get(10).safe,true);
});

test("templates keep literal title text, avoid repeated prefixes and preserve named targets and action chains",()=>{
  const title="A $& {label}";
  const pattern="{title} [{bates}] · {page} / {label}";
  const after=batesTitle(title,"EX-000120",3,"iii",pattern);
  assert.equal(after,"A $& {label} [EX-000120] · 3 / iii");
  assert.equal(batesTitle(after,"EX-000120",3,"iii",pattern),after);
  assert.notEqual(batesTitle("0001209","000120",3,"iii",pattern),"0001209");
  assert.throws(()=>batesTitle(title,"X",1,null,"{title}"),/bates/);
  const nodes=[1,1,2,3,4,5].map(n=>makeNode("p"+n,n));
  nodes[2].target.hasNext=true;nodes[3].target.named="Old";
  const original=structuredClone(nodes);
  const rows=nodes.map((node,i)=>({node,after:"after "+i,code:["One","One","Chain","Three","Reserved","One"][i],checked:true}));
  const result=applyBates(nodes,rows,[{name:"Reserved"}]);
  assert.equal(result.created,1);assert.equal(result.kept,4);
  assert.deepEqual(result.nodes.map(n=>n.target.named),["One","One",undefined,"Old",undefined,undefined]);
  assert.ok(result.nodes[2].target.hasNext);
  assert.deepEqual(nodes,original);
  assert.equal(applyBates(nodes,rows).created,0);
});


test("complex serials keep their literal prefix and suffix without matching pieces of a URL, decimal or range",()=>{
  const scan=batesScanner();
  const data=new Map([1,2].map(i=>[i,scan([
    line("A-[1]+012430"+i+"-R"),line("https://site.example/content/012430"+i),
    line("12.123456"),line("000123-000567"),line("123456.25"),line("INT-123456-A-4"),
    line("key=12345678&date=20260000"),line("CASE-123456/A"),
  ])]));
  const s=batesSuggestions(data);
  assert.deepEqual(s.get(1).options,["A-[1]+0124301-R"]);
  assert.equal(s.get(2).safe,true);
  const other=batesSuggestions(new Map([[1,scan([line("A-123456-R")])],[2,scan([line("A-123457-S")])]]));
  assert.equal(other.get(1).safe,false);
  assert.equal(batesTitle("Name","\u200b",2,null,"{bates}"),"");
});