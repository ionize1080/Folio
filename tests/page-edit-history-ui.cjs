const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const audit = require('./ui-audit-support.cjs');

(async () => {
  const h = await audit('page-edit-history');
  const { app, page } = h;
  try {
    await h.openPDF('docs/examples/Folio-Demo.pdf');
    await page.evaluate(async () => {
      window.editHistoryState = (await import('./app.mjs')).S;
    });
    await page.locator('[data-action=flow-edit]').first().click();
    await page.locator('.page-edit-hit[aria-label="01 Project overview"]').click();
    const input = page.locator('.page-edit-input');
    await page.waitForFunction(() => {
      const field = document.querySelector('.page-edit-input');
      return field?.value && !field.disabled;
    });
    const edited = '01 Project2 overview';
    await input.fill(edited);

    // The toolbar preserves textarea focus for range formatting. Escape must
    // dismiss the visible panel without triggering the textarea's Cancel.
    const format = page.locator('#pe-more');
    const font = page.locator('#pe-font');
    await format.click();
    await page.keyboard.press('Escape');
    assert(await page.locator('.pe-properties').isHidden());
    assert(await page.evaluate(() => window.editHistoryState.flowDraftDirty));
    assert.equal(await input.inputValue(), edited);
    await format.click();
    await font.click();
    assert.equal(await format.getAttribute('aria-expanded'), 'false');
    assert.equal(await font.getAttribute('aria-expanded'), 'true');
    await page.locator('#pe-font-search').press('Escape');
    assert.equal(await font.getAttribute('aria-expanded'), 'false');
    assert(await font.evaluate(e => e === document.activeElement));

    await input.press('Control+z');
    await page.waitForFunction(() => !window.editHistoryState.flowDraftDirty);
    // Keep the visual restoration in flight while Redo and Done complete.
    // Editing and the PDF fragment still use the real desktop workers.
    await app.evaluate(({ ipcMain }) => {
      const gate = new Promise(resolve => { globalThis.releaseHistoryPreview = resolve; });
      const native = ipcMain._invokeHandlers.get('native');
      ipcMain.removeHandler('native');
      ipcMain.handle('native', async (event, request) => {
        const result = await native(event, request);
        if (request.command === 'flow-background' &&
            request.edits.some(e => e.model?.text === '')) await gate;
        return result;
      });
    });
    await input.press('Control+y');
    assert.equal(await input.inputValue(), edited);
    await page.locator('#pe-done').click();
    await page.locator('.page-edit-bar').waitFor({ state: 'detached', timeout: 60000 });
    const saved = await page.evaluate(() => window.editHistoryState.nativeEdits.map(e => ({
      text: e.model?.text,
      fragmentLength: e.fragment?.length,
    })));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].text, edited);
    assert(saved[0].fragmentLength > 0);
    await app.evaluate(() => globalThis.releaseHistoryPreview());

    await page.locator('[data-action=flow-edit]').first().click();
    await page.locator(`.page-edit-hit[aria-label="${edited}"]`).click();
    await page.waitForFunction(text => {
      const field = document.querySelector('.page-edit-input');
      return field?.value === text && !field.disabled;
    }, edited);
    await input.press('Control+End');
    await input.press('Shift+ArrowLeft');
    const selectedInk = page.locator('.page-edit-marks rect');
    await selectedInk.first().waitFor({state:'attached'});
    assert.equal(await selectedInk.first().evaluate(rect => getComputedStyle(rect).stroke), 'none');
    const scale = await page.evaluate(() => window.editHistoryState.scale);
    await page.locator('[data-action=zoom-in]').first().click();
    await page.waitForFunction(old => window.editHistoryState.scale > old, scale);
    await h.frames();
    assert.deepEqual(await input.evaluate(field => [
      field === document.activeElement, field.selectionStart, field.selectionEnd,
    ]), [true, edited.length - 1, edited.length]);
    const zoomPicker = page.locator('#zoom');
    await zoomPicker.click();
    await zoomPicker.getByRole('option', { name:'125%', exact:true }).click();
    await h.frames();
    assert.equal(await zoomPicker.inputValue(), '1.25');
    assert.deepEqual(await input.evaluate(field => [
      field === document.activeElement, field.selectionStart, field.selectionEnd,
    ]), [true, edited.length - 1, edited.length]);
    await page.keyboard.insertText('W');
    const shortcutText = edited.slice(0, -1) + 'W';
    assert.equal(await input.inputValue(), shortcutText);
    const output = path.join(h.out, `saved-${Date.now()}.pdf`);
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, output);
    await input.press('Control+s');
    await page.waitForFunction(() => {
      const s = window.editHistoryState;
      return s.lastSaveMetrics && !s.dirty && !s.busy;
    }, null, { timeout: 60000 });
    assert.equal(fs.readFileSync(output).subarray(0, 5).toString(), '%PDF-');
    assert.equal(await page.evaluate(() => window.editHistoryState.nativeEdits[0].model.text), shortcutText);

    await page.locator(`.page-edit-hit[aria-label="${shortcutText}"]`).click();
    await page.waitForFunction(text => {
      const field = document.querySelector('.page-edit-input');
      return field?.value === text && !field.disabled;
    }, shortcutText);
    await input.press('Control+End');
    await page.keyboard.insertText('2');
    const pageNumber = page.locator('#page-number');
    await pageNumber.fill('3');
    await pageNumber.press('Enter');
    await page.waitForFunction(() => window.editHistoryState.page === 3 && !window.editHistoryState.flowEdit);
    assert.equal(await page.evaluate(() => window.editHistoryState.nativeEdits[0].model.text), shortcutText + '2');
    assert.deepEqual(h.errors, []);
    console.log('PASS editor panel dismissal, immediate redo commit, zoom focus, active shortcut save, and page navigation');
  } finally {
    await app.evaluate(() => globalThis.releaseHistoryPreview?.()).catch(() => {});
    await h.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
