import test from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { checkBind, classify, listenGuarded } from "../src/api/guard.js";

async function fixture(t, options = {}) {
  let token;
  const calls = [];
  const api = await listenGuarded({ role: "agent", provision: value => { token = value; }, ...options },
    async (data, res) => {
      calls.push(data);
      if (data.body?.fail) throw Error("private payload");
      res.end(data.plane);
    });
  t.after(() => api.close());
  const host = options.host ?? "127.0.0.1";
  const authority = (host === "::1" ? "[::1]" : host) + ":" + api.port;
  async function socket() {
    const s = connect(api.port, host);
    s.setTimeout(15000, () => s.destroy());
    await once(s, "connect");
    return s;
  }
  async function send(line, headers = "", body = "", extra = "Host: " + authority + "\r\n") {
    const s = await socket();
    let text = "";
    s.on("data", chunk => text += chunk);
    s.write(line + " HTTP/1.1\r\n" + extra + headers + "Connection: close\r\n\r\n" + body);
    await once(s, "close");
    assert(!text.includes("private") && !/access-control-/i.test(text) && !(token && text.includes(token)));
    return { status: Number(text.split(" ")[1]), text };
  }
  return { calls, socket, send, authority, auth: token && "Authorization: Bearer " + token + "\r\n" };
}

test("complete route inventory and pure bind policy", () => {
  for (const [role, file, count] of [["agent", "server", 27], ["relay", "relayServer", 9], ["unified", "unifiedServer", 17]]) {
    const src = readFileSync(new URL("../src/api/" + file + ".js", import.meta.url), "utf8");
    const routes = [...src.matchAll(/method === "(GET|POST)" && pathname === "([^"]+)"/g)];
    // Probe handlers moved to the common guard. Include them in the original counts.
    routes.push([null, "GET", "/health"]);
    if (role === "unified") routes.push([null, "GET", "/ready"]);
    if (role === "agent") for (const path of ["peers", "messages", "outbox"]) routes.push([null, "GET", "/" + path + "/id"]);
    assert.equal(routes.length, count);
    for (const [, method, path] of routes) {
      const probe = path === "/health" || path === "/ready";
      const peer = ["/transport/accept-bundle", "/receipts/accept", "/relay/pull",
        "/relay/deliver", "/relay/forward-receipt"].includes(path);
      assert.equal(classify(role, method, path), probe ? "probe" : peer ? "peer" : "control");
      assert.equal(classify(role, method, path, true), path === "/health" ? "probe" : peer ? "peer" : null);
    }
    for (const path of ["/", "/ui/app.css", "/ui/app.js"]) {
      assert.equal(classify(role, "GET", path), role === "relay" ? null : "static");
      assert.equal(classify(role, "GET", path, true), null);
    }
    const config = { role, host: "192.0.2.1" };
    assert.throws(() => checkBind(config));
    assert.throws(() => checkBind({ ...config, labUnsafe: true }));
    assert.throws(() => checkBind({ ...config, peerOnly: true }));
    const lab = { ...config, peerOnly: true, labUnsafe: true };
    if (role === "unified") assert.throws(() => checkBind(lab));
    else assert.equal(checkBind(lab), config.host);
  }
});

for (const host of ["127.0.0.1", "::1"]) test("authority and bearer " + host, async t => {
  const { auth, authority, send, calls } = await fixture(t, { host });
  const other = await fixture(t);
  assert(/^Authorization: Bearer [a-f0-9]{64}\r\n$/.test(auth) && auth !== other.auth);
  const line = "GET /app/state";
  for (const h of ["", other.auth, auth + auth, "Authorization: Basic x\r\n"]) {
    assert.equal((await send(line, h)).status, 401);
  }
  for (const h of ["", "Host: evil.invalid\r\n", "Host: " + authority + "1\r\n", ("Host: " + authority + "\r\n").repeat(2)]) {
    assert.equal((await send(line, auth, "", h)).status, 421);
  }
  assert.equal((await send(line, auth + "Origin: null\r\n")).status, 403);
  for (const bad of ["OPTIONS /app/state", "GET /app/state?token=x", "GET /messages/a%2Fb",
    "GET /x/../app/state", "GET //evil.invalid", "GET /missing", "GET /messages/a/b", "POST /auth/exchange"]) {
    assert((await send(bad, auth)).status >= 400);
  }
  assert((await send("GET /health")).text.endsWith('{"ok":true}'));
  assert.equal(calls.length, 0);
  assert.equal((await send(line, auth + "Origin: http://" + authority + "\r\n")).status, 200);
  assert.equal((await send("GET /messages/a%3Ab", auth)).status, 200);
  assert(!JSON.stringify(calls).includes(auth.slice(22, -2)));
});

