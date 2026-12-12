import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { FileStore } from "../file-store.cjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const prepare = (store, handle) =>
  store.prepare({ name: "opened.pdf", kind: "pdf", handle, protect: false });

async function fixture(t, bytes) {
  const out = path.resolve("tests/output");
  await fs.mkdir(out, { recursive: true });
  const dir = await fs.mkdtemp(path.join(out, "file-grant-290-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "opened.pdf");
  await fs.writeFile(file, bytes);
  return { file, store: new FileStore(() => assert.fail("Unexpected Save As")) };
}

test("large opens yield between chunks, hash the exact buffer view and allow verified append", async t => {
  const bytes = Buffer.alloc(12 * 1024 ** 2 + 37, 0x46).subarray(13, -1);
  bytes[bytes.length - 1] = 0x0a;
  const { file, store } = await fixture(t, bytes);
  let turns = 0, heartbeat;
  const tick = () => { ++turns; heartbeat = setImmediate(tick); };
  heartbeat = setImmediate(tick);
  let handle;
  try {
    handle = await store.grantRead(file, bytes);
  } finally {
    clearImmediate(heartbeat);
  }
  assert.ok(turns >= 4, "UI work must run during a multi-chunk hash");
  assert.equal(store.handles.get(handle), file);
  const ticket = await prepare(store, handle);
  assert.equal(ticket.baseHash, hash(bytes));
  const delta = Buffer.from("revision");
  await fs.utimes(file, new Date(1000), new Date(1000));
  const saved = await store.save({
    kind: "pdf", ticket, append: true, bytes: delta,
    baseHash: ticket.baseHash, baseLength: bytes.length,
  });
  assert.equal(saved.incremental, true);
  assert.equal(saved.sha256, createHash("sha256").update(bytes).update(delta).digest("hex"));
});

test("open versions use the supplied bytes and preserve external modification checks", async t => {
  const original = Buffer.from("first");
  const changed = Buffer.from("other");
  const { file, store } = await fixture(t, changed);
  const handle = await store.grantRead(file, original);
  const ticket = await prepare(store, handle);
  assert.equal(ticket.baseHash, hash(original));
  await assert.rejects(store.save({
    kind: "pdf", ticket, append: true, bytes: Buffer.from("delta"),
    baseHash: ticket.baseHash, baseLength: original.length,
  }), /其他程序/);
  assert.deepEqual(await fs.readFile(file), changed);
  const current = await store.grantRead(file, changed);
  const expected = store.versions.get(file);
  assert.equal((await prepare(store, current)).baseHash, hash(changed));
  await fs.rename(file, file + ".old");
  await fs.writeFile(file, changed);
  await assert.rejects(store.checkVersion(file, expected), /其他程序/);
});

test("a late read cannot roll back a newer open or a completed save of the same path", async t => {
  const current = Buffer.from("current");
  const slow = Buffer.alloc(12 * 1024 ** 2, 0x41);
  const { file, store } = await fixture(t, current);
  for (const publish of [
    () => store.grantRead(file, current),
    () => store.grant(file, current),
    () => store.savedVersion(file, hash(current)),
  ]) {
    const pending = store.grantRead(file, slow);
    await publish();
    const latest = store.versions.get(file);
    await pending;
    assert.equal(store.versions.get(file), latest);
    assert.equal(latest.sha256, hash(current));
  }
});

test("failed opens leave no capabilities and empty files have the standard digest", async t => {
  const bytes = Buffer.alloc(0);
  const { file, store } = await fixture(t, bytes);
  await assert.rejects(store.grantRead(file + ".missing", bytes), { code: "ENOENT" });
  await assert.rejects(store.grantRead(file, null), TypeError);
  assert.equal(store.handles.size, 0);
  assert.equal(store.versions.size, 0);
  const ticket = await prepare(store, await store.grantRead(file, bytes));
  assert.equal(ticket.baseHash, hash(bytes));
});
