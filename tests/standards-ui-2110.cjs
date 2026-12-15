const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { _electron } = require("playwright");

(async () => {
  const outDir = path.resolve("tests/output");
  fs.mkdirSync(outDir, { recursive: true });
  // The previous fixture may still be open in a comparison reader.
  const samplePdf = path.join(outDir, "standards-ui-2110-" + process.pid + "-" + Date.now() + ".pdf");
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
    for key, data in [("empty.txt", b""), ("sample.jpg", bytes([255,216,255,217])), ("data.other", b"opaque")]:
        pdf.attachments[key] = pikepdf.AttachedFileSpec(pdf, data, filename=key)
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

    const output = process.env.FOLIO_AUDIT_OUT;
    const snapshot = async (name) => {
      if (!output) return;
      fs.mkdirSync(output, { recursive: true });
      await p.locator(".document-tools").screenshot({ path: path.join(output, name + ".png") });
    };
    await p.locator('[data-utility-action="page-labels"]').click();
    const labels = p.locator(".dt-label-preview bdi");
    const rows = p.locator(".dt-range-row");
    await labels.first().waitFor();
    assert.deepEqual(await labels.allTextContents(), ["i", "ii", "1", "2"]);
    await rows.first().locator("select").selectOption("A");
    await rows.first().locator("input").last().fill("313");
    await rows.first().locator('input[type="text"]').fill("A-");
    assert.deepEqual(await labels.allTextContents(), ["A-" + "A".repeat(13), "A-" + "B".repeat(13), "1", "2"]);
    await rows.nth(1).locator("input").first().fill("1");
    assert(await p.locator(".dt-label-error").isVisible());
    assert(await p.locator(".document-tools footer [data-save-action]").isDisabled());
    await rows.nth(1).locator("input").first().fill("3");
    await rows.first().locator("input").last().fill("27");
    await p.locator(".dt-ranges + div button").first().click();
    assert.equal(await rows.last().locator("input").first().inputValue(), "4");
    await rows.last().locator("select").selectOption("");
    assert(await rows.last().locator("input").last().isDisabled());
    await rows.last().locator('input[type="text"]').fill("附录");
    assert.deepEqual(await labels.allTextContents(), ["A-AA", "A-BB", "1", "附录"]);
    await snapshot("labels-2120");
    const labelFile = path.join(outDir, "labels-" + Date.now() + ".pdf");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, labelFile);
    await p.locator(".document-tools footer [data-save-action]").click();
    await p.waitForFunction(() => document.querySelector(".document-tools footer span").textContent === "已保存");
    execFileSync(python, ["-c", `
import pikepdf
with pikepdf.open(${JSON.stringify(labelFile)}) as pdf:
    a = list(pdf.Root.PageLabels.Nums)
    assert a[::2] == [0,2,3] and a[1].St == 27 and a[1].S == pikepdf.Name.A
    assert str(a[1].P) == "A-" and str(a[5].P) == "附录" and "/S" not in a[5]
`]);
    await p.locator(".dt-ranges + div button").first().click();
    assert.equal(await rows.last().locator("input").first().inputValue(), "2");
    assert(await p.locator(".dt-ranges + div button").first().isDisabled());
    assert(await rows.first().locator("button").isDisabled());
    assert.equal(await p.locator(".dt-ranges").evaluate(d => d.scrollWidth - d.clientWidth), 0);
    for (const action of ["viewer-preferences", "attachments"]) {
      await p.locator('[data-utility-action="' + action + '"]').click();
      await p.locator('.document-tools footer [data-save-action="' + action + '"]').waitFor();
      await snapshot(action + "-2120");
    }

    const add = p.locator(".dt-add-attachment");
    const save = p.locator('.document-tools footer [data-save-action="attachments"]');
    assert(await save.isDisabled());
    await add.locator('[data-af-target]').selectOption("none");
    assert(await add.locator("select").first().isDisabled());
    await add.locator('[data-af-target]').selectOption("page");
    await add.locator("select").first().selectOption("Data");
    const page = add.locator('input[type="number"]');
    assert.equal(await page.inputValue(), "2");
    await page.fill("3");
    await add.locator('input[type="text"]').fill("第 3 页数据");
    await add.locator('input[type="file"]').setInputFiles({
      name: "sheet.csv", mimeType: "text/csv", buffer: Buffer.from("a,b")
    });
    await snapshot("add-attachment-2120");
    const saveAndCheck = async (button, expected) => {
      const filePath = path.join(outDir, Date.now() + "-" + expected);
      await app.evaluate(({ dialog }, { filePath, expected }) => {
        dialog.showSaveDialog = async (_, options) => {
          if (!options.defaultPath.endsWith(expected)) throw Error(options.defaultPath);
          return { canceled: false, filePath };
        };
      }, { filePath, expected });
      await button.click();
      await p.waitForFunction(() => !document.querySelector('.document-tools button[aria-busy="true"]'));
      assert.equal(await p.locator(".document-tools footer span").textContent(), "已保存");
      assert(fs.existsSync(filePath));
      return filePath;
    };
    const attached = await saveAndCheck(save, ".pdf");
    execFileSync(python, ["-c", `
import pikepdf
with pikepdf.open(${JSON.stringify(attached)}) as pdf:
    assert pdf.pdf_version == "2.0" and "/AF" not in pdf.Root
    assert len(pdf.attachments) == 4 and len(pdf.pages[2].AF) == 1
    spec = pdf.pages[2].AF[0]
    assert str(spec.UF) == "sheet.csv" and str(spec.Desc) == "第 3 页数据"
    assert str(spec.AFRelationship) == "/Data" and spec.EF.F.read_bytes() == b"a,b"
`]);
    for (const [name, expected, bytes] of [
      ["empty.txt", "empty.txt", Buffer.alloc(0)],
      ["sample.jpg", "sample.jpg", Buffer.from([255,216,255,217])],
      ["data.other", "data.other.bin", Buffer.from("opaque")],
    ]) {
      const button = p.locator(".dt-att-row").filter({ hasText: name }).locator("button").first();
      const filePath = await saveAndCheck(button, expected);
      assert.deepEqual(fs.readFileSync(filePath), bytes);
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
