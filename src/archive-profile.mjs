// XMP is a declaration. Only an independent validator can assert conformance.
export const archiveProfiles = [
  "1a", "1b", "2a", "2b", "2u", "3a", "3b", "3u", "4", "4e", "4f",
];

export function archiveProfile(metadata) {
  if (!metadata) return null;
  let part = metadata.get("pdfaid:part");
  let level = metadata.get("pdfaid:conformance");
  // Some exporters put the identification in RDF attributes. PDF.js's
  // flattened metadata map only includes element values for those files.
  if ((!part || !level) && metadata.getRaw && globalThis.DOMParser) {
    const xml = metadata.getRaw();
    if (xml && xml.length < 2_000_000 && !/<!DOCTYPE/i.test(xml)) {
      const dom = new DOMParser().parseFromString(xml, "application/xml");
      const ns = "http://www.aiim.org/pdfa/ns/id/";
      const descriptions = dom.getElementsByTagNameNS(
        "http://www.w3.org/1999/02/22-rdf-syntax-ns#", "Description",
      );
      for (const node of descriptions) {
        const read = key => node.getAttributeNS(ns, key)
          || node.getElementsByTagNameNS(ns, key)[0]?.textContent;
        if (!read("part")) continue;
        part = read("part");
        level = read("conformance");
        break;
      }
    }
  }
  if (typeof part !== "string" || (level != null && typeof level !== "string")) return null;
  const profile = part.trim() + (level || "").trim().toLowerCase();
  return archiveProfiles.includes(profile) ? profile : null;
}
