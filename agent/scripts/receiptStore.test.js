import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { createReceiptStore } from "../src/storage/receiptStore.js";

const open = receiptsFile => createReceiptStore({ receiptsFile });
const ids = receipts => receipts.map(m => m.receiptId);
const disk = async file => JSON.parse(await fs.readFile(file, "utf8"));

function scenario(name, run) {
  test(name, { timeout: 10000 }, async t => {
    const dir = await fs.mkdtemp(join(tmpdir(), "receipt-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = join(dir, "receipt.json");
    const a = open(file);
    assert.equal(a.receiptsFile, file);
    const b = open(relative(process.cwd(), dir) + "/./receipt.json");
    const seed = await a.upsertReceipt({ receiptId: "seed", acceptedAt: "2000" });
    await run({ file, a, b, seed });
  });
}

for (const shared of [true, false]) {
  for (const count of [2, 12]) {
    scenario(`${count} inserts, ${shared ? "one instance" : "two instances"}`, async ({ file, a, b, seed }) => {
      const inputs = Array.from({ length: count }, (_, i) => ({
        receiptId: "r" + i,
        acceptedAt: new Date(Date.UTC(2025, 0, i + 1)).toISOString(),
        payload: { text: "x".repeat(1 + i * 97) },
        status: "accepted_remote"
      }));
      const results = await Promise.allSettled(inputs.map((receipt, i) =>
        (shared || i % 2 === 0 ? a : b).upsertReceipt(receipt)));
      const returned = results.map((result, i) => {
        if (result.status === "rejected") throw result.reason;
        const { createdAt } = result.value;
        assert.equal(new Date(createdAt).toISOString(), createdAt);
        assert.deepEqual(result.value, { ...inputs[i], updatedAt: createdAt, createdAt });
        return result.value;
      });
      const receipts = [...returned.reverse(), seed];
      const raw = await fs.readFile(file, "utf8");
      const reopened = await open(file).listReceipts();
      assert.equal(raw, JSON.stringify({ version: 1, receipts }, null, 2) + "\n");
      assert.deepEqual(reopened, receipts);
    });
  }
}

scenario("same ID merges metadata and sorts by acceptance, falling back to creation", async ({ file, a, b, seed }) => {
  const initial = await a.upsertReceipt({
    receiptId: "x", acceptedAt: "1999", status: "accepted_remote", payload: { text: "keep" }
  });
  const other = await b.upsertReceipt({ receiptId: "y" });
  assert.deepEqual(ids(await a.listReceipts()), ["y", "seed", "x"]);
  const [first, last] = await Promise.all([
    a.upsertReceipt({ receiptId: "x", relayName: "relay", acceptedAt: "2001" }),
    b.upsertReceipt({ receiptId: "x", status: "read_remote", readAt: "2002", updatedAt: "ignored" })
  ]);
  assert.deepEqual(first, { ...initial, relayName: "relay", acceptedAt: "2001", updatedAt: first.updatedAt });
  assert.equal(new Date(last.updatedAt).toISOString(), last.updatedAt);
  assert.deepEqual(last, { ...first, status: "read_remote", readAt: "2002", updatedAt: last.updatedAt });
  assert.deepEqual(await disk(file), { version: 1, receipts: [other, last, seed] });
  assert.deepEqual(await open(file).getReceipt("x"), last);
});

scenario("pre-write rejection preserves bytes and queued work proceeds", async ({ file, a, b }) => {
  const before = await fs.readFile(file);
  const invalid = { receiptId: "bad", value: 1n };
  await assert.rejects(a.upsertReceipt(invalid), TypeError);
  assert.deepEqual(await fs.readFile(file), before);
  const failed = assert.rejects(a.upsertReceipt(invalid), TypeError);
  const next = b.upsertReceipt({ receiptId: "ok" });
  await failed;
  assert.equal((await next).receiptId, "ok");
  assert.deepEqual(ids((await disk(file)).receipts), ["ok", "seed"]);
});

scenario("malformed JSON stays untouched", async ({ file, a, b }) => {
  await fs.writeFile(file, "{");
  await assert.rejects(a.listReceipts(), SyntaxError);
  await assert.rejects(b.upsertReceipt({ receiptId: "bad" }), SyntaxError);
  assert.equal(await fs.readFile(file, "utf8"), "{");
});

// Run in an isolated test process. Hold the writer between truncation and data.
scenario("second instance waits for the write while another file proceeds", async ({ file, a, b }) => {
  const { writeFile, readFile } = fs;
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const events = [];
  let pending = [];
  try {
    fs.writeFile = async (path, ...args) => {
      if (path !== file) return writeFile(path, ...args);
      await writeFile(path, "");
      entered.resolve();
      await resume.promise;
      await writeFile(path, ...args);
      events.push("written");
    };
    fs.readFile = (path, ...args) => {
      if (resolve(path) === file) events.push("read");
      return readFile(path, ...args);
    };
    syncBuiltinESMExports();
    const writing = a.upsertReceipt({ receiptId: "new" });
    pending.push(writing);
    await entered.promise;
    events.length = 0;
    const reading = b.getReceipt("new");
    const listing = b.listReceipts();
    pending.push(reading, listing);
    const settled = Promise.allSettled(pending);
    const other = open(file + ".other");
    const independent = await other.upsertReceipt({ receiptId: "other" });
    assert.equal(independent.receiptId, "other");
    assert.equal(await readFile(file, "utf8"), "");
    resume.resolve();
    await settled;
    assert.deepEqual(events, ["written", "read", "read"]);
    assert.deepEqual(await reading, await writing);
    assert.deepEqual(ids(await listing), ["new", "seed"]);
  } finally {
    resume.resolve();
    await Promise.allSettled(pending);
    Object.assign(fs, { writeFile, readFile });
    syncBuiltinESMExports();
  }
});
