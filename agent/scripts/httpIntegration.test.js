import test from "node:test";
import assert from "node:assert/strict";
import { createRelayApiServer } from "../src/api/relayServer.js";
import { listen } from "./virtualLab.js";

test("relay control requires a bearer", async t => {
  const api = createRelayApiServer({ port: 0 });
  const url = await listen(api, []);
  t.after(() => api.close());
  assert.equal((await fetch(url + "/relay/routes")).status, 401);
});
