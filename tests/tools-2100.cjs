// Exercise the real menu, native bridge and save dialog with disposable files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./ui-audit-support.cjs');

async function run() {
  let h = await harness('tools-2100');
  let {page, app} = h;
  const {out} = h;
  page.setDefaultTimeout(30000);
  const $ = selector => page.locator(selector).first();
  const menu = async action => {
    await $('#ribbon-tab-export').click();
    await $('[data-ribbon-command=document-utilities]').click();
    await $('[data-utility-action="'+action+'"]').click();
    await page.waitForFunction(() => !document.querySelector('.document-tools [data-run]').disabled);
  };
  const close = () => $('.document-tools [data-close]').click();
  const reopen = async file => {
    assert.deepEqual(h.errors, []);
    await h.close();
    h = await harness('tools-2100');
    ({page, app} = h);
    page.setDefaultTimeout(30000);
    await h.openPDF(file);
    await page.locator('.document-tab.active').filter({hasText:path.basename(file)}).waitFor();
    await $('#busy').waitFor({state:'hidden'});
  };
  const field = key => $('.document-tools [data-key="'+key+'"]');
  const save = async name => {
    const file = path.join(out, name);
    await app.evaluate(({dialog}, filePath) => {
      dialog.showSaveDialog = async () => ({canceled:false, filePath});
    }, file);
    await $('.document-tools [data-run]').click();
    await page.waitForFunction(() => !document.querySelector('.document-tools [data-run]').disabled);
    assert.equal(await $('.document-tools [data-status]').innerText(), '结果已保存');
    assert.ok(fs.statSync(file).size > 50);
    await close();
    return file;
  };
  try {
    await h.openPDF('docs/examples/Folio-Demo.pdf');
    await menu('create-form');
    await field('type').selectOption('checkbox');
    await field('name').fill('Final review');
    assert.equal(await field('width').inputValue(), '18');
    const form = await save('form.pdf');
    await reopen(form);
    await menu('fill');
    const check = $('.document-tools input[data-form]');
    assert.equal(await check.getAttribute('type'), 'checkbox');
    assert.equal(await check.isChecked(), false);
    await check.check();
    const result = await save('reviewed.pdf');
    await reopen(result);
    await menu('fill');
    assert.equal(await $('.document-tools input[data-form]').isChecked(), true);
    if (process.env.FOLIO_AUDIT_OUT) await h.capture('checkbox.png');
    await close();
    await menu('export-images');
    await field('mode').selectOption('embedded');
    await field('pages').fill('4');
    assert.equal(await field('dpi').isVisible(), false);
    const archive = await save('artwork.zip');
    const bytes = fs.readFileSync(archive);
    assert.ok(bytes.includes(Buffer.from('manifest.json')));
    await $('#ribbon-tab-organize').click();
    await $('[data-ribbon-command=page-organizer]').click();
    await $('.organizer-page').waitFor();
    await $('.organizer-options:has([data-add-serial]) > summary').click();
    await $('[data-add-serial]').click();
    assert.equal(await $('[data-marks]').isChecked(), true);
    assert.equal(await $('[data-mark-text]').inputValue(), '{bates}');
    assert.ok(await $('[data-mark-digits]').isVisible());
    await $('[data-mark-kind]').selectOption('background');
    assert.equal(await $('[data-mark-digits]').isVisible(), false);
    assert.deepEqual(h.errors, []);
    console.log('Document tools passed');
  } finally {
    await h.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
