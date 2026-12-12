// A page inspection belongs to immutable PDF bytes, not to the current camera
// or edit draft. Reuse it when entering editing again, and share in-flight work.
export function createPageInspectionCache(inspect, maxPages = 3) {
  const sources = new WeakMap();
  function lookup(source, page, kind = "full") {
    let pages = sources.get(source);
    if (!pages) sources.set(source, (pages = new Map()));
    const entry = pages.get(page) || {};
    pages.delete(page);
    pages.set(page, entry);
    while (pages.size > maxPages) pages.delete(pages.keys().next().value);

    // A text inspection also contains paths and images. Never pay for fonts
    // on an image-only visit, or promote partial results to a text inspection.
    // A failed font/table warm-up must not disable an otherwise readable image.
    const broader = kind !== "full" && (entry.full || (kind === "images" && entry.graphics));
    if (broader) return broader.catch(error => {
      if (sources.get(source)?.get(page) !== entry) throw error;
      return lookup(source, page, kind);
    });
    if (!entry[kind]) {
      const task = Promise.resolve().then(() => inspect(source, page, kind));
      entry[kind] = task;
      task.then(() => {
        if (kind === "full") delete entry.graphics;
        if (kind !== "images") delete entry.images;
      }, () => { delete entry[kind]; });
    }
    return entry[kind];
  }
  const read = async (source, page) => structuredClone(await lookup(source, page));
  // Speculative warm-up has no consumer for the potentially large glyph tree.
  read.warm = async (source, page) => { await lookup(source, page); };
  read.artwork = async (source, page, includePaths = false) => {
    const kind = includePaths ? "graphics" : "images";
    const { objects, pageOrigin, pageRotation } = await lookup(source, page, kind);
    // Project before cloning so large text and font trees stay out of this path.
    return structuredClone({
      pageOrigin, pageRotation,
      objects: objects.filter(o => o.type === "image" || (includePaths && o.type === "path")),
    });
  };
  read.release = source => sources.delete(source);
  return read;
}
