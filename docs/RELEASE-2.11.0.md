# Folio PDF Studio 2.11.0

[English](RELEASE-2.11.0.md) · [简体中文](RELEASE-2.11.0.zh-Hans.md) · [繁體中文](RELEASE-2.11.0.zh-Hant.md)

## ISO 32000-2 standards suite and commercial-grade document tools

- **True Redaction & Sanitization (§12.5.6.23)**: Permanently erases underlying text, clipped image pixels and vector strokes by keyword, regular expression or built-in PII detectors (email, phone, national ID, bank card), with pre-burn match preview, post-save residual verification, and optional metadata/XMP/JavaScript/thumbnail sanitization.
- **Attachments & Associated Files Manager (§7.11 & §14.13)**: Lists embedded files (`/Names/EmbeddedFiles`), PDF 2.0 associated files (`/AF` with `/AFRelationship`) and page `/FileAttachment` annotations; extracts single files or all attachments as ZIP, embeds new files with MD5 `/CheckSum` and `/Params`, and removes attachments cleanly while preserving encryption.
- **Logical Page Labels Editor & Navigation (§12.4.2)**: Inspects and edits `/PageLabels` number trees (decimal, uppercase/lowercase Roman, uppercase/lowercase alphabetic and custom prefixes) with live preview, and allows jumping directly by page label (such as `ii` or `App-A`) in the page box or via `:label` in the Command Palette (`Ctrl+Shift+P`).
- **Initial View / Viewer Preferences (§12.2 & §7.7.2)**: Honors `/PageMode` (`UseOutlines`/`UseThumbs`) and `/ViewerPreferences` (`DisplayDocTitle`) when opening PDFs with remembered view disabled, and adds an editor for `/PageLayout`, `/PageMode`, `/Direction` (`L2R`/`R2L`), `/DisplayDocTitle`, `/FitWindow`, `/CenterWindow`, `/PrintScaling` and opening page.

## Forms, comments, signatures, chapter split and reliability

- **Comments Summary & Export (§12.5)**: Lists all document annotations with type/author/content filtering, one-click jump to page, and formula-safe CSV or Markdown export.
- **Digital Signature Inspector (§12.8)**: Inspects `/FT /Sig` and `/DocTimeStamp` dictionaries, certificate subject CN/O attributes, signing time, reason/location and `/ByteRange` whole-file coverage versus post-signing incremental updates.
- **Flatten Forms & Annotations + Choice/Radio Form Filling (§12.7)**: Bakes interactive form widgets and annotations into static page content streams, and adds Combobox/Listbox/Radio form field inspection and filling.
- **Split PDF by Top-Level Bookmarks & Dialog Responsiveness**: Splits long books/yearbooks automatically into chapter-named PDFs by top-level outline entries; fixes the Document Tools close-button race during background metadata/form preloading; enriches Document Inspect with an ISO 32000-2 standards health summary.
