// Run from the repository root with node tests/workspace-290.cjs.
// Electron uses a fresh profile and disposable copies of the demo. No saves,
// external web requests, AI calls or OS file-picker interactions are needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./ui-audit-support.cjs');

async function run() {
  const h = await harness('workspace-290');
  const { page, app, out, frames, errors } = h;
  const $ = selector => page.locator(selector);
  const key = chord => page.keyboard.press(chord);
  const visible = selector => $(selector).waitFor({ state: 'visible' });
  const hidden = selector => $(selector).waitFor({ state: 'hidden' });
  const language = async lang => {
    await page.evaluate(async lang => (await import('./i18n.mjs')).setLanguage(lang), lang);
    await frames();
  };
  const waitPage = async target => {
    await page.waitForFunction(target => {
      const position = document.querySelector('#read-position');
      const output = document.querySelector('output[for=read-position]');
      return position.valueAsNumber === target && output.textContent === Math.round(target / +position.max * 100) + '%';
    }, target);
    assert.equal(await page.evaluate(async () => (await import('./app.mjs')).S.page), target);
    await frames();
  };
  const palette = async () => {
    await key('Control+Shift+P');
    await visible('#cmd-input:focus');
  };

  try {
    const profile = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(path.dirname(profile), out, 'never seed recents outside the test profile');
    const demo = fs.readFileSync('docs/examples/Folio-Demo.pdf');
    const files = ['Alpha.pdf', 'Beta.pdf'].map(name => {
      const file = path.join(profile, name);
      fs.writeFileSync(file, demo);
      return { name, path: file, dir: profile, size: demo.length };
    });
    fs.writeFileSync(path.join(profile, 'recent-files.json'), JSON.stringify(files));
    await page.reload();
    await visible('#recent-filter');
    await language('en');
    assert.equal(await $('.recent-open:visible').count(), 2);
    const filter = $('#recent-filter');
    await filter.fill('  ALpHa ');
    assert.deepEqual(await $('.recent-open:visible strong').allTextContents(), ['Alpha.pdf']);
    await filter.fill('missing');
    await visible('#recent-empty');
    assert.equal(await $('.recent-open:visible').count(), 0);
    await filter.fill(path.basename(profile).toUpperCase());
    assert.equal(await $('.recent-open:visible').count(), 2);
    await filter.fill('beta');
    await $('.recent-remove:visible').click();
    await visible('#recent-empty');
    await filter.fill('');
    assert.deepEqual(await $('.recent-open:visible strong').allTextContents(), ['Alpha.pdf']);
    console.log('PASS recent file filtering, empty state and removal');

    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => {
        dialog.testOpenCount++;
        return { canceled: true, filePaths: [] };
      };
      dialog.testOpenCount = 0;
    });
    for (const button of ['.start-actions', '#ribbon-home']) {
      await $(button + ' [data-action=open]').click();
      await frames();
    }
    assert.equal(await app.evaluate(({ dialog }) => dialog.testOpenCount), 2);
    assert.equal(await $('#ribbon-home [data-action=save]').isVisible(), false);
    await key('F8');
    assert.equal(await $('body.focus-reading').count(), 0);
    for (const button of ['.start-actions [data-command-palette]', '.command-trigger']) {
      await $(button).click();
      await visible('#cmd-input:focus');
      await $('#cmd-input').fill('save-as');
      assert.equal(await $('#cmd-list [role=option]').count(), 0);
      await key('Escape');
      await hidden('#cmd-input');
    }
    for (const [tool, control] of [
      ['office-import', '.assembly-dialog [data-run]'],
      ['document-assembly', '.assembly-dialog [data-merge]'],
      ['web-pdf', '.assembly-dialog [data-url]'],
      ['photo-studio', '.creative-dialog'],
      ['vector-studio', '.creative-dialog'],
      ['font-tools', '.font-tools-dialog'],
    ]) {
      const button = $('[data-start-tool="' + tool + '"]');
      await button.click();
      await visible(control);
      if (tool.endsWith('-studio')) {
        assert.ok((await $('.creative-dialog').innerText()).includes((await button.innerText()).trim()));
      }
      await key('Escape');
      await hidden('dialog[open]');
    }
    await $('.start-tools [data-action=recover-drafts]').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('No unsaved recovery drafts'));
    console.log('PASS start tools, recovery, canceled Open and palette availability');

    await $('[data-action=settings]').first().click();
    const prefs = $('#prefs-search');
    await prefs.fill('CACHE  disk');
    assert.deepEqual(await $('[data-pref-section]:visible').evaluateAll(es => es.map(e => e.dataset.prefSection)), ['performance']);
    assert.equal(await $('[data-pref-nav]:visible').count(), 1);
    await prefs.fill('missing-290-setting');
    await visible('.pref-empty');
    assert.equal(await $('[data-pref-section]:visible').count(), 0);
    await prefs.fill('');
    assert.equal(await $('[data-pref-section]:visible').count(), await $('[data-pref-nav]').count());
    await hidden('.pref-empty');
    await $('#modal-close').click();
    await hidden('#prefs-search');
    console.log('PASS settings filter, navigation and reset');

    await $('.recent-open').click();
    await $('.pdf-page .textLayer span').first().waitFor();
    await hidden('#welcome');
    await waitPage(1);
    await page.mouse.move(10, 10);
    await frames();
    await $('#ribbon-home').evaluate(el => Promise.allSettled(
      el.getAnimations({ subtree: true }).filter(a => a instanceof CSSTransition).map(a => a.finished),
    ).then(() => true));
    const styles = await page.evaluate(() => ['open', 'save'].map(action => {
      const button = document.querySelector('#ribbon-home [data-action="' + action + '"]');
      const style = getComputedStyle(button);
      return {
        visible: !!button.clientWidth && !button.disabled,
        primary: button.classList.contains('primary'),
        group: button.parentElement === document.querySelector('#ribbon-home [data-action=open]').parentElement,
        color: style.color, background: style.backgroundColor,
        height: style.height, font: style.fontSize, weight: style.fontWeight,
      };
    }));
    assert.ok(styles[0].visible && !styles[0].primary);
    assert.deepEqual(styles[1], styles[0], 'Save and Open have the same prominence');
    console.log('PASS Open and Save hierarchy');

    // Cover compact labels, full labels without icons and the full ribbon.
    for (const [width, height] of [[800, 550], [1080, 760], [1084, 760], [1440, 950]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
      await frames();
      for (const lang of ['zh-Hans', 'zh-Hant', 'en']) {
        await language(lang);
        const faults = await page.evaluate(({ lang, width }) => {
          const failures = [];
          if (Math.abs(innerWidth - width) > 3) failures.push('unexpected width ' + innerWidth);
          const check = (node, parent) => {
            const box = node.getBoundingClientRect();
            const bounds = parent.getBoundingClientRect();
            const label = node.dataset.ribbonCommand || node.id || node.dataset.action || node.className;
            if (lang === 'en' && /\p{Script=Han}/u.test(node.innerText + node.title + node.ariaLabel)) {
              failures.push('untranslated ' + label);
            }
            if (!box.width || !box.height || box.left < Math.max(0, bounds.left) - 1 ||
              box.right > Math.min(innerWidth, bounds.right) + 1 || box.top < bounds.top - 1 ||
              box.bottom > bounds.bottom + 1 || node.scrollWidth > node.clientWidth + 1 ||
              node.scrollHeight > node.clientHeight + 1) failures.push(label);
          };
          const row = document.querySelector('.ribbon-tab-row');
          const tabs = row.querySelectorAll('[role=tab]');
          if (tabs.length < 8) failures.push('missing categories');
          for (const tab of tabs) check(tab, row);
          for (const control of row.querySelectorAll('summary, .command-trigger, .ribbon-collapse')) check(control, row);
          for (const tab of tabs) {
            tab.click();
            const area = document.getElementById(tab.getAttribute('aria-controls'));
            const bar = area.closest('.toolbar');
            if (area.hidden || !bar.clientWidth || tab.getAttribute('aria-selected') !== 'true') failures.push(tab.id);
            if (bar.scrollWidth > bar.clientWidth + 1) failures.push(tab.id + ' overflow ' + (bar.scrollWidth - bar.clientWidth));
            for (const command of area.querySelectorAll('button')) {
              if (command.clientWidth) check(command, bar);
            }
          }
          tabs[0].click();
          return failures;
        }, { lang, width });
        assert.deepEqual(faults, [], lang + ' ' + width + 'px ribbon clipping: ' + faults.join(', '));
      }
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#toast')).opacity === '0');
      await h.capture('ribbon-en-' + width + '.png');
      await key('Control+Shift+K');
      await visible('.tool-library-search input:focus');
      await frames();
      assert.ok(await $('.more-tools-menu').evaluate(menu => {
        const r = menu.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      }), 'tool menu fits ' + width);
      await key('Escape');
      await hidden('.more-tools-menu');
    }
    console.log('PASS ribbon clipping, three languages and window widths');

    await $('#ribbon-tab-home').focus();
    await key('End');
    await visible('#ribbon-tab-export[aria-selected=true]:focus');
    await key('ArrowRight');
    await visible('#ribbon-tab-home[aria-selected=true]:focus');
    await key('Control+F1');
    await hidden('#ribbon-home');
    await key('Control+F1');
    await visible('#ribbon-home');

    await key('Control+Shift+K');
    const toolSearch = $('.tool-library-search input');
    await visible('.tool-library-search input:focus');
    const { toolGroups } = await import('../src/tool-library.mjs');
    const groups = await $('.tool-library-grid section').evaluateAll(sections =>
      sections.map(s => [...s.querySelectorAll('button')].map(b => b.id || b.dataset.action)));
    assert.deepEqual(groups, toolGroups.map(([, , ids]) => ids));
    await toolSearch.fill('missing-290-tool');
    await visible('.tool-library-empty');
    await toolSearch.fill('CONVERT web-pdf');
    assert.equal(await $('.tool-library-grid button:visible').count(), 1);
    await key('ArrowDown');
    await visible('#web-pdf:focus');
    await key('Enter');
    await visible('.assembly-dialog [data-url]');
    await key('Escape');
    await hidden('dialog[open]');
    await key('Control+Shift+K');
    await visible('.tool-library-search input:focus');
    await page.waitForFunction(() => document.querySelector('.tool-library-search input').value === '');
    await toolSearch.fill('font-tools');
    await key('Enter');
    await visible('.font-tools-dialog[open]');
    await key('Escape');
    await hidden('dialog[open]');
    console.log('PASS keyboard ribbon and tool filtering, selection and reset');

    await $('#canvas-host').focus();
    const visibility = () => page.evaluate(() =>
      ['.ribbon-tab-row', '.outline-panel', '.inspector'].map(s => !!document.querySelector(s).clientWidth));
    const panels = await visibility();
    await key('F8');
    await visible('body.focus-reading');
    assert.deepEqual(await visibility(), [false, false, false]);
    const focus = $('[data-action=focus-reading]');
    assert.equal(await focus.getAttribute('aria-pressed'), 'true');
    await palette();
    await key('Escape');
    await hidden('#cmd-input');
    assert.equal(await focus.getAttribute('aria-pressed'), 'true', 'first Escape dismisses only the palette');
    await key('Escape');
    await hidden('body.focus-reading');
    assert.deepEqual(await visibility(), panels);
    assert.equal(await focus.getAttribute('aria-pressed'), 'false');
    console.log('PASS F8, modal Escape priority and sidebar restoration');

    const slider = $('#read-position');
    const progress = $('output[for=read-position]');
    const total = Number(await slider.getAttribute('max'));
    assert.ok(total >= 4);
    await slider.evaluate(el => {
      el.value = '3';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal(await progress.innerText(), '3 / ' + total);
    assert.equal(await page.evaluate(async () => (await import('./app.mjs')).S.page), 1, 'drag preview should not navigate');
    await slider.dispatchEvent('pointercancel');
    assert.equal(await slider.inputValue(), '1');
    await slider.press('ArrowRight');
    await waitPage(2);
    assert.equal(await slider.getAttribute('aria-valuetext'), '2 / ' + total);
    assert.equal(await progress.innerText(), Math.round(200 / total) + '%');
    const track = await slider.boundingBox();
    await page.mouse.click(track.x + track.width - 2, track.y + track.height / 2);
    await waitPage(total);
    assert.equal(await progress.innerText(), '100%');
    await page.mouse.click(track.x + 2, track.y + track.height / 2);
    await waitPage(1);
    await slider.press('ArrowRight');
    await waitPage(2);
    console.log('PASS reading position preview, cancellation, keyboard, pointer and percentage');

    await palette();
    const input = $('#cmd-input');
    const options = $('#cmd-list [role=option]');
    for (const value of ['0', String(total + 1)]) {
      await input.fill(value);
      assert.equal(await options.count(), 0);
      assert.equal(await input.getAttribute('aria-activedescendant'), null);
      await key('Enter');
      assert.ok(await input.isVisible());
      assert.equal(await slider.inputValue(), '2');
    }
    await input.fill('3');
    assert.equal(await options.count(), 1);
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    assert.ok(await input.isVisible());
    await key('Enter');
    await hidden('#cmd-input');
    await waitPage(3);
    console.log('PASS numeric navigation, bounds and composition guard');

    // Keep the synthetic outline in the in-memory document only.
    const title = 'Alpha <b>保存</b> & [42]';
    const id = await page.evaluate(async title => {
      const { S, commit } = await import('./app.mjs');
      const { makeNode } = await import('./model.mjs');
      const selected = makeNode(title, 4);
      const external = makeNode('External-only action');
      external.target = { kind: 'preserve', page: null };
      const rows = Array.from({ length: 80 }, (_, i) => makeNode('Many results ' + i, 1));
      commit([...S.nodes, external, selected, ...rows]);
      return selected.id;
    }, title);
    await palette();
    await input.fill('#external-only');
    assert.equal(await options.count(), 0, 'external actions must not be offered as destinations');
    await input.fill('#many results');
    assert.equal(await options.count(), 60);
    await key('ArrowUp');
    const active = $('#cmd-list [aria-selected=true]');
    assert.equal(await active.getAttribute('id'), await input.getAttribute('aria-activedescendant'));
    assert.equal(await active.locator('.cmd-label').innerText(), 'Many results 59');
    await key('ArrowDown');
    assert.equal(await active.locator('.cmd-label').innerText(), 'Many results 0');
    await input.fill('# 保存 ALPHA');
    assert.equal(await options.count(), 1);
    assert.equal(await active.locator('.cmd-label').textContent(), title);
    assert.equal(await active.locator('.cmd-label *').count(), 0);
    await key('Enter');
    await hidden('#cmd-input');
    await waitPage(4);
    assert.deepEqual(await page.evaluate(async () => [...(await import('./app.mjs')).S.selected]), [id]);
    console.log('PASS bookmark navigation, result cap, keyboard wrap, literal labels and safe actions');

    for (const file of files) assert.ok(fs.readFileSync(file.path).equals(demo));
    assert.deepEqual(errors, []);
  } catch (error) {
    await h.capture('failure.png').catch(() => {});
    throw error;
  } finally {
    await h.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
