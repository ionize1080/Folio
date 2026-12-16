// Printed labels are evidence, never a physical-page offset. Keep numbering
// systems separate: preliminary page xii is not body page 12.
export function resolvePageInput(value, labels) {
  const typed = String(value ?? "").trim();
  if (!typed) return null;
  if (/^\d+$/.test(typed)) return Number(typed);
  if (!Array.isArray(labels)) return null;
  const label = /^=\s*\d+$/.test(typed) ? typed.slice(1).trim() : typed;
  let index = labels.indexOf(label);
  if (index < 0) {
    const folded = label.toLowerCase();
    index = labels.findIndex(s => String(s || "").toLowerCase() === folded);
  }
  return index < 0 ? null : index + 1;
}

const zeros = [
  0x30, 0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66,
  0xce6, 0xd66, 0xde6, 0xe50, 0xed0, 0xf20, 0x1040, 0x1090, 0x17e0, 0x1810,
  0xff10,
];
const chineseDigits = new Map(
  [..."零〇一二三四五六七八九"].map((c, i) => [c, Math.max(0, i - 1)]),
);
for (const [c, n] of Object.entries({
  壹: 1,
  贰: 2,
  貳: 2,
  叁: 3,
  參: 3,
  肆: 4,
  伍: 5,
  陆: 6,
  陸: 6,
  柒: 7,
  捌: 8,
  玖: 9,
  两: 2,
  兩: 2,
}))
  chineseDigits.set(c, n);
function chineseNumber(s) {
  if ([...s].every((c) => chineseDigits.has(c)))
    return Number([...s].map((c) => chineseDigits.get(c)).join(""));
  const units = {
    十: 10,
    拾: 10,
    百: 100,
    佰: 100,
    千: 1000,
    仟: 1000,
    万: 10000,
    萬: 10000,
  };
  let total = 0,
    section = 0,
    digit = null,
    last = 10000,
    large = false;
  for (const c of s) {
    if (chineseDigits.has(c)) {
      const n = chineseDigits.get(c);
      if (digit !== null && digit !== 0) return null;
      digit = n;
    } else if (units[c]) {
      const u = units[c];
      if (u === 10000) {
        if (large || !(section || digit)) return null;
        total = (section + (digit || 0)) * u;
        section = 0;
        last = 10000;
        large = true;
      } else {
        if (u >= last || (digit === null && !(u === 10 && section === 0)))
          return null;
        section += (digit ?? 1) * u;
        last = u;
      }
      digit = null;
    } else return null;
  }
  return total + section + (digit || 0);
}
export function parsePageLabel(raw, { alphabetic = false } = {}) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 80) return null;
  let s = raw.normalize("NFKC").trim();
  for (const [a, b] of [
    ["(", ")"],
    ["[", "]"],
    ["【", "】"],
    ["〔", "〕"],
  ])
    if (s.startsWith(a) && s.endsWith(b))
      s = s.slice(a.length, -b.length).trim();
  s = s.replace(/^第\s*(.+?)\s*页$/u, "$1");
  s = [...s]
    .map((c) => {
      const cp = c.codePointAt(0),
        z = zeros.find((z) => cp >= z && cp < z + 10);
      return z === undefined ? c : String(cp - z);
    })
    .join("");
  let value = null,
    system = "decimal",
    prefix = "";
  if (/^\d+$/u.test(s)) value = Number(s);
  else if (alphabetic && /^([a-z])\1*$/i.test(s)) {
    // ISO 32000-2 Table 161: AA, BB, … ZZ, AAA.
    system = "alphabetic";
    value = (s.length - 1) * 26 + s.toUpperCase().charCodeAt(0) - 64;
  } else if (alphabetic && /^[a-z]{1,4}$/i.test(s)) {
    system = "alphabetic";
    // Keep spreadsheet-style printed labels distinct from PDF repetitions.
    prefix = s.toUpperCase();
    value = [...s.toUpperCase()].reduce(
      (n, c) => n * 26 + c.charCodeAt(0) - 64,
      0,
    );
  } else if (
    /^[零〇一二三四五六七八九十百千万萬壹贰貳叁參肆伍陆陸柒捌玖拾佰仟两兩]+$/u.test(
      s,
    )
  )
    value = chineseNumber(s);
  else if (
    /^(?=[MDCLXVI]+$)M*(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/i.test(
      s,
    )
  ) {
    system = "roman";
    value = 0;
    const v = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 },
      a = [...s.toUpperCase()];
    a.forEach((c, i) => (value += v[c] < (v[a[i + 1]] || 0) ? -v[c] : v[c]));
  } else {
    const m = s.match(/^([\p{L}]+)\s*[-–—]\s*(\d+)$/u);
    if (!m) return null;
    system = "prefixed";
    prefix = m[1].toLocaleUpperCase("en-US");
    value = Number(m[2]);
  }
  if (!Number.isSafeInteger(value) || value < 1 || value > 1000000) return null;
  return { raw, system, prefix, value, key: `${system}:${prefix}:${value}` };
}
const romanDigits = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"],
  [100, "C"], [90, "XC"], [50, "L"], [40, "XL"],
  [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
];
export function formatPageLabel(style, value, prefix = "") {
  if (!style) return prefix;
  if (!Number.isSafeInteger(value) || value < 1) return "";
  let digits = String(value);
  if (style === "A" || style === "a") {
    const count = Math.ceil(value / 26);
    if (count <= 65536) digits = String.fromCharCode(65 + ((value - 1) % 26)).repeat(count);
  } else if ((style === "r" || style === "R") && Math.floor(value / 1000) <= 65536) {
    digits = "";
    for (const [unit, sym] of romanDigits) {
      digits += sym.repeat(Math.floor(value / unit));
      value %= unit;
    }
  }
  return prefix + (style === "r" || style === "a" ? digits.toLowerCase() : digits);
}

export function pageLabelPreview(ranges, pages, anchor = 1, count = 12) {
  const sorted = [...ranges].sort((a, b) => a.startPage - b.startPage);
  const first = Math.max(1, Math.min(anchor, pages - count + 1));
  let index = -1;
  const labels = [];
  for (let page = first; page <= pages && page < first + count; page++) {
    while (sorted[index + 1]?.startPage <= page) index++;
    const r = sorted[index];
    const label = r ? formatPageLabel(r.style, r.start + page - r.startPage, r.prefix) : String(page);
    labels.push({ page, label });
  }
  return labels;
}

export const samePageLabel = (a, b) => {
  const x = parsePageLabel(a),
    y = parsePageLabel(b);
  return !!x && !!y && x.key === y.key;
};
