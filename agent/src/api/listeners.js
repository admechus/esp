import { request } from "node:http";
import { checkBind, classify, listenGuarded } from "./guard.js";

export function originOf(host, port) {
  return "http://" + (host === "::1" ? "[::1]" : host) + ":" + port;
}

// Publish credentials only after successful binds. Close both on any failure.
export function listeners({ role, host, port, labPeer, provision, verify }, dispatch) {
  checkBind({ role, host });
  if (labPeer) checkBind({ role, host: labPeer.host, peerOnly: true, labUnsafe: true });
  let local, peer;
  async function close() {
    await Promise.all([local?.close(), peer?.close()]);
    local = peer = undefined;
  }
  return {
    close,
    async start() {
      if (local) throw Error("Already listening");
      let secret;
      try {
        local = await listenGuarded({ role, host, port, verify, provision: token => { secret = token; } }, dispatch);
        if (labPeer) {
          console.warn("Unsafe laboratory peer HTTP enabled without peer authentication");
          peer = await listenGuarded({ role, peerOnly: true, labUnsafe: true,
            host: labPeer.host, port: labPeer.port }, dispatch);
        }
        await provision?.(secret, originOf(host, local.port));
        return { host, port: local.port, peerPort: peer?.port };
      } catch (error) {
        await close();
        throw error;
      } finally {
        secret = undefined;
      }
    }
  };
}

// Explicit operator pin, never a URL learned from a probe. No redirects, DNS or proxy.
export function localClient(role, origin, credential) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}$/.test(origin) ||
      new URL(origin).origin !== origin || credential?.origin !== origin ||
      typeof credential.token !== "string" || !/^[a-f0-9]{64}$/.test(credential.token)) {
    throw Error("Missing or invalid pinned local credentials");
  }
  const authorization = "Bearer " + credential.token;
  return (url, options = {}) => {
    const target = new URL(url);
    if (target.origin !== origin || target.username || target.password ||
        classify(role, options.method ?? "GET", target.pathname) !== "control") {
      throw Error("Unexpected control target");
    }
    return new Promise((resolve, reject) => {
      const req = request(target, {
        hostname: target.hostname === "[::1]" ? "::1" : "127.0.0.1",
        agent: false, method: options.method, signal: AbortSignal.timeout(12000),
        headers: { host: target.host, authorization, "content-type": "application/json" }
      }, res => {
        const parts = [];
        res.on("error", reject);
        res.on("data", chunk => parts.push(chunk));
        res.on("end", () => {
          const status = res.statusCode;
          resolve({ status, ok: status >= 200 && status < 300,
            json: async () => JSON.parse(Buffer.concat(parts).toString("utf8")) });
        });
      });
      req.on("error", reject);
      req.end(options.body);
    });
  };
}
