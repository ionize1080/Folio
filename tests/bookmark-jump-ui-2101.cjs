// Live Electron verification of bookmark jump accuracy, single active-section
// highlight, clean single-bar selection style, and Smart TOC modal cleanup.
const assert = require('node:assert/strict');
const harness = require('./ui-audit-support.cjs');

(async () => {
  const h = await harness('bookmark-jump-ui-2101');
  const { page, errors } = h;
  try {
    await h.openPDF('docs/examples/Folio-Demo.pdf');
    await page.locator('#busy').waitFor({ state: 'hidden' });

    const report = await page.evaluate(async () => {
      const { S, surface, commit } = await import('./app.mjs');
      const { makeNode } = await import('./model.mjs');
      const p2 = await S.pdf.getPage(2);
      const [vx0, vy0, vx1, vy1] = p2.view;

      // Create 4 bookmarks on page 2 (mirroring a yearbook page with multiple tables/headings)
      const bTop = makeNode('2-1 Top Section', 2);
      bTop.target = { kind: 'dest', page: 2, mode: 'XYZ', args: [null, vy1 + 200, 0] }; // out-of-bounds Y + zoom=0
      const bMid = makeNode('2-2 Mid Section', 2);
      bMid.target = { kind: 'dest', page: 2, mode: 'XYZ', args: [vx0 + 40, (vy0 + vy1) / 2, null] };
      const bNull = makeNode('2-3 Null Top', 2);
      bNull.target = { kind: 'dest', page: 2, mode: 'XYZ', args: [null, null, null] };
      const bFit = makeNode('2-4 Fit Only', 2);
      bFit.target = { kind: 'dest', page: 2, mode: 'Fit', args: [] };

      commit([bTop, bMid, bNull, bFit]);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

      // Put viewer in "width" mode first and scroll halfway down page 1
      await surface.zoom('width');
      surface.scrollTop = 260;
      await surface.update();

      const clickRow = async id => {
        const el = document.querySelector(`.tree-row[data-id="${id}"]`);
        el.click();
        await new Promise(r => setTimeout(r, 150));
        await surface.update();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return el;
      };

      // 1. Out-of-bounds Y + zoom=0 must keep S.zoom === 'width' and clamp to >= b.y
      await clickRow(bTop.id);
      const box2 = surface.boxByPage.get(2);
      const afterTop = {
        zoom: S.zoom,
        page: S.page,
        scrollTop: surface.scrollTop,
        boxY: box2.y,
        currentCount: document.querySelectorAll('.tree-row[aria-current="page"]').length,
        selectedCount: document.querySelectorAll('.tree-row.selected').length,
        selectedStyle: (() => {
          const s = getComputedStyle(document.querySelector('.tree-row.selected'));
          return { bgImage: s.backgroundImage, shadow: s.boxShadow };
        })(),
      };

      // 2. Mid-section XYZ must scroll deeper than bTop and keep only 1 aria-current row
      await clickRow(bMid.id);
      const afterMid = {
        zoom: S.zoom,
        page: S.page,
        scrollTop: surface.scrollTop,
        currentId: document.querySelector('.tree-row[aria-current="page"]')?.dataset.id,
        currentCount: document.querySelectorAll('.tree-row[aria-current="page"]').length,
      };

      // 3. Null-top XYZ from page 1 scrolled down must NOT inherit old page's Y offset
      await surface.go(1);
      surface.scrollTop = 300;
      await surface.update();
      await clickRow(bNull.id);
      const afterNull = {
        zoom: S.zoom,
        page: S.page,
        scrollTop: surface.scrollTop,
        boxY: surface.boxByPage.get(2).y,
      };

      // 4. Smart TOC modal close must not leak .native-dialog or data-stage onto #modal
      document.querySelector('[data-action="smart-toc"]').click();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      document.querySelector('#modal-close').click();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const modalClean = {
        hasNative: document.querySelector('#modal').classList.contains('native-dialog'),
        hasSmart: document.querySelector('#modal').classList.contains('smart-toc-dialog'),
        stage: document.querySelector('#modal-body').dataset.stage ?? null,
      };

      return { afterTop, afterMid, afterNull, modalClean };
    });

    console.log(JSON.stringify(report));
    assert.equal(report.afterTop.zoom, 'width', 'XYZ zoom=0 must preserve width zoom mode');
    assert.equal(report.afterTop.page, 2);
    assert.ok(report.afterTop.scrollTop >= report.afterTop.boxY - 1, 'Out-of-bounds Y must not scroll above page top');
    assert.equal(report.afterTop.currentCount, 1, 'Only one bookmark on page 2 should carry aria-current');
    assert.equal(report.afterTop.selectedCount, 1);
    assert.equal(report.afterTop.selectedStyle.bgImage, 'none', 'No duplicate linear-gradient bar on selected row');
    assert.equal(report.afterTop.selectedStyle.shadow, 'none');

    assert.equal(report.afterMid.zoom, 'width');
    assert.equal(report.afterMid.page, 2);
    assert.ok(report.afterMid.scrollTop > report.afterTop.scrollTop + 100, 'Mid-section bookmark must scroll down to heading');
    assert.equal(report.afterMid.currentCount, 1);

    assert.equal(report.afterNull.zoom, 'width');
    assert.equal(report.afterNull.page, 2);
    assert.ok(Math.abs(report.afterNull.scrollTop - report.afterNull.boxY) <= 2, 'Null top XYZ should land cleanly at page top');

    assert.deepEqual(report.modalClean, { hasNative: false, hasSmart: false, stage: null });
    assert.deepEqual(errors, []);
    console.log('PASS bookmark jump accuracy, single-highlight sidebar UI, and Smart TOC modal cleanup');
  } finally {
    await h.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
