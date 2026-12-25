import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { createRoleBindingStore } from "../src/storage/roleBindingStore.js";

const open = (bindingsFile) => createRoleBindingStore({ bindingsFile });
const input = (i) => ({ candidateId: "candidate-" + "x".repeat(i + 1), assignedRole: "sender" });

function scenario(name, run) {
  test(name, { timeout: 5000 }, async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), "role-binding-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = join(dir, "bindings.json");
    const a = open(file);
    const b = open(relative(process.cwd(), dir) + "/./bindings.json");
    async function check(bindings) {
      const raw = await fs.readFile(file, "utf8");
      assert.equal(raw, JSON.stringify({ version: 1, bindings }, null, 2) + "\n");
      const sorted = [...bindings].sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
      assert.deepEqual(await open(file).listBindings(), sorted);
    }
    await run({ a, b, file, check });
  });
}

for (const count of [2, 10]) {
  for (const shared of [false, true]) {
    scenario(`${count} concurrent upserts through ${shared ? "two normalized paths" : "one instance"}`, async ({ a, b, check }) => {
      const rows = await Promise.all(Array.from({ length: count }, (_, i) =>
        (shared && i % 2 ? b : a).upsertBinding(input(i))));
      rows.forEach((row, i) => {
        assert.equal(new Date(row.createdAt).toISOString(), row.createdAt);
        assert.deepEqual(row, { ...input(i), note: "", source: "manual", createdAt: row.createdAt, updatedAt: row.createdAt });
      });
      await check(rows);
    });
  }
}

scenario("distinct upsert and delete preserve both effects", async ({ a, b, check }) => {
  const old = await a.upsertBinding(input(0));
  const [saved, deleted] = await Promise.all([a.upsertBinding(input(1)), b.deleteBinding(old.candidateId)]);
  assert.deepEqual(deleted, old);
  assert.equal(saved.candidateId, input(1).candidateId);
  assert.equal(await a.deleteBinding(old.candidateId), null);
  assert.equal(await b.getBinding(old.candidateId), null);
  await check([saved]);
});

scenario("replacement resets defaults in place and delete returns the latest version", async ({ a, b, file, check }) => {
  const createdAt = "2001-01-01T00:00:00.000Z";
  const old = { ...input(0), note: "old", source: "synthetic", createdAt, updatedAt: createdAt };
  const middle = { ...old, ...input(1), updatedAt: "2002-01-01T00:00:00.000Z" };
  await fs.writeFile(file, JSON.stringify({ version: 1, bindings: [old, middle] }));
  const change = { candidateId: old.candidateId, assignedRole: "receiver" };
  const [first, second] = await Promise.all([
    a.upsertBinding({ ...input(0), note: "new", source: "test" }), b.upsertBinding(change)
  ]);
  assert.deepEqual(first, { ...old, note: "new", source: "test", updatedAt: first.updatedAt });
  assert(first.updatedAt > middle.updatedAt);
  assert.deepEqual(second, { ...change, createdAt, updatedAt: second.updatedAt, note: "", source: "manual" });
  assert(second.updatedAt >= first.updatedAt);
  await check([second, middle]);
  const [last, deleted] = await Promise.all([a.upsertBinding(input(0)), b.deleteBinding(old.candidateId)]);
  assert.deepEqual(deleted, last);
  await check([middle]);
  const [removed, fresh] = await Promise.all([b.deleteBinding(middle.candidateId), a.upsertBinding(input(1))]);
  assert.deepEqual(removed, middle);
  assert.equal(fresh.createdAt, fresh.updatedAt);
  assert.notEqual(fresh.createdAt, createdAt);
  await check([fresh]);
});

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
    const pending = [a.upsertBinding(input(0))];
    try {
      await started.promise;
      pending.push(b.listBindings(), b.getBinding(input(0).candidateId), b.upsertBinding(input(1)));
      const other = open(file + ".other");
      const saved = await other.upsertBinding(input(2));
      assert.deepEqual(await other.listBindings(), [saved]);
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
    await check([first, second]);
  });
}

scenario("queued operation survives a pre-write rejection", async ({ a, b, check }) => {
  const error = new Error("synthetic serialization failure");
  const failed = a.upsertBinding({ ...input(0), note: { toJSON() { throw error; } } });
  const queued = b.upsertBinding(input(1));
  await assert.rejects(failed, (reason) => reason === error);
  await check([await queued]);
});

scenario("malformed file errors propagate without overwrite and recovery succeeds", async ({ a, b, file, check }) => {
  await fs.writeFile(file, "{");
  await Promise.all([a.listBindings(), b.getBinding("x"), a.upsertBinding(input(0)), b.deleteBinding("x")]
    .map((promise) => assert.rejects(promise, SyntaxError)));
  assert.equal(await fs.readFile(file, "utf8"), "{");
  await fs.writeFile(file, "{}");
  await check([await a.upsertBinding(input(1))]);
});
