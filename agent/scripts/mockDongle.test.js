import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createAgentRuntime } from "../src/runtime/agentRuntime.js";
import { createMockDongleTransport } from "../src/transport/mockDongleTransport.js";

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "esp02-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("GET_PUBLIC_ID is stable per runtime and independent across restarts", async t => {
  const stateDir = tempRoot(t);
  const read = runtime => runtime.sendCommand("GET_PUBLIC_ID", {}, { mock: true });
  const a = createAgentRuntime({ stateDir });
  const first = await read(a);
  const b = createAgentRuntime({ stateDir });
  const other = await read(b);
  assert.notEqual(first.publicKeyBase64, other.publicKeyBase64);
  for (const [runtime, expected] of [[a, first], [b, other]]) {
    const next = await read(runtime);
    for (const field of ["publicKeyBase64", "keyId", "fingerprintHex"]) {
      assert.ok(expected[field] === next[field], field);
    }
  }
});

for (const cmd of ["SIGN_HASH", "SIGN_BYTES"]) {
  test(cmd + " verifies against original bytes only", async () => {
    const device = createMockDongleTransport();
    const identity = await device.send({ id: 1, cmd: "GET_PUBLIC_ID" });
    const point = Buffer.from(identity.publicKeyBase64, "base64");
    const key = createPublicKey({
      format: "jwk",
      key: {
        kty: "EC", crv: "P-256",
        x: point.subarray(1, 33).toString("base64url"),
        y: point.subarray(33).toString("base64url")
      }
    });
    const bytes = Buffer.from("esp02-synthetic");
    const digest = createHash("sha256").update(bytes).digest();
    const input = cmd === "SIGN_HASH"
      ? { digestBase64: digest.toString("base64") }
      : { payloadBase64: bytes.toString("base64") };
    const reply = await device.send({ id: 2, cmd, ...input });
    assert.equal(reply.ok, true, reply.error);
    const { signatureBase64, ...metadata } = reply;
    assert.deepEqual(metadata, { ...identity, id: 2 });
    const signature = Buffer.from(signatureBase64, "base64");
    assert.equal(verify("sha256", bytes, key, signature), true);
    assert.equal(verify("sha256", digest, key, signature), false);
    signature[signature.length - 1] ^= 1;
    assert.equal(verify("sha256", bytes, key, signature), false);
  });
}

test("invalid digest and unknown commands fail closed", async () => {
  const device = createMockDongleTransport();
  const encoded = n => Buffer.alloc(n).toString("base64");
  const cases = [
    [{}, "Missing digestBase64"],
    [{ digestBase64: 1 }, "Missing digestBase64"],
    [{ digestBase64: "" }, "Could not decode digestBase64"],
    [{ digestBase64: "!!!" }, "Could not decode digestBase64"],
    [{ digestBase64: encoded(32) + "!" }, "Could not decode digestBase64"],
    [{ digestBase64: encoded(31) }, "digestBase64 must decode to 32 bytes"],
    [{ digestBase64: encoded(33) }, "digestBase64 must decode to 32 bytes"]
  ];
  for (const [payload, detail] of cases) {
    const reply = await device.send({ id: 3, cmd: "SIGN_HASH", ...payload });
    assert.deepEqual(reply, { id: 3, ok: false, error: "invalid_request", detail });
  }
  assert.equal((await device.send({ id: 4, cmd: "UNKNOWN" })).ok, false);
});

test("CLI make-envelope --mock and verify-envelope reject payload changes", t => {
  const cwd = tempRoot(t);
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const run = (cmd, ...args) => JSON.parse(execFileSync(process.execPath,
    [cli, cmd, "--state-dir", cwd, ...args], { cwd, encoding: "utf8" }));
  const envelope = run("make-envelope", "--mock", "esp02-synthetic");
  assert.equal(envelope.locallyVerified, true);
  const path = join(cwd, "message.json");
  writeFileSync(path, JSON.stringify(envelope));
  assert.equal(run("verify-envelope", path).verified, true);
  envelope.payload.bodyBase64 = Buffer.from("changed").toString("base64");
  writeFileSync(path, JSON.stringify(envelope));
  assert.equal(run("verify-envelope", path).verified, false);
});
