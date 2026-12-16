// The layout engine paints RTL text in logical order at decreasing X
// positions. PDF.js separates the positioned glyphs and can then reverse
// the scalars *within* a single lam-alef or base-plus-mark glyph. Only
// correct these clusters in our own paragraphs, never an imported word.
const splitCluster = /^(?:[اأإآ]ل|\p{M}+[\p{Script=Arabic}\p{Script=Hebrew}])$/u;

export function readingItems(items, keepTags = false) {
  const out = [];
  let depth = 0, paragraph = 0;
  for (const item of items) {
    if (item.type === "beginMarkedContent" || item.type === "beginMarkedContentProps") {
      depth++;
      if (!paragraph && item.tag === "FolioParagraph") paragraph = depth;
    } else if (item.type === "endMarkedContent") {
      if (paragraph === depth) paragraph = 0;
      depth = Math.max(0, depth - 1);
    } else {
      out.push(paragraph && item.dir === "rtl" && splitCluster.test(item.str)
        ? { ...item, str: Array.from(item.str).reverse().join("") }
        : item);
      continue;
    }
    if (keepTags) out.push(item);
  }
  return out;
}

export async function readingContent(page, keepTags = false) {
  const content = await page.getTextContent({includeMarkedContent:true});
  if (!content.items.some(item => item.type || item.dir === "rtl")) return content;
  return { ...content, items: readingItems(content.items, keepTags) };
}

const rightToLeft = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;
const latinOrDigits = /^[\p{Script=Latin}\p{Number}.,\/+%-]+$/u;

// This runs after geometric row/column separation, so a heading cannot
// collect text from another column. Preserve digit order in split runs.
export function headingOrder(row) {
  if (!row.some(f => rightToLeft.test(f.text))) return row;
  let base;
  for (let j = row.length - 1; j >= 0; j--) {
    const ch = row[j].text.match(/\p{L}/u)?.[0];
    if (ch) { base = ch; break; }
  }
  if (!rightToLeft.test(base || "")) return row;
  const groups = [];
  for (const item of row) {
    const current = groups.at(-1), previous = current?.at(-1);
    if (previous && latinOrDigits.test(previous.text) && latinOrDigits.test(item.text) &&
        item.left - previous.right <= Math.max(1,(item.bottom-item.top)*.18))
      current.push(item);
    else groups.push([item]);
  }
  return groups.reverse().flat();
}
