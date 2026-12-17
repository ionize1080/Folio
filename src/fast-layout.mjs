import { hardGapStarts } from "./hard-gaps.mjs";
import { sourceLigature, ligatureCoverage, reflowLigatures } from "./ligatures.mjs";
import { adjustSpacing, preserveLine } from "./preserve-lines.mjs";
import { angledLayout } from "./angled-text.mjs";
import { recoverSpacing, placeRecovered, spacingHint } from "./frame-spacing.mjs";
// Deterministic browser layout. O(characters + runs); measuring is cached by face,
// size and character. Hard source line breaks are retained in the text model.
const unsupported = /[\p{Mark}\u0590-\u109f\u200c\u200d\ufb1d-\ufdff\ufe70-\ufefc\u{1ee00}-\u{1eeff}]/u;
export function canFast(m) {
  return (
    m.directionSupported !== false &&
    m.direction !== "rtl" &&
    !unsupported.test(m.text) &&
    !m.frames &&
    (m.columns || 1) === 1 &&
    !m.behindPage &&
    m.layerOrder == null &&
    !m.tableGrowth &&
    !["down", "right", "auto"].includes(m.growth)
  );
}
const noStyle = {},
  geometryDefaults = {
    charSpacing: 0,
    wordSpacing: 0,
    horizontalScale: 100,
    fontKey: null,
  };
