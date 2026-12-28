import { sessions } from "./session.js";
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

const peer = {
  agent: ["/transport/accept-bundle", "/receipts/accept"],
  relay: ["/relay/deliver", "/relay/pull", "/relay/forward-receipt"],
  unified: []
};
const controls = {
  agent: new Set([
    "GET /transport/sync-status",
    "GET /app/state",
    "GET /profiles",
    "GET /ports",
    "GET /identity/summary",
    "POST /identity/remember-self",
    "POST /device/test-output",
    "GET /peers",
    "GET /messages",
    "GET /outbox",
    "GET /receipts",
    "POST /messages/read",
    "POST /envelopes/text",
    "POST /envelopes/verify",
    "POST /envelopes/import",
    "POST /envelopes/receive",
    "POST /outbox/receive",
    "POST /transport/export",
    "POST /transport/import",
    "POST /transport/deliver",
    "POST /transport/pull",
  ]),
  relay: new Set([
    "GET /relay/routes",
    "GET /relay/transfers",
    "GET /app/state",
    "GET /relay/queue",
    "POST /relay/queue/delete",
  ]),
  unified: new Set([
    "GET /app/state",
    "POST /actions/send",
    "POST /actions/mark-read",
    "POST /actions/pull",
    "POST /actions/queue-delete",
    "POST /actions/pull-all",
    "POST /actions/test-output",
    "POST /actions/discovery-refresh",
    "POST /actions/bind-candidate",
    "POST /actions/unbind-candidate",
    "POST /actions/apply-bindings",
    "POST /actions/clear-applied-plan",
    "POST /actions/adopt-live-bindings",
    "POST /actions/clear-conflicting-bindings",
    "POST /actions/reconcile-live-state",
  ]),
};

/** Fixed route inventory. A peer-only listener serves no UI or controls. */
export function classify(role, method, path, peerOnly = false) {
  if (!Object.hasOwn(controls, role)) return null;
  if (method === "GET" && path === "/health") return "probe";
  if (method === "POST" && peer[role].includes(path)) return "peer";
  if (peerOnly) return null;
  if (role !== "relay" && method === "POST" && ["/auth/login", "/auth/logout"].includes(path)) return "auth";
  if (method === "GET") {
    if (role === "unified" && path === "/ready") return "probe";
    if (role !== "relay" && ["/", "/ui/app.js", "/ui/app.css"].includes(path)) return "static";
    if (role === "agent" && /^\/(messages|peers|outbox)\/[\w:-][\w.:-]*$/.test(path)) return "control";
  }
  return controls[role].has(method + " " + path) ? "control" : null;
}

/** Pure bind policy. Require an explicit, canonical IP for a separate lab listener. */
export function checkBind({ role, host, peerOnly = false, labUnsafe = false }) {
  if (!Object.hasOwn(controls, role) || typeof host !== "string") throw Error("Invalid listener");
  if (peerOnly === true) {
    if (labUnsafe !== true || role === "unified" || !isIP(host) || host.includes("%") ||
        host === "0.0.0.0") throw Error("Invalid lab listener");
    // Reject aliases so bind, bracketed Host and serialized Origin agree.
    // IPv4-mapped unspecified is a wildcard even in canonical hex form.
    if (isIP(host) === 6) {
      const canonical = new URL("http://[" + host + "]").hostname.slice(1, -1);
      if (host !== canonical || canonical === "::" || canonical === "::ffff:0:0") {
        throw Error("Invalid lab listener");
      }
    }
  } else if (peerOnly !== false || !["127.0.0.1", "::1", "localhost"].includes(host)) {
    throw Error("Control requires loopback");
  }
  return host === "localhost" ? "127.0.0.1" : host;
}

function deny(res, status) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, { "Content-Type": "application/json", Connection: "close" });
  res.end('{"ok":false,"error":"request_denied"}');
}

const maxBytes = 1024 * 1024;

async function readJson(req, limit, auth) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  if (!size) return {};
  const source = new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks));
  // Check the raw shape too. JSON.parse alone collapses duplicate keys.
  if (auth && !/^\s*\{\s*(?:"secret"\s*:\s*"(?:[^"\\]|\\.)*"\s*)?\}\s*$/.test(source)) throw Error("Invalid login");
  const body = JSON.parse(source);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw Error("Invalid JSON object");
  return body;
}

