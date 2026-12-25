import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPeerStore } from "../src/storage/peerStore.js";

function scenario(name, run) {
  test(name, { timeout: 5000 }, async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), "peer-test-"));
    t.after(() => fs.rm(dir, { recursive: true }));
    const file = join(dir, "data.json");
    const open = (peersFile = file) => createPeerStore({ peersFile });
    const first = open();
    const second = open(dir + "/./data.json");
    async function check(peers) {
      const raw = await fs.readFile(file, "utf8");
      assert.equal(raw, JSON.stringify({ version: 1, peers }, null, 2) + "\n");
      assert.deepEqual(await open().listPeers(), peers);
    }
    await run({ file, first, second, open, check });
  });
}

function record(i) {
  return { keyId: "key-" + (10 - i) + "x".repeat(i), label: "peer-" + i, curve: "P-256" };
}

for (const n of [2, 10]) {
  for (const instances of [1, 2]) {
    scenario(`${n} concurrent writes across ${instances} instance(s)`, async ({ first, second, check }) => {
      const inputs = Array.from({ length: n }, (_, i) => record(i));
      const saved = await Promise.all(inputs.map((input, i) =>
        (instances === 2 && i % 2 ? second : first).upsertPeer(input)
      ));
      saved.forEach((row, i) => {
        assert.equal(new Date(row.createdAt).toISOString(), row.createdAt);
        assert.deepEqual(row, { ...inputs[i], createdAt: row.createdAt, updatedAt: row.createdAt });
      });
      await check(saved.sort((a, b) => a.keyId.localeCompare(b.keyId)));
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
    const write = first.upsertPeer(record(1));
    await started.promise;
    held = true;
    const list = second.listPeers();
    const get = first.getPeer(record(1).keyId);
    try {
      const other = open(file + ".other");
      const row = await other.upsertPeer(record(2));
      assert.deepEqual(await other.listPeers(), [row]);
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
  const failed = first.upsertPeer({ ...record(0), value: { toJSON() { throw error; } } });
  const next = second.upsertPeer(record(1));
  await assert.rejects(failed, (reason) => reason === error);
  const saved = await next;
  assert.equal(saved.keyId, record(1).keyId);
  await check([saved]);
});

scenario("malformed input propagates unchanged through reads and writes", async ({ file, first, second }) => {
  const raw = "{broken";
  await fs.writeFile(file, raw);
  let expected;
  try { JSON.parse(raw); } catch (error) { expected = error; }
  for (const call of [() => first.listPeers(), () => second.getPeer("x"),
    () => first.upsertPeer(record(1))]) {
    await assert.rejects(call, { name: expected.name, message: expected.message });
  }
  assert.equal(await fs.readFile(file, "utf8"), raw);
});

scenario("serial and queued updates merge in order and retain identity fields", async ({ first, second, check }) => {
  assert.deepEqual(await first.listPeers(), []);
  assert.equal(await first.getPeer("missing"), null);
  const original = await first.upsertPeer({ ...record(1), role: "identity", createdAt: "ignored" });
  assert.equal(original.createdAt, original.updatedAt);
  const { keyId } = original;
  const merged = await first.upsertPeer({ keyId, label: "new", updatedAt: "ignored" });
  assert.equal(new Date(merged.updatedAt).toISOString(), merged.updatedAt);
  assert.deepEqual(merged, { ...original, label: "new", updatedAt: merged.updatedAt });
  const [a, b] = await Promise.all([
    first.upsertPeer({ keyId, label: "first", source: "mock-dongle" }),
    second.upsertPeer({ keyId, label: "second" })
  ]);
  assert.deepEqual(a, { ...merged, label: "first", source: "mock-dongle", updatedAt: a.updatedAt });
  assert.deepEqual(b, { ...a, label: "second", updatedAt: b.updatedAt });
  await check([b]);
});

scenario("a held read precedes a later write on the same path", async ({ first, second, file, check }) => {
  const prior = await first.upsertPeer(record(1));
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const { readFile } = fs;
  let reads = 0;
  fs.readFile = async (...args) => {
    if (++reads === 1) {
      started.resolve();
      await gate.promise;
    }
    return readFile(...args);
  };
  syncBuiltinESMExports();
  try {
    const read = first.listPeers();
    await started.promise;
    const write = second.upsertPeer(record(2));
    await readFile(file);
    const beforeRelease = reads;
    gate.resolve();
    const [rows, saved] = await Promise.all([read, write]);
    assert.equal(beforeRelease, 1);
    assert.deepEqual(rows, [prior]);
    await check([saved, prior]);
  } finally {
    gate.resolve();
    fs.readFile = readFile;
    syncBuiltinESMExports();
  }
});
