import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const temp = realpathSync(tmpdir());
const repo = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
assert(temp !== repo && !temp.startsWith(repo + sep));
const direct = Boolean(process.argv[1] && existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)));
const mode = process.argv[2];
if (direct) assert([undefined, "--inject-failure"].includes(mode));
const interrupt = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => interrupt.abort(new Error(signal)));
}

const credentials = new Map();
async function get(url, signal) {
  const { origin, pathname } = new URL(url);
  const headers = {};
  if (pathname !== "/health") {
    assert(credentials.has(origin));
    headers.authorization = "Bearer " + credentials.get(origin);
  }
  const response = await fetch(url, { headers, signal, redirect: "error" });
  const body = await response.json();
  assert(response.ok && body.ok);
  return body;
}

async function health({ name, url, child }, signal) {
  assert.deepEqual(await get(url + "/health", signal), { ok: true });
  const body = await get(url + "/app/state", signal);
  assert.equal(body.service, name === "relay" ? "esp-messenger-relay" : "esp-messenger-agent");
  if (name !== "relay") assert(body.agent.name === name && body.transport === "mock");
  assert(child.exitCode === null && child.signalCode === null && child.connected);
}

export async function released(port) {
  const socket = connect({ host: "127.0.0.1", port });
  try {
    await new Promise((resolve, reject) => {
      socket.setTimeout(1500, () => reject(new Error("port check timeout")));
      socket.once("connect", () => reject(new Error("port still open")));
      socket.once("error", err => err.code === "ECONNREFUSED" ? resolve() : reject(err));
    });
  } finally {
    socket.destroy();
  }
}

async function stop(unit, independent = false) {
  const { child, name, exited, port } = unit;
  unit.stopping = true;
  credentials.delete(unit.url);
  async function wait(ms) {
    return Promise.race([exited, delay(ms, false, { ref: false })]);
  }
  if (independent) child.kill("SIGTERM");
  else if (child.connected) child.send({ action: "stop" }, () => {});
  if (!await wait(3000)) {
    child.kill("SIGTERM");
    if (!await wait(1000)) child.kill("SIGKILL");
    assert(await wait(2000), "child did not exit");
    throw new Error(name + " required escalation");
  }
  if (port) await released(port);
  assert(independent ? child.signalCode === "SIGTERM" : child.exitCode === 0, name + " abnormal exit");
  console.log(independent ? "Independent SIGTERM" : "Orderly close", name, child.pid, "port released");
}

export async function phase(root, label, previous, victim, hooks) {
  const units = [];
  const failure = new AbortController();
  const signal = AbortSignal.any([interrupt.signal, failure.signal, AbortSignal.timeout(20000)]);
  async function start(name, routes = []) {
    signal.throwIfAborted();
    const child = fork(new URL("./processChild.js", import.meta.url), [name, root, ...routes], {
      stdio: ["ignore", "ignore", "ignore", "ipc"], execArgv: []
    });
    const unit = { name, child };
    units.push(unit);
    child.on("error", () => failure.abort(new Error(name + " child error")));
    unit.exited = new Promise(resolve => child.once("close", () => {
      if (!unit.stopping) failure.abort(new Error(name + " unexpected exit"));
      resolve(true);
    }));
    // Exactly one outstanding control command per child.
    unit.call = (action, data) => new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      child.once("message", reply => {
        signal.removeEventListener("abort", cancel);
        if (reply.failed) reject(new Error(name + " failed " + action));
        else resolve(reply.value);
      });
      if (action) child.send({ action, data });
    });
    const { url, pid, token } = await unit.call();
    assert(pid > 0 && pid === child.pid && pid !== process.pid);
    unit.port = Number(new URL(url).port);
    assert(unit.port > 0 && url === "http://127.0.0.1:" + unit.port);
    unit.url = url;
    credentials.set(url, token);
    await health(unit, signal);
    console.log("Ready", name, pid, url);
    return unit;
  }
  console.log("Startup", label);
  try {
    const a = await start("A");
    const b = await start("B");
    const relay = await start("relay", ["A=" + a.url, "B=" + (hooks ? await hooks.route(b, signal) : b.url)]);
    assert.equal(new Set(units.map(u => u.child.pid)).size, 3);
    assert.equal(new Set(units.map(u => u.port)).size, 3);
    if (hooks) return await hooks.run({ a, b, relay, signal });
    if (victim) {
      await stop(units.find(u => u.name === victim), true);
      for (const unit of units.filter(u => u.name !== victim)) {
        await health(unit, signal);
        console.log("Survivor HTTP OK", unit.name, unit.child.pid);
      }
      return;
    }
    const remoteUrl = relay.url;
    let expected = previous;
    if (!previous) {
      const intro = await b.call("intro");
      expected = await a.call("send", { ...intro, remoteUrl });
      await b.call("unread", expected);
      await a.call("replay", { ...expected, remoteUrl });
      await b.call("unread", expected);
      Object.assign(expected, await b.call("read", { ...expected, remoteUrl }));
      console.log("SIMULATED accepted_remote, delivered_remote_ack, replay dedup, read_remote");
      if (mode === "--inject-failure") throw new Error("injected supervisor exception");
    }
    const keys = [await a.call("check", expected), await b.call("check", expected)];
    const original = [expected.sender, expected.recipient];
    if (previous) assert.equal(new Set([...keys, ...original]).size, 4);
    else assert.deepEqual(keys, original);
    const history = await get(remoteUrl + "/relay/transfers", signal);
    assert(history.transfers.some(t => t.relayReceiptId === expected.relay &&
      t.sourceAgent === "A" && t.targetAgent === "B" && t.accepted[0]?.messageId === expected.id));
    console.log("SIMULATED isolated stores, signed text, receipts, relay history",
      previous ? "with new identities" : "with original identities");
    return expected;
  } finally {
    const results = await Promise.allSettled(units.filter(u => !u.stopping).map(u => stop(u)));
    for (const result of results) if (result.status === "rejected") throw result.reason;
    signal.throwIfAborted();
  }
}

export { temp, interrupt, get };

if (direct) try {
  for (const victim of [null, "A", "B", "relay"]) {
    interrupt.signal.throwIfAborted();
    const root = mkdtempSync(join(temp, "esp04a-"));
    console.log("Lab", root);
    try {
      const previous = await phase(root, victim ? "stop " + victim : "exchange", null, victim);
      if (!victim) await phase(root, "restart", previous);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      assert(!existsSync(root));
      console.log("Removed", root);
    }
  }
} catch (error) {
  console.error("FAILED", error.message);
  process.exitCode = 1;
}
