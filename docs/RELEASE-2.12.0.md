# Folio PDF Studio 2.12.0

[English](RELEASE-2.12.0.md) · [简体中文](RELEASE-2.12.0.zh-Hans.md) · [繁體中文](RELEASE-2.12.0.zh-Hant.md)

## Bookmarks and review

- Open **Bookmark tools** to build an outline from highlights, comments, internal links, tagged headings, named destinations, page labels or search terms. Choose where to insert the new entries.
- Number headings, create a linked table of contents or link matching titles in the body. Convert local jumps between named and direct destinations while keeping their coordinates and zoom. Review the page ranges before reordering or printing sections.
- Use the comments sidebar to find a note, jump to its location and follow replies.

## Editing, OCR and saving

- Hold **Ctrl** and turn the wheel over the OCR preview to zoom around the pointer. Page frames stay in place as recognition results arrive. Check low-confidence text against the scan.
- Paragraph editing accounts for clipping, table cells, embedded fonts and tagged text. Check the proposed fit when letters approach a clipping boundary. If an edit changes the order of overlapping objects, review the result before accepting it.
- If another program has changed the file, save the current work under a different name or cancel and keep editing. For supported files with a damaged cross-reference table, open a repaired copy and check it before saving. Keep the original.
- **Outline text** converts eligible visible glyphs to paths in a separate PDF. Choose pages and fonts, then drag the preview divider to inspect the change. Converted lettering loses text search and editing. Invisible OCR text, comments and form fields stay separate. Some fonts and drawing modes cannot be converted.

## PDF tools and optional AI

- Associated files can be inspected at more locations in the PDF. Bookmarks, page labels and attachment handling include additional checks for shared references and unusual name trees.
- The MCP tools `folio_paragraphs` and `folio_replace_text` let an assistant locate paragraphs and preview replacements. Applying a batch requires an explicit apply request and a current document revision. The changes can be undone together. Check the provider and the content you share before using a remote model.
