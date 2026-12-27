import assert from "node:assert/strict";
import { join } from "node:path";
import { createAgentRuntime } from "../src/runtime/agentRuntime.js";
import { createAgentApiServer } from "../src/api/server.js";
import { createRelayApiServer } from "../src/api/relayServer.js";
import { createLocalHttpRelayTransport } from "../src/transport/localHttpRelayTransport.js";
import { listen } from "./virtualLab.js";

const mock = { mock: true };
const text = "esp04a synthetic A to B";
const [name, root, ...routes] = process.argv.slice(2);
assert(process.send && ["A", "B", "relay"].includes(name));
const stateDir = join(root, name);
let token;
const bind = { provision: value => { token = value; }, host: "127.0.0.1", port: 0 };
const agent = name === "relay" ? null : createAgentRuntime({ agentName: name, stateDir });
const api = agent
  ? createAgentApiServer({ runtime: agent, deviceOptions: mock, ...bind })
  : createRelayApiServer({ stateDir, routes, ...bind });

// Keep the original bundle in A. Only public expectations and the intro
// path cross the control pipe. Both deliveries use the real relay transport.
let bundle;
const actions = {
  async intro() {
    const recipient = (await agent.rememberSelf(mock)).keyId;
    const intro = await agent.saveEnvelope(await agent.createSignedTextEnvelope("B intro", mock));
    assert(intro.envelope.sender.keyId === recipient);
    return { recipient, path: intro.filePath };
  },
  async prepare({ recipient, path }) {
    const sender = (await agent.rememberSelf(mock)).keyId;
    assert(sender !== recipient);
    await agent.importEnvelope(path);
    const saved = await agent.createAndSaveSignedTextEnvelope(text, { ...mock, toKeyId: recipient });
    assert(saved.locallyVerified && saved.envelope.sender.keyId === sender);
    return saved.outboxMessage.messageId;
  },
  async deliver(remoteUrl) {
    try {
      const result = await agent.deliverTransportBundle(remoteUrl, { ...mock, targetAgent: "B" });
      return result.queued ? "queued" : "delivered";
    } catch (error) {
      if (error.cause?.code === "UND_ERR_SOCKET") return "socket closed";
      throw error;
    }
  },
  async pull(remoteUrl) {
    const result = await agent.pullPendingFromRelay(remoteUrl);
    assert(result.pulledCount === 1 && result.deliveredCount === 1 && !result.remainingCount);
    assert(result.delivered[0].receiptForwarded.length === 1);
  },
  async send({ recipient, path, remoteUrl }) {
    const sender = (await agent.rememberSelf(mock)).keyId;
    assert(sender !== recipient);
    await agent.importEnvelope(path);
    const saved = await agent.createAndSaveSignedTextEnvelope(text, { ...mock, toKeyId: recipient });
    const id = saved.outboxMessage.messageId;
    assert(saved.locallyVerified && saved.envelope.sender.keyId === sender);
    bundle = (await agent.createPendingTransportBundle(mock)).bundle;
    const result = await agent.deliverTransportBundle(remoteUrl, { ...mock, targetAgent: "B" });
    assert(!result.queued && result.relayReceiptId && result.accepted[0]?.messageId === id);
    const ack = result.receipts[0];
    assert(ack.status === "accepted_remote" && ack.messageId === id && ack.acceptedAt);
    const out = await agent.getOutboxMessage(id);
    assert(!out.readAt && out.status === "delivered_remote_ack" && out.deliveryReceiptId === ack.receiptId);
    return { sender, recipient, id, delivery: ack.receiptId, relay: result.relayReceiptId };
  },
  async unread({ id }) {
    assert(!(await agent.getMessage(id)).readAt);
    assert.equal((await agent.listMessages()).length, 1);
    assert.equal((await agent.listReceipts()).length, 1);
  },
  async replay({ remoteUrl, id, delivery }) {
    const result = await createLocalHttpRelayTransport().sendBundle({
      target: "B", bundle, options: { remoteUrl }
    });
    assert(!result.queued && result.accepted[0]?.messageId === id);
    assert.equal(result.receipts[0]?.receiptId, delivery);
  },
  async read({ id, remoteUrl, delivery }) {
    const result = await agent.markMessageRead(id, { remoteUrl });
    assert(result.forwarded && result.targetAgent === "A" && result.receipt.status === "read_remote");
    assert(result.receipt.receiptId !== delivery);
    return { read: result.receipt.receiptId, readAt: result.message.readAt };
  },
  async check({ id, sender, recipient, delivery, read, readAt }) {
    const inbound = name === "B";
    assert.equal((await agent.listMessages()).length, inbound ? 1 : 0);
    assert.equal((await agent.listOutboxMessages()).length, inbound ? 0 : 1);
    const record = inbound ? await agent.getMessage(id) : await agent.getOutboxMessage(id);
    if (inbound) {
      assert(record.direction === "inbound" && record.recipientOwned && record.recipientKeyId === recipient);
      assert(record.senderKeyId === sender && record.verified && record.matchesEnvelopeIdentity);
    } else {
      assert(record.status === "read_remote" && record.deliveryReceiptId === delivery && record.readReceiptId === read);
    }
    assert(readAt && record.readAt === readAt);
    const v = agent.verifyEnvelope(record.envelope);
    assert(v.verified && v.matchesEnvelopeIdentity && v.text === text && v.envelopeId === id);
    assert.equal((await agent.listReceipts()).length, 2);
    const ack = await agent.getReceipt(delivery);
    const seen = await agent.getReceipt(read);
    assert(ack.messageId === id && ack.status === "accepted_remote");
    assert(seen.messageId === id && seen.status === "read_remote" && seen.readAt === readAt);
    const key = (await agent.getIdentitySummary(mock)).keyId;
    assert(key);
    return key;
  }
};

const disconnected = () => process.exit(1);
process.on("disconnect", disconnected);
const url = await listen(api, []);
async function handle({ action, data }) {
  try {
    if (action === "stop") {
      await api.close();
      process.off("disconnect", disconnected);
      process.disconnect();
      return;
    }
    assert(Object.hasOwn(actions, action));
    process.send({ value: await actions[action](data) });
  } catch {
    process.send({ failed: true });
  }
}

// An interrupt may queue stop while a command is still using the runtime.
let pending = Promise.resolve();
process.on("message", message => {
  pending = pending.then(() => handle(message));
});
process.send({ value: { url, pid: process.pid, token } });
