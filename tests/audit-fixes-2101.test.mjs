import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PDFDocument, PDFName, PDFRef, PDFArray, PDFNumber, PDFNull } from '../src/vendor/pdf-lib.js';
import { PdfEngine } from '../src/pdf-core.mjs';
import { graftDocument } from '../src/incremental-pdf.mjs';
import { readSettings } from '../src/session-state.mjs';
import { adjustWhitespace } from '../src/changes.mjs';
import { pageMarks } from '../src/find-index.mjs';
import { clone, uid } from '../src/model.mjs';

const require = createRequire(import.meta.url);
const { publicAddress } = require('../bookmark-links.cjs');
const { readCreativeAsset } = require('../creative-studio.cjs');
const { ImageConfig } = require('../image-config.cjs');

test('writeOutlines deduplicates reused sourceRef after duplicating original bookmarks', async () => {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([400, 600]);
  const p2 = doc.addPage([400, 600]);
  const ctx = doc.context;
  const item = ctx.obj({
    Title: PDFName.of('Chapter1'),
    Dest: ctx.obj([p1.ref, PDFName.of('XYZ'), PDFNumber.of(0), PDFNumber.of(500), PDFNull]),
  });
  const itemRef = ctx.register(item);
  const root = ctx.obj({ Type: PDFName.of('Outlines'), First: itemRef, Last: itemRef, Count: PDFNumber.of(1) });
  const rootRef = ctx.register(root);
  item.set(PDFName.of('Parent'), rootRef);
  doc.catalog.set(PDFName.of('Outlines'), rootRef);
  const initialBytes = await doc.save();

  const engine = new PdfEngine();
  const opened = await engine.open(initialBytes);
  assert.equal(opened.nodes.length, 1);
  // Duplicate keeping sourceRef (mirrors duplicate/paste/split behavior)
  const dup = clone(opened.nodes[0]);
  dup.id = uid();
  dup.title = 'Chapter1 Copy';
  dup.target = { kind: 'dest', page: 2, mode: 'XYZ', args: [0, 400, null] };
  const saved = await engine.save({ nodes: [opened.nodes[0], dup], mode: 'compact' });

  const reopen = new PdfEngine();
  const after = await reopen.open(saved instanceof Uint8Array ? saved : saved.bytes);
  assert.equal(after.nodes.length, 2);
  assert.deepEqual(after.nodes.map(n => n.target.page), [1, 2]);
  assert.equal(reopen.warnings.length, 0);
});

test('parseDest accepts truncated trailing-null XYZ and ISO 32000-2 structure destinations', async () => {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([500, 700]);
  const p2 = doc.addPage([500, 700]);
  // CropBox larger than MediaBox should intersect MediaBox (ISO 32000-2 §14.11.2.1)
  p1.setCropBox(-50, -50, 700, 900);
  const ctx = doc.context;
  const structElem = ctx.obj({ Type: PDFName.of('StructElem'), S: PDFName.of('H1'), Pg: p2.ref });
  const structRef = ctx.register(structElem);

  const b1 = ctx.obj({ Title: 'TruncatedXYZ', Dest: ctx.obj([p1.ref, PDFName.of('XYZ'), PDFNumber.of(12), PDFNumber.of(600)]) });
  const b2 = ctx.obj({ Title: 'StructDest', Dest: ctx.obj([structRef, PDFName.of('FitH'), PDFNumber.of(420)]) });
  const r1 = ctx.register(b1), r2 = ctx.register(b2);
  const root = ctx.obj({ Type: PDFName.of('Outlines'), First: r1, Last: r2, Count: PDFNumber.of(2) });
  const rootRef = ctx.register(root);
  b1.set(PDFName.of('Parent'), rootRef); b1.set(PDFName.of('Next'), r2);
  b2.set(PDFName.of('Parent'), rootRef); b2.set(PDFName.of('Prev'), r1);
  doc.catalog.set(PDFName.of('Outlines'), rootRef);

  const engine = new PdfEngine();
  const info = await engine.open(await doc.save());
  assert.equal(info.pages[0].box.width, 500);
  assert.equal(info.pages[0].box.height, 700);
  assert.equal(info.nodes[0].target.page, 1);
  assert.equal(info.nodes[0].target.mode, 'XYZ');
  assert.deepEqual(info.nodes[0].target.args, [12, 600, null]);
  assert.equal(info.nodes[1].target.page, 2);
  assert.equal(info.nodes[1].target.mode, 'FitH');
  assert.deepEqual(info.nodes[1].target.args, [420]);
});

