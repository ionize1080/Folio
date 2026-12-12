import test from 'node:test';
import assert from 'node:assert/strict';
import { navigationMatches } from '../src/command-palette.mjs';
import { bindings, conflicts, keyChord } from '../src/shortcuts.mjs';
import { toolGroups } from '../src/tool-library.mjs';
import { en, zhHant } from '../src/locales/catalog.mjs';
import { makeNode, validate } from '../src/model.mjs';

test('command palette distinguishes commands, page numbers and outline searches', () => {
  for (const input of ['', 'open', '123abc', '-1', '5.5', '2e1', '0x12', 'page 4']) {
    assert.equal(navigationMatches(input, [], 24), null, input);
  }
  for (const input of ['0', '000', '25', '9'.repeat(400)]) {
    assert.deepEqual(navigationMatches(input, [], 24), [], input);
  }
  assert.deepEqual(navigationMatches(' 001 ', [], 24), [{ page: 1 }]);
  assert.deepEqual(navigationMatches('24', [], 24), [{ page: 24 }]);
  assert.deepEqual(navigationMatches('#24', [], 24), []);
});

test('only bookmarks with a local destination match, preserving order, identity and literal titles', () => {
  const first = makeNode('Folio <b>中文</b> [1]', 1);
  const external = { ...makeNode('Folio 中文'), target: { kind: 'preserve', page: null } };
  const last = makeNode('中文 FOLIO #24', 4);
  last.target.kind = 'preserve';
  const nodes = validate([first, external, makeNode('中文', 3), last], 4);
  const before = structuredClone(nodes);
  const hits = navigationMatches(' # 中  fOLio  ', nodes, 4);
  assert.deepEqual(hits, [{ page: 1, node: first }, { page: 4, node: last }]);
  assert.equal(hits[0].node, first);
  assert.deepEqual(navigationMatches('#[1]', nodes, 4), hits.slice(0, 1));
  assert.deepEqual(navigationMatches('##24', nodes, 4), hits.slice(1));
  assert.deepEqual(navigationMatches('#', [external], 4), []);
  assert.deepEqual(nodes, before);
});

test('outline search stops reading when the requested window is full', () => {
  const nodes = Array.from({ length: 61 }, (_, i) => makeNode('Row ' + i, 1));
  nodes.length = 100_000;
  Object.defineProperty(nodes, 61, { get() { assert.fail('scanned beyond the lookahead row'); } });
  assert.equal(navigationMatches('#', nodes, 1).length, 60);
  assert.equal(navigationMatches('#', nodes, 1, 61).at(-1).node, nodes[60]);
  assert.equal(navigationMatches('#row', nodes, 1, 1)[0].node, nodes[0]);
});

test('tool groups use unique command IDs and localized headings', () => {
  const ids = toolGroups.flatMap(([, , group]) => group);
  assert.equal(new Set(ids).size, ids.length);
  for (const [name, symbol, group] of toolGroups) {
    assert.ok(symbol && group.length && en[name] && zhHant[name], name);
    assert.doesNotMatch(en[name], /\p{Script=Han}/u);
  }
});

test('focus reading has a customizable global shortcut and no default conflicts', () => {
  const [, , chord, scope] = bindings.find(([name]) => name === 'focus-reading');
  assert.equal(chord, keyChord({ key: 'F8' }));
  assert.equal(scope, 'global');
  assert.deepEqual(conflicts({}), []);
  assert.ok(conflicts({ 'focus-reading': 'Ctrl+O' }).length);
});
