// Dedicated persistent process: OCR / large PDF writes never queue ahead of a keystroke.
const { NativeBridge } = require("./native-bridge.cjs");
const { validateModel } = require("./flow-validation.cjs");
class FlowLayout {
  constructor(root, python) {
    this.bridge = new NativeBridge(root, python);
  }
  prime() {
    return this.bridge.request({ command: "flow-prime-layout" });
  }
  async render(input) {
    const model = validateModel(input);
    const result = await this.bridge.request({ command: "flow-layout", model });
    return { ...result, bytes: Buffer.from(result.fragment, "base64") };
  }
  close() {
    this.bridge.cancel();
  }
}
// The product has one rendering implementation.
module.exports = { validateModel, FlowLayout };
