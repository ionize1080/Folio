export const annotationPalette = [
  "#F2C94C", "#8BC9AC", "#7DB8DA", "#BCA4DB",
  "#EA9AA2", "#EAA578", "#5267DB", "#344054",
];

export const annotationTypes = Object.freeze({
  highlight: "Highlight", underline: "Underline", squiggly: "Squiggly",
  strikeout: "StrikeOut", rectangle: "Square", ellipse: "Circle",
  line: "Line", arrow: "Line", ink: "Ink", marker: "Ink", note: "Text",
});

export const annotationTitles = Object.freeze({
  highlight: "区域高亮", underline: "下划线", squiggly: "波浪下划线",
  strikeout: "删除线", ink: "手绘笔", marker: "手绘荧光笔",
  rectangle: "矩形边框", ellipse: "椭圆", line: "直线", arrow: "箭头", note: "便笺",
});

export const isLine = (type) => type === "line" || type === "arrow";
export const isInk = (type) => type === "ink" || type === "marker";
export const isHighlighter = (type) => type === "highlight" || type === "marker";
const coordinate = (x) => Number.isFinite(x) && Math.abs(x) <= 1e8;

export function annotationStyle(a) {
  if (!Object.hasOwn(annotationTypes, a.type)) throw Error("批注类型无效");
  const color = a.color ?? "#F2C94C";
  const opacity = a.opacity ?? (isHighlighter(a.type) ? 0.35 : 1);
  const width = a.width ?? (a.type === "marker" ? 12 : 1.5);
  if (typeof color !== "string" || !/^#[\da-f]{6}$/i.test(color) ||
      !Number.isFinite(opacity) || opacity < 0.05 || opacity > 1 ||
      !Number.isFinite(width) || width < 0.25 || width > 72)
    throw Error("批注颜色、不透明度或线宽无效");
  if (a.dash != null && !["solid", "dashed", "dotted"].includes(a.dash))
    throw Error("批注线型无效");
  if (isLine(a.type)) {
    if (!Array.isArray(a.line) || a.line.length !== 4 || !a.line.every(coordinate) ||
        Math.hypot(a.line[0] - a.line[2], a.line[1] - a.line[3]) < 0.001)
      throw Error("线条需要两个不同的端点");
  }
  if (isInk(a.type)) {
    if (!Array.isArray(a.paths) || !a.paths.length || a.paths.length > 1000 ||
        a.paths.some(p => !Array.isArray(p) || p.length < 4 || p.length > 40000 ||
          p.length % 2 || !p.every(coordinate)))
      throw Error("手绘路径无效");
  }
  if (a.rect && (!Array.isArray(a.rect) || a.rect.length !== 4 ||
      !a.rect.every(coordinate) || a.rect[0] >= a.rect[2] || a.rect[1] >= a.rect[3]))
    throw Error("批注区域无效");
  const pattern = a.dash === "dashed" ? [5, 3] : a.dash === "dotted" ? [1, 3] : [];
  return { color, opacity, width, pattern, dash: "[" + pattern.join(" ") + "] 0 d" };
}

// /L keeps the exact, directed endpoints in default user space. The arrow
// head is appearance geometry only, never an additional ink annotation.
export function linePaths(a, width) {
  const [x0, y0, x1, y1] = a.line;
  const length = Math.hypot(x1 - x0, y1 - y0);
  if (a.type === "line" || !length) return [a.line];
  const depth = Math.min(length * 0.75, Math.max(7, 4 * width));
  const u = depth * (x1 - x0) / length, v = depth * (y1 - y0) / length;
  return [a.line, [x1 - u - v / 2, y1 - v + u / 2, x1, y1,
    x1 - u + v / 2, y1 - v - u / 2]];
}

// Recompute the painted rectangle after a stroke-width change. Include caps,
// joins and both arrow wings even for reversed or axis-aligned strokes.
export function annotationRect(a) {
  const {width} = annotationStyle(a);
  if (!isLine(a.type) && !isInk(a.type)) return a.rect;
  const paths = isLine(a.type) ? linePaths(a, width) : a.paths;
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (const path of paths) {
    for (let i = 0; i < path.length; i += 2) {
      left = Math.min(left, path[i]);
      bottom = Math.min(bottom, path[i + 1]);
      right = Math.max(right, path[i]);
      top = Math.max(top, path[i + 1]);
    }
  }
  return [left - width / 2, bottom - width / 2, right + width / 2, top + width / 2];
}

