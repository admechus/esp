import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createLifecyclePlanStore } from "../src/storage/lifecyclePlanStore.js";

const initial = { id: "initial", items: [1] };
const replacement = { id: "replacement" };

async function fixture(t) {
  const root = await fs.mkdtemp(join(tmpdir(), "plan-store-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = join(root, "nested", "plan.json");
  const alias = relative(process.cwd(), root) + "/./nested/plan.json";
  const a = createLifecyclePlanStore({ planFile: file });
  const b = createLifecyclePlanStore({ planFile: alias });
  assert.equal(b.planFile, alias);
  return { root, file, a, b };
}

test("missing plan, replacement, exact v1 bytes and fresh reopen", async (t) => {
  const { file, a, b } = await fixture(t);
  const reopen = () => createLifecyclePlanStore({ planFile: file }).getPlan();
  const bytes = (plan) => JSON.stringify({ version: 1, plan }, null, 2) + "\n";
  assert.equal(await a.getPlan(), null);
  assert.equal(await b.clearPlan(), null);
  assert.equal(await a.savePlan(initial), initial);
  assert.deepEqual(await b.getPlan(), initial);
  assert.equal(await b.savePlan(replacement), replacement);
  assert.equal(await fs.readFile(file, "utf8"), bytes(replacement));
  assert.deepEqual(await reopen(), replacement);
  assert.deepEqual(await a.clearPlan(), replacement);
  assert.equal(await fs.readFile(file, "utf8"), bytes(null));
  assert.equal(await reopen(), null);
  for (const raw of ["null", "false", "{}"]) {
    await fs.writeFile(file, raw);
    assert.equal(await a.getPlan(), null);
  }
});

test("malformed reads and clear reject without poisoning queued recovery", { timeout: 5000 }, async (t) => {
  const { file, a, b } = await fixture(t);
  await a.savePlan(initial);
  await fs.writeFile(file, "{");
  await assert.rejects(a.clearPlan(), SyntaxError);
  assert.equal(await fs.readFile(file, "utf8"), "{");
  await Promise.all([
    assert.rejects(a.getPlan(), SyntaxError),
    assert.rejects(b.savePlan({ invalid: 1n }), TypeError),
    a.savePlan(replacement),
    b.getPlan().then((plan) => assert.deepEqual(plan, replacement))
  ]);
});

// Hold the first write before it changes the file. If an unqueued reader
// enters, let it finish reading the old bytes before releasing that write.
for (const clear of [true, false]) {
  const name = clear ? "double clear returns the old plan once" : "get waits for a pending save";
  test(name, { timeout: 5000 }, async (t) => {
    const { root, file, a, b } = await fixture(t);
    await a.savePlan(initial);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const { readFile, writeFile } = fs;
    let overlap;
    let held = false;
    t.mock.method(fs, "writeFile", async (path, ...args) => {
      if (resolve(path) === file && !held) {
        held = true;
        entered.resolve();
        await release.promise;
      }
      return writeFile(path, ...args);
    });
    t.mock.method(fs, "readFile", (path, ...args) => {
      const reading = readFile(path, ...args);
      if (held && resolve(path) === file) overlap = reading;
      return reading;
    });
    syncBuiltinESMExports();
    const first = clear ? a.clearPlan() : a.savePlan(replacement);
    let second;
    try {
      await entered.promise;
      second = clear ? b.clearPlan() : b.getPlan();
      const other = createLifecyclePlanStore({ planFile: join(root, "other.json") });
      await other.savePlan(initial);
      assert.deepEqual(await other.getPlan(), initial);
      await setImmediate();
      await overlap;
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
      release.resolve();
      await Promise.allSettled([first, second]);
    }
    const expected = clear ? null : replacement;
    assert.deepEqual(await first, clear ? initial : replacement);
    assert.deepEqual(await second, expected);
    assert.equal(overlap, undefined);
    assert.deepEqual(await createLifecyclePlanStore({ planFile: file }).getPlan(), expected);
  });
}