/**
 * Start one listener. Trusted provision receives a fresh hex token in memory
 * once for local controls. No token is returned by listen or passed to dispatch.
 * dispatch({ plane, path, method, targetAgent, body }, response) owns the
 * successful response and must await all work. Probes are answered here.
 * Use a distinct call with peerOnly and labUnsafe for a lab peer listener.
 */
export async function listenGuarded({
  role, host = "127.0.0.1", port = 0, peerOnly = false, labUnsafe = false, verify, provision
}, dispatch) {
  const bind = checkBind({ role, host, peerOnly, labUnsafe });
  if (!Number.isInteger(port) || port < 0 || port > 65535 || typeof dispatch !== "function") {
    throw Error("Invalid listener options");
  }
  const token = randomBytes(32).toString("hex");
  const expected = Buffer.from("Bearer " + token);
  if (!peerOnly) await provision(token);
  const browser = sessions(verify);
  let active = 0;
  const server = createServer({
    requireHostHeader: false, maxHeaderSize: 8192, headersTimeout: 5000,
    requestTimeout: 10000, connectionsCheckingInterval: 250, keepAliveTimeout: 2000
  }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (active >= 32) return deny(res, 503);
    active++;
    try {
      const { headersDistinct: fields, headers, method } = req;
      const authority = (isIP(host) === 6 ? "[" + host + "]" : host) + ":" + req.socket.localPort;
      if (fields.host?.length !== 1 || headers.host !== authority) return deny(res, 421);
      const base = new URL("http://" + authority);
      if (fields.origin && (fields.origin.length !== 1 || headers.origin !== base.origin)) return deny(res, 403);
      const raw = req.url.split("?")[0];
      if (!/^\/(?!\/)/.test(raw) || /[\\#\s]/.test(req.url) || /%(?!3a)/i.test(raw)) return deny(res, 400);
      const url = new URL(req.url, base);
      if (url.origin !== base.origin || url.pathname !== raw) return deny(res, 400);
      const path = decodeURIComponent(raw);
      const plane = classify(role, method, path, peerOnly);
      if (!plane) return deny(res, 404);
      if (req.url.includes("?") && !(role === "relay" && path === "/relay/queue" &&
          url.searchParams.size === 1 && url.searchParams.has("targetAgent"))) return deny(res, 400);
      const auth = plane === "auth";
      if (auth && !fields.origin) return deny(res, 403);
      if (plane === "peer" && fields.authorization) return deny(res, 401);
      const actual = Buffer.from(headers.authorization ?? "");
      if (plane === "control") {
        if (fields.authorization?.length !== 1 || actual.length !== expected.length ||
            (!timingSafeEqual(actual, expected) && !browser.accept(actual))) return deny(res, 401);
      }
      let body;
      if (method === "POST") {
        if (fields["content-type"]?.length !== 1 || fields["content-encoding"] ||
            !/^application\/json(?:;\s*charset=utf-8)?$/i.test(headers["content-type"])) return deny(res, 415);
        if (auth && headers["content-type"] !== "application/json") return deny(res, 415);
        const limit = auth ? 1024 : maxBytes;
        if (Number(headers["content-length"]) > limit) return deny(res, 413);
        try {
          body = await readJson(req, limit, auth);
        } catch {
          return deny(res, auth ? 401 : 400);
        }
        if (!body) return deny(res, 413);
      } else if (fields["transfer-encoding"] || Number(headers["content-length"])) return deny(res, 400);
      if (auth) {
        let result = { ok: true };
        if (path === "/auth/login") {
          if (fields.authorization || typeof body.secret !== "string") return deny(res, 401);
          result = browser.login(body.secret);
          if (result.status) return deny(res, result.status);
        } else if (Object.keys(body).length || fields.authorization?.length !== 1 ||
                   !browser.accept(actual, true)) return deny(res, 401);
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(result));
      }
      if (plane === "probe") {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": 11 });
        return res.end('{"ok":true}');
      }
      // Bound the response even for a stalled dependency. Retain the slot
      // until work really settles, so timeouts cannot spawn unbounded work.
      const timer = setTimeout(() => deny(res, 504), 14000);
      try {
        await dispatch({ plane, method, path, body, targetAgent: url.searchParams.get("targetAgent") }, res);
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      deny(res, [401, 403, 421].includes(error?.status) ? error.status : 400);
    } finally {
      active--;
    }
  });
  server.maxConnections = 64;
  server.maxRequestsPerSocket = 100;
  server.setTimeout(15000);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, bind, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return {
    port: server.address().port,
    close: () => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    })
  };
}
