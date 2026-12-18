import test from "node:test";
import assert from "node:assert/strict";
import {readBookmarkControl as read} from "../src/bookmark-control.mjs";
import {resolveXMLNames} from "../src/bookmark-xml.mjs";
import {pairData} from "../src/bookmark-pairs.mjs";

test("control files preserve groups, quoting, style, page shifts and all four separators",()=>{
  for(const [separator,s] of Object.entries({comma:",",semicolon:";",tab:"\t",space:" "})){
    const line=(...fields)=>fields.join(s);
    const {nodes:n,bad,skipped}=read("\ufeffGroup\r\n  "+
      line('"A, ""B""; 3"',"10","+2","BoLd","Close","#18aCd2","FitWidth")+"\n\n    "+
      line("第二章","4","-1","Italic","green","ActualSize")+"\r"+line("End","3","FitVisible"),{separator});
    assert.equal(bad+skipped,0);
    assert.deepEqual(n.map(m=>m.parent),[null,n[0].id,n[1].id,null]);
    assert.deepEqual(n.map(m=>m.target.page),[undefined,12,3,3]);
    assert.equal(n[1].title,'A, "B"; 3');
    assert.deepEqual([n[1].bold,n[1].open,n[1].color],[true,false,"#18acd2"]);
    assert.deepEqual([n[2].italic,n[2].color,n[2].target.args],[true,"#00ff00",[null,null,1]]);
    assert.deepEqual(n.map(m=>m.target.mode),[undefined,"FitH","XYZ","FitBH"]);
  }
});

test("view coordinates switch from left/right/top/bottom to PDF order and preserve nulls and zero",()=>{
  const data=read(["XYZ","Fit","FitH","FitV","FitR","FitB","FitBH","FitBV"].map(mode=>
    mode+",2,{"+mode+", 0, 400, 560, 20, 0}").join("\n")+
    "\nNull,1,{/XYZ; -32768.0; NULL; 0; NULL; 1.5}\nBraces {in title,1");
  assert.equal(data.skipped,0);
  assert.deepEqual(data.nodes.map(n=>n.target.args),[[0,560,0],[],[560],[0],[0,20,400,560],[],[560],[0],
    [null,0,1.5],[null,null,null]]);
});

test("labels and names resolve only to one matching view and batch copies use direct jumps",()=>{
  const d=read("A,plabel:iv\nB,plabel:1\nC,@Appendix A\nD,@conflict\nE,plabel:ii,file://another.pdf",
    {labels:["iv","1","1","ii"]});
  resolveXMLNames(d,[{name:"Appendix A",page:4,mode:"Fit",args:[]},
    {name:"conflict",page:1,mode:"Fit",args:[]},{name:"conflict",page:2,mode:"Fit",args:[]}]);
  assert.deepEqual(d.skippedAt,[1,3,4]);
  assert.deepEqual(d.nodes.map(n=>n.target.page),[1,undefined,4,undefined,undefined]);
  assert.deepEqual(pairData(d).items.map(i=>i[2]),[1,null,4,null,null]);
  assert.equal(read("N,plabel:1",{labels:false}).skipped,1);
});

test("external candidates are opt-in and mixed or unknown actions retain only a heading",()=>{
  const d=read(["A,uri:https://example.org/x","B,4,file://data/Report.pdf,NewWindowNo",
    "C,@Summary,file://extra.pdf,NewWindowYes","D,uri:report.pdf#page=22",
    "E,uri:report.pdf#notes","F,file://tool.exe","G,1,menu:Print","H,file://../report.pdf",
    "I,https://example.org/,jscript:ignored","J,2,unknown","K,2,{XYZ;0;0;0;0;-1}",
    "L,1,{FitR;10;5;20;0;0}","M,1,@elsewhere","N,0","O,4,+2,-1"].join("\n"));
  assert.equal(d.nodes.every(n=>n.target.kind==="none"),true);
  assert.equal(d.skipped,d.nodes.length);
  assert.deepEqual(d.links.map(x=>x.index),[0,1,2,3,4]);
  assert.equal(d.links[1].target.remote.newWindow,false);
  assert.equal(d.links[2].target.remote.newWindow,true);
  assert.equal(d.links[3].target.remote.destination.page,22);
  assert.equal(d.references.length,0);
  assert.throws(()=>read("X",{separator:"constructor"}));
  assert.throws(()=>read("A,4,{XYZ;"));
  assert.throws(()=>read('"unclosed,2'));
  assert.throws(()=>read("A".repeat(32769)));
});
