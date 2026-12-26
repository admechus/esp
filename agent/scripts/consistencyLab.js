import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { get, phase, released, temp } from "./processLab.js";

const mode = process.argv[2];
assert([undefined, "--inject-failure"].includes(mode));
const root = mkdtempSync(join(temp, "esp04c-"));
console.log("Lab", root);
const accept = "/transport/accept-bundle";
const originals = new Map();
const captured = [];
let online = false;
let port;

function request(url, body, signal) {
  return fetch(url, {
    method: "POST", headers: { "content-type": "application/json" },
    body, signal, redirect: "error"
  });
}

async function post(url, body, signal) {
  const response = await request(url, body, signal);
  const payload = await response.json();
  assert(response.ok && payload.ok);
  return payload.result;
}

// Refuse the initial forwards. Save the exact downstream POSTs, including relay metadata.
const proxy = createServer();
async function route(b, signal) {
  proxy.on("request", (req, res) => {
    async function forward() {
      assert(req.method === "POST" && req.url === accept);
      let body = "";
      for await (const chunk of req.setEncoding("utf8")) body += chunk;
      if (!online) {
        captured.push(body);
        res.destroy();
        return;
      }
      const response = await request(b.url + accept, body, signal);
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(await response.text());
    }
    forward().catch(() => res.destroy());
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening", { signal });
  port = proxy.address().port;
  console.log("Proxy", port);
  return "http://127.0.0.1:" + port;
}

async function snapshot({ a, b, relay, signal }) {
  async function read(unit, path, file, field) {
    const rows = (await get(unit.url + path, signal))[field];
    const location = join(root, unit.name, file + ".json");
    const raw = existsSync(location) ? JSON.parse(readFileSync(location, "utf8"))[field] : [];
    assert.deepEqual(rows, raw, path + " GET vs raw");
    return rows;
  }
  return Promise.all([
    read(a, "/outbox", "outbox-log", "messages"),
    read(b, "/messages", "inbox", "messages"),
    read(a, "/receipts", "receipts", "receipts"),
    read(b, "/receipts", "receipts", "receipts"),
    read(relay, "/relay/queue", "relay-queue", "queue"),
    read(relay, "/relay/transfers", "relay-transfers", "transfers")
  ]);
}

async function keys({ a, b, signal }) {
  return Promise.all([a, b].map(async unit => {
    const key = (await get(unit.url + "/identity/summary", signal)).identity.keyId;
    assert(key);
    return key;
  }));
}

function receipt(row, item) {
  assert(row.receiptId && row.acceptedAt && row.status === "accepted_remote");
  assert(row.messageId === item.id && row.envelopeId === item.id);
  assert(row.senderKeyId === item.envelope.sender.keyId && row.receiverAgent === "B" && row.sourceAgent === "A");
  item.ack ??= row.receiptId;
  assert.equal(row.receiptId, item.ack);
}

function accepted(result, item) {
  assert.equal(result.accepted.length, 1);
  assert.equal(result.receipts.length, 1);
  assert.equal(result.accepted[0].messageId, item.id);
  receipt(result.receipts[0], item);
}

async function check(group, stage, received, done) {
  const state = await snapshot(group);
  const [out, inbox, ar, br, queue, transfers] = state;
  assert.deepEqual(state.map(rows => rows.length), [2, received, done, received, 2, done]);
  for (const item of originals.values()) {
    const match = row => row.messageId === item.id;
    const sent = out.find(match);
    const entry = queue.find(q => q.queueId === item.queueId);
    assert.deepEqual(sent.envelope, item.envelope);
    assert.equal(sent.status, done ? "delivered_remote_ack" : "queued_relay");
    assert.equal(entry.status, done ? "delivered" : "queued");
    assert(entry.queueReason === "downstream_unavailable" && entry.targetAgent === "B");
    assert.equal(entry.bundle.messages.length, 1);
    assert.equal(entry.bundle.messages[0].messageId, item.id);
    assert.deepEqual(entry.bundle.messages[0].envelope, item.envelope);
    if (!done) assert(!sent.deliveryReceiptId && sent.queueId === item.queueId);
    if (received) {
      const msg = inbox.find(match);
      assert(msg.verified && msg.matchesEnvelopeIdentity && msg.recipientOwned && !msg.readAt);
      assert.equal(msg.recipientKeyId, item.envelope.recipient.keyId);
      assert.deepEqual(msg.envelope, item.envelope);
      receipt(br.find(match), item);
    }
    if (done) {
      assert(entry.transferId === item.transferId && entry.relayReceiptId === item.relay);
      receipt(ar.find(match), item);
      assert.equal(sent.deliveryReceiptId, item.ack);
      const transfer = transfers.find(t => t.transferId === item.transferId);
      assert.equal(transfer.relayReceiptId, item.relay);
      accepted(transfer, item);
    }
  }
  console.log(stage, "GET/raw counts", state.map(rows => rows.length));
  return state;
}

async function run(group) {
  const { a, b, relay, signal } = group;
  const intro = await b.call("intro");
  for (let i = 0; i < 2; i++) {
    const id = await a.call("prepare", intro);
    assert(id && !originals.has(id), "message ID collision");
    const saved = (await get(a.url + "/outbox", signal)).messages.find(m => m.messageId === id);
    assert(saved.status === "saved" && saved.envelope.recipient.keyId === intro.recipient);
    assert.equal(await a.call("deliver", relay.url), "queued");
    const body = captured[i];
    const { messages } = JSON.parse(body).bundle;
    assert(messages.length === 1 && messages[0].messageId === id);
    assert.deepEqual(messages[0].envelope, saved.envelope);
    const queueId = (await get(a.url + "/outbox", signal)).messages.find(m => m.messageId === id).queueId;
    assert(queueId);
    originals.set(id, { id, body, envelope: saved.envelope, queueId });
  }
  const items = [...originals.values()];
  assert(captured.length === 2 && items[0].queueId !== items[1].queueId);
  await check(group, "offline", 0, 0);
  if (mode) throw new Error("injected supervisor exception");
  online = true;
  async function replay() {
    await Promise.all(items.map(async item => {
      const result = await post(b.url + accept, item.body, signal);
      accepted(result, item);
      console.log("Explicit POST", item.id, item.ack);
    }));
  }
  await replay();
  assert.notEqual(items[0].ack, items[1].ack);
  await check(group, "concurrent first acceptance", 2, 0);
  const pull = () => post(relay.url + "/relay/pull", JSON.stringify({ targetAgent: "B" }), signal);
  const result = await pull();
  assert(result.pulledCount === 2 && result.deliveredCount === 2 && !result.remainingCount && !result.failedCount);
  for (const item of items) {
    const row = result.delivered.find(d => d.queueId === item.queueId);
    accepted(row, item);
    assert.deepEqual(row.receiptForwarded, [item.ack]);
    assert(row.transferId && row.relayReceiptId);
    item.transferId = row.transferId;
    item.relay = row.relayReceiptId;
    console.log("Pull", item.queueId, item.transferId, item.relay, item.ack);
  }
  assert.notEqual(items[0].relay, items[1].relay, "relay receipt ID collision");
  assert.notEqual(items[0].transferId, items[1].transferId, "transfer ID collision");
  await check(group, "ordinary pull", 2, 2);
  assert.equal((await pull()).pulledCount, 0);
  await replay();
  const identities = await keys(group);
  assert(items.every(item => item.envelope.sender.keyId === identities[0]) && intro.recipient === identities[1]);
  const state = await check(group, "repeat POST", 2, 2);
  signal.throwIfAborted();
  console.log("Quiescent checkpoint", b.child.pid);
  assert(b.child.kill("SIGKILL"));
  b.stopping = true;
  await Promise.race([b.exited, new Promise((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
  assert.equal(b.child.signalCode, "SIGKILL");
  await released(b.port);
  console.log("SIGKILL B", b.child.pid, "port released");
  return { identities, state };
}

try {
  const previous = await phase(root, "queue and replay", null, null, { route, run });
  await phase(root, "reopen", null, null, {
    route: b => b.url,
    async run(group) {
      assert.deepEqual(await snapshot(group), previous.state);
      assert.equal(new Set([...previous.identities, ...await keys(group)]).size, 4);
      console.log("Reopened GET/raw match, both mock identities changed. Mid-write NOT_TESTED");
    }
  });
} catch (error) {
  console.error("FAILED", error.message);
  process.exitCode = 1;
} finally {
  try {
    if (proxy.listening) {
      const closed = once(proxy, "close");
      proxy.close();
      proxy.closeAllConnections();
      await closed;
      await released(port);
      console.log("Proxy port released", port);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    assert(!existsSync(root));
    console.log("Removed", root);
  }
}
