import { randomBytes } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fork } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { supervise, privateConsole } from "./stack.js";
import { EventEmitter } from "node:events";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
test("both consoles include masked manual entry and logout", () => {
  for (const folder of ["ui", "unified-ui"]) {
    const html = read(folder + "/index.html");
    assert(html.includes('type="password"') && html.includes('id="logout"'));
  }
});


function browser(folder, origin, send = (url, options) => fetch(url, { ...options, headers: { ...options.headers, Origin: origin } })) {
  const source = read(folder + "/app.js");
  const nodes = {}, storage = new Map();
  const document = { getElementById(id) {
    return nodes[id] ??= { value: "", addEventListener(k, fn) { this[k] = fn; },
      showModal() { this.open = true; }, close() { this.open = false; } };
  } };
  const context = vm.createContext({ URL, document, location: { origin, reload() {} }, fetch: send,
    sessionStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) } });
  const begin = source.indexOf("const sessionKey");
  const end = source.indexOf('\n});', source.indexOf('field.addEventListener("keydown"', begin));
  vm.runInContext(source.slice(begin, end + 4) +
    '\nasync function loadState() { return fetchJson("/app/state"); }\n' +
    source.slice(source.lastIndexOf('lockConsole("Enter the launch secret for')), context);
  return { ...context, nodes, storage, async enter(value) {
    nodes["access-token"].value = value;
    await nodes["access-submit"].click();
    assert(!nodes["access-token"].value);
  } };
}
const post = data => ({ method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify(data) });

