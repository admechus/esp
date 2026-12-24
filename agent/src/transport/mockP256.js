import { generateKeyPairSync } from "node:crypto";

// Order of the P-256 base point (SEC 2, secp256r1).
const order = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

function integer(bytes) {
  return BigInt("0x" + bytes.toString("hex"));
}

function inverse(k) {
  // Fermat's little theorem, since order is prime and 0 < k < order.
  let result = 1n;
  for (let exponent = order - 2n; exponent; exponent >>= 1n) {
    if (exponent & 1n) result = result * k % order;
    k = k * k % order;
  }
  return result;
}

function derInteger(value) {
  const hex = value.toString(16);
  const bytes = Buffer.from(hex.length % 2 ? "0" + hex : hex, "hex");
  const prefix = bytes[0] & 0x80 ? [0] : [];
  return Buffer.from([0x02, bytes.length + prefix.length, ...prefix, ...bytes]);
}

// Synthetic mock keys only. BigInt is variable-time and JWK exports expose
// private scalars in memory. Node's EC sign(null, ...) would hash again.
export function signMockDigest(privateKey, digest) {
  const d = integer(Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url"));
  const z = integer(digest);
  for (;;) {
    // OpenSSL generates a fresh uniform nonce k and computes kG for each attempt.
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const nonce = pair.privateKey.export({ format: "jwk" });
    const k = integer(Buffer.from(nonce.d, "base64url"));
    const r = integer(Buffer.from(nonce.x, "base64url")) % order;
    if (!r) continue;
    const s = inverse(k) * (z + r * d) % order;
    if (!s) continue;
    const body = Buffer.concat([derInteger(r), derInteger(s)]);
    return Buffer.concat([Buffer.from([0x30, body.length]), body]);
  }
}
