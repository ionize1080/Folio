import assert from "node:assert/strict";
import test from "node:test";
import {generateRules,defaultRules} from "../src/generation.mjs";
import {appendLine} from "../src/line-geometry.mjs";
import {insetFilter,pageInsets,sampleInset,headingFromSelection,
  ruleLevels,enabledHeadingRules} from "../src/heading-position.mjs";

const rule=(level,extra={})=>({...defaultRules[0],level,pattern:".+",...extra});
const line=(text,left,extra={})=>({text,left,top:40,bottom:58,right:left+120,
  width:500,height:800,x:left,y:756,page:1,...extra});

test("heading rules compare individual displayed margins including zero and one-sided limits",()=>{
  const l=line("Overview",0);
  assert.equal(insetFilter({insetMax:0})(l),true);
  assert.equal(insetFilter({insetMax:0})(line("Overview",.5)),false);
  assert.equal(insetFilter({insetUnit:"%",insetEdge:"right",insetMin:76,insetMax:76})(l),true);
  assert.equal(insetFilter({insetUnit:"%",insetEdge:"bottom",insetMin:93})(l),false);
  assert.equal(insetFilter({insetUnit:"mm",insetEdge:"top",insetMax:14.12})(l),true);
  assert.equal(insetFilter({insetMin:"",insetMax:""}),null);
  for(const bad of [{insetMin:"bad"},{insetMin:45,insetMax:44},{insetMax:1,insetEdge:"none"},{insetUnit:"pg",insetMin:0}])
    assert.throws(()=>insetFilter(bad));
});

test("a wrapped heading uses the first row and ignores hanging indents on later lines",()=>{
  const a=line("Introduction",50),b=line("and scope",80,{top:61,bottom:78});
  const joined=appendLine({...a,segments:[{...a,start:0,end:a.text.length}]},
    {...b,segments:[{...b,start:0,end:b.text.length}]});
  assert.deepEqual(pageInsets(joined),{left:50,top:40,right:330,bottom:742});
  const {nodes,diagnostics}=generateRules({lines:[joined,b],pageCount:1,rules:[rule(1,{insetMin:48,insetMax:52})]});
  assert.equal(nodes[0].title,"Introduction and scope");
  assert.equal(diagnostics.at(-1).reason,"标题位置超出范围");
});

test("selection resolves the matching physical run even with repeated names, subsets or ligatures",()=>{
  const sample=y=>line("Ofﬁce",10,{segments:[{start:0,end:5,font:"Heading"+y,
    text:"Ofﬁce",left:10,right:130,size:18,top:y,bottom:y+18}]});
  const rows=[sample(40),sample(310)];
  const selected=headingFromSelection(rows,"ffice",[24,309]);
  assert.equal(selected.font,"Heading310");
  assert.equal(headingFromSelection(rows,"another",[24,309]),null);
  assert.equal(headingFromSelection(rows,"Office",[24,130]),null);
  assert.deepEqual(sampleInset(selected,{}),{insetMin:8,insetMax:12,insetEdge:"left",insetUnit:"pt"});
  for(const edge of ["left","top","right","bottom"])
    for(const unit of ["pt","mm","%"])
      assert.ok(insetFilter(sampleInset(selected,{insetEdge:edge,insetUnit:unit}))(rows[1]));
});

test("disabled alternatives do not change their siblings' levels or the original preview indexes",()=>{
  const rules=[rule(1,{enabled:false}),rule(1,{sameLevel:true,insetMax:40}),
    rule(2,{enabled:false}),rule(2,{sameLevel:true,enabled:false}),
    rule(3,{insetMin:50,insetMax:70}),rule(3,{sameLevel:true,insetMin:80})];
  assert.deepEqual(ruleLevels(rules),[1,1,2,2,3,3]);
  const active=enabledHeadingRules(rules);
  assert.deepEqual(active.map(r=>[r.level,r.ruleIndex]),[[1,1],[2,4],[2,5]]);
  const lines=[line("A",30),line("B",55),line("C",85)];
  const out=generateRules({rules:active,lines,pageCount:1});
  assert.equal(out.nodes[1].parent,out.nodes[0].id);
  assert.equal(out.nodes[2].parent,out.nodes[0].id);
  assert.equal(out.nodes[2].origin.ruleIndex,5);
});
