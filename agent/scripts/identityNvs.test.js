import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentRuntime } from "../src/runtime/agentRuntime.js";
import { createMockDongleTransport } from "../src/transport/mockDongleTransport.js";

test("mock refuses GEN on its synthetic identity", async () => {
  const mock = createMockDongleTransport();
  const response = await mock.send({ cmd: "GEN_IDENTITY", id: 7 });
  assert.equal(response.id, 7);
  assert.equal(response.ok, false);
  assert.equal(response.error, "identity_exists");
  assert.ok(!("created" in response));
});

test("Agent propagates refusal and retains the public identity", async t => {
  const stateDir = mkdtempSync(join(tmpdir(), "identity-"));
  t.after(() => rmSync(stateDir, { recursive: true }));
  const runtime = createAgentRuntime({ stateDir });
  const options = { mock: true };
  const before = await runtime.getPublicId(options);
  await assert.rejects(runtime.generateIdentity(options), /identity_exists/);
  assert.equal((await runtime.getPublicId(options)).publicKeyBase64, before.publicKeyBase64);
});

test("CLI gen-identity --mock fails explicitly", t => {
  const cwd = mkdtempSync(join(tmpdir(), "cli-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "gen-identity", "--mock", "--state-dir", cwd],
    { cwd, encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /identity_exists/);
  assert.doesNotMatch(result.stdout, /created/);
});
