import { icon } from "./icons.mjs";
import { onLanguageChange } from "./i18n.mjs";

// Every command keeps its original button, handlers and enabled state. IDs are
// stable even when the active language or the ribbon category changes.
export const toolGroups = [
  ["文件与恢复", "folder", ["save-as", "save-project", "recover", "metadata", "decrypt"]],
  ["创建与转换", "exchange", ["office-import", "web-pdf", "export-word", "export-excel", "document-utilities"]],
  ["页面与检查", "page-grid", ["page-organizer", "insert-blank-page", "pages", "document-assembly", "page-diff"]],
  ["目录与书签", "bookmark", ["bookmark-tools", "bookmark-auto", "bookmark-toc", "bookmark-master", "bookmark-every", "bookmark-sort", "batch", "exchange", "bookmark-qc"]],
  ["跳转与校准", "page-target", ["calibrate", "calibrate-pages", "whitespace"]],
  ["文字与表格", "text", ["edit-content", "font-tools", "text-outlines", "table-structure", "ocr-preview"]],
  ["图像与绘图", "brush", ["photo-studio", "vector-studio", "graphics-editor"]],
];

export function installToolLibrary() {
  const menu = document.querySelector(".more-tools-menu");
  if (!menu || menu.dataset.library) return;
  menu.dataset.library = "true";
  const buttons = [...menu.querySelectorAll("button")];
  const byId = new Map(buttons.map(b => [b.id || b.dataset.action, b]));
  const search = document.createElement("label");
  search.className = "tool-library-search";
  search.innerHTML = icon("search") + '<input type="search" placeholder="查找工具…" aria-label="查找工具" autocomplete="off"><kbd>Esc</kbd>';
  const grid = document.createElement("div");
  grid.className = "tool-library-grid";
  const sections = [];
  function addGroup(label, symbol, items) {
    if (!items.length) return;
    const section = document.createElement("section");
    const heading = document.createElement("h3");
    heading.innerHTML = icon(symbol);
    heading.append(label);
    section.append(heading, ...items);
    grid.append(section);
    sections.push({ section, heading, items });
  }
  for (const [name, symbol, ids] of toolGroups) {
    const items = ids.map(id => byId.get(id)).filter(Boolean);
    for (const id of ids) byId.delete(id);
    addGroup(name, symbol, items);
  }
  addGroup("更多工具", "more", [...byId.values()]);
  const empty = document.createElement("p");
  empty.className = "tool-library-empty";
  empty.setAttribute("role", "status");
  empty.textContent = "没有匹配的工具";
  empty.hidden = true;
  menu.replaceChildren(search, grid, empty);
  const details = menu.closest("details"), input = search.querySelector("input");
  function fitMenu() {
    if (!details.open) return;
    const box = details.getBoundingClientRect();
    menu.style.setProperty("--tool-room-x", Math.max(0, box.right - 8) + "px");
    menu.style.setProperty("--tool-room-y", Math.max(0, document.documentElement.clientHeight - box.bottom - 14) + "px");
  }
  function filter() {
    const words = input.value.trim().toLowerCase().split(/\s+/);
    for (const { section, heading, items } of sections) {
      for (const b of items) {
        const terms = [heading.textContent, b.textContent, b.title, b.id || b.dataset.action].join(" ").toLowerCase();
        b.hidden = !words.every(word => terms.includes(word));
      }
      section.hidden = items.every(b => b.hidden);
    }
    empty.hidden = buttons.some(b => !b.hidden);
    grid.scrollTop = 0;
  }
  details.addEventListener("toggle", () => {
    if (!details.open) return;
    fitMenu();
    input.value = "";
    filter();
    input.focus({ preventScroll: true });
  });
  input.oninput = filter;
  input.onkeydown = event => {
    if (event.isComposing || event.key !== "Enter") return;
    event.preventDefault();
    grid.querySelector("button:not([hidden]):enabled")?.click();
  };
  onLanguageChange(() => { if (details.open) filter(); });
  new ResizeObserver(fitMenu).observe(details);
  window.addEventListener("resize", fitMenu);
  document.addEventListener("keydown", event => {
    if (event.isComposing || !event.shiftKey || !(event.ctrlKey || event.metaKey)
      || event.key.toLowerCase() !== "k" || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    if (document.body.classList.contains("focus-reading"))
      document.querySelector('[data-action="focus-reading"]').click();
    if (details.open) input.focus();
    else details.open = true;
  });
}
