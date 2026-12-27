import test from "node:test";
import assert from "node:assert/strict";
import { createRelayApiServer } from "../src/api/relayServer.js";
import { listen } from "./virtualLab.js";
import { createAgentApiServer } from "../src/api/server.js";
import { createUnifiedClientServer } from "../src/api/unifiedServer.js";
import { createAgentRuntime } from "../src/runtime/agentRuntime.js";
import { createLocalHttpRelayTransport } from "../src/transport/localHttpRelayTransport.js";
import { localClient } from "../src/api/listeners.js";
import { createRelayQueueStore } from "../src/storage/relayQueueStore.js";
import { mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { createServer as httpServer } from "node:http";
import { once } from "node:events";
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";


test("relay control requires a bearer", async t => {
  const api = createRelayApiServer({ port: 0 });
  const url = await listen(api, []);
  t.after(() => api.close());
  assert.equal((await fetch(url + "/relay/routes")).status, 401);
});


const host = "127.0.0.1";
const url = port => "http://" + host + ":" + port;
const auth = pin => ({ authorization: "Bearer " + pin.token });
const json = { "content-type": "application/json" };
const post = (target, data, headers) => fetch(target, {
  method: "POST", headers: { ...json, ...headers }, body: JSON.stringify(data)
});
const isolated = {
  presenceFactory: () => ({ start() {}, stop() {}, listEntries: () => [] }),
  discoverPorts: async () => []
};
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "esp-r14-"));
  t.after(() => rmSync(dir, { recursive: true }));
  return dir;
}
async function start(t, factory, config) {
  const pin = {};
  const api = factory({ port: 0, ...config, provision: (token, origin) => Object.assign(pin, { token, origin }) });
  const { port, peerPort } = await api.listen();
  t.after(() => api.close());
  assert.equal(pin.origin, url(port));
  return { ...pin, peerPort };
}
async function ports() {
  const servers = [];
  try {
    for (let i = 0; i < 3; i++) {
      const server = createServer().listen(0, host);
      await once(server, "listening");
      servers.push(server);
    }
    return servers.map(server => server.address().port);
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  }
}
async function probes(pin, unified = false) {
  for (const path of unified ? ["/health", "/ready"] : ["/health"]) {
    const response = await fetch(pin.origin + path);
    assert.equal(await response.text(), '{"ok":true}');
    assert(![...response.headers.keys()].some(k => k.startsWith("access-control")));
  }
  for (const path of ["/", "/ui/app.js", "/ui/app.css"]) {
    const result = await fetch(pin.origin + path);
    assert.equal(result.status, 200);
    assert(!(await result.text()).includes(pin.token));
  }
  const script = await (await fetch(pin.origin + "/ui/app.js")).text();
  const paths = [...script.matchAll(/fetchJson\("([^"]+)"/g)].map(match => match[1]);
  assert.equal(paths.length, unified ? 15 : 10);
  for (const path of paths) {
    const response = path === "/app/state" ? await fetch(pin.origin + path) : await post(pin.origin + path, {});
    assert.equal(response.status, 401, path);
  }
  assert.equal((await post(pin.origin + "/auth/exchange", {})).status, 404);
}

test("real listeners separate public probes, local controls and lab peer metadata", async t => {
  const labPeer = { host, port: 0 };
  const stateDir = temp(t);
  const runtime = createAgentRuntime({ stateDir, agentName: "B" });
  const agent = await start(t, createAgentApiServer, { runtime, deviceOptions: { mock: true }, labPeer });
  await probes(agent);
  assert.deepEqual(readdirSync(stateDir), []);
  const relay = await start(t, createRelayApiServer, { labPeer, stateDir: temp(t), routes: ["B=" + url(agent.peerPort)] });
  assert.equal(await (await fetch(relay.origin + "/health")).text(), '{"ok":true}');
  assert.equal((await fetch(agent.origin + "/app/state", { headers: auth(relay) })).status, 401);
  for (const path of ["/", "/app/state", "/transport/sync-status", "/ui/app.js"]) {
    assert.equal((await fetch(url(agent.peerPort) + path, { headers: auth(agent) })).status, 404);
  }
  for (const path of ["/envelopes/receive", "/outbox/receive"]) {
    assert.equal((await post(agent.origin + path, {})).status, 401);
    assert.equal((await post(url(agent.peerPort) + path, {})).status, 404);
  }
  for (const path of ["/relay/routes", "/relay/queue", "/relay/transfers"]) {
    assert.equal((await fetch(url(relay.peerPort) + path)).status, 404);
  }
  const transport = createLocalHttpRelayTransport();
  const options = { remoteUrl: relay.origin, credential: relay };
  assert((await transport.listRoutes({ options })).payload.ok);
  const bundle = { kind: "transport-bundle", messages: [], source: { agentName: "A", stateDir: "private" } };
  for (const storeOnly of [false, true]) {
    const r = await post(url(relay.peerPort) + "/relay/deliver", { bundle, targetAgent: "B", storeOnly });
    const text = await r.text();
    assert.doesNotMatch(text, /private|routes|stateDir|queueFile|targetUrl/);
    const data = JSON.parse(text);
    assert.equal(data.result.queued, storeOnly);
    assert(storeOnly ? data.result.queueId : data.result.relayReceiptId);
  }
  assert.equal((await transport.listQueue({ options, target: "B" })).payload.queue.length, 1);
  assert.equal((await transport.listQueue({ options, target: "A" })).payload.queue.length, 0);
  const pull = await post(url(relay.peerPort) + "/relay/pull", { targetAgent: "B" });
  assert.equal((await pull.json()).result.deliveredCount, 1);
  const receipt = { messageId: "m", receiptId: "r", status: "accepted_remote", filePath: "private" };
  const forwarded = await post(url(relay.peerPort) + "/relay/forward-receipt", { receipt, targetAgent: "B" });
  const text = await forwarded.text();
  assert.doesNotMatch(text, /private|routes|stateDir|queueFile|targetUrl/);
  assert.equal(JSON.parse(text).result.receipt.receiptId, "r");
  for (const n of [1048576, 1048577]) {
    const body = JSON.stringify({ receipt }).padEnd(n);
    const res = await fetch(agent.origin + "/receipts/accept", { method: "POST", headers: json, body });
    assert.equal(res.status, n === 1048576 ? 200 : 413);
  }
});

for (const embedded of [true, false]) test("Unified protected diagnostics and actions " +
  (embedded ? "embedded" : "attached"), async t => {
  const config = { ...isolated, shellStateDir: temp(t), credentials: {} };
  const free = await ports();
  for (const [i, role] of ["sender", "receiver", "relay"].entries()) {
    const stateDir = temp(t);
    const deviceOptions = { mock: true, syncIntervalMs: 0, remoteUrl: url(free[2]),
      targetAgent: i ? "sender" : "receiver" };
    config[role] = { embedded, stateDir, baseUrl: url(free[i]), listenPort: free[i], agentName: role,
      relayName: role, deviceOptions };
    if (!embedded) {
      const bind = { port: free[i], stateDir };
      config.credentials[role] = i === 2 ? await start(t, createRelayApiServer, bind) :
        await start(t, createAgentApiServer, { ...bind, runtime: createAgentRuntime({ stateDir, agentName: role }), deviceOptions });
    }
  }
  const shell = await start(t, createUnifiedClientServer, config);
  await probes(shell, true);
  assert.deepEqual(readdirSync(config.shellStateDir), []);
  const headers = auth(shell);
  const response = await fetch(shell.origin + "/app/state", { headers });
  const state = await response.json();
  assert.equal(response.status, 200);
  for (const pin of [shell, ...Object.values(config.credentials)]) assert(!JSON.stringify(state).includes(pin.token));
  for (const role of ["sender", "receiver"]) {
    const service = state.services[role];
    assert.equal(service.health.agent.name, role);
    assert.equal(service.health.transport, "mock");
    assert(service.state.identity.keyId && service.health.deviceInfo && service.health.transportSync);
    assert.equal(state.roleMap.find(row => row.role === role).stateDir, config[role].stateDir);
  }
  assert.equal(state.services.relay.health.relay.name, "relay");
  for (const action of ["pull-all", "discovery-refresh", "apply-bindings", "clear-applied-plan",
    "adopt-live-bindings", "reconcile-live-state", "clear-conflicting-bindings"]) {
    const r = await post(shell.origin + "/actions/" + action, undefined, headers);
    assert.equal(r.status, 200, action);
  }
  const queueFile = join(config.relay.stateDir, "relay-queue.json");
  const queue = createRelayQueueStore({ queueFile });
  const { queueId } = await queue.enqueueBundle({ targetAgent: "sender", bundle: { messages: [] } });
  const original = readFileSync(queueFile);
  if (!embedded) {
    config.credentials.relay.token = randomBytes(32).toString("hex");
    const other = await start(t, createUnifiedClientServer, config);
    assert.equal((await post(other.origin + "/actions/queue-delete", { queueId }, auth(other))).status, 401);
    assert.deepEqual(readFileSync(queueFile), original);
  }
  assert.equal((await post(shell.origin + "/actions/queue-delete", { queueId }, headers)).status, 200);
  assert.equal((await queue.listEntries()).length, 0);
});

test("denial never follows a path or redirects a bearer", async t => {
  const dir = temp(t);
  const queueFile = join(dir, "relay-queue.json");
  const queue = createRelayQueueStore({ queueFile });
  const { queueId } = await queue.enqueueBundle({ targetAgent: "A", bundle: { messages: [] } });
  const original = readFileSync(queueFile);
  let status, calls = 0;
  const token = () => randomBytes(32).toString("hex");
  const relayToken = token();
  const relay = httpServer((request, response) => {
    calls++;
    assert(request.headers.authorization === "Bearer " + relayToken);
    request.resume();
    if (request.url === "/relay/queue/delete") {
      response.writeHead(status, { location: "/app/state" });
      response.end('{"ok":false}');
    } else {
      response.end(JSON.stringify({ ok: true, relay: { stateDir: dir } }));
    }
  }).listen(0, host);
  await once(relay, "listening");
  t.after(() => new Promise(resolve => relay.close(resolve)));
  const config = { ...isolated, shellStateDir: temp(t), credentials: {} };
  for (const [role, port] of [["sender", 1], ["receiver", 2], ["relay", relay.address().port]]) {
    config[role] = { baseUrl: url(port) };
    config.credentials[role] = { origin: url(port), token: role === "relay" ? relayToken : token() };
  }
  const shell = await start(t, createUnifiedClientServer, config);
  for (status of [401, 403, 421, 307, 500]) {
    const prior = calls;
    const response = await localClient("unified", shell.origin, shell)(shell.origin + "/actions/queue-delete", {
      method: "POST", body: JSON.stringify({ queueId })
    });
    assert.equal(response.status, [307, 500].includes(status) ? 400 : status);
    assert.equal(calls, prior + 1);
    assert.deepEqual(readFileSync(queueFile), original);
  }
  assert.throws(() => localClient("relay", "http://example.invalid:1234", config.credentials.relay));
  assert.throws(() => localClient("relay", url(3), config.credentials.relay));
  const client = localClient("relay", config.relay.baseUrl, config.credentials.relay);
  assert.throws(() => client(config.relay.baseUrl + "/relay/pull", { method: "POST" }));
  assert.throws(() => client(url(1) + "/app/state"));
});

test("failed bind does not provision a credential", async t => {
  const local = await start(t, createRelayApiServer, { stateDir: temp(t) });
  let calls = 0;
  const blocked = createRelayApiServer({ port: Number(new URL(local.origin).port),
    stateDir: temp(t), provision: () => calls++ });
  await assert.rejects(blocked.listen(), { code: "EADDRINUSE" });
  assert.equal(calls, 0);
});

// Keep the real CLI and listeners. Substitute physical dependencies before imports.
const stub = "data:text/javascript," + encodeURIComponent(`
  import { registerHooks } from "node:module";
  registerHooks({ load(url, context, next) {
    if (url.endsWith("/network/lanPresence.js")) return { format: "module", shortCircuit: true,
      source: "export const DEFAULT_LAN_PRESENCE_PORT=1,DEFAULT_LAN_PRESENCE_EXPIRY_MS=1,DEFAULT_LAN_PRESENCE_INTERVAL_MS=1; export const createLanPresenceAdvertiser=()=>({start(){},stop(){}}),createLanPresenceListener=()=>({start(){},stop(){},listEntries:()=>[]})" };
    if (url.endsWith("/transport/windowsComDiscovery.js")) return { format: "module", shortCircuit: true,
      source: "export async function discoverWindowsEspPorts(){return []}" };
    if (url.endsWith("/transport/windowsSerialJsonTransport.js")) return { format: "module", shortCircuit: true,
      source: "export function createWindowsSerialJsonTransport(){throw Error('serial disabled')}" };
    return next(url, context);
  } });
`);

test("CLI standalone, attached and embedded with trusted parent IPC", { timeout: 25000 }, async t => {
  const env = {};
  const secrets = [];
  async function run(command, args, credentials = {}) {
    const cwd = temp(t);
    const child = fork(new URL("../src/cli.js", import.meta.url),
      [command, "--listen", "0", "--control-ipc", "--state-dir", cwd, ...args],
      { cwd, silent: true, execArgv: ["--import", stub], env: { PATH: process.env.PATH, ...credentials } });
    let output = "";
    child.stdout.on("data", chunk => output += chunk);
    child.stderr.on("data", chunk => output += chunk);
    const done = once(child, "close");
    t.after(async () => {
      child.kill();
      await done;
      for (const value of secrets) assert(!output.includes(value) && !child.spawnargs.join(" ").includes(value));
    });
    const [pin] = await once(child, "message", { signal: AbortSignal.timeout(4000) });
    assert(!secrets.includes(pin.token));
    secrets.push(pin.token);
    assert.equal(await (await fetch(pin.origin + "/health")).text(), '{"ok":true}');
    return pin;
  }
  const args = [];
  for (const role of ["sender", "receiver", "relay"]) {
    const pin = await run(role === "relay" ? "serve-relay" : "serve", ["--mock", "--agent-name", role]);
    const prefix = "ESP_" + role.toUpperCase();
    env[prefix + "_ORIGIN"] = pin.origin;
    env[prefix + "_TOKEN"] = pin.token;
    args.push("--" + role + "-url", pin.origin);
  }
  const shell = await run("serve-unified", args, env);
  const state = await (await fetch(shell.origin + "/app/state", { headers: auth(shell) })).json();
  assert(Object.values(state.services).every(service => service.ok));
  assert(secrets.every(s => !JSON.stringify(state).includes(s)));
  const [sender, receiver, relay] = await ports();
  const embedded = await run("serve-unified", ["--sender-listen", String(sender),
    "--receiver-listen", String(receiver), "--relay-listen", String(relay), "--sync-interval-ms", "0"]);
  assert.equal(await (await fetch(embedded.origin + "/ready")).text(), '{"ok":true}');
  assert.equal((await fetch(url(sender) + "/app/state", { headers: auth(embedded) })).status, 401);
});

test("accepted preview, counters and IDs survive peer projection", async t => {
  const accepted = [{ messageId: "m", envelopeId: "e", textPreview: "hello" }];
  const receipt = { messageId: "m", receiptId: "r", status: "accepted_remote" };
  const runtime = {
    getAgentInfo: () => ({ name: "B", stateDir: "private" }),
    importTransportBundleData: async () => ({ accepted, receipts: [receipt], messageCount: 1,
      source: { agentName: "A", stateDir: "private" }, queueFile: "private" })
  };
  const a = await start(t, createAgentApiServer, { runtime, deviceOptions: { mock: true } });
  const relay = await start(t, createRelayApiServer, { stateDir: temp(t), routes: ["B=" + a.origin] });
  const bundle = { kind: "transport-bundle", messages: [] };
  const direct = await (await post(a.origin + "/transport/accept-bundle", { bundle })).json();
  assert.deepEqual(direct.agent, { name: "B" });
  assert.equal(direct.result.messageCount, 1);
  const result = await createLocalHttpRelayTransport().sendBundle({
    target: "B", bundle, options: { remoteUrl: relay.origin }
  });
  assert.equal(result.remoteEntity.name, "relay");
  assert.deepEqual(result.accepted, accepted);
  assert.deepEqual(result.receipts, [receipt]);
  assert(result.relayReceiptId);
  assert.doesNotMatch(JSON.stringify([direct, result]), /private|targetUrl|routes|queueFile|stateDir/);
});

test("stalled dispatch has a bounded response and no diagnostic leak", { timeout: 20000 }, async t => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const runtime = { listMessages: () => wait };
  const agent = await start(t, createAgentApiServer, { runtime, deviceOptions: { mock: true } });
  try {
    const response = await fetch(agent.origin + "/messages", { headers: auth(agent) });
    assert.equal(response.status, 504);
    assert.deepEqual(await response.json(), { ok: false, error: "request_denied" });
  } finally {
    release([]);
  }
  assert.equal((await fetch(agent.origin + "/health")).status, 200);
});
