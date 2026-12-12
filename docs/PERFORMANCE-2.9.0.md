# Folio 2.9.0 performance and interaction review

## Opening more files

The former queue read, parsed, rendered and captured one entire viewport before reserving the next tab. On Windows, the hidden editor sometimes received only one animation callback per second. A trace of one real document showed six slow callbacks and a first page ready at about 6.55 s from navigation. The same page reached that point in 0.86 s after the scheduling change.

- Reserve every tab in input order. Consecutive Open, drop and Windows launch requests share a two-slot queue. Selecting a waiting tab gives it priority at the next free slot. Paths already open are reused.
- Files of at least 96 MiB share one heavy-load slot. A small file can proceed while a large file is loading. Each editor retains its PDF buffers, canvases, selection and undo history. There is no hard cap on the memory of all open documents combined.
- A small local change to the bundled PDF.js renderer lets prepared pages run independently of throttled frame callbacks. It retains screen annotations and layers. The main process requests a one-pixel compositor sample before swapping views.
- Yield between 2 MiB hash chunks. Defer native font warm-up until after opening and register files above 96 MiB on first native use. Serialize recent-file updates to prevent lost entries.

### Local timings

The same Windows machine ran the Electron development build immediately before and after these tab changes. The first PDF was already open. The harness measured IPC request to completion of all new editors, including the first page and view preparation. The observer also watched the tab strip. The small pair was tested twice as one batch and once as two overlapping requests. Other rows are individual runs. OS cache state and background activity can affect the numbers.

| Additional files | Before | After |
| --- | ---: | ---: |
| Two PDFs below 0.5 MiB each, median of three | 8.48 s | 1.35 s |
| Four PDFs, about 2 to 43 MiB each, one batch | 6.77 s | 3.27 s |
| Same four files, separate overlapping requests | 7.20 s | 3.63 s |
| 161 MiB plus 0.38 MiB | 7.81 s | 1.91 s |
| 679 MiB plus 2.8 MiB | 14.94 s | 6.59 s |

All tab placeholders appeared within 4 to 20 ms in those seven development runs. In the last row the smaller file finished in 2.16 s.

The packaged Windows executable was also tested in 13 runs covering all 37 readable files and nine additional samples in groups of three to seven, with some files reused. Placeholders appeared in 4 to 16 ms. For the same small pair the three completion times were 1.62 s, 1.24 s and 1.36 s. When adding the 679 MiB file and the 2.8 MiB file together, the smaller one was ready after 2.19 s and the larger one after 7.43 s. Selecting a prepared tab and confirming its state over IPC took 12 ms median. This last measurement excludes display latency.

Use `node tests/multi-open-290.cjs` with three or more local paths, or add `--split` for separate requests. The first path is opened alone. Without paths, the test makes copies of the public demo. `tests/shell-open-290.cjs` exercises additional Folio launches and duplicate paths. `tests/document-tabs-280.test.mjs` covers controlled delays, cancellation, errors and selection. Test profiles are isolated.

## Other work

| Area | Previous bottleneck | Change and local check |
| --- | --- | --- |
| Reading | Geometry scans on scroll and stale pending renders | Indexed geometry, cancellation and a moving scroll origin for heights beyond browser limits. A synthetic 100,000-page index reused one real demo page to exercise navigation. This measures scrolling only. |
| Bookmarks | Rebuilding unchanged tree indexes during expansion | Cache indexes by outline identity. Toggling a flat 20,000-item outline took 0.5 ms median versus 7.7 ms in a local 40-operation test. |
| Search | Recreating result nodes and accumulating cached page text | Windowed results, keyboard access through 20,000 matches, and a 24 MiB cache budget excluding active hits. Cold text extraction still takes time and may dominate. |
| Fonts | Per-byte work and temporary allocations during font rebuilding | Three bundled fonts rebuilt byte-for-byte identically. Peak extra Python allocations in one bundled Chinese font rebuild fell from 120.1 MB to 21.4 MB. This is an isolated allocation measurement. |
| Workspace | Long action names crowded the ribbon, and settings and menu commands were difficult to locate | Short contextual labels with full accessible names, grouped tool search, settings filtering and a reading mode. Electron checked eight categories, three languages and three window widths. |

## Real-document coverage

The private test set contained 38 original PDFs with 6,198 pages. Work ran on local copies. The 37 readable files contained 6,190 pages. Checks included representative page rendering, zoom, thumbnail navigation, search and original hashes. One encrypted file was cancelled at its password prompt. Another nine samples from linked folders were tested separately and may overlap the first set.

Native edit tests used 72 sampled pages from the readable files. All 37 sampled documents passed inspection, text insertion, save-as and reopening. Of 22 eligible paragraph replacements, 19 used precise layout, one used the fast path and two triggered clipping or tagging safeguards. The remaining files had no eligible sample paragraph. All 38 original hashes remained unchanged.

The release uses local Windows validation. It does not claim every PDF, monitor scale, printer, Windows version, live model endpoint or third-party reader has been tested. The portable executable is unsigned.

[Release notes](RELEASE-2.9.0.md) · [Public demo](examples/Folio-Demo.pdf)
