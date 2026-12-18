# Folio PDF Studio 3.0.0

[English](RELEASE-3.0.0.md) · [简体中文](RELEASE-3.0.0.zh-Hans.md) · [繁體中文](RELEASE-3.0.0.zh-Hant.md)

## Bookmarks and review

- Open **Bookmark tools** to build an outline from highlights, comments, internal links, tagged headings, named destinations, page labels or search terms. Choose where to insert the new entries.
- Save **Quick bookmark titles** with the current page label, selected text or first line. Preview a branch before inserting it. Move sections, add covers and generate linked contents with page numbers.
- Import from a second PDF, a PDF-XChange bookmark file or an AutoBookmark TXT control file. Match by page label or adjust the page offset. For a folder of PDFs, pair each one with its own same-name outline and save copies. Check the preview for unresolved actions.
- In a single-file import, web and relative PDF links are optional. Scripts and menu commands stay out of the document. When creating bookmarks from a folder, keep linked documents in their relative locations.
- Number headings, create a linked table of contents or link matching titles in the body. Convert local jumps between named and direct destinations while keeping their coordinates and zoom. Review the page ranges before reordering or printing sections.
- Use the comments sidebar to find a note, jump to its location and follow replies.

## Editing, OCR and saving

- Drag one of eight handles to resize the text frame. Turn on **Scale text with frame** to resize the lettering too. Hold **Ctrl** while dragging to keep the proportions. Use the upper handle to rotate and hold **Shift** for 15° steps.
- Enter a precise position, size, rotation or skew in the transform panel. **Smart guides** help align nearby frames. Hold **Alt** to suspend snapping. Use **Reset** to return to the starting geometry.
- Hold **Ctrl** and turn the wheel over the OCR preview to zoom around the pointer. Page frames stay in place as recognition results arrive. Check low-confidence text against the scan.
- Paragraph editing accounts for clipping, table cells, embedded fonts and tagged text. Check the proposed fit when letters approach a clipping boundary. If an edit changes the order of overlapping objects, review the result before accepting it.
- If another program has changed the file, save the current work under a different name or cancel and keep editing. For supported files with a damaged cross-reference table, open a repaired copy and check it before saving. Keep the original.
- **Outline text** converts eligible visible glyphs to paths in a separate PDF. Choose pages and fonts, then drag the preview divider to inspect the change. Converted lettering loses text search and editing. Invisible OCR text, comments and form fields stay separate. Some fonts and drawing modes cannot be converted.

## PDF tools and optional AI

- In **Document information**, find a font, check its embedding status and jump to a page that uses it. Export the list to CSV. The `folio_fonts` MCP tool can inspect fonts in the current document.
- For supported documents with invalid page boundaries, create a separate repaired copy. Check page edges and orientation before using it.
- Associated files can be inspected at more locations in the PDF. Bookmarks, page labels and attachment handling include additional checks for shared references and unusual name trees.
- The MCP tools `folio_paragraphs` and `folio_replace_text` let an assistant locate paragraphs and preview replacements. Applying a batch requires an explicit apply request and a current document revision. The changes can be undone together. Check the provider and the content you share before using a remote model.
