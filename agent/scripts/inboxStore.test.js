import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { createInboxStore } from "../src/storage/inboxStore.js";

const open = inboxFile => createInboxStore({ inboxFile });
const ids = messages => messages.map(m => m.messageId);
const disk = async file => JSON.parse(await fs.readFile(file, "utf8"));

function scenario(name, run) {
  test(name, { timeout: 10000 }, async t => {
    const dir = await fs.mkdtemp(join(tmpdir(), "inbox-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = join(dir, "inbox.json");
    const a = open(file);
    const b = open(relative(process.cwd(), dir) + "/./inbox.json");
    await a.upsertMessage({ messageId: "seed" });
    await run({ file, a, b });
  });
}

for (const shared of [true, false]) {
  for (const count of [2, 12]) {
    scenario(`${count} inserts, ${shared ? "one instance" : "two instances"}`, async ({ file, a, b }) => {
      const expected = Array.from({ length: count }, (_, i) => String(i).padStart(2, "0"));
      const results = await Promise.allSettled(expected.map((messageId, i) =>
        (shared || i % 2 === 0 ? a : b).upsertMessage({ messageId })));
      assert.deepEqual(ids(results.map(r => {
        if (r.status === "rejected") throw r.reason;
        return r.value;
      })), expected);
      const saved = await disk(file);
      assert.deepEqual(await open(file).listMessages(), saved.messages);
      assert.equal(saved.version, 1);
      assert.deepEqual(ids(saved.messages).sort(), [...expected, "seed"]);
    });
  }
}

scenario("partial updates merge in order and sort by envelope time", async ({ file, a, b }) => {
  const initial = await a.upsertMessage({ messageId: "x", payload: { text: "keep" }, envelopeCreatedAt: "2020" });
  await b.upsertMessage({ messageId: "y", envelopeCreatedAt: "2021" });
  const [first, last] = await Promise.all([
    a.upsertMessage({ messageId: "x", phase: 1, extra: 7 }),
    b.upsertMessage({ messageId: "x", phase: 2, envelopeCreatedAt: "2022", updatedAt: "ignored" })
  ]);
  assert.equal(initial.createdAt, initial.updatedAt);
  assert.ok(initial.updatedAt <= first.updatedAt && first.updatedAt <= last.updatedAt);
  assert.equal(new Date(last.updatedAt).toISOString(), last.updatedAt);
  assert.deepEqual(first, { ...initial, phase: 1, extra: 7, updatedAt: first.updatedAt });
  assert.deepEqual(last, { ...first, phase: 2, envelopeCreatedAt: "2022", updatedAt: last.updatedAt });
  assert.deepEqual(ids((await disk(file)).messages), ["x", "y", "seed"]);
  assert.deepEqual(await open(file).getMessage("x"), last);
});

scenario("pre-write rejection preserves bytes and queued work proceeds", async ({ file, a, b }) => {
  const before = await fs.readFile(file);
  const invalid = { messageId: "bad", value: 1n };
  await assert.rejects(a.upsertMessage(invalid), TypeError);
  assert.deepEqual(await fs.readFile(file), before);
  const failed = assert.rejects(a.upsertMessage(invalid), TypeError);
  const next = b.upsertMessage({ messageId: "ok" });
  await failed;
  assert.equal((await next).messageId, "ok");
  assert.deepEqual(ids((await disk(file)).messages), ["seed", "ok"]);
});

scenario("malformed JSON stays untouched", async ({ file, a, b }) => {
  await fs.writeFile(file, "{");
  await assert.rejects(a.listMessages(), SyntaxError);
  await assert.rejects(b.upsertMessage({ messageId: "bad" }), SyntaxError);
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
    const writing = a.upsertMessage({ messageId: "new" });
    pending.push(writing);
    await entered.promise;
    events.length = 0;
    const reading = b.getMessage("new");
    const listing = b.listMessages();
    pending.push(reading, listing);
    const settled = Promise.allSettled(pending);
    const other = open(file + ".other");
    const independent = await other.upsertMessage({ messageId: "other" });
    assert.equal(independent.messageId, "other");
    assert.equal(await readFile(file, "utf8"), "");
    resume.resolve();
    await settled;
    assert.deepEqual(events, ["written", "read", "read"]);
    assert.deepEqual(await reading, await writing);
    assert.deepEqual(ids(await listing), ["seed", "new"]);
  } finally {
    resume.resolve();
    await Promise.allSettled(pending);
    Object.assign(fs, { writeFile, readFile });
    syncBuiltinESMExports();
  }
});
