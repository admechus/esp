import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { get, interrupt, phase, released, temp } from "./processLab.js";

const accept = "/transport/accept-bundle";
const deliver = "/relay/deliver";
const ack = "delivered_remote_ack";
assert([undefined, "--inject-failure", "--miss"].includes(process.argv[2]));
const inject = process.argv[2] === "--inject-failure";

async function scenario(direction) {
  const root = mkdtempSync(join(temp, "esp04b-"));
  console.log("Lab", root);
  const servers = [];
  const upstream = { AtoRelay: 0, relayToB: 0 };
  const healthAttempts = { AtoRelay: 0, relayToB: 0 };
  let selector, original, checkpoint, failure;
  let fired = 0, matches = 0, controls = 0;

  const selected = event => selector && isDeepStrictEqual(selector, event);

  async function proxy(target, path, requestDirection, responseDirection, signal) {
    async function forward(req, res) {
      const method = req.method;
      const health = method === "GET" && req.url === "/health";
      assert(health || (method === "POST" && req.url === path));
      let body = "";
      for await (const chunk of req) body += chunk;
      const messages = health ? [] : JSON.parse(body).bundle.messages;
      const id = messages[0]?.messageId;
      if (!health) {
        assert(messages.length === 1 && id === original.messageId);
        assert(isDeepStrictEqual(messages[0].envelope, original.envelope), "wire envelope changed");
      }
      async function drop(leg, result) {
        if (!selected({ leg, method, path: req.url, id })) return false;
        matches++;
        if (fired) return false;
        if (result) {
          assert(result.accepted[0]?.messageId === id && result.receipts[0]?.status === "accepted_remote");
          if (leg === "relayToA") assert(result.queued === false && result.relayReceiptId);
        }
        await checkpoint("before drop", "saved", leg !== "relayToB", leg === "relayToA" ? 1 : 0);
        fired++;
        res.destroy();
        return true;
      }
      if (await drop(requestDirection)) return;
      if (health) healthAttempts[requestDirection]++;
      else upstream[requestDirection]++;
      const response = await fetch(target.url + req.url, {
        method, signal, redirect: "error", headers: { "content-type": "application/json" },
        body: health ? undefined : body
      });
      const bytes = await response.text();
      const payload = JSON.parse(bytes);
      assert(response.ok && payload.ok);
      if (health) controls++;
      else {
        assert(payload.result);
        if (await drop(responseDirection, payload.result)) return;
      }
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(bytes);
    }
    const server = createServer((req, res) => {
      forward(req, res).catch(error => {
        failure ??= error;
        res.destroy();
      });
    });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal });
    return "http://127.0.0.1:" + server.address().port;
  }

  let bUrl;
  async function run({ a, b, relay, signal }) {
    const remoteUrl = await proxy(relay, deliver, "AtoRelay", "relayToA", signal);
    const id = await a.call("prepare", await b.call("intro"));
    const read = (unit, path) => get(unit.url + path, signal);
    original = (await read(a, "/outbox")).messages[0];
    assert(original.messageId === id && original.status === "saved" && original.envelope);
    let receiptId, queueId;
    checkpoint = async (stage, status, accepted, history, queueStatus) => {
      const [outbox, inbox, ar, br, queue, transfers] = await Promise.all([
        read(a, "/outbox"), read(b, "/messages"), read(a, "/receipts"), read(b, "/receipts"),
        read(relay, "/relay/queue"), read(relay, "/relay/transfers")
      ]);
      const [out] = outbox.messages;
      const [msg] = inbox.messages;
      const [entry] = queue.queue;
      const done = status === ack;
      console.log(JSON.stringify({ direction, stage, outbox: out?.status, inbox: inbox.messages.length,
        aReceipts: ar.receipts.map(r => r.status), bReceipts: br.receipts.map(r => r.status),
        queue: queue.queue.map(q => q.status), transfers: transfers.transfers.length, upstream, healthAttempts, fired }));
      assert(outbox.messages.length === 1 && out.status === status && out.messageId === id && !out.readAt);
      assert(isDeepStrictEqual(out.envelope, original.envelope));
      assert.equal(inbox.messages.length, Number(accepted));
      if (accepted) {
        assert(msg.messageId === id && msg.verified && msg.matchesEnvelopeIdentity && msg.recipientOwned && !msg.readAt);
        assert(isDeepStrictEqual(msg.envelope, original.envelope));
        receiptId ??= br.receipts[0]?.receiptId;
        assert(receiptId);
      }
      for (const [store, count] of [[ar, Number(done)], [br, Number(accepted)]]) {
        assert.equal(store.receipts.length, count);
        for (const r of store.receipts) {
          assert(r.messageId === id && r.receiptId === receiptId && r.status === "accepted_remote" && r.acceptedAt);
        }
      }
      assert(done ? out.deliveryReceiptId === receiptId : !out.deliveryReceiptId);
      assert.equal(queue.queue.length, Number(Boolean(queueStatus)));
      if (entry) {
        queueId ??= entry.queueId;
        assert(queueId && entry.queueId === queueId && entry.status === queueStatus);
        assert(entry.queueReason === "downstream_unavailable" && entry.targetAgent === "B");
        if (!done) assert(out.queueId === queueId);
        assert(entry.bundle.messages.length === 1 && entry.bundle.messages[0].messageId === id);
        assert(isDeepStrictEqual(entry.bundle.messages[0].envelope, original.envelope));
      }
      assert.equal(transfers.transfers.length, history);
      for (const t of transfers.transfers) {
        assert(t.sourceAgent === "A" && t.targetAgent === "B" && t.relayReceiptId);
        assert(t.accepted[0]?.messageId === id && t.receipts[0]?.receiptId === receiptId);
      }
    };
    if (direction !== "reference") {
      selector = { leg: direction, method: "POST", path: direction === "relayToA" ? deliver : accept, id };
      assert(selected({ ...selector }));
      for (const field of Object.keys(selector)) assert(!selected({ ...selector, [field]: "other" }));
      if (process.argv[2] === "--miss") selector.id = "other";
    }
    await get(bUrl + "/health", signal);
    await get(remoteUrl + "/health", signal);
    assert(controls === 2 && !fired);
    assert.deepEqual(healthAttempts, { AtoRelay: 1, relayToB: 1 });
    assert.deepEqual(upstream, { AtoRelay: 0, relayToB: 0 });
    console.log(JSON.stringify({ direction, stage: "controls", upstream, healthAttempts, fired }));
    const send = () => a.call("deliver", remoteUrl);
    const result = await send();
    if (failure) throw failure;
    assert(fired === Number(Boolean(selector)), "expected fault did not fire");
    if (!selector) {
      assert.equal(result, "delivered");
      await checkpoint("reference", ack, true, 1);
    } else if (direction === "relayToA") {
      assert.equal(result, "socket closed");
      await checkpoint("after loss", "saved", true, 1);
      assert.equal(await send(), "delivered");
      await checkpoint("retry", ack, true, 2);
    } else {
      assert.equal(result, "queued");
      await checkpoint("after loss", "queued_relay", direction === "BtoRelay", 0, "queued");
      if (inject) throw new Error("injected supervisor exception");
      await b.call("pull", relay.url);
      await checkpoint("pull", ack, true, 1, "delivered");
    }
    assert.equal(upstream.AtoRelay, direction === "relayToA" ? 2 : 1);
    assert.equal(upstream.relayToB, ["relayToA", "BtoRelay"].includes(direction) ? 2 : 1);
    assert(matches === 2 * Number(Boolean(selector)) && fired === Number(Boolean(selector)));
    console.log("SIMULATED", direction, { matches, fired, controls, upstream });
  }

  try {
    await phase(root, direction, null, null, {
      route: async (b, signal) => bUrl = await proxy(b, accept, "relayToB", "BtoRelay", signal),
      run
    });
  } finally {
    try {
      const closed = await Promise.allSettled(servers.map(async server => {
        const port = server.address()?.port;
        const closing = once(server, "close", { signal: AbortSignal.timeout(2000) });
        server.close();
        server.closeAllConnections();
        await closing;
        if (port) await released(port);
        console.log("Proxy port released", port);
      }));
      for (const result of closed) if (result.status === "rejected") throw result.reason;
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      assert(!existsSync(root));
      console.log("Removed", root);
    }
    if (failure) throw failure;
  }
}

try {
  for (const direction of ["reference", "relayToB", "BtoRelay", "relayToA"]) {
    interrupt.signal.throwIfAborted();
    await scenario(direction);
  }
  console.log("VERIFIED process lifecycle");
} catch (error) {
  console.error("FAILED", error.message, error.stack?.split("\n").find(line => line.includes("faultLab.js")));
  process.exitCode = 1;
}