// Move the PDF's existing ink and origins into the horizontal layout space.
// The caller rotates them back using the current (possibly moved) frame.
function unrotateLayout(original, angle) {
  if (!original?.frame || !original.glyphs?.length) return;
  const f = original.frame, swap = angle !== 180;
  const point = (x,y) => angle === 90 ? [y - f.y, f.x + f.width - x]
    : angle === 180 ? [f.x + f.width - x, f.y + f.height - y]
    : [f.y + f.height - y, x - f.x];
  return {
    ...original,
    frame: {x:0, y:0, width:swap ? f.height : f.width, height:swap ? f.width : f.height},
    glyphs: original.glyphs.map(g => {
      const [originX,baseline] = point(g.originX,g.baseline);
      const [a,b] = point(g.x,g.y), [c,d] = point(g.x+g.w,g.y+g.h);
      return {...g, originX, baseline, x:Math.min(a,c), y:Math.min(b,d), w:Math.abs(c-a), h:Math.abs(d-b)};
    }),
  };
}
export function fastLayout(m, measure) {
  if (!canFast(m)) throw Error("此文字需要复杂字形排版，使用精排模式");
  const f = m.frame,
    vertical = m.writingMode?.startsWith("vertical"),
    angle = m.rotation || 0,
    sideways = vertical && angle === 270,
    rl = m.writingMode !== "vertical-lr";
  if (angle && !vertical) {
    if (angle % 90) {
      if (!m.originalLayout?.glyphs?.length || !m.originalLayout.frame)
        throw Error("此阅读方向或倾斜角度尚不支持可靠编辑，原文已保留");
      return angledLayout(m, local => fastLayout(local, measure));
    }
    const swap = angle === 90 || angle === 270;
    const originalLayout = unrotateLayout(m.originalLayout,angle);
    const local = {
      ...m,
      rotation: 0,
      originalLayout,
      originalBaseline: originalLayout?.glyphs[0]?.baseline,
      baselineOffset: undefined,
      frame: {
        x: 0,
        y: 0,
        width: swap ? f.height : f.width,
        height: swap ? f.width : f.height,
      },
    };
    const r = fastLayout(local, measure);
    const point = (x, y) =>
      angle === 90
        ? [f.x + f.width - y, f.y + x]
        : angle === 180
          ? [f.x + f.width - x, f.y + f.height - y]
          : [f.x + y, f.y + f.height - x];
    r.glyphs = r.glyphs.map((g) => {
      const [originX, baseline] = point(g.originX, g.baseline),
        pts = [
          [g.x, g.y],
          [g.x + g.w, g.y],
          [g.x, g.y + g.h],
          [g.x + g.w, g.y + g.h],
        ].map((p) => point(...p));
      const xs = pts.map((p) => p[0]),
        ys = pts.map((p) => p[1]);
      return {
        ...g,
        originX,
        baseline,
        x: Math.min(...xs),
        y: Math.min(...ys),
        w: Math.max(...xs) - Math.min(...xs),
        h: Math.max(...ys) - Math.min(...ys),
        rotation: angle,
        vertical: swap,
      };
    });
    r.anchors = r.anchors.map((a) => {
      if (!a) return a;
      // A caret is a segment. Rotating only its top endpoint leaves the
      // painted caret one whole em outside the line at 90 and 180 degrees.
      const [x, y] = point(a.x, a.y);
      const [x2, y2] = point(a.x, a.y + a.h);
      return {
        ...a,
        x: Math.min(x, x2),
        y: Math.min(y, y2),
        vertical: swap,
        w: swap ? a.h : 1,
      };
    });
    return r;
  }
  // Moving a frame translates its source anchors without changing line layout.
  // Keep the stored original untouched so undo and later moves remain relative
  // to the same source, just as in the native anchored layout path.
  if (m.originalLayout?.frame) {
    const original = m.originalLayout,
      dx = f.x - original.frame.x,
      dy = f.y - original.frame.y;
    if (dx || dy) {
      m = {
        ...m,
        originalBaseline:
          m.originalBaseline == null
            ? m.originalBaseline
            : m.originalBaseline + dy,
        originalLayout: {
          ...original,
          frame: { ...original.frame, x: f.x, y: f.y },
          glyphs: original.glyphs.map((g) => ({
            ...g,
            x: g.x + dx,
            y: g.y + dy,
            originX: g.originX + dx,
            baseline: g.baseline + dy,
          })),
        },
      };
    }
  }
  const runs = m.runs || [],
    gs = [],
    anchors = [],
    original = m.originalLayout?.glyphs || [],
    oldText = m.originalLayout?.text;
  const byOffset = new Map(original.map((g) => [g.start, g]));
  const reference = recoverSpacing(m,measure);
  let adjusted = false, changedSlots = 0;
  const spacing = {};
  let slotCompatible =
    m.layoutMode !== "reflow" &&
    typeof oldText === "string" && oldText.length === m.text.length;
  if (slotCompatible) {
    let at = 0;
    for (const ch of m.text) {
      const old = byOffset.get(at);
      if (
        !old ||
        (ch === "\n" && old.text !== "\n") ||
        (old.text === "\n" && ch !== "\n")
      ) {
        slotCompatible = false;
        break;
      }
      if (ch !== old.text) {
        const next = byOffset.get(at + ch.length);
        const st = { ...m, ...old.style };
        const scale = (st.horizontalScale || 100) / 100;
        const oldWidth = measure(old.text, st).width * scale;
        const newWidth = measure(ch, st).width * scale;
        if (++changedSlots === 1 && !vertical)
          adjusted = adjustSpacing(m, byOffset, old, ch, oldWidth, newWidth, spacing);
        // A tight source ink box excludes the terminal glyph's side bearing.
        // Its original advance still belongs to this slot, just as in native
        // anchored layout; equal-width digit edits must not wrap the word.
        const available = Math.max(
          next && Math.abs(next.baseline - old.baseline) < 0.5
            ? next.originX - old.originX
            : f.x + f.width - old.originX,
          oldWidth,
        );
        if (
          !adjusted && newWidth > available + 0.25
        ) {
          slotCompatible = false;
          break;
        }
      }
      at += ch.length;
    }
  }
  const geometryKeys = [
    "size",
    "fontKey",
    "charSpacing",
    "wordSpacing",
    "horizontalScale",
  ];
  const geometryValue = (style, key, parent = noStyle) =>
    style?.[key] ?? parent[key] ?? geometryDefaults[key];
  // Formatting a paragraph adds runs for its nonpainting newline separators.
  // Compare the actual glyphs and effective defaults, not just run boundaries.
  let geometryRun = 0;
  const stylesKeepGeometry = slotCompatible && original.every((g) => {
    if (g.text === "\n" || g.text === "\r") return true;
    while (geometryRun < runs.length && runs[geometryRun].end <= g.start)
      geometryRun++;
    const run = runs[geometryRun]?.start <= g.start ? runs[geometryRun] : null;
    // Geometric word gaps have no font run. sourceStyles borrows a neighbour's
    // style for their anchors, which can differ from the paragraph default.
    if (!run && g.synthetic && g.text === " ") return true;
    return geometryKeys.every(
      (k) => geometryValue(run, k, m) === geometryValue(g.style, k),
    );
  });
  let geometrySame =
    slotCompatible &&
    m.originalLayout &&
    [
      "size",
      "align",
      "lineHeight",
      "charSpacing",
      "wordSpacing",
      "firstIndent",
      "paragraphBefore",
      "paragraphGap",
    ].every((k) => m[k] === m.originalLayout.settings?.[k]) &&
    ["x", "y", "width", "height"].every(
      (k) => Math.abs(f[k] - m.originalLayout.frame[k]) < 0.01,
    ) &&
    stylesKeepGeometry;
  const column = vertical && !angle && m.verticalSource && m.originalLayout &&
    m.layoutMode !== "reflow" && !/[\r\n\t]/.test(m.text) &&
    ["x","y","width","height"].every(k=>Math.abs(f[k]-m.originalLayout.frame[k])<.01) &&
    !m.charSpacing && !m.wordSpacing && !m.firstIndent &&
    m.size === m.originalLayout.settings?.size &&
    runs.every(r=>(r.size ?? m.size)===m.size && !r.wordSpacing && !r.charSpacing)
      ? m.verticalSource : null;
  let ligatureMetrics = new Map();
  let splitLigature = false;
  if (geometrySame) {
    for (let i = 0; i + 1 < original.length; i++) {
      if (!ligatureStart(original[i]) ||
          Math.abs(original[i].originX - original[i + 1].originX) > 0.001) continue;
      // Only co-located f/s clusters can be ligatures. Avoid flattening the
      // styles of every glyph on every keystroke in a dense PDF paragraph.
      // A three-letter cluster can also carry a verified C1 marker.
      const inherited = original.slice(i, i + 4).map((g) => ({ ...g, ...g.style }));
      const cluster = sourceLigature(inherited, 0, ligatureCoverage);
      if (cluster.count < 2) continue;
      const group = inherited.slice(0, cluster.count);
      if (group.some((g) => m.text.slice(g.start, g.end) !== g.text)) {
        geometrySame = false;
        break;
      }
      const styles = group.map((g) => ({
        ...m,
        ...runs.find((r) => r.start <= g.start && r.end > g.start),
      }));
      if (
        styles.some((s) =>
          ["fontKey", "latinFontKey", "size", "color", "bold", "italic"].some(
            (k) => s[k] !== styles[0][k],
          ),
        )
      ) {
        geometrySame = false;
        break;
      }
      const measured = measure(cluster.text, styles[0]);
      if (measured.fallback || (measured.sourceKey ?? measured.fontKey) !== group[0].fontKey) {
        geometrySame = false;
        break;
      }
      for (const g of group) ligatureMetrics.set(g.start, measured);
      i += cluster.count - 1;
    }
    if (!geometrySame) {
      splitLigature = true;
      ligatureMetrics.clear();
    }
  }
  if (!geometrySame) ligatureMetrics = reflowLigatures(m,measure);
  let ri = 0,
    offset = 0,
    line = 0,
    x = f.x + (m.firstIndent || 0),
    base =
      f.y +
      (m.baselineOffset ??
        (m.originalBaseline != null
          ? m.originalBaseline - (m.originalLayout?.frame.y ?? f.y)
          : m.size * 0.85)) +
      (m.paragraphBefore || 0),
    pen = column ? column.y : vertical ? f.y : x;
  let col = rl ? f.x + f.width - m.size : f.x,
    step = m.size * (m.lineHeight || 1.4),
    lineStart = 0,
    lineSize = m.size;
  const details = [],
    close = /[，。！？；：、）】》〉」』,.!?;:%\)\]]/u,
    open = /[（【《〈「『\(\[]/u;
  const tokens = Array.from(m.text);
  const softBreaks = new Set(m.softBreaks || []);
  let previous = "",
    cachedRun = null,
    cachedStyle = null;
  function alignLine(end, hard) {
    if (vertical || end <= lineStart) return;
    const list = gs.slice(lineStart, end).filter((g) => g.text !== "\n");
    if (!list.length) return;
    const left = list[0].originX,
      right = list.at(-1).originX + list.at(-1).advance,
      space = Math.max(0, f.x + f.width - right);
    const shift = geometrySame
      ? 0
      : m.align === "center"
        ? space / 2
        : m.align === "right"
          ? space
          : 0;
    const slots = !geometrySame && m.align === "justify" && !hard
      ? list.reduce((n,g) => n + !ligatureMetrics.get(g.start)?.continuation,0) : 0;
    const extra = slots > 1
        ? space / (slots - 1)
        : 0;
    let i = -1;
    list.forEach((g) => {
      if (!ligatureMetrics.get(g.start)?.continuation) i++;
      g.x += shift + i * extra;
      g.originX += shift + i * extra;
      anchors[g.start] = {
        x: g.originX,
        y: g.baseline - g.size * 0.85,
        h: g.size,
      };
    });
  }
  function nextLine(hard = false) {
    alignLine(gs.length, hard);
    line++;
    base +=
      Math.max(step, lineSize * (m.lineHeight || 1.4)) +
      (hard ? m.paragraphGap || 0 : 0);
    col += (rl ? -1 : 1) * Math.max(step, lineSize * (m.lineHeight || 1.4));
    pen = vertical ? f.y : f.x;
    lineStart = gs.length;
    lineSize = m.size;
  }
  for (let ti = 0; ti < tokens.length; ti++) {
    const ch = tokens[ti];
    const soft =
      ch === "\n" &&
      softBreaks.has(offset) &&
      (!geometrySame || m.layoutMode === "reflow");
    while (ri < runs.length && runs[ri].end <= offset) ri++;
    const run = runs[ri]?.start <= offset ? runs[ri] : null;
    if (cachedStyle === null || cachedRun !== run) {
      cachedStyle = { ...m, ...run };
      cachedRun = run;
    }
    const style = reference?.slot===offset?reference.style:cachedStyle,
      size = style.size || m.size;
    const measured =
      ch === "\n"
        ? {
            width:
              soft &&
              /[A-Za-z0-9À-ÖØ-öø-ɏ.,:;!?)\]}”’»…]/u.test(tokens[ti - 1] || "") &&
              /[A-Za-z0-9À-ÖØ-öø-ɏ(\[{“‘«]/u.test(tokens[ti + 1] || "")
                ? measure(" ", style).width
                : 0,
            fontKey: null,
          }
        : ch === "\t"
          ? { ...measure(" ", style), width: measure(" ", style).width * 4 }
          : ligatureMetrics.get(offset) || measure(ch, style);
    const scale = (style.horizontalScale || 100) / 100,
      width = measured.width * scale;
    const metrics = column && (column.values[ch] || column.default);
    const advance =
      metrics ? size * metrics[0] / 1000 : ch === "\n"
        ? width
        : measured.clusterAdvance != null
        ? measured.clusterAdvance * scale + (measured.clusterEnd ? style.charSpacing || 0 : 0)
        : (vertical ? size : width) +
          (style.charSpacing || 0) +
          (ch === " " ? style.wordSpacing || 0 : 0);
    const old = geometrySame ? byOffset.get(offset) : null;
    const preserve = old && (size === old.style?.size || (old.synthetic && ch === " "));
    // A tight source frame may end at the last ink pixel, before the
    // advance of the final glyph. A measured wrap would put its caret on
    // another row even though we paint it at its original PDF position.
    const anchored = preserve && !vertical;
    const prev = gs.at(-1);
    if (anchored && prev && ch !== "\n" && prev.text !== "\n" &&
        Math.abs(old.baseline - prev.baseline) > Math.max(size,prev.size) * .5)
      nextLine();
    if (
      !anchored && !column && ch !== "\n" && !measured.continuation &&
      pen + (vertical ? size : width) >
        (vertical ? f.y + f.height : f.x + f.width) + 0.25 &&
      pen > (vertical ? f.y : f.x) + 0.25 &&
      !close.test(ch)
    )
      nextLine();
    // Don't strand an opening bracket, or split an ASCII word when it fits a line.
    if (!anchored && !vertical && ch !== "\n" && !measured.continuation && pen > f.x + 0.25) {
      const bracket = open.test(ch);
      if (bracket || (/[A-Za-z0-9]/.test(ch) && !/[A-Za-z0-9]/.test(previous))) {
        // Look ahead with each token's own font, scale and tracking. PDF
        // subsets often put "（" and "UNEP" in entirely different faces.
        let needed = width, trailing = measured.clusterAdvance != null ? 0 : advance - width;
        let at = offset + ch.length, index = ri, active = run, face = style;
        for (let j = ti + 1; j < tokens.length && j < ti + 128; j++) {
          const token = tokens[j];
          if (token === "\n" || (!bracket && !/^[A-Za-z0-9]$/.test(token))) break;
          while (index < runs.length && runs[index].end <= at) index++;
          const next = runs[index]?.start <= at ? runs[index] : null;
          if (active !== next) {
            active = next;
            face = { ...m, ...next };
          }
          const metric = ligatureMetrics.get(at) || measure(token === "\t" ? " " : token, face);
          needed += trailing + metric.width * (face.horizontalScale || 100) / 100 *
            (token === "\t" ? 4 : 1);
          if (bracket) break;
          trailing = metric.clusterEnd === false ? 0 : face.charSpacing || 0;
          at += token.length;
        }
        if (needed <= f.width && pen + needed > f.x + f.width + 0.25) nextLine();
      }
    }
    let ox = vertical ? col + (size - width) / 2 : pen,
      by = vertical ? pen + size * 0.85 : base;
    if (sideways) {
      ox = col + size * 0.85;
      by = pen + (size + width) / 2;
    }
    // Reuse each original anchor only when all character/paragraph geometry is unchanged.
    if (preserve) {
      ox = old.originX;
      by = old.baseline;
    }
    if (metrics) {
      ox = column.x - size * metrics[1] / 1000;
      by = pen + size * metrics[2] / 1000;
    }
    const g = {
      text: ch,
      start: offset,
      end: offset + ch.length,
      originX: ox,
      baseline: by,
      // Advance includes trailing side bearings; only actual ink can overflow
      // the source's tight bounding box. Keep advance separately for the caret.
      x: ox - (measured.inkLeft || 0) * scale,
      y: by - (measured.ascent ?? size * 0.85),
      w: (measured.inkWidth ?? measured.width) * scale,
      h: measured.inkHeight ?? size,
      size,
      line,
      advance,
      fontKey: measured.fontKey,
      sourceFontKey: measured.fallback
        ? null
        : (ch.codePointAt(0) < 0x300 ? style.latinFontKey : style.cjkFontKey) ||
          style.fontKey,
      color: style.color || m.color,
      bold: !!style.bold,
      italic: !!style.italic,
      fontBold: measured.fontBold ?? !!style.fontBold,
      fontItalic: measured.fontItalic ?? !!style.fontItalic,
      strokeWidth: style.strokeWidth || 0,
      scale,
      rotation: 0,
      vertical: !!vertical,
    };
    if (sideways) {
      // Each glyph turns counter-clockwise, but the column reads downward.
      // Rotate its ink around the PDF origin independently of the advance.
      g.rotation = 270;
      g.topDown = true;
      g.x = ox - (measured.ascent ?? size * 0.85);
      g.w = measured.inkHeight ?? size;
      g.h = (measured.inkWidth ?? measured.width) * scale;
      g.y = by + (measured.inkLeft || 0) * scale - g.h;
    }
    if (
      preserve &&
      old.text === ch && !measured.fallback && old.style?.fontResolution !== "unresolved" &&
      ["fontKey", "bold", "italic", "horizontalScale"].every(
        (k) => style[k] === old.style?.[k],
      )
    ) {
      // Preserve authoritative source ink for untouched glyphs. Browser
      // raster metrics may round a tight PDF edge outward by one pixel.
      g.x = old.x;
      g.y = old.y;
      g.w = old.w;
      g.h = old.h;
    }
    if (metrics) Object.assign(g,{x:ox,y:pen,w:size,h:size});
    if (g.bold && !g.fontBold && !(preserve && old.style?.syntheticBold && old.text === ch)) {
      const radius = (g.strokeWidth || size * 0.025) / 2;
      g.x -= radius;
      g.y -= radius;
      g.w += radius * 2;
      g.h += radius * 2;
    }
    if (ch === "\n") {
      g.w = 0;
      g.fontKey = null;
    }
    gs.push(g);
    anchors[offset] = {
      x: metrics ? ox : sideways ? ox - size * 0.85 : vertical ? col : ox,
      y: sideways ? by - (size + width) / 2 : vertical ? pen : by - size * 0.85,
      h: size,
      w: vertical ? size : 1,
      vertical: !!vertical,
    };
    offset += ch.length;
    lineSize = Math.max(lineSize, size);
    if (measured.fallback && ch.trim())
      details.push({
        start: g.start,
        end: g.end,
        text: ch,
        original: style.fontName,
        actual: measured.name,
        match: measured.match || "fallback",
        confidence: measured.confidence || "低",
      });
    if (ch === "\n" && !soft) nextLine(true);
    else pen += advance;
    previous = ch;
  }
  alignLine(gs.length, true);
  anchors[offset] = {
    x: vertical ? col : pen,
    y: vertical ? pen : base - m.size * 0.85,
    h: m.size,
    w: vertical ? m.size : 1,
    vertical: !!vertical,
  };
  const last = gs.at(-1);
  if (last && last.text !== "\n")
    anchors[offset] = {
      x: vertical ? anchors[last.start].x : last.originX + last.advance,
      y: vertical ? anchors[last.start].y + last.advance : last.baseline - last.size * 0.85,
      h: last.size,
      w: vertical ? last.size : 1,
      vertical: !!vertical,
    };
  const localLine = !column && !geometrySame && !splitLigature && preserveLine(m, gs, anchors);
  const recovered = !column && !splitLigature && placeRecovered(reference,gs,anchors);
  if (
    !column &&
    !geometrySame &&
    !localLine &&
    !recovered &&
    m.layoutMode !== "reflow" &&
    hardGapStarts(original).size
  )
    throw Error(
      "原文含固定列间距；本次修改无法保留各列位置，请缩短修改或明确选择段落重排",
    );
  const spacingData= !recovered && !column && !splitLigature ? spacingHint(m,gs,measure) : null;
  const overflow = gs.some(
    (g) =>
      g.text.trim() &&
      (g.x < f.x - 0.5 ||
        g.y < f.y - 0.5 ||
        g.x + g.w > f.x + f.width + 0.5 ||
        g.y + g.h > f.y + f.height + 0.5),
  );
  return {
    version: 1,
    text: m.text,
    glyphs: gs,
    anchors,
    frameOverset: overflow,
    overflow: overflow && !m.allowOverflow,
    mappingComplete: true,
    fallbackCount: details.length,
    fallbackDetails: details,
    ...(spacingData?{spacing:spacingData}:{}),
    ...(!recovered && geometrySame && (adjusted ? spacing.wrap : m.originalLayout?.wrap) ?
      {wrap:adjusted ? spacing.wrap : m.originalLayout.wrap} : {}),
    layoutMode: recovered ? "原始字位" : adjusted && geometrySame
      ? "局部行重排"
      : geometrySame || column
      ? "原始字位"
      : localLine
        ? "局部行重排"
        : "快速排版",
  };
}
// Every source ligature (ffi, ffl, ff, fi, fl, st) starts with "f" or "s";
// a cluster cannot start at any other glyph.
const ligatureStart = (g) =>
  !g.text || g.text[0] === "f" || g.text[0] === "s";
// Uint8Array.from(atob(s), mapFn) walks the string through the iterator
// protocol with a callback per byte: ~600 ms for an 8 MB CJK fallback face,
// on the main thread. A plain loop is ~40x faster.
export function decodeBase64(text) {
  if (typeof Uint8Array.fromBase64 === "function")
    return Uint8Array.fromBase64(text);
  const binary = atob(text),
    bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
const fontCache = new Map();
function loadFastFont(call, key) {
  if (!fontCache.has(key))
    fontCache.set(
      key,
      (async () => {
        const data = await call("font-fast", { fontKey: key });
        const family = "FolioFast_" + data.key;
        const face = new FontFace(family, decodeBase64(data.base64));
        await face.load();
        document.fonts.add(face);
        return {
          ...data,
          base64: undefined,
          family,
          coverage: new Set(data.coverage),
        };
      })().catch((e) => {
        // Transient worker failures remain retryable; malformed content-keyed
        // faces retain their deterministic rejection for this renderer session.
        if (
          e?.name !== "SyntaxError" &&
          !/invalid font|OTS|font data/i.test(e?.message || "")
        )
          fontCache.delete(key);
        throw e;
      }),
    );
  return fontCache.get(key);
}
// Share full matched faces across paragraphs and successive missing characters,
// as native/font_similarity.fallback does. Never block keystrokes on scoring.
const matchedFaces = new Map(),
  matchingFaces = new Map(),
  attemptedMatches = new Set();
const matchBucket = (key, ch) =>
  `${key}:${ch.codePointAt(0) < 0x300 ? "latin" : ch.codePointAt(0) >= 0x2e80 && ch.codePointAt(0) <= 0x9fff ? "cjk" : "other"}`;
export class FastFonts {
  static preloadFallback(call) {
    // These fixed application fonts have no document or paragraph state. The
    // same promises are adopted by prepare(), including FontFace decoding.
    return Promise.all(
      ["builtin-latin", "builtin-cjk"].map((key) => loadFastFont(call, key)),
    );
  }
  constructor(call, onMatched = () => {}, { preloadFallback = false } = {}) {
    this.call = call;
    this.onMatched = onMatched;
    this.pendingMatches = new Set();
    this.matchModel = null;
    this.preloadFallback = preloadFallback;
    this.fonts = new Map();
    this.widths = new Map();
    this.canvas = document.createElement("canvas");
    this.ctx = this.canvas.getContext("2d");
  }
  async load(key) {
    const f = await loadFastFont(this.call, key);
    this.fonts.set(key, f);
    this.fonts.set(f.key, f);
    return f;
  }
  required(m) {
    const keys = new Set(
      [m, ...(m.runs || [])]
        .flatMap((r) => [r.fontKey, r.latinFontKey, r.cjkFontKey])
        .filter(Boolean),
    );
    let i = 0,
      offset = 0,
      run = null,
      style = m;
    const runs = m.runs || [];
    for (const ch of m.text) {
      while (i < runs.length && runs[i].end <= offset) i++;
      const next = runs[i]?.start <= offset ? runs[i] : null;
      if (next !== run) {
        run = next;
        style = { ...m, ...run };
      }
      offset += ch.length;
      if (ch === "\n" || ch === "\r") continue;
      const cp = ch === "\t" ? 32 : ch.codePointAt(0),
        key =
          (cp < 0x300 ? style.latinFontKey : style.cjkFontKey) || style.fontKey;
      let f = this.fonts.get(key);
      if (f?.systemKey && !f.coverage.has(cp)) {
        const system = this.fonts.get(f.systemKey);
        if (!system) {
          // Production already has an emergency face, so new keystrokes must
          // not wait for a large same-name system font. Outline matching loads
          // the final face asynchronously and calibrates the preview afterward.
          if (!this.preloadFallback) {
            keys.add(f.systemKey);
            continue;
          }
        }
        if (system?.coverage.has(cp)) f = system;
      }
      if (
        !f?.coverage.has(cp) ||
        (f.fontBold && !style.bold) ||
        (f.fontItalic && !style.italic)
      ) {
        const primary =
          cp >= 0x2e80 && cp <= 0x9fff ? "builtin-cjk" : "builtin-latin";
        keys.add(primary);
        const face = this.fonts.get(primary);
        if (face && !face.coverage.has(cp))
          keys.add(primary === "builtin-cjk" ? "builtin-latin" : "builtin-cjk");
      }
    }
    return keys;
  }
  ready(m) {
    return [...this.required(m)].every((k) => this.fonts.has(k));
  }
  async prepare(m) {
    const keys = new Set(
      [m, ...(m.runs || [])]
        .flatMap((r) => [r.fontKey, r.latinFontKey, r.cjkFontKey])
        .filter(Boolean),
    );
    await Promise.all([...keys].map((k) => this.load(k)));
    // Prepare emergency faces without delaying a paragraph whose own fonts
    // already cover its text. Actual missing characters still await required().
    if (this.preloadFallback)
      void Promise.allSettled(["builtin-latin","builtin-cjk"].map(k=>this.load(k)));
    // At most two fallback edges: original -> same-name system -> builtin.
    for (let pass = 0; pass < 3; pass++) {
      const missing = [...this.required(m)].filter((k) => !this.fonts.has(k));
      if (!missing.length) return;
      await Promise.all(missing.map((k) => this.load(k)));
    }
  }
  replacement(key, ch) {
    const face = matchedFaces
      .get(matchBucket(key, ch))
      ?.find((f) => f.coverage.has(ch.codePointAt(0)));
    if (face) this.fonts.set(face.key, face);
    return face;
  }
  matchMissing(m) {
    this.matchModel = m;
    const runs = m.runs || [],
      requests = new Map();
    let ri = 0,
      offset = 0,
      run,
      s = null;
    for (const ch of m.text) {
      while (ri < runs.length && runs[ri].end <= offset) ri++;
      const next = runs[ri]?.start <= offset ? runs[ri] : null;
      // Spreading the whole model per character dominated typing in long
      // paragraphs; the effective style only changes at run boundaries.
      if (s === null || next !== run) {
        run = next;
        s = { ...m, ...run };
      }
      offset += ch.length;
      if (!ch.trim()) continue;
      const key =
        (ch.codePointAt(0) < 0x300 ? s.latinFontKey : s.cjkFontKey) ||
        s.fontKey;
      const source = this.fonts.get(key),
        bucket = matchBucket(key, ch);
      if (
        !source ||
        source.coverage.has(ch.codePointAt(0)) ||
        this.replacement(key, ch) ||
        (attemptedMatches.has(bucket + ":" + ch) && !matchingFaces.has(bucket))
      )
        continue;
      if (!requests.has(bucket)) requests.set(bucket, { key, ch });
    }
    for (const [bucket, { key, ch }] of requests) {
      if (this.pendingMatches.has(bucket)) continue;
      this.pendingMatches.add(bucket);
      if (!matchingFaces.has(bucket)) {
        attemptedMatches.add(bucket + ":" + ch);
        if (attemptedMatches.size > 2048)
          attemptedMatches.delete(attemptedMatches.values().next().value);
        const task = (async () => {
          // Match the same first missing scalar and default evidence set as the
          // native fallback; a full selected face normally covers the rest.
          const choice = (
            await this.call("font-recommend", { fontKey: key, missing: ch })
          ).fonts?.[0];
          if (!choice) return null;
          const selected = await this.call("font-select", {
            fontId: choice.id,
          });
          const face = await this.load(selected.fontKey);
          if (!face.coverage.has(ch.codePointAt(0))) return null;
          const matched = {
            ...face,
            match: choice.match,
            confidence: choice.confidence,
          };
          matchedFaces.set(
            bucket,
            [matched, ...(matchedFaces.get(bucket) || [])].slice(0, 4),
          );
          if (matchedFaces.size > 64)
            matchedFaces.delete(matchedFaces.keys().next().value);
          return matched;
        })()
          .catch(() => null)
          .finally(() => matchingFaces.delete(bucket));
        matchingFaces.set(bucket, task);
      }
      matchingFaces.get(bucket).then((face) => {
        this.pendingMatches.delete(bucket);
        if (!this.matchModel) return;
        if (face) {
          this.fonts.set(face.key, face);
          this.onMatched();
        }
        if (this.matchModel) this.matchMissing(this.matchModel);
      });
    }
  }
  async settle(m) {
    this.matchMissing(m);
    while (this.matchModel && this.pendingMatches.size)
      await Promise.all(
        [...this.pendingMatches].map((bucket) => matchingFaces.get(bucket)),
      );
  }
  dispose() {
    this.matchModel = null;
    this.onMatched = () => {};
  }
  measure = (ch, s) => {
    const key =
      (ch.codePointAt(0) < 0x300 ? s.latinFontKey : s.cjkFontKey) || s.fontKey;
    let f = this.fonts.get(key),
      fallback = false;
    if (f && !f.coverage.has(ch.codePointAt(0))) {
      const matched = this.replacement(key, ch);
      if (matched) {
        f = matched;
        fallback = true;
      }
    }
    if (f?.systemKey && !f.coverage.has(ch.codePointAt(0))) {
      const system = this.fonts.get(f.systemKey);
      if (system?.coverage.has(ch.codePointAt(0))) {
        f = system;
        fallback = true;
      }
    }
    if (
      !f?.coverage.has(ch.codePointAt(0)) ||
      (f.fontBold && !s.bold) ||
      (f.fontItalic && !s.italic)
    ) {
      f = this.fonts.get(
        this.fonts.get("builtin-latin")?.coverage.has(ch.codePointAt(0))
          ? "builtin-latin"
          : "builtin-cjk",
      );
      fallback = true;
    }
    if (!f?.coverage.has(ch.codePointAt(0)))
      throw Error("字体缺少字符：" + ch + "；请选择覆盖此字符的字体");
    const cache = f.key + ":" + s.size + ":" + ch;
    let metrics = this.widths.get(cache);
    if (metrics == null) {
      this.ctx.font = `${s.size}px "${f.family}"`;
      const t = this.ctx.measureText(ch);
      metrics = {
        // PDF advances are unhinted. Chromium may round small embedded
        // TrueType widths to whole pixels; never use those for PDF placement.
        width: (f.advances?.[ch.codePointAt(0)] ?? t.width / s.size) * s.size,
        inkLeft: t.actualBoundingBoxLeft,
        inkWidth: t.actualBoundingBoxLeft + t.actualBoundingBoxRight,
        ascent: t.actualBoundingBoxAscent,
        inkHeight: t.actualBoundingBoxAscent + t.actualBoundingBoxDescent,
      };
      this.widths.set(cache, metrics);
      if (this.widths.size > 20000)
        this.widths.delete(this.widths.keys().next().value);
    }
    return {
      ...metrics,
      fontKey: f.key,
      sourceKey: key,
      fallback,
      match: f.match,
      confidence: f.confidence,
      name: f.name,
      fontBold: f.fontBold,
      fontItalic: f.fontItalic,
    };
  };
  paint(canvas, layout, w, h, scale, clipFrame = null) {
    let l = w,
      t = h,
      r = 0,
      b = 0;
    for (const g of layout.glyphs) {
      if (!g.text.trim()) continue;
      l = Math.min(l, g.x - g.size * 0.4);
      t = Math.min(t, g.y - g.size * 0.25);
      r = Math.max(r, g.x + g.w + g.size * 0.4);
      b = Math.max(b, g.y + g.h + g.size * 0.25);
    }
    if (clipFrame) {
      l = Math.max(l, clipFrame.x);
      t = Math.max(t, clipFrame.y);
      r = Math.min(r, clipFrame.x + clipFrame.width);
      b = Math.min(b, clipFrame.y + clipFrame.height);
    }
    if (r <= l || b <= t) {
      canvas.width = 1;
      canvas.height = 1;
      return;
    }
    // The page edge is a warning, not an editing clip. Keep the canvas and caret
    // reachable on the pasteboard; the PDF page retains its physical bounds.
    const cw = Math.max(1, r - l),
      ch = Math.max(1, b - t),
      z = Math.min(
        scale * (devicePixelRatio || 1),
        3,
        Math.sqrt(8000000 / (cw * ch)),
      );
    const iw = Math.ceil(cw * z),
      ih = Math.ceil(ch * z);
    if (canvas.width !== iw) canvas.width = iw;
    if (canvas.height !== ih) canvas.height = ih;
    canvas.style.inset = "auto";
    canvas.style.left = (l / w) * 100 + "%";
    canvas.style.top = (t / h) * 100 + "%";
    canvas.style.width = (cw / w) * 100 + "%";
    canvas.style.height = (ch / h) * 100 + "%";
    const c = canvas.getContext("2d");
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, iw, ih);
    c.scale(z, z);
    c.translate(-l, -t);
    c.save();
    if (clipFrame) {
      c.beginPath();
      c.rect(clipFrame.x, clipFrame.y, clipFrame.width, clipFrame.height);
      c.clip();
    }
    // Per-glyph save()/restore() and re-parsing the same CSS font string cost
    // more than fillText itself on long paragraphs. Reset only the transform
    // (the clip is unaffected) and set font/colour when they change.
    const ex = -l * z,
      ey = -t * z;
    let font = null,
      color = null,
      lineWidth = null;
    for (let index = 0; index < layout.glyphs.length; index++) {
      const g = layout.glyphs[index];
      if (
        clipFrame &&
        (g.y > b + g.size ||
          g.y + g.h < t - g.size ||
          g.x > r + g.size ||
          g.x + g.w < l - g.size)
      )
        continue;
      if (!g.text.trim()) continue;
      const f = this.fonts.get(g.fontKey);
      if (!f) continue;
      const cluster = ligatureStart(g)
        ? sourceLigature(layout.glyphs, index, f.coverage)
        : { text: g.text, count: 1 };
      index += cluster.count - 1;
      c.setTransform(z, 0, 0, z, ex, ey);
      c.translate(g.originX, g.baseline);
      if (g.rotation) c.rotate((g.rotation * Math.PI) / 180);
      const skew = g.italic && !g.fontItalic ? -0.22 : 0;
      if (g.scale !== 1 || skew) c.transform(g.scale, 0, skew, 1, 0, 0);
      const nextFont = `${g.size}px "${f.family}"`;
      if (nextFont !== font) c.font = font = nextFont;
      const fill = g.color || "#000000";
      if (fill !== color) {
        c.fillStyle = c.strokeStyle = color = fill;
      }
      c.fillText(cluster.text, 0, 0);
      if (g.bold && !g.fontBold) {
        const width = g.strokeWidth || g.size * 0.025;
        if (width !== lineWidth) c.lineWidth = lineWidth = width;
        c.strokeText(cluster.text, 0, 0);
      }
    }
    c.restore();
  }
}
