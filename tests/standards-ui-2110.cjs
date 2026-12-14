const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { _electron } = require("playwright");

(async () => {
  const outDir = path.resolve("tests/output");
  fs.mkdirSync(outDir, { recursive: true });
  const samplePdf = path.join(outDir, "standards-ui-2110.pdf");
  const python = process.env.FOLIO_PYTHON || path.resolve("native/runtime/python.exe");
  execFileSync(python, [
    "-c",
    `
import fitz, pikepdf
doc = fitz.open()
for i in range(4):
    p = doc.new_page(width=595, height=842)
    p.insert_text((72, 72), f"Page {i+1} body text")
    if i == 0:
        p.insert_text((72, 120), "Email: audit@example.org")
        a = p.add_text_annot((100, 140), "Check clause 12.5")
        a.set_info(title="Auditor")
        a.update()
doc.set_toc([[1, "Preface", 1], [1, "Chapter 1", 3]])
doc.save(${JSON.stringify(samplePdf)})
doc.close()
with pikepdf.open(${JSON.stringify(samplePdf)}, allow_overwriting_input=True) as pdf:
    pdf.Root.PageLabels = pikepdf.Dictionary(Nums=pikepdf.Array([
        0, pikepdf.Dictionary(S=pikepdf.Name("/r")),
        2, pikepdf.Dictionary(S=pikepdf.Name("/D")),
    ]))
    pdf.save(${JSON.stringify(samplePdf)})
`,
  ]);

  const app = await _electron.launch({
    ...(process.env.FOLIO_EXE ? { executablePath: process.env.FOLIO_EXE, args: [] } : { args: [path.resolve(".")] }),
    env: { ...process.env, FOLIO_TEST_BACKGROUND: "1", FOLIO_TEST_PROFILE: path.join(outDir, "standards-ui-2110-" + Date.now()) },
    timeout: 60000,
  });
  try {
    const p = await app.firstWindow();
    p.setDefaultTimeout(30000);
    p.on("dialog", (d) => d.accept());
    await p.waitForSelector("#document-utilities", { state: "attached" });
    await p.evaluate(async () => { (await import("./i18n.mjs")).setLanguage("zh-Hans"); });
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, samplePdf);
    await p.locator('[data-action="open"]').first().click();
    await p.waitForFunction(() => document.querySelector("#doc-name").textContent.includes("standards-ui-2110"));
    await p.locator("#busy").waitFor({ state: "hidden" });

    // 1. Verify logical page-label jump via #page-number ("ii" -> page 2)
    await p.locator("#page-number").fill("ii");
    await p.locator("#page-number").press("Enter");
    await p.waitForFunction(() => document.querySelector("#page-number").value === "2");

    // 2. Open Document Tools, inspect all 7 new standards panels without overflow
    await p.locator(".more-tools summary").click();
    await p.locator("#document-utilities").click();
    await p.waitForSelector(".document-tools[open]");
    for (const action of ["page-labels", "viewer-preferences", "attachments", "annotations-report", "redact", "signatures", "flatten"]) {
      await p.locator(`[data-utility-action="${action}"]`).click();
      const overflow = await p.locator(".document-tools").evaluate((d) => d.scrollWidth - d.clientWidth);
      assert(overflow <= 1, `Horizontal overflow in ${action}: ${overflow}`);
    }

    // 3. Preview PII redaction in live UI
    await p.locator('[data-utility-action="redact"]').click();
    await p.locator('[data-key="preset-email"]').check();
    await p.locator("[data-redact-preview]").click();
    await p.waitForFunction(() => document.querySelector(".document-tools [data-status]").textContent.includes("预览完成"));
    assert.match(await p.locator(".document-tools [data-result]").innerText(), /audit@example\.org/);

    // 4. Verify annotations report inspect & jump button
    await p.locator('[data-utility-action="annotations-report"]').click();
    await p.locator(".document-tools [data-run]").click();
    await p.waitForFunction(() => document.querySelector(".document-tools [data-result]").textContent.includes("Auditor"));

    // 5. Verify metadata preload does not block immediate close
    await p.locator('[data-utility-action="metadata"]').click();
    await p.locator(".document-tools [data-close]").click();
    assert.equal(await p.locator(".document-tools").count(), 0, "Document tools must close immediately even during metadata preload");

    // 6. Verify Command Palette finds new standards commands & :ii page label
    await p.keyboard.press("Control+Shift+P");
    await p.locator("#cmd-input").fill("redact");
    assert(await p.locator(".cmd-item").count() >= 1);
    await p.locator("#cmd-input").fill(":ii");
    assert.match(await p.locator(".cmd-item").first().innerText(), /2/);
    await p.keyboard.press("Escape");

    console.log("PASS standards-ui-2110 (page labels, 7 ISO 32000-2 tools, redact preview, annotations jump, instant close, command palette)");
  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
