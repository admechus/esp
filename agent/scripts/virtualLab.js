import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
import { createAgentRuntime } from "../src/runtime/agentRuntime.js";
import { createAgentApiServer } from "../src/api/server.js";
import { createRelayApiServer } from "../src/api/relayServer.js";
import { createLocalHttpRelayTransport } from "../src/transport/localHttpRelayTransport.js";

const host = "127.0.0.1";
const mock = { mock: true };
const text = "esp03 synthetic A to B";

// Observe the actual bind
// in this worker, one listener at a time, without releasing the socket.
export async function listen(api, servers) {
  const events = channel("tracing:net.server.listen:asyncEnd");
  let address;
  const capture = ({ server }) => { address = server.address(); };
  events.subscribe(capture);
  try {
    await api.listen();
    servers.push(api);
  } finally {
    events.unsubscribe(capture);
  }
  assert(address?.address === host && address.port > 0, "missing loopback bind event");
  return `http://${host}:${address.port}`;
}

async function exchange(a, b, remoteUrl) {
  const sender = await a.rememberSelf(mock);
  const recipient = await b.rememberSelf(mock);
  assert(sender.keyId !== recipient.keyId);
  const intro = await b.saveEnvelope(await b.createSignedTextEnvelope("B intro", mock));
  await a.importEnvelope(intro.filePath);
  const saved = await a.createAndSaveSignedTextEnvelope(text, { ...mock, toKeyId: recipient.keyId });
  const id = saved.outboxMessage.messageId;
  assert(saved.locallyVerified && saved.envelope.sender.keyId === sender.keyId);
  assert(intro.envelope.sender.keyId === recipient.keyId);
  const { bundle } = await a.createPendingTransportBundle(mock);
  const result = await a.deliverTransportBundle(remoteUrl, { ...mock, targetAgent: "B" });
  assert(!result.queued && result.relayReceiptId && result.accepted[0]?.messageId === id);
  const delivery = result.receipts[0];
  assert(delivery.status === "accepted_remote" && delivery.messageId === id && delivery.acceptedAt);
  const out = await a.getOutboxMessage(id);
  assert(out.status === "delivered_remote_ack" && out.deliveryReceiptId === delivery.receiptId);
  assert(!out.readAt && !(await b.getMessage(id)).readAt);
  console.log("SIMULATED accepted_remote -> delivered_remote_ack, unread");

  assert.equal((await b.listMessages()).length, 1);
  const replay = await createLocalHttpRelayTransport().sendBundle({
    target: "B", bundle, options: { remoteUrl }
  });
  assert(!replay.queued && replay.accepted[0]?.messageId === id);
  assert(replay.receipts[0]?.receiptId === delivery.receiptId);
  assert.equal((await b.listMessages()).length, 1);
  assert.equal((await b.listReceipts()).length, 1);
  console.log("SIMULATED replay accepted, one inbox entry and one acceptance");

  const read = await b.markMessageRead(id, { remoteUrl });
  assert(read.forwarded && read.targetAgent === "A" && read.receipt.status === "read_remote");
  assert(read.receipt.receiptId !== delivery.receiptId);
  return { id, sender: sender.keyId, recipient: recipient.keyId, delivery: delivery.receiptId,
    read: read.receipt.receiptId, readAt: read.message.readAt, relay: result.relayReceiptId };
}

