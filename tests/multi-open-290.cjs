// Exercise real file reads, parser workers, first paints and Chrome tab switching.
// Optionally pass a set of local PDFs (first document, then the additional documents).
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const audit = require('./ui-audit-support.cjs');
(async () => {
  const args = process.argv.slice(2), split = args.includes('--split');
  const h = await audit('multi-open-' + (split ? 'split' : 'batch'));
  const {page, app, errors} = h;
  try {
    app.context().on('page', p => p.on('pageerror', e => errors.push(e.message)));
    let paths = args.filter(p => !p.startsWith('--')).map(p => path.resolve(p));
    if (!paths.length) paths = Array.from({length:5}, (_, i) => {
      const dest = path.join(h.out, 'fixture-' + i + '.pdf');
      fs.copyFileSync('docs/examples/Folio-Demo.pdf', dest);
      return dest;
    });
    assert(paths.length >= 3);
    const state = () => page.evaluate(() => window.desktop.tabsState());
    await page.evaluate(file => window.desktop.openDocumentPaths([file]), paths[0]);
    const first = await state();
    assert.equal(first.documents.length, 1);
    assert.equal(first.documents[0].loading, false);
    const times = await page.evaluate(async ({paths,split}) => {
      const t = performance.now(), elapsed = () => Math.round(performance.now() - t);
      const result = {tabs:null,ready:[],swaps:[]};
      let complete;
      const painted = new Promise(resolve => { complete = resolve; });
      const observer = new MutationObserver(() => {
        const nodes = [...document.querySelectorAll('.document-tab')];
        if (nodes.length === paths.length && result.tabs === null) result.tabs = elapsed();
        nodes.forEach((el,i) => {
          if (i && !el.classList.contains('loading')) result.ready[i-1] ??= elapsed();
        });
        if (nodes.length === paths.length && nodes.every(el => !el.classList.contains('loading'))) complete();
      });
      observer.observe(document.querySelector('.document-tabs'),{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
      const rest = paths.slice(1);
      const open = files => window.desktop.openDocumentPaths(files);
      await Promise.all((split ? rest.map(file => [file]) : [rest]).map(open));
      result.total = elapsed();
      // A main-process invoke reply may arrive before its last tabs-state
      // event reaches this now-inactive view. Observe that event too.
      let timer;
      await Promise.race([painted, new Promise(resolve => { timer = setTimeout(resolve,5000); })]);
      clearTimeout(timer);
      observer.disconnect();
      return result;
    }, {paths, split});
    const after = await state();
    assert.deepEqual(after.documents.map(d => d.name),paths.map(p => path.basename(p)));
    assert(after.documents.every(d => !d.loading));
    assert.equal(after.activeDocumentId,after.documents.at(-1).documentId);
    for (const d of [...after.documents,...after.documents].slice(0,12)) {
      const start = performance.now();
      await page.evaluate(id => window.desktop.tabSelect(id), d.documentId);
      assert.equal((await state()).activeDocumentId,d.documentId);
      times.swaps.push(Math.round(performance.now() - start));
    }
    const recent = await page.evaluate(() => window.desktop.recentFiles());
    const recorded = paths.filter(p => recent.some(r => r.path === p)).length;
    console.log(JSON.stringify({split,bytes:paths.map(p=>fs.statSync(p).size),...times,recorded}));
    assert.deepEqual(errors, []);
    if (!args.includes('--baseline')) {
      assert.equal(recorded, Math.min(12, paths.length));
      assert.notEqual(times.tabs,null);
      assert.equal(times.ready.length,paths.length-1);
      assert(times.ready.every(t => t > times.tabs),'all tab placeholders should precede the first finished open');
    }
  } finally { await h.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
