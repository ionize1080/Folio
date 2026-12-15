import {
  annotationContrast, annotationGeometry, annotationPalette, annotationRect,
  annotationStyle, annotationTitles as titles, isHighlighter, isInk, isLine,
} from "./annotation-style.mjs";

const svgNS = "http://www.w3.org/2000/svg";

function svgShape(a, toPoint, scale) {
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "display:block;width:100%;height:100%;overflow:visible;pointer-events:none;stroke:none";
  const style = annotationStyle(a);
  for (const shape of annotationGeometry(a, style)) {
    const el = document.createElementNS(svgNS, "path");
    const d = shape.path.map(([op, ...xy]) => {
      const points = [];
      for (let i = 0; i < xy.length; i += 2)
        points.push(...toPoint(xy[i], xy[i + 1]));
      return op + points.join(" ");
    });
    el.setAttribute("d", d.join(" "));
    el.setAttribute("fill", shape.fill ? style.color : "none");
    if (shape.fill) el.setAttribute("stroke", "none");
    if (!shape.fill) {
      el.setAttribute("stroke", shape.contrast ? annotationContrast(style.color) : style.color);
      el.setAttribute("stroke-width", (shape.width ?? style.width) * scale);
      el.setAttribute("stroke-linecap", "round");
      el.setAttribute("stroke-linejoin", "round");
      if (!shape.solid && style.pattern.length)
        el.setAttribute("stroke-dasharray", style.pattern.map(n => n * scale).join(" "));
    }
    svg.append(el);
  }
  return svg;
}

export function paintAnnotation(a, view, preview = false) {
  const rect = annotationRect(a);
  const [x0, y0, x1, y1] = view.convertToViewportRectangle(rect);
  const left = Math.min(x0, x1), top = Math.min(y0, y1);
  const el = document.createElement("div");
  el.className = "annotation-mark " + a.type;
  const toPoint = (x, y) => {
    const [u, v] = view.convertToViewportPoint(x, y);
    return [u - left, v - top];
  };
  // The transformation can include a PDF /UserUnit multiplier.
  const [dx, dy] = toPoint(rect[0] + 1, rect[1]);
  const [ox, oy] = toPoint(rect[0], rect[1]);
  const scale = Math.hypot(dx - ox, dy - oy);
  Object.assign(el.style, {
    left: left + "px", top: top + "px",
    width: Math.abs(x1 - x0) + "px", height: Math.abs(y1 - y0) + "px",
    background: "transparent", border: "none", opacity: annotationStyle(a).opacity,
    mixBlendMode: isHighlighter(a.type) ? "multiply" : "normal",
  });
  if (preview) el.style.pointerEvents = "none";
  el.append(svgShape({...a, rect}, toPoint, scale));
  return el;
}

function options(type) {
  return Object.entries(titles).map(([key, title]) =>
    '<option value="' + key + '"' + (type === key ? " selected" : "") + ">" + title + "</option>").join("");
}

