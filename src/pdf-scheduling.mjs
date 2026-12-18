import { ParseSpeeds } from "./vendor/pdf-lib.js";

// The document and exchange workers already run off the UI thread. Yielding
// by timer every 100 PDF objects can otherwise cost seconds on Windows.
// Keep cooperative batches for callers that load this module in a window.
export const pdfObjectBatch = typeof document === "undefined" ? ParseSpeeds.Fastest : ParseSpeeds.Fast;
