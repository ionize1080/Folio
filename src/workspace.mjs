import { icon } from "./icons.mjs";
import { onLanguageChange, t } from "./i18n.mjs";

export function installWorkspace({ S, settings, actions, getSidebar, goPage, guarded }) {
  const body = document.body;
  const focusButton = document.querySelector('[data-action="focus-reading"]');
  const focusKey = () => settings.shortcuts["focus-reading"] ?? "F8";
  const tips = document.querySelector(".start-tips");
  const tools = document.querySelector(".start-tools");
  const recentList = document.querySelector("#welcome-recents-list");
  function labels() {
    const text = t(body.classList.contains("focus-reading") ? "退出专注阅读" : "专注阅读");
    focusButton.title = [text, focusKey()].filter(Boolean).join(" · ");
    focusButton.setAttribute("aria-label", text);
    const keys = ["Ctrl+Shift+P", settings.shortcuts.find ?? "Ctrl+F", focusKey()];
    tips.querySelectorAll("dd").forEach((dd, i) => {
      dd.parentElement.hidden = !keys[i];
      dd.replaceChildren(...keys[i].split("+").map(k => {
        const key = document.createElement("kbd");
        key.textContent = k;
        return key;
      }));
    });
    for (const button of recentList.querySelectorAll(".recent-remove")) {
      button.title = t("从最近记录移除");
      button.setAttribute("aria-label", button.title + " · " + button.previousElementSibling.querySelector("strong").textContent);
    }
  }
  function setFocus(active) {
    if (active === body.classList.contains("focus-reading")) return;
    body.classList.toggle("focus-reading", active);
    focusButton.setAttribute("aria-pressed", String(active));
    labels();
    getSidebar()?.onVisibilityChange();
    if (active) document.getElementById("canvas-host").focus({ preventScroll: true });
  }
  // Keep the user's saved sidebar widths, ribbon state and active tool intact.
  const editing = () => body.matches(".studio-active,.page-edit-mode,.image-edit-mode,.object-select-mode,.ai-sidebar-open");
  actions["focus-reading"] = () => {
    if (!S.pdf || editing()) return;
    setFocus(!body.classList.contains("focus-reading"));
  };
  function syncEditing() {
    const unavailable = editing();
    if (unavailable) setFocus(false);
    focusButton.hidden = unavailable;
  }
  new MutationObserver(syncEditing).observe(body, { attributes: true, attributeFilter: ["class"] });
  syncEditing();
  labels();
  onLanguageChange(labels);
  for (const button of document.querySelectorAll("[data-rail]")) {
    const action = button.dataset.rail;
    const source = document.getElementById(action) || document.querySelector('[data-action="' + action + '"]');
    button.hidden = !source;
    button.onclick = () => source?.click();
  }
  const position = document.getElementById("read-position");
  const progress = position.closest("label");
  const output = progress.querySelector("output");
  let scrubbing = false;
  function preview() {
    const page = position.valueAsNumber;
    output.textContent = scrubbing ? page + " / " + position.max : Math.round(page / +position.max * 100) + "%";
    position.setAttribute("aria-valuetext", page + " / " + position.max);
  }
  function syncPage() {
    if (scrubbing) return;
    const pages = S.info?.pageCount || 0;
    progress.hidden = pages < 2;
    if (pages < 2) return;
    position.max = pages;
    position.value = S.page;
    preview();
  }
  position.oninput = () => { scrubbing = true; preview(); };
  position.onchange = () => {
    scrubbing = false;
    if (S.busy) return syncPage();
    const target = position.valueAsNumber;
    guarded(async () => { try { await goPage(target); } finally { syncPage(); } });
  };
  position.onpointercancel = () => { scrubbing = false; syncPage(); };

  const commandRow = document.querySelector(".ribbon-tab-row");
  if (commandRow) {
    const trigger = document.createElement("button");
    trigger.className = "command-trigger";
    trigger.dataset.commandPalette = "";
    trigger.title = "命令面板 Ctrl+Shift+P";
    trigger.setAttribute("aria-label", "命令面板");
    trigger.innerHTML = icon("search") + "<span>查找工具</span><kbd>Ctrl+Shift+P</kbd>";
    commandRow.querySelector(".more-tools").before(trigger);
    const quick = document.createElement("div");
    quick.className = "start-commands";
    for (const id of ["photo-studio", "vector-studio", "font-tools"]) {
      const source = document.getElementById(id);
      if (!source) continue;
      const b = document.createElement("button");
      b.dataset.startTool = id;
      const sync = () => {
        b.replaceChildren(...[...source.childNodes].map(n => n.cloneNode(true)));
        b.disabled = source.disabled;
      };
      sync();
      onLanguageChange(sync);
      quick.append(b);
    }
    document.querySelector("#ribbon-home").append(quick);
  }
  for (const b of document.querySelectorAll("[data-start-tool]")) {
    const target = document.getElementById(b.dataset.startTool);
    b.hidden = !target;
    b.onclick = () => { if (!S.busy) target?.click(); };
  }
  if (!commandRow) tools.classList.add("browser-tools");
  const input = document.querySelector("#recent-filter");
  function filterRecents() {
    const query = input.value.trim().toLocaleLowerCase();
    let shown = 0;
    for (const row of recentList.children) {
      row.hidden = !row.querySelector(".recent-open").title.toLocaleLowerCase().includes(query);
      if (!row.hidden) shown++;
    }
    document.querySelector("#recent-empty").hidden = !!shown;
  }
  input.oninput = filterRecents;
  return { filterRecents, labels, syncPage };
}
