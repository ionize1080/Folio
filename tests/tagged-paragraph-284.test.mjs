import assert from 'node:assert/strict';
import test from 'node:test';
import {pageCandidates} from '../src/flow-page-model.mjs';
import {sourceStyles} from '../src/flow-style.mjs';

test('a tagged RTL source without separate glyph positions retains only its verified text', () => {
  const text = 'لاعب', source = {index: 0, text, size: 12, matrix: [1, 0, 0, 1, 50, 30]};
  for (const [value, direction, tagged, verified] of [
    [text, 'rtl', true, true], [text, 'ltr', true, false],
    [text, 'rtl', false, false], [text + 'ب', 'rtl', true, false],
  ]) {
    const model = {text: value, direction, sources: [{index: 0}]};
    sourceStyles(model, [{...source, structureParagraph: tagged ? 0 : null}]);
    assert.equal(model.taggedSourceText, verified ? text : undefined);
    assert.equal(model.originalLayout, undefined);
  }
});

test('editable runs on either side of a raised footnote retain measured column width', () => {
  const row = (index, text, x, y, right, size, extra) => ({
    index, text, type: 'text', size, flowEditable: true, editable: true,
    signature: String(index), fontKey: 'test', fontName: 'Regular',
    matrix: [1, 0, 0, 1, x, 800 - y], bounds: [x, 798 - y, right, 808 - y], ...extra,
  });
  const rows = [
    row(0, 'First part of the tagged paragraph', 40, 100, 235, 10, {structureOwner: 0, structureParagraph: 0}),
    row(1, '1', 236, 97, 240, 6, {}),
    row(2, 'Remaining part of the same paragraph.', 40, 116, 248, 10, {structureOwner: 0, structureParagraph: 1}),
    row(3, 'Independent paragraph.', 310, 100, 480, 10, {structureOwner: 1, structureParagraph: 2}),
  ];
  const models = pageCandidates(rows, 600, 800).map(c => c.model);
  const before = models.find(m => m.text === rows[0].text);
  assert.deepEqual(before.sources.map(s => s.index), [0]);
  assert.equal(before.frame.x + before.frame.width, 248);
  assert.ok(models.some(m => m.text === '1' && m.sources.length === 1));
});

test('an overlapping Arabic accent uses its letter’s column on a full-width line', () => {
  const objects = [];
  const add = (text, x, right, y, extra = {}) => {
    const index = objects.length;
    objects.push({index, text, type: 'text', size: 11, flowEditable: true, editable: true,
      signature: String(index), fontKey:'test', fontName:'Regular',
      matrix:[1,0,0,1,x,800-y], bounds:[x,798-y,right,808-y], ...extra});
    return index;
  };
  for (const y of [48, 64, 80]) {
    add('Left column', 40, 196, y);
    add('Right column', 248, 426, y);
  }
  const tagged = {structureParagraph: 1, structureOwner: 1};
  add('ب', 72, 140, 96, tagged);
  const mark = add('\u0651', 146, 149, 92, {...tagged, rtlBase:objects.length+1});
  const base = add('ك', 140, 151, 96, {...tagged, rtlMark:mark});
  add('لم', 151, 340, 96, tagged);
  add('د', 401, 412, 136, tagged);
  const models = pageCandidates(objects, 600, 800).map(c => c.model);
  const owners = models.filter(m => m.sources.some(s => s.index===mark || s.index===base));
  assert.equal(owners.length, 1);
  assert.ok(owners[0].text.includes('ك\u0651'));
  const indices = owners[0].sources.map(s => s.index);
  assert.equal(indices[indices.indexOf(base) + 1], mark);
  assert.equal(objects[mark].matrix[5], 708);
});

test('a short free line has correction room, without reaching a neighbour or crossing a clip', () => {
  const line = {index:0, text:'Original paragraph', type:'text', size:16, flowEditable:true, editable:true,
    signature:'a', fontKey:'test', fontName:'Regular', matrix:[1,0,0,1,32,549], bounds:[32,546,164,561]};
  const edge = (...objects) => {
    const {frame} = pageCandidates(objects,460,640)[0].model;
    return frame.x + frame.width;
  };
  assert.equal(edge(line), 164 + 132 * 0.12);
  assert.equal(edge({...line,clipBounds:[[0,0,164,640]]}),164);
  const clipped={...line,clipBounds:[[0,0,250,640],[29,540,173,570]]};
  assert.equal(edge(clipped),173);
  // The logical line box extends beyond this clip, down to the next row.
  assert.equal(edge(clipped,{index:1,type:'path',bounds:[161,532,187,537]}),173);
  assert.equal(edge(clipped,{index:1,type:'path',bounds:[171,530,172,565]}),169);
  assert.equal(edge({...line,clipBounds:[null]}),164);
  assert.equal(edge({...line,clipBounds:[[0,0,NaN,640]]}),164);
  assert.equal(edge({...line,clipBounds:[[42,0,195,640]]}),164);
  assert.equal(edge(line,{index:1,type:'path',bounds:[171,530,172,565]}),169);
  assert.equal(edge(line,{index:1,type:'image',bounds:[158,530,220,565]}),164);
});
