(() => {
  let mode = "sidebar",
    auto = false;
  const svg = (body) =>
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    body +
    "</svg>";
  const dock = document.createElement("button"),
    approval = document.createElement("button");
  dock.innerHTML = svg(
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  );
  approval.innerHTML = svg(
    '<path d="M12 3 3 7v5c0 5 9 9 9 9s9-4 9-9V7Z"/><path d="m8 12 3 3 5-6"/>',
  );
  for (const b of [dock, approval]) {
    b.className = "folio-control";
    b.type = "button";
    b.style.cssText =
      "width:28px;height:28px;min-width:28px;padding:5px;border:0;border-radius:6px;background:transparent;color:var(--mantine-color-text);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;";
    b.onmouseenter = () =>
      (b.style.background = "var(--mantine-color-default-hover)");
    b.onmouseleave = () => (b.style.background = "transparent");
  }
  const style = document.createElement("style");
  style.textContent = `
    .folio-control:focus-visible{outline:2px solid var(--mantine-primary-color-filled);outline-offset:2px}
    [data-folio-toolbar]{flex-wrap:wrap;row-gap:4px!important}
    [data-folio-actions]{flex-wrap:wrap;max-width:100%}
    [data-folio-status]{flex:1 1 auto;min-width:min(100%,184px)!important;max-width:100%;justify-content:flex-end}
    [data-folio-model-box]{display:flex;min-width:0}
    [data-folio-model]{max-width:100%;min-height:28px}
    [data-folio-model] .truncate{max-width:none}
    @media(max-width:420px){
      [data-folio-status]{flex-basis:100%;justify-content:space-between}
      [data-folio-model-box]{max-width:calc(100% - 40px);margin-left:auto}
      [data-folio-actions]>:is(button,[role=button]){padding-inline:5px}
    }`;
  document.head.append(style);
  function update() {
    const lang = dock.parentElement?.dataset.folioLang || document.documentElement.lang || navigator.language;
    const zh = /^zh/i.test(lang), traditional = /Hant|TW|HK/i.test(lang);
    const label = (en,cn,tw) => zh ? (traditional ? tw : cn) : en;
    dock.title = mode === "sidebar"
      ? label("Open in a separate window","切换为独立窗口","切換為獨立視窗")
      : label("Dock in the Folio sidebar","停靠到 Folio 侧栏","停駐到 Folio 側欄");
    approval.title = auto
      ? label("Automatic approval is on. Switch to manual approval.","已自动审批，点击切回手动审批","已自動核准，按一下切回手動核准")
      : label("Manual approval is on. Configure automatic approval.","当前需手动审批，点击设置自动审批","目前需手動核准，按一下設定自動核准");
    approval.style.color = auto ? "#e03131" : "var(--mantine-color-text)";
    approval.setAttribute("aria-pressed", String(auto));
    dock.setAttribute("aria-label", dock.title);
    approval.setAttribute("aria-label", approval.title);
  }
  dock.onclick = () =>
    window.folioControls.display(mode === "sidebar" ? "window" : "sidebar");
  approval.onclick = () =>
    window.folioControls.approval().catch((e) => alert(e.message));
  window.folioControls.subscribe((state) => {
    if (state.mode) mode = state.mode;
    if (typeof state.auto === "boolean") auto = state.auto;
    update();
  });
  function attach() {
    const slot = document.getElementById("folio-toolbar-slot");
    if (slot && !slot.contains(dock)) {
      slot.style.cssText =
        "display:inline-flex;align-items:center;gap:4px;vertical-align:middle;";
      slot.append(dock, approval);
      update();
    }
  }
  new MutationObserver(attach).observe(document.body, {
    childList: true,
    subtree: true,
  });
  new MutationObserver(update).observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ["data-folio-lang"],
  });
  attach();
})();
