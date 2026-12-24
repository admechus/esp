import assert from "node:assert/strict";
import test from "node:test";
import { classify, exitStatus } from "./baseline.js";

function result(id, data) {
  return classify(id, { status: 0, stdout: JSON.stringify(data), stderr: "" });
}

test("only a complete successful smoke suite passes", () => {
  const results = Array.from({ length: 82 }, (_, i) => ({ name: String(i), ok: true }));
  const smoke = rows => result("smoke", { suite: "transport-smoke", ok: true, results: rows });
  assert.equal(smoke(results).names.length, 82);
  for (const rows of [results.slice(1), [...results, results[0]], results.with(1, results[0]),
    results.with(1, { name: "1", ok: false })]) {
    assert.equal(exitStatus([smoke(rows)]), 1);
  }
  assert.equal(classify("smoke", { status: 0, stdout: "broken" }).category, "FAILED");
});

test("known failures remain red and cannot mask a new failure", () => {
  const child = { status: 1, stderr: "SIGN_HASH failed: Unsupported command SIGN_HASH\n", stdout: "" };
  const known = [classify("make-envelope", child), result("identity", { stable: false })];
  for (const check of known) {
    assert.equal(check.category, "FAILED");
    assert.equal(exitStatus([check]), 2);
  }
  for (const failure of [
    classify("make-envelope", { ...child, stderr: child.stderr + "another error" }),
    classify("make-envelope", { ...child, status: 0 }),
    classify("identity", { status: 1, stdout: '{"stable":false}' }),
    result("identity", {}), result("ping", { ok: true }), result("info", { ok: false }),
    result("make-envelope", { locallyVerified: false })
  ]) assert.equal(exitStatus([...known, failure]), 1);
  assert.equal(exitStatus([result("identity", { stable: true })]), 0);
});