export function annotationDialog({ modal, closeModal, done }, existing) {
  const $ = id => document.getElementById("anno-" + id);
  const colorButtons = annotationPalette.map(c => '<button type="button" data-paint="' +
    c + '" aria-label="' + c + '" title="' + c + '"></button>').join("");
  const read = () => {
    const type = $("type").value;
    const opacity = $("opacity").valueAsNumber / 100;
    const width = $("width").valueAsNumber;
    if (!Number.isFinite(opacity) || opacity < 0.05 || opacity > 1)
      throw Error("不透明度应为 5% 到 100%");
    if (!Number.isFinite(width) || width < 0.25 || width > 72)
      throw Error("线宽应为 0.25 到 72 磅");
    return { type, color: $("color").value, text: $("text").value, opacity, width, dash: $("dash").value };
  };
  modal(existing ? "编辑批注" : "添加批注",
    '<div class="anno-editor">' +
    '<div class="anno-head"><label>类型<select id="anno-type"' + (existing ? " disabled" : "") + ">" +
    options(existing?.type || "highlight") + '</select></label><div class="anno-sample" id="anno-sample" aria-hidden="true"></div></div>' +
    '<div class="anno-colors"><label>颜色<input id="anno-color" type="color" value="#f2c94c"></label>' +
    '<div id="anno-palette" role="group" aria-label="常用颜色">' + colorButtons + '</div></div>' +
    '<div class="anno-settings"><label>不透明度 (%)<input id="anno-opacity" type="number" min="5" max="100" value="35" required></label>' +
    '<label>线宽 (pt)<input id="anno-width" type="number" min="0.25" max="72" step="0.25" value="2" required></label>' +
    '<label>线型<select id="anno-dash"><option value="solid">实线</option><option value="dashed">虚线</option><option value="dotted">点线</option></select></label></div>' +
    '<label>批注内容<textarea id="anno-text" rows="3" placeholder="添加说明（可选）"></textarea></label>' +
    '<p class="hint" id="anno-guide"></p>' +
    '<p class="hint anno-warning">批注下方的原文仍可读取。隐藏敏感内容请使用安全涂黑。</p></div>',
    [
      { text: "取消", run: closeModal },
      {
        text: existing ? "应用修改" : "开始绘制", primary: true,
        run() {
          const style = read();
          closeModal();
          done(style);
        },
      },
    ]);
  const type = $("type"), color = $("color"), width = $("width");
  const opacity = $("opacity"), dash = $("dash");
  const modified = new Set();
  const palette = [...$("palette").children];
  const sample = () => {
    for (const btn of palette)
      btn.setAttribute("aria-pressed", String(btn.dataset.paint.toLowerCase() === color.value));
    let a;
    try { a = read(); } catch { return; }
    const t = a.type;
    const box = [12, 6, 148, 36];
    if (isLine(t)) a.line = [18, 9, 142, 33];
    if (isInk(t)) a.paths = [[15, 13, 46, 29, 72, 13, 109, 29, 145, 13]];
    a.rect = t === "note" ? [65, 6, 95, 36] : t === "ellipse" ? [40, 6, 120, 36] : box;
    const svg = svgShape(a, (x, y) => [x, 42 - y], 1);
    svg.setAttribute("viewBox", "0 0 160 42");
    svg.style.opacity = a.opacity;
    $("sample").replaceChildren(svg);
  };
  const update = () => {
    const t = type.value;
    if (!modified.has("color")) color.value = existing?.color ??
      (isHighlighter(t) || t === "note" ? "#f2c94c" : "#5267db");
    if (!modified.has("opacity"))
      opacity.value = existing?.opacity != null ? Math.round(existing.opacity * 10000) / 100 :
        isHighlighter(t) ? 35 : 100;
    if (!modified.has("width")) width.value = existing?.width ?? (t === "marker" ? 12 : 2);
    width.disabled = t === "highlight" || t === "note";
    dash.disabled = width.disabled || t === "squiggly";
    for (const field of [width, dash]) field.parentElement.classList.toggle("unavailable", field.disabled);
    $("guide").textContent = existing ? "修改只应用于当前批注。" :
      isLine(t) ? "从起点拖到终点。按住 Shift 可吸附到水平、垂直或 45° 方向。" :
      isInk(t) ? "按住鼠标绘制，松开完成。按 Esc 取消。" :
      t === "note" ? "在页面上单击放置便笺，也可拖动调整大小。" :
      "在页面上拖出批注范围。按 Esc 取消。";
    sample();
  };
  for (const btn of palette) {
    btn.style.setProperty("--anno-color", btn.dataset.paint);
    btn.onclick = () => {
      modified.add("color");
      color.value = btn.dataset.paint;
      sample();
    };
  }
  for (const input of [opacity, width, color, dash]) input.addEventListener("input", () => {
    modified.add(input.id.slice(5));
    sample();
  });
  type.addEventListener("change", update);
  $("text").value = existing?.text ?? "";
  dash.value = existing?.dash || "solid";
  update();
  if (existing) $("text").focus();
}


function endpoint(start, point, w, h, snap) {
  let [x, y] = point;
  if (snap) {
    const dx = x - start[0], dy = y - start[1];
    if (Math.abs(dx) * (Math.SQRT2 - 1) >= Math.abs(dy)) y = start[1];
    else if (Math.abs(dy) * (Math.SQRT2 - 1) >= Math.abs(dx)) x = start[0];
    else {
      const length = Math.min((Math.abs(dx) + Math.abs(dy)) / 2,
        dx < 0 ? start[0] : w - start[0], dy < 0 ? start[1] : h - start[1]);
      x = start[0] + Math.sign(dx) * length;
      y = start[1] + Math.sign(dy) * length;
    }
  }
  return [Math.max(0, Math.min(w, x)), Math.max(0, Math.min(h, y))];
}

