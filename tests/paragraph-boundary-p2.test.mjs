import test from 'node:test';
import assert from 'node:assert/strict';
import { paragraphCandidates } from '../src/flow-model.mjs';
const row=(i,text,left,right,base,fontName='宋体')=>({index:i,type:'text',flowEditable:true,text,size:12,fontName,matrix:[1,0,0,1,left,base],bounds:[left,base-2,right,base+10]});
test('short numbered heading remains separate from indented body',()=>{
 const r=paragraphCandidates([row(0,'7、政策风险',40,115,700),row(1,'2015 年国务院发布有关政策要求',64,500,680),row(2,'其余正文在下一视觉行继续',40,450,660)],800);
 assert.equal(r.length,2);assert.equal(r[0].text,'7、政策风险');assert.match(r[1].text,/下一视觉行/);
});
test('ordinary visual wrapping stays in one paragraph',()=>{
 const r=paragraphCandidates([row(0,'这是普通正文的第一行',40,480,700),row(1,'接续上一行的正文内容。',40,470,682)],800);
 assert.equal(r.length,1);
});


test('an extensible delimiter from the next equation stays outside a wrapped paragraph',()=>{
 const body=row(0,'∂G(T, s, X, k, v)Λds',271,374,507,'CMMI10');
 const tall={...row(1,'[',248,254,490,'CMEX10'),bounds:[251,461,254,490.5],outlineInferred:true};
 const op={...row(2,'∫',255,264,487,'MathExt'),bounds:[255,464,264,487]};
 const parts=paragraphCandidates([body,tall,op],842);
 const owners=parts.map(p=>p.sources.map(s=>s.index));
 assert.deepEqual(owners,[[0],[1],[2]]);
 assert.equal(parts[0].text,body.text);
 assert.ok(parts.every(p=>!p.text.includes('\n')));
 // Ordinary inline punctuation, even with an inferred map, still belongs to the line.
 const small={...row(3,'[',374,378,507,'Regular'),outlineInferred:true};
 const inline=paragraphCandidates([body,small],842);
 assert.equal(inline.length,1);
 assert.deepEqual(inline[0].sources.map(s=>s.index),[0,3]);
});
