import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { createDiscoveryCacheStore } from "../src/storage/discoveryCacheStore.js";

const open = (cacheFile, maxSnapshots) => createDiscoveryCacheStore({ cacheFile, maxSnapshots });
const input = (id) => ({ id, generatedAt: String(id % 3) });

function scenario(name, run) {
  test(name, { timeout: 5000 }, async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), "discovery-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = join(dir, "cache.json");
    const a = open(file);
    const b = open(relative(process.cwd(), dir) + "/./cache.json");
    async function check(snapshots) {
      const raw = await fs.readFile(file, "utf8");
      assert.equal(raw, JSON.stringify({ version: 1, snapshots }, null, 2) + "\n");
      const fresh = open(file);
      assert.deepEqual(await fresh.listSnapshots(), snapshots);
      assert.deepEqual(await fresh.getLatestSnapshot(), snapshots[0] ?? null);
    }
    await run({ a, b, file, check });
  });
}

for (const count of [2, 8]) {
  for (const shared of [false, true]) {
    scenario(`${count} saves through ${shared ? "two normalized paths" : "one instance"}`, async ({ a, b, check }) => {
      const rows = Array.from({ length: count }, (_, i) => input(i));
      const saved = await Promise.all(rows.map((row, i) => (shared && i % 2 ? b : a).saveSnapshot(row)));
      saved.forEach((row, i) => assert.equal(row, rows[i]));
      await check(rows.reverse().sort((x, y) => y.generatedAt.localeCompare(x.generatedAt)));
    });
  }
}

for (const mixed of [false, true]) {
  scenario(`retention matches sequential saves with ${mixed ? "different caps" : "default cap"}`, async ({ a, file, check }) => {
    const small = open(file, 3);
    const duplicate = input(20);
    const rows = [...Array.from({ length: 14 }, (_, i) => input(i)), duplicate, duplicate];
    let expected = [];
    const saves = rows.map((row, i) => {
      const limited = mixed && i % 4 === 1;
      expected.unshift(row);
      expected.sort((x, y) => y.generatedAt.localeCompare(x.generatedAt));
      expected = expected.slice(0, limited ? 3 : 12);
      return (limited ? small : a).saveSnapshot(row);
    });
    const saved = await Promise.all(saves);
    saved.forEach((row, i) => assert.equal(row, rows[i]));
    await check(expected);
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
    const pending = [a.saveSnapshot(input(0))];
    try {
      await started.promise;
      pending.push(b.listSnapshots(), b.getLatestSnapshot(), b.saveSnapshot(input(1)));
      const other = open(file + ".other");
      const saved = await other.saveSnapshot(input(2));
      assert.deepEqual(await other.listSnapshots(), [saved]);
    } finally {
      gate.resolve();
      await Promise.allSettled(pending);
      Object.assign(fs, original);
      syncBuiltinESMExports();
    }
    const [first, list, found, second] = await Promise.all(pending);
    assert.equal(early, 0);
    assert.deepEqual(list, [first]);
    assert.deepEqual(found, first);
    await check([second, first]);
  });
}

scenario("queued operation survives a pre-write rejection", async ({ a, b, check }) => {
  const error = new Error("synthetic serialization failure");
  const failed = a.saveSnapshot({ ...input(0), note: { toJSON() { throw error; } } });
  const queued = b.saveSnapshot(input(1));
  await assert.rejects(failed, (reason) => reason === error);
  await check([await queued]);
});

scenario("malformed file errors propagate without overwrite and recovery succeeds", async ({ a, b, file, check }) => {
  assert.deepEqual(await a.listSnapshots(), []);
  assert.equal(await b.getLatestSnapshot(), null);
  await fs.writeFile(file, "{");
  await Promise.all([a.listSnapshots(), b.getLatestSnapshot(), a.saveSnapshot(input(0))]
    .map((promise) => assert.rejects(promise, SyntaxError)));
  assert.equal(await fs.readFile(file, "utf8"), "{");
  await fs.writeFile(file, "{}");
  await check([await a.saveSnapshot(input(1))]);
});