for (const folder of ["ui", "unified-ui"]) test(folder + " actual helper paths and no replay", async () => {
  const origin = "http://127.0.0.1:8888";
  const secret = randomBytes(24).toString("hex");
  const token = "d".repeat(64);
  let denied = false, mutations = 0;
  const b = browser(folder, origin, async (url, options) => {
    assert.equal(url.origin, origin);
    assert(!url.href.includes(token));
    assert.equal(options.redirect, "error");
    assert.equal(options.mode, "same-origin");
    assert(!url.href.includes(secret));
    if (url.pathname === "/auth/login") {
      assert(!options.headers.Authorization && JSON.parse(options.body).secret === secret);
      return Response.json({ token });
    }
    assert(options.headers.Authorization === "Bearer " + token);
    if (url.pathname === "/auth/logout") return Response.json({ ok: true });
    if (options.method === "POST") mutations++;
    return new Response('{"ok":true}', { status: denied ? 401 : 200 });
  });
  assert(b.nodes.access.open);
  await b.enter(secret);
  assert(!b.nodes.access.open);
  const calls = [...read(folder + "/app.js").matchAll(/fetchJson\("([^"]+)"/g)];
  assert.equal(calls.length, folder === "ui" ? 10 : 15);
  for (const [, path] of calls) await b.fetchJson(path, path === "/app/state" ? undefined : post());
  for (const bad of ["https://example.invalid", "//example.invalid", "/relay/pull", "/receipts/accept"]) {
    await assert.rejects(b.fetchJson(bad, post()));
    assert.equal(b.consoleLink(bad), "#");
  }
  denied = true;
  await assert.rejects(b.fetchJson(calls[1][1], post()));
  assert(b.nodes.access.open && !b.storage.size);
  denied = false;
  await b.enter(secret);
  assert.equal(mutations, calls.length);
  await b.nodes.logout.click();
  assert(!b.storage.size && b.nodes.access.open);
  assert(!JSON.stringify(b.nodes).includes(token));
});

async function plan(root) {
  const sockets = [];
  try {
    for (let i = 0; i < 4; i++) {
      const s = createServer().listen(0, "127.0.0.1");
      await once(s, "listening");
      sockets.push(s);
    }
    const urls = sockets.map(s => "http://127.0.0.1:" + s.address().port);
    return ["sender", "receiver", "relay", "unified"].map((Name, i) => {
      const Port = sockets[i].address().port;
      const args = i < 2 ? ["serve", "--mock", "--agent-name", Name, "--remote-url", urls[2],
        "--target-agent", i ? "sender" : "receiver", "--sync-interval-ms", "0"] :
        i === 2 ? ["serve-relay", "--route", "sender=" + urls[0], "--route", "receiver=" + urls[1]] :
        ["serve-unified", "--sender-url", urls[0], "--receiver-url", urls[1], "--relay-url", urls[2]];
      return { Name, Port, Url: urls[i], Command: ["node", "cli", ...args, "--listen", String(Port),
        "--state-dir", join(root, Name)] };
    });
  } finally {
    await Promise.all(sockets.map(s => new Promise(resolve => s.close(resolve))));
  }
}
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

test("supervised mock stack with actual CLI, authenticated send, read and pull", { timeout: 20000 }, async t => {
  assert(!privateConsole("background"));
  const root = mkdtempSync(join(tmpdir(), "manual-"));
  t.after(() => rmSync(root, { recursive: true }));
  const definitions = await plan(root);
  const stop = new AbortController();
  const pins = {}, children = [];
  let output = "";
  t.mock.method(console, "log", (...args) => { output += args.join(" "); });
  const secret = randomBytes(24).toString("hex");
  const done = supervise(definitions, "windows", stop.signal, (file, args, opts) => {
    assert(!JSON.stringify([args, opts.env]).includes(secret));
    assert.equal(args.includes("--login-stdin"), args[0] !== "serve-relay");
    assert(!Object.keys(opts.env).some(key => /^ESP_.*TOKEN$/i.test(key)));
    const child = fork(file, args, { ...opts, cwd: root, execArgv: ["--import", stub],
      stdio: [opts.stdio[0], "pipe", "pipe", "ipc"] });
    children.push(child);
    child.stdout.on("data", chunk => output += chunk);
    child.stderr.on("data", chunk => output += chunk);
    child.on("message", pin => { pins[pin.role] = pin; });
    return child;
  }, () => secret);
  done.catch(() => {});
  try {
    for (let i = 0; i < 200 && !pins.unified; i++) await delay(30);
    assert(pins.unified);
    const b = browser("unified-ui", pins.unified.origin);
    await b.enter(pins.sender.token);
    assert(!b.storage.size);
    await b.enter(secret);
    assert(!b.nodes.access.open);
    const a = browser("ui", pins.receiver.origin);
    await a.enter(secret);
    const sender = browser("ui", pins.sender.origin);
    await sender.enter(secret);
    const [browserToken] = sender.storage.values();
    for (const pin of [pins.receiver, pins.unified]) {
      const response = await fetch(pin.origin + "/app/state", { headers: { Authorization: "Bearer " + browserToken } });
      assert.equal(response.status, 401);
    }
    // Cool down the sender while both browser and Unified IPC clients use it.
    for (let i = 0; i <= 5; i++) {
      const response = await fetch(pins.sender.origin + "/auth/login", {
        ...post({ secret: "wrong" }), headers: { Origin: pins.sender.origin, "Content-Type": "application/json" }
      });
      assert.equal(response.status, i < 5 ? 401 : 429);
    }
    for (const agent of [a, sender]) await agent.fetchJson("/identity/remember-self", post({}));
    const intro = await a.fetchJson("/envelopes/text", post({ text: "intro", save: true }));
    const imported = await fetch(pins.sender.origin + "/envelopes/import", {
      ...post({ filePath: intro.filePath }),
      headers: { "Content-Type": "application/json", authorization: "Bearer " + pins.sender.token }
    });
    assert(imported.ok);
    const sent = await b.fetchJson("/actions/send", post({ fromRole: "sender", text: "synthetic" }));
    const ack = sent.result.delivery.receipts[0];
    assert.equal(ack.status, "accepted_remote");
    await b.fetchJson("/actions/mark-read", post({ role: "receiver", messageId: ack.messageId }));
    await b.fetchJson("/actions/pull-all", post());
    const state = await b.fetchJson("/app/state");
    assert(state.services.sender.state.receipts.some(r => r.status === "read_remote"));
    const captured = [output, JSON.stringify(state), JSON.stringify(children.map(c => c.spawnargs)),
      ...readdirSync(root, { recursive: true }).filter(f => f.endsWith(".json")).map(f => readFileSync(join(root, f), "utf8"))];
    for (const value of [secret, ...sender.storage.values(), ...a.storage.values(), ...b.storage.values()]) {
      assert(captured.every(s => !s.includes(value)));
    }
    for (const { token } of Object.values(pins)) assert(captured.every(s => !s.includes(token)));
    await sender.nodes.logout.click();
    assert.equal((await fetch(pins.sender.origin + "/app/state", {
      headers: { Authorization: "Bearer " + browserToken }
    })).status, 401);
  } finally {
    stop.abort();
    await done;
    for (const child of children) assert(child.signalCode || child.exitCode !== null);
    for (const d of definitions) await assert.rejects(fetch(d.Url + "/health"));
  }
});

test("occupied listener is never adopted or stopped", async t => {
  const defs = await plan(tmpdir());
  const foreign = createServer(s => s.destroy()).listen(defs[1].Port, "127.0.0.1");
  await once(foreign, "listening");
  t.after(() => foreign.close());
  let starts = 0;
  await assert.rejects(supervise(defs, "background", new AbortController().signal, () => starts++));
  assert.equal(starts, 0);
  assert(foreign.listening);
});


for (const scenario of ["wrong role", "wrong origin", "child exit", "interrupt"]) {
  test("owned cleanup on " + scenario, async () => {
    const defs = await plan(tmpdir());
    const stop = new AbortController();
    const owned = [];
    const run = supervise(defs, "background", stop.signal, () => {
      const index = owned.length;
      const def = defs[index];
      const child = Object.assign(new EventEmitter(), {
        pid: index + 1, exitCode: null, signalCode: null, connected: true,
        kill() {
          this.connected = false;
          this.signalCode = "SIGKILL";
          this.emit("close");
        }
      });
      owned.push(child);
      queueMicrotask(() => {
        if (index === 1 && scenario === "interrupt") return stop.abort();
        if (index === 1 && scenario === "child exit") {
          owned[0].exitCode = 1;
          owned[0].emit("exit");
          owned[0].emit("close");
          return;
        }
        child.emit("message", { role: index && scenario === "wrong role" ? "sender" : def.Name,
          origin: index && scenario === "wrong origin" ? defs[0].Url : def.Url,
          token: String(index).repeat(64) });
      });
      return child;
    });
    await assert.rejects(run, /Stack unavailable/);
    assert.equal(owned.length, 2);
    assert(owned.every(child => child.signalCode || child.exitCode));
  });
}

test("redirects cannot carry a session to another listener", async t => {
  const { createServer: http } = await import("node:http");
  let reached = false;
  const target = http((req, res) => { reached = true; res.end(); }).listen(0, "127.0.0.1");
  await once(target, "listening");
  const redirect = http((req, res) => {
    res.writeHead(307, { Location: "http://127.0.0.1:" + target.address().port });
    res.end();
  }).listen(0, "127.0.0.1");
  await once(redirect, "listening");
  t.after(() => Promise.all([target, redirect].map(server => new Promise(resolve => server.close(resolve)))));
  const b = browser("ui", "http://127.0.0.1:" + redirect.address().port);
  await b.enter("b".repeat(64));
  assert(b.nodes.access.open && !reached);
  b.storage.set("esp-session-ui", "b".repeat(64));
  await assert.rejects(b.fetchJson("/app/state"));
  assert(!reached);
});

test("launcher has no persisted scripts, token output or PID-based control", () => {
  const script = read("../tools/lab-stack.ps1");
  assert.doesNotMatch(script, /Stop-Process|Set-Content|Start-Process|Set-Clipboard|_TOKEN/i);
  assert(script.includes("stack.js"));
  assert.equal(privateConsole("background"), false);
  if (!process.stdout.isTTY || !process.stdin.isTTY || !process.stderr.isTTY) assert.equal(privateConsole("windows"), false);
});