async function checkState(a, b, url, expected, token) {
  const { id, sender, recipient, delivery, read, readAt, relay } = expected;
  assert.equal((await a.listMessages()).length, 0);
  assert.equal((await b.listOutboxMessages()).length, 0);
  assert.equal((await a.listOutboxMessages()).length, 1);
  assert.equal((await b.listMessages()).length, 1);
  const out = await a.getOutboxMessage(id);
  const inbox = await b.getMessage(id);
  assert(inbox.direction === "inbound" && inbox.recipientOwned && inbox.recipientKeyId === recipient);
  assert(inbox.senderKeyId === sender && inbox.verified && inbox.matchesEnvelopeIdentity);
  assert(readAt && inbox.readAt === readAt && out.readAt === readAt);
  assert(out.status === "read_remote" && out.deliveryReceiptId === delivery && out.readReceiptId === read);
  for (const [agent, record] of [[a, out], [b, inbox]]) {
    const v = agent.verifyEnvelope(record.envelope);
    assert(v.verified && v.matchesEnvelopeIdentity && v.text === text && v.envelopeId === id);
    assert.equal((await agent.listReceipts()).length, 2);
    const ack = await agent.getReceipt(delivery);
    const seen = await agent.getReceipt(read);
    assert(ack.messageId === id && ack.status === "accepted_remote");
    assert(seen.messageId === id && seen.status === "read_remote" && seen.readAt === readAt);
  }
  const response = await fetch(url + "/relay/transfers", { redirect: "error", headers: { authorization: "Bearer " + token } });
  const history = await response.json();
  assert(response.ok && history.ok && history.transfers.some(t =>
    t.relayReceiptId === relay && t.sourceAgent === "A" && t.targetAgent === "B" &&
    t.accepted[0]?.messageId === id));
  console.log("SIMULATED separate stores, signed text, both receipts, read_remote, relay history");
}

async function run({ root, previous, inject }) {
  const servers = [];
  try {
    const routes = [];
    async function start(agentName) {
      const runtime = createAgentRuntime({ agentName, stateDir: join(root, agentName) });
      const api = createAgentApiServer({ runtime, deviceOptions: mock, host, port: 0 });
      routes.push(agentName + "=" + await listen(api, servers));
      return runtime;
    }
    const a = await start("A");
    const b = await start("B");
    let token;
    const url = await listen(createRelayApiServer({
      provision: value => { token = value; },
      host, port: 0, routes, stateDir: join(root, "relay")
    }), servers);
    console.log("Bound", ...routes, url);
    const expected = previous ?? await exchange(a, b, url);
    if (inject) throw new Error("injected failure after exchange");
    if (previous) {
      const fresh = [(await a.getIdentitySummary(mock)).keyId, (await b.getIdentitySummary(mock)).keyId];
      assert.equal(new Set([...fresh, previous.sender, previous.recipient]).size, 4);
      console.log("SIMULATED restart, two new identities");
    }
    await checkState(a, b, url, expected, token);
    return expected;
  } finally {
    const closed = await Promise.allSettled(servers.map(api => api.close()));
    assert(closed.every(item => item.status === "fulfilled"), "server close failed");
    console.log("Closed listeners", closed.length);
  }
}

async function phase(data) {
  const worker = new Worker(new URL(import.meta.url), { workerData: data });
  let result;
  let reason;
  function stop(signal) {
    reason = signal;
    void worker.terminate();
  }
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const timer = setTimeout(() => stop("20s deadline"), 20000);
  try {
    await new Promise((resolve, reject) => {
      worker.once("message", value => { result = value; });
      worker.once("error", reject);
      worker.once("exit", code => {
        if (reason || code || !result) reject(new Error(reason ?? "worker exit " + code));
        else resolve();
      });
    });
    return result;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    clearTimeout(timer);
    await worker.terminate();
  }
}

if (import.meta.main === undefined) throw new Error("Requires Node.js 24.2+");

if (!isMainThread) {
  parentPort.postMessage(await run(workerData));
} else if (import.meta.main) {
  const temp = realpathSync(tmpdir());
  const repo = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
  assert(temp !== repo && !temp.startsWith(repo + sep), "use a temp directory outside the checkout");
  const root = mkdtempSync(join(temp, "esp03-"));
  console.log("Lab", root);
  try {
    const previous = await phase({ root, inject: process.argv.includes("--inject-failure") });
    await phase({ root, previous });
  } catch (error) {
    console.error("FAILED", error.stack);
    process.exitCode = 1;
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    console.log("Removed", root);
  }
}
