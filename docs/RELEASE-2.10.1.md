# Folio PDF Studio 2.10.1

[English](RELEASE-2.10.1.md) · [简体中文](RELEASE-2.10.1.zh-Hans.md) · [繁體中文](RELEASE-2.10.1.zh-Hant.md)

## Bookmark navigation and sidebar clarity

- Bookmark jumps now respect ISO 32000-2 destination rules: `/XYZ` destinations with `zoom` set to `0` or `null` keep the active zoom mode (such as Fit Width) instead of locking to a fixed percentage, missing `null` coordinates no longer inherit a scroll position from the previous page, and out-of-range coordinates are clamped to page bounds across all rotations.
- Jumping to a bookmark near the bottom of a page no longer flips to the next page on the follow-up scroll frame. Smart TOC retains heading coordinates when a verified internal link matches an extracted heading.
- The bookmark sidebar removes the duplicate left indicator bar on selected rows and highlights only the active reading section on pages with multiple bookmarks, with proper spacing for root-level disclosure icons.

## PDF 2.0 standards, reliability and security

- Duplicating, copy-pasting or splitting original PDF bookmarks now allocates distinct indirect object references on save, preventing outline cycles and data loss. Incremental grafting treats dangling indirect references as `null` per ISO 32000-2 §7.3.10, and outline `/Count` values follow ISO 32000-2 §12.3.3.
- Image compression and layer/tag structure edits preserve PDF encryption. Resizing pages scales annotation `/QuadPoints` alongside `/Rect` per ISO 32000-2 §12.5.6.10. Blank pages without `/Resources` no longer crash inspection or artwork placement, PDF/X export handles non-ASCII `%TEMP%` paths, and table exports strip illegal XML control characters and escape leading `-` in CSV/TSV.
- Hardened creative asset, key-file, document-assembly format and SSRF IPv6/redirect checks; fixed Smart TOC modal class cleanup, `saveMode`/`wheelLines` persistence, single/two-page boundary scroll wrapping, freehand ink stroke geometry, zoom dropdown `<option>` growth, portable updater uppercase SHA-256 verification and rollback cleanup, OCR queue atomic writes, and native handle cleanup.
