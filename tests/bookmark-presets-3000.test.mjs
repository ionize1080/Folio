import test from "node:test";
import assert from "node:assert/strict";
import {presetTitle,presetValues,readPresets,savePresets,formatPreset,validatePreset} from "../src/bookmark-presets.mjs";

test("templates expand once with physical and logical page context, prefer a selected page",async()=>{
  const S={name:"Guide.pdf",info:{pageCount:3},page:1,labels:["i","iii","1"],
    pdf:{getPage:async page=>{
      assert.equal(page,2);
      return {getTextContent:async()=>({items:[{str:" ",hasEOL:true},{str:"Book "},{str:"II",hasEOL:true},{str:"End"}]})};
    }}};
  const v=await presetValues(S,{page:2,text:"  {text}  \n \t IV "},true);
  assert.equal(presetTitle("{filename} / {label} / {page}/{pages} {text} {selection}",v),
    "Guide / iii / 2/3 Book II {text} IV");
  assert.equal(presetTitle("{{page}} {label} {missing}",v),"{page} iii {missing}");
  assert.equal(presetTitle("{text}",await presetValues(S,null,false)),"");
});

test("preset JSON is data, with no arbitrary actions or selected page contents",()=>{
  const item=validatePreset({title:"  {text}  ",style:"both",zoom:"FitH",color:"#12aB5F",action:"Launch",page:7});
  const raw=savePresets([item]);
  assert.deepEqual(readPresets("\ufeff"+raw),[{title:"{text}",style:"both",zoom:"FitH",color:"#12ab5f",where:"after"}]);
  assert.deepEqual(formatPreset({},item),{bold:true,italic:true,color:"#12ab5f"});
  assert.deepEqual(formatPreset({bold:true},validatePreset({title:"Title",style:"plain"})),{bold:false,italic:false});
  for(const p of [null,{title:" "},{title:"x\nx"},{title:"x",color:"red"},{title:"x",zoom:"javascript"},
    {title:"a",where:"replace"},{title:"x".repeat(1025)}])assert.throws(()=>validatePreset(p));
  assert.throws(()=>savePresets(Array(201).fill(item)));
  assert.throws(()=>readPresets('{"format":"folio-bookmark-presets","version":2,"presets":[]}'));
});
