# Folio PDF Studio 2.10.0

[English](RELEASE-2.10.0.md) · [简体中文](RELEASE-2.10.0.zh-Hans.md) · [繁體中文](RELEASE-2.10.0.zh-Hant.md)

## Working with pages and forms

- If text overflows a horizontal frame, open the warning and choose **Fit text to frame**. Folio measures the paragraph at several sizes. Formatting stays proportional and you can undo the change.
- In **Organize pages**, select the pages to number and open **Page marks**. Insert a Bates number, set its first value and minimum digits, and add text around `{bates}`. Numbering follows output order and respects page rotation.
- In **Document tools**, add single-line or multiline text fields and checkboxes. Fill in the fields you want to change. Read-only fields, signatures and unsupported field types are left alone. Save a copy before modifying any signed PDF. Rewriting the file can invalidate signatures.
- Choose **Export images** for page PNGs or embedded raster images from up to 100 pages. The ZIP includes a manifest and separate soft masks in embedded mode. Reused image objects are exported once. Inline images are skipped.

## Editing and performance

- Adding marks without moving or resizing pages now avoids an extra document copy on ordinary unencrypted PDF 1.4–2.0 files. Drag selection gives priority to the visible text under the pointer when text spans overlap.

- Editing the original page preserves the PDF 2.0 header. Adding page marks or reordering all original pages keeps the tag tree, associated files and XMP metadata. New page marks are identified as artifacts.

- Large fonts reuse the same unspaced font data across point sizes. Artwork inspection avoids unnecessary text analysis. Document tools request metadata and form fields only when needed.
- Text editing handles additional 2048-unit CFF fonts, ligatures and hyphen extraction. A blank page without resources can receive a text box. Text used for clipping is protected, and adjusting a stencil preserves its fill context.
- The start screen, navigation, annotation controls and compact formatting panel have updated spacing and keyboard focus. Review overset text and reading order before saving complex layouts. Some tagged, overlapping or unsupported content still requires separate edits.
