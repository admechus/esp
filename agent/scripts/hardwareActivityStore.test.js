import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { createHardwareActivityStore } from "../src/storage/hardwareActivityStore.js";

const open = (activityFile, maxEntries) => createHardwareActivityStore({ activityFile, maxEntries });
const input = (id) => ({ action: "action-" + id });

function scenario(name, run) {
  test(name, { timeout: 5000 }, async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), "activity-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = join(dir, "activity.json");
    const a = open(file);
    const b = open(relative(process.cwd(), dir) + "/./activity.json");
    async function check(entries) {
      const raw = await fs.readFile(file, "utf8");
      assert.equal(raw, JSON.stringify({ version: 1, entries }, null, 2) + "\n");
      const fresh = open(file);
      assert.deepEqual(await fresh.listEntries(), entries);
    }
    await run({ a, b, file, check, t });
  });
}

function retained(rows, caps) {
  let entries = [];
  rows.forEach((row, i) => {
    entries.unshift(row);
    entries.sort((x, y) => y.createdAt.localeCompare(x.createdAt));
    entries = entries.slice(0, caps[i]);
  });
  return entries;
}

scenario("defaults, discovery metadata and exact JSON", async ({ a, file, check, t }) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  assert.equal(a.activityFile, file);
  const createdAt = "1970-01-01T00:00:01.000Z";
  const first = await a.recordEntry(input(0));
  assert.match(first.id, /^hw:rs:[0-9a-f]{0,8}$/);
  assert.deepEqual(first, {
    id: first.id, category: "hardware", action: "action-0", role: null, target: null,
    status: "ok", detail: "", source: "unified-shell", createdAt, data: null
  });
  const custom = {
    category: "discovery", action: "scan", role: "test", target: "mock",
    status: "pending", detail: "sample", source: "test", data: { count: 2 }
  };
  const second = await a.recordEntry(custom);
  assert.match(second.id, /^disc:rs:[0-9a-f]{0,8}$/);
  assert.deepEqual(second, { id: second.id, ...custom, createdAt });
  await check([second, first]);
  t.mock.timers.setTime(500);
  const older = await a.recordEntry(input(1));
  await check([second, first, older]);
});

for (const count of [2, 8]) {
  for (const shared of [false, true]) {
    scenario(`${count} records through ${shared ? "two normalized paths" : "one instance"}`, async ({ a, b, check }) => {
      const rows = Array.from({ length: count }, (_, i) => input(i));
      const saved = await Promise.all(rows.map((row, i) => (shared && i % 2 ? b : a).recordEntry(row)));
      saved.forEach((row, i) => assert.equal(row.action, rows[i].action));
      await check(retained(saved, rows.map(() => 60)));
    });
  }
}

for (const mixed of [false, true]) {
  scenario(`sequential retention with ${mixed ? "different caps" : "default cap"} and ties`, async ({ a, file, check, t }) => {
    t.mock.timers.enable({ apis: ["Date"], now: 2000 });
    const caps = mixed ? [5, 5, 2, 5, 5, 5, 2, 5] : Array(63).fill(60);
    const stores = new Map([[60, a], [2, open(file, 2)], [5, open(file, 5)]]);
    const saved = await Promise.all(caps.map((cap, i) => stores.get(cap).recordEntry(input(i))));
    for (const row of saved) assert.equal(row.createdAt, "1970-01-01T00:00:02.000Z");
    await check(retained(saved, caps));
  });
}

for (const method of ["readFile", "writeFile"]) {
  scenario(`held ${method} blocks same-path reads and writes only`, async ({ a, b, file, check }) => {
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const original = { readFile: fs.readFile, writeFile: fs.writeFile };
    let holding = false;
    let early = 0;
    for (const key of Object.keys(original)) {
      fs[key] = async (path, ...args) => {
        if (resolve(path) === file) {
          if (holding) early++;
          if (key === method && path === file) {
            holding = true;
            started.resolve();
            await gate.promise;
            holding = false;
          }
        }
        return original[key](path, ...args);
      };
    }
    syncBuiltinESMExports();
    const pending = [method === "readFile" ? a.listEntries() : a.recordEntry(input(0))];
    try {
      await started.promise;
      pending.push(b.listEntries(), b.recordEntry(input(1)));
      const other = open(file + ".other");
      const saved = await other.recordEntry(input(2));
      assert.deepEqual(await other.listEntries(), [saved]);
    } finally {
      gate.resolve();
      await Promise.allSettled(pending);
      Object.assign(fs, original);
      syncBuiltinESMExports();
    }
    const [first, list, second] = await Promise.all(pending);
    assert.equal(early, 0);
    const before = method === "readFile" ? [] : [first];
    assert.deepEqual(list, before);
    await check(retained([...before, second], [60, 60]));
  });
}

scenario("queued operation survives a pre-write rejection", async ({ a, b, check }) => {
  const error = new Error("synthetic serialization failure");
  const failed = a.recordEntry({ ...input(0), data: { toJSON() { throw error; } } });
  const queued = b.recordEntry(input(1));
  await assert.rejects(failed, (reason) => reason === error);
  await check([await queued]);
});

scenario("malformed file errors propagate without overwrite and recovery succeeds", async ({ a, b, file, check }) => {
  assert.deepEqual(await a.listEntries(), []);
  await fs.writeFile(file, "{");
  await Promise.all([a.listEntries(), a.recordEntry(input(0))]
    .map((promise) => assert.rejects(promise, SyntaxError)));
  assert.equal(await fs.readFile(file, "utf8"), "{");
  await fs.writeFile(file, "{}");
  await check([await a.recordEntry(input(1))]);
});
