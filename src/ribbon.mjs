import { icon } from './icons.mjs';
import { getLanguage, onLanguageChange, t } from './i18n.mjs';

export function installRibbon() {
  const header = document.querySelector('.appbar');
  if (header.dataset.ribbon) return;
  header.dataset.ribbon = 'true';
  const home = header.querySelector('.toolbar'), more = home.querySelector('.more-tools');
  const actions = header.querySelector('.app-actions'), ai = header.querySelector('.folio-ai-open');
  if (ai) { actions.prepend(ai); ai.classList.add('ai-primary'); ai.title = 'AI 助手 · Chatbox'; }
  for (const group of home.querySelectorAll('.toolgroup')) if (!group.children.length) group.remove();
  const row = document.createElement('div'); row.className = 'ribbon-tab-row';
  const tabs = document.createElement('nav'); tabs.className = 'ribbon-tabs';
  tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', '功能区');
  const panel = document.createElement('nav'); panel.className = 'ribbon-context toolbar';
  panel.id = 'ribbon-context'; panel.hidden = true;
  const collapse = document.createElement('button'); collapse.className = 'ribbon-collapse';
  collapse.innerHTML = icon('collapse'); collapse.title = '收起功能区 Ctrl+F1';
  collapse.setAttribute('aria-label', collapse.title);
  row.append(tabs, more, collapse); header.append(row, panel);
  home.classList.add('ribbon-home'); home.id = 'ribbon-home'; home.setAttribute('role', 'tabpanel');
  home.setAttribute('aria-labelledby', 'ribbon-tab-home');
  const definitions = [
    ['home', '常用', 'Home', []],
    ['read', '阅读与批注', 'Read', ['annotate', 'ocr-preview']],
    ['edit', '编辑', 'Edit', ['flow-edit', 'edit-content', 'table-structure', 'font-tools', 'text-outlines', 'ocr', 'undo', 'redo']],
    ['photo', '图像', 'Image', ['edit-image', 'photo-studio']],
    ['vector', '矢量', 'Vector', ['graphics-editor', 'vector-studio']],
    ['bookmarks', '目录与书签', 'Bookmarks', ['smart-toc', 'bookmark-auto', 'generate', 'bookmark-tools', 'bookmark-toc', 'bookmark-master', 'bookmark-every', 'bookmark-sort', 'batch', 'bookmark-qc', 'calibrate', 'calibrate-pages', 'whitespace', 'exchange']],
    ['organize', '页面整理', 'Pages', ['page-organizer', 'insert-blank-page', 'pages', 'document-assembly', 'office-import', 'web-pdf']],
    ['export', '保存与导出', 'Export', ['save-as', 'save-project', 'export-word', 'export-excel', 'document-utilities', 'page-diff', 'print-document']],
  ];
  const selection = document.querySelector('.selection-toolbar');
  const originals = new Map([...document.querySelectorAll('button')].map(b => [b.id || b.dataset.action, b]).filter(([id]) => id));
  const proxies = [], groups = new Map([['home', home]]), buttons = new Map();
  function proxy(original) {
    const b = document.createElement('button'); b.className = 'ribbon-command';
    b.dataset.ribbonCommand = original.id || original.dataset.action;
    if (original.hasAttribute('data-doc')) b.dataset.doc = '';
    const sync = () => {
      if (b.disabled !== original.disabled) b.disabled = original.disabled;
      const pressed = original.getAttribute('aria-pressed');
      if (pressed == null) b.removeAttribute('aria-pressed');
      else if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', pressed);
    };
    sync();
    new MutationObserver(sync).observe(original, { attributes: true, attributeFilter: ['disabled', 'aria-pressed'] });
    b.onclick = () => original.click(); proxies.push({ button: b, original }); return b;
  }
  let current = null;
  function choose(id, focus = false) {
    if (id !== current) {
      if (current != null) {
        groups.get(current).hidden = true;
        const previous = buttons.get(current);
        previous.setAttribute('aria-selected', 'false');
        previous.tabIndex = -1;
      }
      groups.get(id).hidden = false;
      const onHome = id === 'home';
      panel.hidden = onHome;
      header.classList.toggle('ribbon-on-home', onHome);
      const tab = buttons.get(id);
      tab.setAttribute('aria-selected', 'true');
      tab.tabIndex = 0;
      current = id;
    }
    if (focus) {
      const button = buttons.get(id);
      button.focus({ preventScroll: true });
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  let isCollapsed = false;
  function setCollapsed(off, persist = true) {
    const next = !!off;
    const changed = isCollapsed !== next || header.classList.contains('ribbon-collapsed') !== next;
    isCollapsed = next;
    if (changed) {
      header.classList.toggle('ribbon-collapsed', next);
      labelToggle();
      collapse.setAttribute('aria-expanded', String(!next));
      // Only hit synchronous localStorage when collapsed state actually changed.
      if (persist) { try { localStorage.setItem('folio-ribbon-collapsed', String(next)); } catch {} }
    } else if (!collapse.hasAttribute('aria-expanded')) {
      collapse.setAttribute('aria-expanded', String(!next));
    }
  }
  const activate = id => {
    if (isCollapsed) setCollapsed(false);
    choose(id);
  };
  for (const [id, , , commands] of definitions) {
    // Keep controls mounted: switching never moves the reading toolbar through
    // the document or re-runs localization on a detached command subtree.
    if (id !== 'home') {
      const group = document.createElement('div'); group.className = 'ribbon-category';
      group.id = 'ribbon-panel-' + id; group.hidden = true; group.setAttribute('role', 'tabpanel');
      group.setAttribute('aria-labelledby', 'ribbon-tab-' + id);
      if (id === 'read') { selection.hidden = false; group.append(selection); }
      group.append(...commands.map(key => originals.get(key)).filter(Boolean).map(proxy));
      panel.append(group); groups.set(id, group);
    }
    const b = document.createElement('button'); b.id = 'ribbon-tab-' + id; b.dataset.category = id;
    b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', groups.get(id).id);
    b.setAttribute('aria-selected', 'false'); b.tabIndex = -1;
    // VS Code-style zero-latency activation on primary pointer press; click remains
    // idempotent for keyboard Enter/Space, touch taps, and scripted clicks.
    b.onpointerdown = e => {
      if (e.button === 0 && e.pointerType !== 'touch') activate(id);
    };
    b.onclick = () => activate(id);
    tabs.append(b); buttons.set(id, b);
  }
  function labelToggle() {
    collapse.title = t(isCollapsed ? '展开功能区 Ctrl+F1' : '收起功能区 Ctrl+F1');
    collapse.setAttribute('aria-label', collapse.title);
  }
  // The category already supplies context. Keep the full command in the
  // tooltip and accessible name, and use concise labels on the strip.
  const shortLabels = {
    'smart-toc':['智能目录','Smart TOC','智慧目錄'], generate:['自动书签','Generate','自動書籤'],
    'bookmark-auto':['正文标题','Headings','內文標題'],
    'bookmark-tools':['书签工具','Bookmark tools','書籤工具'], 'bookmark-toc':['创建目录页','Create TOC','建立目錄頁'],
    'bookmark-master':['跨文件总目录','Master TOC','跨檔案總目錄'],
    'bookmark-every':['每 N 页','Every N pages','每 N 頁'], 'bookmark-sort':['排序','Sort','排序'],
    batch:['批量规则','Rules','批次規則'], 'bookmark-qc':['检查','Check','檢查'],
    calibrate:['目标校准','Targets','目標校準'], 'calibrate-pages':['校准页码','Page numbers','校準頁碼'],
    whitespace:['跳转留白','Offset','跳轉留白'], exchange:['导入导出','Import / export','匯入匯出'],
    'insert-blank-page':['插入空白页','Blank page','插入空白頁'],
    'document-assembly':['合并 / 拆分','Merge / split','合併 / 分割'],
    'document-utilities':['文档工具','PDF tools','文件工具'],
    'text-outlines':['文本转曲','Outline text','文字轉外框'],
    'page-diff':['比较页面','Compare','比較頁面'],
  };
  // Keep all fourteen bookmark actions within reach in a narrow window.
  // The full command remains the accessible name and tooltip in either size.
  const compactLabels = {
    generate:['生成','Generate','產生'], 'bookmark-tools':['工具','Tools','工具'],
    'bookmark-toc':['目录页','TOC','目錄頁'], 'bookmark-master':['总目录','Master','總目錄'],
    'bookmark-every':['每 N 页','Every N','每 N 頁'], batch:['规则','Rules','規則'],
    calibrate:['目标','Targets','目標'], 'calibrate-pages':['页码','Pages','頁碼'],
    whitespace:['留白','Offset','留白'],
  };
  const labels = () => {
    labelToggle();
    for (const [id, zh, en] of definitions) buttons.get(id).textContent = getLanguage() === 'en' ? en : t(zh);
    // Originals have already been localized. Copy only on language changes.
    for (const { button, original } of proxies) {
      button.innerHTML = original.innerHTML;
      button.title = original.title || original.textContent.trim();
      const label = shortLabels[button.dataset.ribbonCommand];
      if (label) {
        const glyph = button.querySelector('svg');
        const span = document.createElement('span');
        span.translate = false;
        const index = { 'zh-Hans':0, en:1, 'zh-Hant':2 }[getLanguage()];
        span.textContent = label[index];
        button.setAttribute('aria-label', original.textContent.trim() || button.title);
        button.replaceChildren(...(glyph ? [glyph,span] : [span]));
        const compact = compactLabels[button.dataset.ribbonCommand]?.[index];
        if (compact && compact !== label[index]) {
          span.className = 'ribbon-long';
          const small = document.createElement('span');
          small.translate = false;
          small.className = 'ribbon-compact';
          small.textContent = compact;
          button.append(small);
        }
      }
    }
  };
  tabs.onkeydown = e => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault(); let i = definitions.findIndex(d => d[0] === (e.target.closest('[data-category]')?.dataset.category || current));
    i = e.key === 'Home' ? 0 : e.key === 'End' ? definitions.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + definitions.length) % definitions.length;
    setCollapsed(false); choose(definitions[i][0], true);
  };
  const toggle = () => setCollapsed(!header.classList.contains('ribbon-collapsed'));
  collapse.onclick = toggle;
  document.addEventListener('keydown', e => { if (e.ctrlKey && e.key === 'F1') { e.preventDefault(); toggle(); } });
  let collapsed = false;
  try { collapsed = localStorage.getItem('folio-ribbon-collapsed') === 'true'; } catch {}
  setCollapsed(collapsed, false); labels(); onLanguageChange(labels); choose('home');
}
