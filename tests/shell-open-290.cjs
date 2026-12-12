// Pass local copies of three or more documents, or use the bundled demo.
const assert = require('node:assert/strict');
const { _electron } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');
(async () => {
  fs.mkdirSync('tests/output',{recursive:true});
  const out = fs.mkdtempSync(path.resolve('tests/output/shell-open-'));
  const exe = process.env.FOLIO_EXE || require('electron');
  let files = process.argv.slice(2).map(p => path.resolve(p));
  if (!files.length) files = ['测试 01.pdf','技术文档 二.pdf','Last PDF.pdf'].map(name => {
    const file = path.join(out, name);
    fs.copyFileSync('docs/examples/Folio-Demo.pdf', file);
    return file;
  });
  assert(files.length >= 3);
  const base = process.env.FOLIO_EXE ? [] : [path.resolve('.')];
  const env = {...process.env, FOLIO_TEST_BACKGROUND:'1', FOLIO_TEST_PROFILE:path.join(out,'profile'),
    FOLIO_CHATBOX_PROFILE:path.join(out,'chat')};
  const app = await _electron.launch({executablePath:exe,args:[...base, files[0]],env,timeout:60000});
  try {
    const page = await app.firstWindow();
    const ready = count => page.waitForFunction(async n => {
      const state = await window.desktop?.tabsState?.();
      return state?.documents.length === n && !state.documents.some(d => d.loading);
    }, count, {timeout:90000});
    await ready(1);
    const start = Date.now();
    const forward = file => new Promise((resolve, reject) => {
      const child = spawn(exe, [...base,file],{env,windowsHide:true,stdio:'ignore',timeout:20000});
      child.on('error',reject);
      child.on('exit',code=> code===0 ? resolve() : reject(Error('secondary process exited with '+code)));
    });
    await Promise.all(files.slice(1).map(forward));
    await ready(files.length);
    const elapsed = Date.now() - start;
    const state = await page.evaluate(() => window.desktop.tabsState());
    assert.deepEqual(state.documents.map(d=>d.name).sort(),files.map(p=>path.basename(p)).sort());
    await forward(files[0]);
    await page.waitForFunction(async () => {
      const state = await window.desktop.tabsState();
      return state.activeDocumentId === state.documents[0].documentId;
    },null,{timeout:10000});
    assert.equal((await page.evaluate(()=>window.desktop.tabsState())).documents.length,files.length);
    console.log(JSON.stringify({files:files.length,forwardedMs:elapsed,reused:true}));
  } finally { await app.evaluate(({app})=>app.exit(0)).catch(()=>{}); }
})().catch(e=>{ console.error(e); process.exitCode=1; });