const json = "Content-Type: application/json\r\n";
test("peer-only, streaming cap and malformed framing", async t => {
  const { send, calls, auth } = await fixture(t, { peerOnly: true, labUnsafe: true });
  assert(!auth);
  for (const line of ["GET /", "GET /app/state", "POST /outbox/receive", "POST /relay/pull"]) {
    assert.equal((await send(line)).status, 404);
  }
  const line = "POST /receipts/accept";
  assert.equal((await send(line)).status, 415);
  assert.equal((await send(line, json + "Content-Length: 1048577\r\n")).status, 413);
  const chunk = json + "Transfer-Encoding: chunked\r\n";
  assert.equal((await send(line, chunk + "Content-Length: 1\r\n")).status, 400);
  assert.equal((await send(line, chunk, "100001\r\n" + "x".repeat(1048577) + "\r\n")).status, 413);
  assert.equal((await send(line, json + "Content-Length: 2\r\n", "[]")).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await send(line, json + "Content-Length: 2\r\n", "{}")).status, 200);
});

test("Unified probes, seven empty actions and generic errors", async t => {
  const { send, auth, calls } = await fixture(t, { role: "unified" });
  assert((await send("GET /ready")).text.endsWith('{"ok":true}'));
  for (const action of ["pull-all", "discovery-refresh", "apply-bindings", "clear-applied-plan",
    "adopt-live-bindings", "clear-conflicting-bindings", "reconcile-live-state"]) {
    assert.equal((await send("POST /actions/" + action, auth + json)).status, 200);
    assert.deepEqual(calls.at(-1).body, {});
  }
  assert.equal((await send("POST /actions/send", auth + json + "Content-Length: 13\r\n", '{"fail":true}')).status, 400);
});

test("bounded headers, concurrency, abort recovery and deadline", { timeout: 20000 }, async t => {
  const { socket, send, authority } = await fixture(t);
  assert.equal((await send("GET /health", "X: " + "a".repeat(9000) + "\r\n")).status, 431);
  const sockets = [];
  try {
    for (let i = 0; i < 32; i++) {
      const s = await socket();
      sockets.push(s);
      s.write("POST /receipts/accept HTTP/1.1\r\nHost: " + authority + "\r\n" + json +
        "Content-Length: 10\r\nExpect: 100-continue\r\n\r\n");
      await once(s, "data");
    }
    assert.equal((await send("GET /health")).status, 503);
  } finally {
    sockets.forEach(s => s.destroy());
  }
  const slow = await socket();
  slow.write("GET /health HTTP/1.1\r\nX: unfinished");
  const [response] = await once(slow, "data");
  assert.match(response.toString(), /408/);
  slow.destroy();
  assert.equal((await send("GET /health")).status, 200);
});

test("lab addresses require canonical explicit IPs, without binding", () => {
  for (const role of ["agent", "relay"]) {
    const check = host => checkBind({ role, host, peerOnly: true, labUnsafe: true });
    for (const host of ["127.0.0.1", "192.0.2.1", "::1", "2001:db8::1", "::ffff:c000:201"]) {
      assert.equal(check(host), host);
    }
    const invalid = ["0.0.0.0", "127.1", "192.000.2.1", "::", "0:0:0:0:0:0:0:0", "0:0::0",
      "::0", "::ffff:0.0.0.0", "::ffff:0000:0000", "::ffff:0:0", "2001:0DB8::1",
      "2001:db8:0:0:0:0:0:1", "[::1]", "fe80::1%eth0"];
    assert.deepEqual(invalid.filter(host => {
      try { check(host); return true; } catch { return false; }
    }), []);
  }
});
