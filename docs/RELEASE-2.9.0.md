# Folio PDF Studio 2.9.0

[English](RELEASE-2.9.0.md) · [简体中文](RELEASE-2.9.0.zh-Hans.md) · [繁體中文](RELEASE-2.9.0.zh-Hant.md)

## Open a batch and choose what to read first

Add several files to an existing window. Windows forwards files opened from Explorer to the running app. Click a waiting tab to give it priority. The queue opens up to two files at a time. Files of 96 MiB or more use a separate large-file path. Existing editing limits for large files still apply.

With one document already open, adding the same two small files took a median **1.35 s**, down from **8.48 s**. Each figure covers three runs on the same machine using development builds before and after the tab changes. [Measurements and test conditions](PERFORMANCE-2.9.0.md)

## Read and navigate

- Open and Save share the same visual emphasis. Filter recent files by name or path.
- Press `F8` for focused reading and `Esc` to restore the sidebars. Drag the progress slider to preview a page number and release to jump.
- Press `Ctrl+Shift+P` to run a command, enter a page number or type `#` and part of a bookmark title. Use `Ctrl+Shift+K` to search the grouped tool library. Preferences now has its own search field.

![Grouped tools and search](images/2.9.0/tools.png)

## Work with longer documents

Large bookmark trees and thumbnail navigation respond faster. Repeated text searches reuse indexed page text. Editing the query cancels the previous search. Native font processing reuses previous work when rebuilding fonts.

![Searchable preferences](images/2.9.0/settings.png)
