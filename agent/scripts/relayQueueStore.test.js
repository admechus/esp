import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { createRelayQueueStore } from "../src/storage/relayQueueStore.js";

const open = queueFile => createRelayQueueStore({ queueFile });
const input = i => ({
  targetAgent: "agent-" + i,
  targetUrl: "http://127.0.0.1",
  bundle: { createdAt: String(i), messages: ["x".repeat(1 + i * 97)] }
});

function scenario(name, run) {
  test(name, { timeout: 10000 }, async t => {
    const dir = await fs.mkdtemp(join(tmpdir(), "relay-queue-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = join(dir, "queue.json");
    const a = open(file);
    const b = open(relative(process.cwd(), dir) + "/./queue.json");
    assert.equal(a.queueFile, file);
    const seed = await a.enqueueBundle(input(0));
    await run({ file, a, b, seed });
  });
}

async function persisted(file, expected) {
  const queue = [...expected].sort((a, b) => b.queuedAt.localeCompare(a.queuedAt));
  assert.equal(new Set(queue.map(row => row.queueId)).size, queue.length);
  const raw = await fs.readFile(file, "utf8");
  const reopened = await open(file).listEntries();
  assert.deepEqual(JSON.parse(raw), { version: 1, queue });
  assert.equal(raw, JSON.stringify({ version: 1, queue }, null, 2) + "\n");
  assert.deepEqual(reopened, queue);
}

for (const shared of [true, false]) {
  for (const count of [2, 10]) {
    scenario(`${count} enqueues, ${shared ? "one instance" : "two instances"}`, async ({ file, a, b, seed }) => {
      const results = await Promise.allSettled(Array.from({ length: count }, (_, i) =>
        (shared || i % 2 === 0 ? a : b).enqueueBundle(input(i + 1))));
      const rows = results.map((result, i) => {
        if (result.status === "rejected") throw result.reason;
        const { queueId, queuedAt } = result.value;
        assert.match(queueId, /^queue:[a-f0-9]{32}$/);
        assert.equal(new Date(queuedAt).toISOString(), queuedAt);
        assert.deepEqual(result.value, {
          ...input(i + 1), queueId, queuedAt, updatedAt: queuedAt, messageCount: 1,
          sourceAgent: null, relayName: null, status: "queued",
          queueReason: "downstream_unavailable", lastError: null
        });
        return result.value;
      });
      await persisted(file, [seed, ...rows]);
    });
  }
}

scenario("serial retry, delivery, pending filters and removal", async ({ file, a, seed }) => {
  const other = await a.enqueueBundle(input(1));
  const failed = await a.markFailed(seed.queueId, "offline");
  assert.deepEqual(failed, {
    ...seed, lastError: "offline", updatedAt: failed.updatedAt, lastAttemptAt: failed.updatedAt
  });
  assert.deepEqual(await a.listPendingEntries(seed.targetAgent), [failed]);
  const details = { deliveredAt: "2025-01-01T00:00:00.000Z", note: "ok", status: "queued", lastError: "old" };
  const sent = await a.markDelivered(seed.queueId, details);
  assert.deepEqual(sent, {
    ...failed, ...details, updatedAt: sent.updatedAt, status: "delivered", lastError: null
  });
  await persisted(file, [sent, other]);
  assert.deepEqual(await a.listPendingEntries(), [other]);
  assert.deepEqual(await a.listPendingEntries(seed.targetAgent), []);
  assert.deepEqual(await a.deleteEntry(seed.queueId), sent);
  assert.equal(await a.getEntry(seed.queueId), null);
  assert.equal(await a.markDelivered(seed.queueId), null);
  assert.equal(await a.markFailed(seed.queueId, "gone"), null);
  assert.equal(await a.deleteEntry(seed.queueId), null);
  await persisted(file, [other]);
});

scenario("concurrent delivery, retry, deletion and enqueue affect distinct rows", async ({ file, a, b, seed }) => {
  const retry = await a.enqueueBundle(input(1));
  const remove = await b.enqueueBundle(input(2));
  const results = await Promise.allSettled([
    a.markDelivered(seed.queueId), b.markFailed(retry.queueId, "timeout"),
    a.deleteEntry(remove.queueId), b.enqueueBundle(input(3))
  ]);
  const [sent, failed, deleted, added] = results.map(result => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
  assert.deepEqual(deleted, remove);
  assert.equal(sent.status, "delivered");
  assert.equal(sent.deliveredAt, sent.updatedAt);
  assert.equal(failed.lastError, "timeout");
  assert.equal(failed.status, "queued");
  assert.equal(added.targetAgent, input(3).targetAgent);
  await persisted(file, [sent, failed, added]);
});

scenario("pre-write rejection preserves bytes and queued work proceeds", async ({ file, a, b, seed }) => {
  const before = await fs.readFile(file);
  const invalid = { ...input(1), lastError: 1n };
  await assert.rejects(a.enqueueBundle(invalid), TypeError);
  assert.deepEqual(await fs.readFile(file), before);
  const [, next] = await Promise.all([
    assert.rejects(a.enqueueBundle(invalid), TypeError), b.enqueueBundle(input(2))
  ]);
  await persisted(file, [seed, next]);
});

scenario("malformed JSON stays untouched", async ({ file, a, b }) => {
  await fs.writeFile(file, "{");
  await assert.rejects(a.listEntries(), SyntaxError);
  await assert.rejects(b.enqueueBundle(input(1)), SyntaxError);
  assert.equal(await fs.readFile(file, "utf8"), "{");
});

// Run in an isolated test process. Hold the writer between truncation and data.
scenario("second instance waits for the write while another file proceeds", async ({ file, a, b, seed }) => {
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
    const writing = a.enqueueBundle(input(1));
    pending.push(writing);
    await entered.promise;
    events.length = 0;
    const reading = b.getEntry(seed.queueId);
    const listing = b.listEntries();
    const filtered = b.listPendingEntries(input(1).targetAgent);
    pending.push(reading, listing, filtered);
    const settled = Promise.allSettled(pending);
    const other = open(file + ".other");
    const independent = await other.enqueueBundle(input(2));
    assert.equal(independent.targetAgent, input(2).targetAgent);
    assert.equal(await readFile(file, "utf8"), "");
    resume.resolve();
    await settled;
    assert.deepEqual(events, ["written", "read", "read", "read"]);
    assert.deepEqual(await reading, seed);
    assert.deepEqual(await filtered, [await writing]);
    assert.deepEqual(await listing, await a.listEntries());
  } finally {
    resume.resolve();
    await Promise.allSettled(pending);
    Object.assign(fs, { writeFile, readFile });
    syncBuiltinESMExports();
  }
});