// Shared by SVG preview and PDF /AP. Each operation contains only numbers
// and a fixed operator, so neither PDF nor SVG accepts user-supplied syntax.
export function annotationGeometry(a, style) {
  const [x, y, right, top] = a.rect, w = right - x, h = top - y;
  const {width} = style;
  function polyline(points) {
    const path = [];
    for (let i = 0; i < points.length; i += 2)
      path.push([i ? "L" : "M", points[i], points[i + 1]]);
    return path;
  }
  const stroke = (path, solid = false) => ({path, solid});
  if (isInk(a.type)) return a.paths.map(p => stroke(polyline(p)));
  if (isLine(a.type)) return linePaths(a, width).map((p, i) => stroke(polyline(p), i > 0));
  if (a.type === "note" || a.type === "highlight") {
    const box = {fill: true, path: [["M", x, y], ["L", right, y],
      ["L", right, top], ["L", x, top], ["Z"]]};
    if (a.type === "highlight") return [box];
    return [box, ...[0.68, 0.49, 0.30].map((row, i) => ({
      path: [["M", x + w * 0.22, y + h * row],
        ["L", x + w * (i === 2 ? 0.6 : 0.78), y + h * row]],
      solid: true, contrast: true, width: Math.min(w, h) * 0.055,
    }))];
  }
  if (a.type === "rectangle" || a.type === "ellipse") {
    const pen = Math.min(width, w / 2, h / 2);
    const cx = (x + right) / 2, cy = (y + top) / 2;
    const rx = (w - pen) / 2, ry = (h - pen) / 2;
    const l = cx - rx, r = cx + rx, b = cy - ry, t = cy + ry;
    if (a.type === "rectangle")
      return [{width: pen, path: [["M", l, b], ["L", r, b], ["L", r, t], ["L", l, t], ["Z"]]}];
    const k = 4 * (Math.SQRT2 - 1) / 3, dx = rx * k, dy = ry * k;
    return [{width: pen, path: [
      ["M", r, cy], ["C", r, cy + dy, cx + dx, t, cx, t],
      ["C", cx - dx, t, l, cy + dy, l, cy],
      ["C", l, cy - dy, cx - dx, b, cx, b],
      ["C", cx + dx, b, r, cy - dy, r, cy], ["Z"],
    ]}];
  }
  const pen = Math.min(width, h / 2, w / 2);
  const x0 = x + pen / 2, x1 = right - pen / 2;
  if (a.type === "squiggly") {
    const amplitude = Math.min(h - pen, Math.max(2, pen * 2));
    const count = Math.min(20000, Math.ceil((x1 - x0) / Math.max(2, pen * 2)));
    const path = [["M", x0, y + pen / 2 + amplitude]];
    for (let i = 1; i <= count; i++)
      path.push(["L", x0 + (x1 - x0) * i / count, y + pen / 2 + (i % 2 ? 0 : amplitude)]);
    return [{width: pen, path, solid: true}];
  }
  const line = a.type === "strikeout" ? (y + top) / 2 : y + pen / 2;
  return [{width: pen, path: [["M", x0, line], ["L", x1, line]]}];
}

export function annotationContrast(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? "#172033" : "#ffffff";
}

const pdfNumber = n => String(Number(n.toFixed(6)));
export function appearanceCommands(a, style, rgb) {
  const color = rgb.map(pdfNumber).join(" ");
  const commands = ["q /GS gs " + color + " RG " + color + " rg 1 J 1 j"];
  for (const shape of annotationGeometry(a, style)) {
    if (!shape.fill) {
      if (shape.contrast) commands.push(annotationContrast(style.color) === "#ffffff"
        ? "1 1 1 RG" : "0.090196 0.12549 0.2 RG");
      commands.push(pdfNumber(shape.width ?? style.width) + " w", shape.solid ? "[] 0 d" : style.dash);
    }
    for (const [op, ...points] of shape.path)
      commands.push(op === "Z" ? "h" : points.map(pdfNumber).join(" ") + " " + op.toLowerCase());
    commands.push(shape.fill ? "f" : "S");
  }
  return commands.join("\n") + "\nQ";
}
