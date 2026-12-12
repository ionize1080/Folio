// Long books and high zoom can exceed Chromium's layout limit. Only the
// scrollbar is compressed. Page positions, PDF transforms and scroll deltas
// stay in document pixels. The spare headroom also keeps subpixel positioning
// precise enough for the text layer at the far end of the strip.
export const MAX_SCROLL_LENGTH = 16_000_000;

export function virtualAxis(host, length, horizontal = false) {
  if (length <= MAX_SCROLL_LENGTH) return null;
  const pos = horizontal ? "scrollLeft" : "scrollTop";
  const size = horizontal ? "clientWidth" : "clientHeight";
  let physical, logical;
  const scale = () => (length - host[size]) / (MAX_SCROLL_LENGTH - host[size]);
  return {
    get value() {
      const actual = host[pos];
      // Preserve exact coordinates after a jump (native scroll offsets
      // are rounded to device pixels), until a native scrollbar move.
      if (physical === actual) return logical;
      return Math.min(length - host[size], Math.max(0, actual * scale()));
    },
    set value(target) {
      logical = Math.max(0, Math.min(length - host[size], target));
      host[pos] = logical / scale();
      physical = host[pos];
    },
  };
}
