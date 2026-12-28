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
