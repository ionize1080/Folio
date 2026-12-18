import { EncryptedPDFError } from "./vendor/pdf-lib.js";
import { PdfEngine } from "./pdf-core.mjs";
let engine = new PdfEngine();
// The bundled ES5 pdf-lib Error subclass does not reliably preserve instanceof.
// Compare its exact generated message as well; unrelated parse errors stay strict.
const encryptedErrorMessage = new EncryptedPDFError().message;
let chain = Promise.resolve();
onmessage = (e) => {
  chain = chain.then(async () => {
    const { id, method, args } = e.data;
    try {
      if (!["open", "pageBoxCopy", "save", "pendingCopy", "commitSave", "discardSave", "extractPages", "merge", "comments", "destinations", "pageLinks", "remoteDestination"].includes(method))
        throw Error("Unknown method");
      const result = await engine[method](args, progress=>postMessage({id,progress}));
      postMessage(
        { id, result },
        result instanceof Uint8Array ? [result.buffer] : result?.bytes instanceof Uint8Array ? [result.bytes.buffer] : [],
      );
    } catch (err) {
      const code = err instanceof EncryptedPDFError || err.message === encryptedErrorMessage
        ? "PDF_ENCRYPTED"
        : method === "open" && /^Trying to parse invalid object:/.test(err.message)
          ? "PDF_INVALID_OBJECT" : null;
      postMessage({ id, error: err.message || String(err), code });
    }
  });
};