function makeMark(style, drag, end, final) {
  const {start, view, points, page, layer} = drag;
  const type = style.type;
  const a = {...style, page};
  const pt = (p) => view.convertToPdfPoint(...p);
  const dx = Math.abs(end[0] - start[0]), dy = Math.abs(end[1] - start[1]);
  const click = dx < 3 && dy < 3;
  if (isLine(type)) {
    if (click) return null;
    a.line = [...pt(start), ...pt(end)];
  } else if (isInk(type)) {
    const to = points.length === 1 && click ? [start[0] + 0.1, start[1]] : end;
    a.paths = [[...points, to].flatMap(pt)];
  } else {
    if (click && !final) return null;
    const b = layer.getBoundingClientRect();
    const size = click ? 24 : 12;
    const nudge = (v, limit) => v + size <= limit ? v + size : Math.max(0, v - size);
    if (dx < 3) end[0] = nudge(start[0], b.width);
    if (dy < 3) end[1] = nudge(start[1], b.height);
    const [x, y] = pt(start), [u, v] = pt(end);
    if (x === u || y === v) return null;
    a.rect = [Math.min(x, u), Math.min(y, v), Math.max(x, u), Math.max(y, v)];
  }
  a.rect = annotationRect(a);
  return a;
}

// Resolve the page at pointer-down, including a visible neighbouring page.
// Keep its PDF viewport for the entire gesture, never the last active page.
export function beginDrawing({host, entries, style, onFinish}) {
  const controller = new AbortController();
  const listen = (target, type, fn) =>
    target.addEventListener(type, fn, {signal: controller.signal, capture: true});
  let drag = null, frame = 0;
  host.classList.add("drawing-annotation");
  function finish(mark) {
    if (controller.signal.aborted) return;
    controller.abort();
    cancelAnimationFrame(frame);
    host.classList.remove("drawing-annotation");
    if (drag) {
      const {layer, pointer} = drag;
      if (layer.hasPointerCapture(pointer)) layer.releasePointerCapture(pointer);
      layer.replaceChildren();
      layer.classList.remove("active");
      drag = null;
    }
    onFinish(mark);
  }
  listen(window, "keydown", e => {
    if (e.key === "Escape" && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      finish();
    }
  });
  // Captured blur also fires for the modal's focus returning to the toolbar.
  // Only losing the actual window during a stroke cancels that stroke.
  listen(window, "blur", e => {
    if (e.target === window && drag) finish();
  });
  listen(document, "pointerdown", e => {
    if (drag || !e.isPrimary || e.button !== 0) return;
    const layer = e.target.closest?.(".pdf-page .draw");
    if (!layer || !host.contains(layer)) {
      if (!host.contains(e.target)) finish();
      return;
    }
    const current = [...entries].find(([, entry]) => entry.draw === layer);
    if (!current || current[1].cancelled || !current[1].viewport) return;
    const [page, entry] = current;
    const r = layer.getBoundingClientRect();
    const start = [e.clientX - r.left, e.clientY - r.top];
    drag = {layer, page, entry, view: entry.viewport, start, points: [start], pointer: e.pointerId};
    layer.classList.add("active");
    layer.setPointerCapture(e.pointerId);
    e.preventDefault();
    e.stopPropagation();
  });
  function move(e, final) {
    if (!drag || drag.pointer !== e.pointerId) return;
    const {start, points, layer, entry, view} = drag;
    if (entry.cancelled || !layer.isConnected || entry.viewport !== view) return finish();
    const r = layer.getBoundingClientRect();
    const end = endpoint(start, [e.clientX - r.left, e.clientY - r.top], r.width, r.height,
      isLine(style.type) && e.shiftKey);
    if (final) return finish(makeMark(style, drag, end, true));
    if (isInk(style.type) && points.length < 19999 &&
        Math.hypot(end[0] - points.at(-1)[0], end[1] - points.at(-1)[1]) > 1)
      points.push(end);
    drag.end = end;
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      if (!drag) return;
      const a = makeMark(style, drag, drag.end, false);
      if (a) layer.replaceChildren(paintAnnotation(a, view, true));
      else layer.replaceChildren();
    });
  }
  listen(document, "pointermove", e => move(e, false));
  listen(document, "pointerup", e => move(e, true));
  for (const type of ["pointercancel", "lostpointercapture"]) {
    listen(document, type, e => {
      if (drag && e.pointerId === drag.pointer &&
          (type === "pointercancel" || e.target === drag.layer)) finish();
    });
  }
  return () => finish();
}
