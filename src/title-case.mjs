const words = /\p{L}[\p{L}\p{M}\p{N}'’]*/gu;
const modes = {
  upper: (s) => s.toUpperCase(),
  lower: (s) => s.toLowerCase(),
  title: (s) => s.toLowerCase().replace(words, word =>
    word.replace(/^\p{L}/u, c => c.toUpperCase())),
  sentence: (s) => s.toLowerCase().replace(/\p{L}/u, c => c.toUpperCase()),
};

export function caseFormatter(mode, exceptions = "") {
  if (!Object.hasOwn(modes, mode)) throw Error("大小写模式无效");
  if (!exceptions.trim()) return modes[mode];
  // Retain the user's preferred spelling in e.g. "iOS", "PDF", "and".
  const keep = new Map(exceptions.split(/[,，;；\s]+/u).filter(Boolean).map(s => [s.toLowerCase(), s]));
  return s => modes[mode](s).replace(words, word => keep.get(word.toLowerCase()) ?? word);
}
