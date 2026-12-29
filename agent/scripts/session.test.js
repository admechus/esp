import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { listenGuarded } from "../src/api/guard.js";

const secret = randomBytes(24).toString("hex");
async function fixture(t, role = "agent", options = {}) {
  let service;
  const server = await listenGuarded({ role, provision: value => service = value, ...options },
    (_, res) => res.end("{}"));
  t.after(server.close);
  const origin = "http://127.0.0.1:" + server.port;
  const send = (path, body, token, headers = {}) => fetch(origin + path, {
    method: body === undefined ? "GET" : "POST", redirect: "error", body,
    headers: { "Content-Type": "application/json", Origin: origin,
      ...(token && { Authorization: "Bearer " + token }), ...headers }
  });
  const login = (value = secret) => send("/auth/login", JSON.stringify({ secret: value }));
  const state = token => send("/app/state", undefined, token);
  return { send, login, service, state, origin };
}

test("service-only browser login denied and internal credential unaffected", async t => {
  const f = await fixture(t);
  assert.equal((await f.login()).status, 401);
  assert.equal((await f.state(f.service)).status, 200);
});

import { sessions, validSecret, verifier, readFrame } from "../src/api/session.js";
import { request } from "node:http";

test("bounded launch frame, UTF-8 and strength", async () => {
  const frame = Buffer.alloc(2 + secret.length);
  frame.writeUInt16BE(secret.length);
  frame.write(secret, 2);
  const verify = await readFrame(Readable.from([frame.subarray(0, 1), frame.subarray(1)]));
  assert(verify(secret) && !verify("wrong"));
  assert.equal(await readFrame(Readable.from([])), undefined);
  for (const invalid of [frame.subarray(0, 1), frame.subarray(0, 20), Buffer.alloc(131),
    Buffer.from([0, 129]), Buffer.from([0, 1, 255]), Buffer.concat([frame, frame])]) {
    await assert.rejects(readFrame(Readable.from([invalid])));
  }
  await assert.rejects(readFrame(new Readable({ read() {} }), 10));
  for (const weak of ["a".repeat(25), "12345678901234567890", "abcdefghijklmnopqrstuvwxyz",
    "sender".repeat(4), "correcthorsebatterystaple", secret.slice(0, 19), "😀".repeat(33) + secret]) {
    assert(!validSecret(weak));
  }
  assert(validSecret(secret.slice(0, 20)) && validSecret(secret + "😀".repeat(20)));
});

test("cooldown steps reject without verification and bound 1000 attempts", () => {
  let time = 0, calls = 0;
  const b = sessions(value => { calls++; return value === secret; }, () => time);
  for (let i = 0; i < 4; i++) assert.equal(b.login("").status, 401);
  for (const interval of [2, 4, 8, 16, 32, 60, 60]) {
    assert.equal(b.login("").status, 401);
    time += interval * 1000 - 1;
    assert.equal(b.login(secret).status, 429);
    time++;
  }
  time--;
  for (let i = 0; i < 1000; i++) assert.equal(b.login("").status, 429);
  assert.equal(calls, 11);
  time++;
  assert(b.login(secret).token);
});

const auth = token => Buffer.from("Bearer " + token);
test("rolling history survives success, lock lasts 15 minutes, sessions remain valid", () => {
  let time = 0;
  const b = sessions(verifier(secret), () => time);
  const existing = auth(b.login(secret).token);
  for (let i = 0; i < 5; i++) {
    if (i) assert(b.login(secret).token);
    for (let j = 0; j < 4; j++) assert.equal(b.login("").status, 401);
  }
  time = 899999;
  assert(b.accept(existing));
  assert.equal(b.login(secret).status, 429);
  time++;
  assert(b.login(secret).token);
});

test("oldest eviction, idle and absolute boundaries, restart", () => {
  let time = 0;
  const b = sessions(verifier(secret), () => time);
  const tokens = Array.from({ length: 9 }, () => auth(b.login(secret).token));
  assert(!b.accept(tokens[0]) && tokens.slice(1).every(key => b.accept(key)));
  assert(!sessions(verifier(secret)).accept(tokens[1]));
  time = 1799999;
  assert(b.accept(tokens[1]));
  time++;
  assert(!b.accept(tokens[2]));
  for (; time < 43200000; time += 900000) assert(b.accept(tokens[1]));
  assert(!b.accept(tokens[1]));
});

test("auth routes absent from relay and peer-only", async t => {
  for (const f of [await fixture(t, "relay"), await fixture(t, "agent", { peerOnly: true, labUnsafe: true })]) {
    assert.equal((await f.login()).status, 404);
    assert.equal((await f.send("/auth/logout", "{}")).status, 404);
  }
});

test("strict browser origin, authority, JSON and target", async t => {
  const { send, origin } = await fixture(t, "agent", { verify: verifier(secret) });
  const path = "/auth/login";
  const body = JSON.stringify({ secret });
  for (const invalid of ["", "{", "[]", '{"secret":42}', body.replace("}", ',"secret":"x"}'),
    JSON.stringify({ secret, other: 1 })]) assert.equal((await send(path, invalid)).status, 401);
  assert.equal((await send(path + "?x", body)).status, 400);
  assert.equal((await send(path)).status, 404);
  assert.equal((await send(path, body, null, { Origin: "https://example.invalid" })).status, 403);
  assert.equal((await send(path, body, null, { "Content-Type": "application/json;charset=utf-8" })).status, 415);
  for (const [headers, status] of [[{}, 403], [{ Host: "localhost", Origin: origin }, 421],
    [{ Origin: origin }, 413]]) {
    const code = await new Promise((resolve, reject) => {
      const req = request(origin + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers } },
        res => { res.resume(); resolve(res.statusCode); });
      req.on("error", reject);
      req.write(body.padEnd(1024));
      req.end(" ");
    });
    assert.equal(code, status);
  }
  assert.equal((await send(path, body.padEnd(1024))).status, 200);
});

test("distinct role sessions, peer rejection, login-only throttle and logout", async t => {
  const f = await fixture(t, "agent", { verify: verifier(secret) });
  const other = await fixture(t, "unified", { verify: verifier(secret) });
  const r = await f.login();
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert(!r.headers.has("access-control-allow-origin"));
  const { token, expiresInSeconds } = await r.json();
  assert.equal(expiresInSeconds, 1800);
  assert(/^[a-f0-9]{64}$/.test(token) && token !== f.service);
  const second = (await (await f.login()).json()).token;
  assert.equal((await other.state(token)).status, 401);
  assert.equal((await f.send("/receipts/accept", "{}", token)).status, 401);
  assert.equal((await f.send("/receipts/accept", "{}")).status, 200);
  for (let i = 0; i < 5; i++) {
    const response = await f.login("invalid");
    assert.equal(response.status, 401);
    const text = await response.text();
    assert([secret, f.service, token, "invalid"].every(value => !text.includes(value)));
  }
  assert.equal((await f.login()).status, 429);
  assert.equal((await other.login()).status, 200);
  for (const key of [token, f.service]) assert.equal((await f.state(key)).status, 200);
  const logout = (key, body = "{}") => f.send("/auth/logout", body, key);
  assert.equal((await logout(f.service)).status, 401);
  assert.equal((await logout(token, '{"secret":"x"}')).status, 401);
  assert.equal((await logout(token)).status, 200);
  assert.equal((await f.state(token)).status, 401);
  assert.equal((await f.state(second)).status, 200);
  assert.equal((await logout(token)).status, 401);
});
