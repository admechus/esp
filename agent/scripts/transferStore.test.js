import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createTransferStore } from "../src/storage/transferStore.js";

function scenario(name, run) {
  test(name, { timeout: 5000 }, async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), "transfer-test-"));
    t.after(() => fs.rm(dir, { recursive: true }));
    const file = join(dir, "data.json");
    const open = (transfersFile = file) => createTransferStore({ transfersFile });
    const first = open();
    const second = open(dir + "/./data.json");
    async function check(transfers) {
      const raw = await fs.readFile(file, "utf8");
      assert.deepEqual(JSON.parse(raw), { version: 1, transfers });
      assert.deepEqual(await open().listTransfers(), transfers);
    }
    await run({ file, first, second, open, check });
  });
}

function record(i) {
  return {
    transferId: "transfer:" + (1700000000000 + i),
    targetAgent: "agent" + "x".repeat(i * 19),
    receivedAt: new Date(1700000000000 + i).toISOString()
  };
}

for (const n of [2, 10]) {
  for (const instances of [1, 2]) {
    scenario(`${n} concurrent writes across ${instances} instance(s)`, async ({ first, second, check }) => {
      const inputs = Array.from({ length: n }, (_, i) => record(i));
      const saved = await Promise.all(inputs.map((input, i) =>
        (instances === 2 && i % 2 ? second : first).upsertTransfer(input)
      ));
      saved.forEach((row, i) => {
        assert.equal(new Date(row.createdAt).toISOString(), row.createdAt);
        assert.deepEqual(row, { ...inputs[i], createdAt: row.createdAt, updatedAt: row.createdAt });
      });
      await check(saved.reverse());
    });
  }
}

scenario("list and get wait for a held write while another file progresses", async ({
  first, second, open, file, check
}) => {
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const { writeFile, readFile } = fs;
  let earlyReads = 0;
  let held = false;
  fs.readFile = (...args) => {
    if (held && !args[0].endsWith(".other")) earlyReads++;
    return readFile(...args);
  };
  fs.writeFile = async (path, ...args) => {
    if (path === file) {
      started.resolve();
      await gate.promise;
    }
    return writeFile(path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const write = first.upsertTransfer(record(1));
    await started.promise;
    held = true;
    const list = second.listTransfers();
    const get = first.getTransfer(record(1).transferId);
    try {
      const other = open(file + ".other");
      const row = await other.upsertTransfer(record(2));
      assert.deepEqual(await other.listTransfers(), [row]);
    } finally {
      held = false;
      gate.resolve();
    }
    const [saved, rows, found] = await Promise.all([write, list, get]);
    assert.equal(earlyReads, 0);
    assert.deepEqual(rows, [saved]);
    assert.deepEqual(found, saved);
    await check(rows);
  } finally {
    gate.resolve();
    Object.assign(fs, { writeFile, readFile });
    syncBuiltinESMExports();
  }
});

scenario("pre-write rejection reaches caller and queued work recovers", async ({ first, second, check }) => {
  const error = new Error("synthetic serialization failure");
  const failed = first.upsertTransfer({ ...record(0), value: { toJSON() { throw error; } } });
  const next = second.upsertTransfer(record(1));
  await assert.rejects(failed, (reason) => reason === error);
  const saved = await next;
  assert.equal(saved.transferId, record(1).transferId);
  await check([saved]);
});

scenario("malformed input propagates unchanged through reads and writes", async ({ file, first, second }) => {
  const raw = "{broken";
  await fs.writeFile(file, raw);
  let expected;
  try { JSON.parse(raw); } catch (error) { expected = error; }
  for (const call of [() => first.listTransfers(), () => second.getTransfer("x"),
    () => first.upsertTransfer(record(1))]) {
    await assert.rejects(call, { name: expected.name, message: expected.message });
  }
  assert.equal(await fs.readFile(file, "utf8"), raw);
});

scenario("serial merge, same-ID updates and receivedAt fallback order", async ({ first, second, check }) => {
  const original = await first.upsertTransfer({ ...record(1), createdAt: "ignored" });
  assert.equal(original.createdAt, original.updatedAt);
  const fallback = await first.upsertTransfer({ transferId: "fallback" });
  const patch = { transferId: original.transferId, targetAgent: "changed", updatedAt: "ignored" };
  const merged = await first.upsertTransfer(patch);
  assert.deepEqual(merged, { ...original, targetAgent: "changed", updatedAt: merged.updatedAt });
  assert.equal(new Date(merged.updatedAt).toISOString(), merged.updatedAt);
  await check([fallback, merged]);
  const [a, b] = await Promise.all([
    first.upsertTransfer({ transferId: patch.transferId, count: 1 }),
    second.upsertTransfer({ transferId: patch.transferId, count: 2, receivedAt: "9999" })
  ]);
  assert.deepEqual(a, { ...merged, count: 1, updatedAt: a.updatedAt });
  assert.deepEqual(b, { ...a, count: 2, receivedAt: "9999", updatedAt: b.updatedAt });
  await check([b, fallback]);
  assert.equal(await first.getTransfer("absent"), null);
});
