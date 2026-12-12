// The listbox is one Tab stop. Its active descendant can move to any hit,
// while only a viewport plus a few rows exists in the document at a time.
export function installFindResults(list, toggle, choose) {
  const rowHeight = 36, overscan = 4;
  const track = document.createElement("div");
  track.setAttribute("role", "presentation");
  track.className = "find-results-track";
  list.tabIndex = 0;
  list.append(track);
  const rows = new Map();
  let hits = [], selected = -1, expanded = false;

  function makeRow(index) {
    const hit = hits[index];
    const row = document.createElement("div");
    row.className = "find-result-item";
    row.id = "find-hit-" + index;
    row.dataset.hitIndex = index;
    row.setAttribute("role", "option");
    row.setAttribute("aria-posinset", index + 1);
    row.setAttribute("aria-setsize", hits.length);
    row.setAttribute("translate", "no");
    row.style.height = rowHeight + "px";
    row.style.top = index * rowHeight + "px";
    const page = document.createElement("span");
    page.className = "fr-page";
    page.textContent = "p." + hit.page;
    const snippet = document.createElement("span");
    snippet.className = "fr-snippet";
    const mark = document.createElement("mark");
    const [before, match, after] = hit.snip;
    mark.textContent = match;
    snippet.append(before, mark, after);
    row.append(page, snippet);
    return row;
  }

  function paint() {
    if (list.hidden) return;
    const top = list.scrollTop;
    const first = Math.max(0, Math.floor(top / rowHeight) - overscan);
    const end = Math.min(hits.length, Math.ceil((top + list.clientHeight) / rowHeight) + overscan);
    for (const [index, row] of rows) {
      if (index < first || index >= end) {
        row.remove();
        rows.delete(index);
      }
    }
    // Preserve document order while reusing rows that remain on screen.
    let next = null;
    for (let index = end - 1; index >= first; index--) {
      let row = rows.get(index);
      if (!row) {
        row = makeRow(index);
        rows.set(index, row);
        track.insertBefore(row, next);
      }
      const active = String(index === selected);
      if (row.getAttribute("aria-selected") !== active) row.setAttribute("aria-selected", active);
      next = row;
    }
    if (rows.has(selected)) list.setAttribute("aria-activedescendant", rows.get(selected).id);
    else list.removeAttribute("aria-activedescendant");
  }

  function select(index) {
    selected = index;
    if (list.hidden) return;
    const top = Math.max(0, selected * rowHeight);
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + rowHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = top + rowHeight - list.clientHeight;
    paint();
  }

  function show() {
    list.hidden = !expanded || hits.length === 0;
    toggle.setAttribute("aria-expanded", String(!list.hidden));
    if (list.hidden) {
      track.replaceChildren();
      rows.clear();
      list.removeAttribute("aria-activedescendant");
    } else select(selected);
  }

  function reset(results, close = false) {
    hits = results;
    selected = -1;
    if (close) expanded = false;
    track.replaceChildren();
    rows.clear();
    track.style.height = hits.length * rowHeight + "px";
    toggle.hidden = !hits.length;
    show();
  }

  toggle.addEventListener("click", () => {
    expanded = !expanded;
    show();
  });
  list.addEventListener("scroll", paint, { passive: true });
  new ResizeObserver(paint).observe(list);
  list.addEventListener("click", event => {
    const row = event.target.closest("[data-hit-index]");
    if (!row) return;
    list.focus({ preventScroll: true });
    choose(+row.dataset.hitIndex);
  });
  list.addEventListener("keydown", event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || !hits.length) return;
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      event.stopPropagation();
      select(selected);
      const row = rows.get(selected);
      if (!row) return;
      const rect = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: rect.left + 24, clientY: rect.top + rect.height / 2,
      }));
      return;
    }
    const step = Math.max(1, Math.floor(list.clientHeight / rowHeight));
    const indices = {
      ArrowDown: selected + 1, ArrowUp: selected - 1,
      PageDown: selected + step, PageUp: selected - step,
      Home: 0, End: hits.length - 1, Enter: selected, " ": selected,
    };
    if (!Object.hasOwn(indices, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    choose(Math.min(hits.length - 1, Math.max(0, indices[event.key])));
  });
  return { reset, select };
}
