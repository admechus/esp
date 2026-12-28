import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export function validSecret(value) {
  if (typeof value !== "string" || !value.isWellFormed() || [...value].length < 20 ||
      Buffer.byteLength(value) > 128 || /\p{Cc}/u.test(value)) return false;
  const key = value.toLowerCase().replace(/[\s_-]/g, "");
  if (!key || /^(.+)\1+$/u.test(key) ||
      /^(sender|receiver|agent|relay|unified|password|letmein|changeme|correcthorsebatterystaple|admin)\d*$/.test(key)) return false;
  return ["abcdefghijklmnopqrstuvwxyz", "0123456789", "qwertyuiopasdfghjklzxcvbnm"]
    .every(s => ![s, [...s].reverse().join("")].some(seq => seq.repeat(14).includes(key)));
}

export function verifier(secret) {
  if (!validSecret(secret)) throw Error("Invalid launch input");
  const key = randomBytes(32);
  const digest = value => createHmac("sha256", key).update(value).digest();
  const expected = digest(secret);
  secret = undefined;
  return value => value.isWellFormed() && timingSafeEqual(expected, digest(value));
}

// Two-byte big-endian size followed by exactly one UTF-8 value and EOF.
export async function readFrame(input, timeout = 5000) {
  const timer = setTimeout(() => input.destroy(Error("Launch input timeout")), timeout);
  const frame = Buffer.alloc(130);
  let size = 0;
  try {
    for await (const chunk of input) {
      if (size + chunk.length > frame.length) throw Error("Invalid launch frame");
      size += chunk.copy(frame, size);
      if (size >= 2 && frame.readUInt16BE() > 128) throw Error("Invalid launch frame");
    }
    if (!size) return undefined;
    if (size < 2 || frame.readUInt16BE() !== size - 2) throw Error("Invalid launch frame");
    return verifier(new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(frame.subarray(2, size)));
  } finally {
    clearTimeout(timer);
    frame.fill(0);
  }
}

// Per listen(), including restarts. No per-attempt timers or client keys.
export function sessions(verify, now = () => performance.now()) {
  const entries = new Map();
  let recent = [], consecutive = 0, until = 0;
  function prune(time) {
    for (const [key, entry] of entries) {
      if (time >= entry.created + 43200000 || time >= entry.used + 1800000) entries.delete(key);
    }
  }
  return {
    login(value) {
      const time = now();
      if (time < until) return { status: 429 };
      if (!verify || !verify(value)) {
        recent = recent.filter(at => at > time - 600000);
        recent.push(time);
        consecutive = Math.min(10, consecutive + 1);
        if (consecutive >= 5) until = time + Math.min(60000, 2000 * 2 ** (consecutive - 5));
        if (recent.length >= 20) until = time + 900000;
        return { status: 401 };
      }
      consecutive = 0;
      prune(time);
      if (entries.size === 8) entries.delete(entries.keys().next().value);
      const token = randomBytes(32).toString("hex");
      entries.set(Buffer.from("Bearer " + token), { created: time, used: time });
      return { token, expiresInSeconds: 1800 };
    },
    accept(actual, revoke = false) {
      const time = now();
      prune(time);
      for (const [key, entry] of entries) {
        if (key.length === actual.length && timingSafeEqual(key, actual)) {
          if (revoke) entries.delete(key);
          else entry.used = time;
          return true;
        }
      }
      return false;
    }
  };
}