test('graftDocument treats dangling indirect references as PDFNull per ISO 32000-2 §7.3.10', async () => {
  const b0 = await PDFDocument.create(); b0.addPage([300, 400]);
  const s0 = await PDFDocument.create(); s0.addPage([300, 400]);
  const base = await PDFDocument.load(await b0.save());
  const source = await PDFDocument.load(await s0.save());
  source.getPages()[0].node.set(PDFName.of('FolioDanglingTest'), PDFRef.of(99999, 0));
  const grafted = await graftDocument(base, source);
  const p = grafted.doc.getPages()[0];
  assert.equal(p.node.dict.get(PDFName.of('FolioDanglingTest')), PDFNull);
});

test('PdfEngine.merge does not mutate the live document', async () => {
  const a = await PDFDocument.create(); a.addPage([300, 400]);
  const b = await PDFDocument.create(); b.addPage([300, 400]);
  const engine = new PdfEngine();
  await engine.open(await a.save());
  const merged = await engine.merge(await b.save());
  assert.equal((await PDFDocument.load(merged)).getPageCount(), 2);
  assert.equal(engine.doc.getPageCount(), 1);
});

test('readSettings persists saveMode and wheelLines', () => {
  const defaults = { saveMode: 'auto', wheelLines: 3 };
  const s = readSettings(defaults, JSON.stringify({ saveMode: 'compact', wheelLines: 8 }));
  assert.equal(s.saveMode, 'compact');
  assert.equal(s.wheelLines, 8);
  const clamped = readSettings(defaults, JSON.stringify({ saveMode: 'invalid', wheelLines: 999 }));
  assert.equal(clamped.saveMode, 'auto');
  assert.equal(clamped.wheelLines, 30);
});

test('adjustWhitespace supports 90-degree rotated XYZ bookmarks when y is null', () => {
  const nodes = [{
    id: '1', parent: null, title: 'Rot', open: true, bold: false, italic: false, color: '#000000',
    target: { kind: 'dest', page: 1, mode: 'XYZ', args: [100, null, null] },
  }];
  const pages = [{ box: { x: 0, y: 0, width: 500, height: 700 }, rotation: 90 }];
  const res = adjustWhitespace(nodes, new Set(['1']), { amount: 10, unit: 'pt', rotations: {} }, pages);
  assert.equal(res.skipped.length, 0);
  assert.equal(res.nodes[0].target.args[0], 90);
});

test('pageMarks does not duplicate runs on overlapping hits', () => {
  const entry = { boxes: new Float32Array([0, 0, 10, 10, 10, 0, 10, 10, 20, 0, 10, 10]) };
  const hits = [
    { page: 1, first: 0, last: 2, entry },
    { page: 1, first: 1, last: 1, entry },
  ];
  const marks = [...pageMarks(hits, null)];
  assert.equal(marks.length, 3);
});

test('publicAddress blocks non-compressed IPv6, NAT64, IPv4-mapped, bracketed IPv6 and CGNAT', () => {
  for (const ip of ['0:0:0:0:0:0:0:1', '0::1', '[::1]', '[fe80::1]', '::ffff:127.0.0.1', '64:ff9b::127.0.0.1', '100.64.0.1', '224.0.0.1']) {
    assert.equal(publicAddress(ip), false, `expected ${ip} to be blocked`);
  }
  assert.equal(publicAddress('93.184.216.34'), true);
  assert.equal(publicAddress('2606:2800:220:1:248:1893:25c8:1946'), true);
});

test('creative-studio blocks arbitrary non-asset extensions and image-config recovers from corrupt JSON', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-audit-'));
  try {
    const pem = path.join(tmp, 'secret.pem');
    await fs.writeFile(pem, 'PRIVATE KEY');
    await assert.rejects(() => readCreativeAsset(pem));

    const cfgDir = path.join(tmp, 'cfg');
    await fs.mkdir(cfgDir);
    await fs.writeFile(path.join(cfgDir, 'image-service.json'), '{broken json');
    const cfg = new ImageConfig(cfgDir, { isEncryptionAvailable: () => false });
    assert.equal(cfg.read().protocol, 'token-plan');
    assert.throws(() => cfg.save({ keyFile: pem }));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
