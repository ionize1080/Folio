// Optional arguments: PDF path, a paragraph's opening text, and a word in it.
// The default fixture is part of the repository. Never save over the source.
const assert = require('node:assert/strict');
const path = require('node:path');
const audit = require('./ui-audit-support.cjs');

(async () => {
  const [file = 'docs/examples/Folio-Demo.pdf', title = '01 Project overview',
    word = 'Project'] = process.argv.slice(2);
  const h = await audit('page-edit-selection-' + process.pid);
  const { page } = h;
  try {
    await h.openPDF(file);
    await page.evaluate(async () => { window.editState = (await import('./app.mjs')).S; });
    await page.locator('[data-action=flow-edit]').first().click();
    await page.locator('.page-edit-hit[aria-label^=' + JSON.stringify(title) + ']').first()
      .click({ timeout: 60000 });
    await page.waitForFunction(() => {
      const input = document.querySelector('.page-edit-input');
      return input?.value && !input.disabled && !document.querySelector('.pe-primary').inert;
    }, null, { timeout: 60000 });
    const input = page.locator('.page-edit-input');
    const text = await input.inputValue();
    const start = text.indexOf(word), end = start + word.length;
    assert(start >= 0 && word.length >= 2);
    const set = async (a, b, dir = 'forward') => {
      await input.evaluate((i, args) => i.setSelectionRange(...args), [a, b, dir]);
      await h.frames();
    };
    const range = () => input.evaluate(i => [i.selectionStart, i.selectionEnd, i.selectionDirection]);
    const ink = page.locator('.page-edit-marks rect');
    const vertical = (await page.locator('#pe-direction-badge').textContent()).includes('竖排');
    const point = async (n, fraction) => {
      await set(n, n + 1);
      const box = await ink.first().boundingBox();
      return vertical
        ? [box.x + box.width / 2, box.y + box.height * fraction]
        : [box.x + box.width * fraction, box.y + box.height / 2];
    };
    const left = await point(start, 0.25), right = await point(end - 1, 0.73);
    await page.mouse.click(...right);
    assert.deepEqual((await range()).slice(0, 2), [end, end]);
    await page.mouse.dblclick(...right);
    assert.deepEqual(await range(), [start, end, 'forward']);
    assert.equal(await ink.count(), 1);
    await page.mouse.click(...right, { clickCount: 3 });
    const [a, b] = await range();
    assert.equal(a, 0);
    assert(b >= end && (b === text.length || text[b] === '\n'));
    assert((await ink.count()) < b - a);
    await page.mouse.move(...right);
    await page.mouse.down();
    await page.mouse.move(...left, { steps: 10 });
    await page.mouse.up();
    assert.deepEqual(await range(), [start, end, 'backward']);
    await set(start + 1, end, 'backward');
    await page.keyboard.down('Shift');
    await page.mouse.click(...left);
    await page.keyboard.up('Shift');
    assert.deepEqual(await range(), [start, end, 'backward']);
    await page.keyboard.insertText('Test');
    await input.press('Control+z');
    assert.deepEqual(await range(), [start, end, 'backward']);
    assert.equal(await input.inputValue(), text);
    // Formatting only the middle A exposes an ambiguous common prefix.
    await input.fill('AAAB');
    await set(1, 2);
    await input.press('Control+b');
    const changed = await page.locator('#pe-bold').getAttribute('aria-pressed');
    await set(0, 2);
    assert.equal(await page.locator('#pe-bold').getAttribute('aria-pressed'), 'mixed');
    await set(0, 1);
    await input.press('Delete');
    assert.equal(await input.inputValue(), 'AAB');
    const firstBold = await page.evaluate(() => {
      const { model } = window.editState.flowEdit.draft();
      return !!(model.runs[0]?.bold ?? model.bold);
    });
    assert.equal(String(firstBold), changed);
    await input.press('Control+z');
    assert.equal(await input.inputValue(), 'AAAB');
    await input.evaluate(i => i.dispatchEvent(new InputEvent('beforeinput', { cancelable: true })));
    await input.press('Control+y');
    assert.equal(await input.inputValue(), 'AAB');
    await page.locator('#pe-cancel').click();
    assert.equal(await page.evaluate(() => window.editState.flowDraftDirty), false);
    assert.deepEqual(h.errors, []);
    console.log('PASS', path.basename(file), 'word, paragraph, drag, Shift, undo, mixed style and repeated letters');
  } catch (error) {
    await page.screenshot({ path: path.join(h.out, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await h.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
