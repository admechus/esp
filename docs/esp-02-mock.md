# ESP-02 mock identity and signing

Each createAgentRuntime instance lazily creates one mock device on its first
mock command. GET_PUBLIC_ID and both signing commands use that device's
ephemeral identity. GEN_IDENTITY returns ok=false with error identity_exists
because the mock already has a key, even on its first command.
A new runtime (including each new CLI process)
or a separate createMockDongleTransport call gets a fresh key, even with
the same state directory. Public cache entries cannot restore a private key.
A saved envelope carries its public key for verification across restarts.

SIGN_HASH expects digestBase64 in canonical padded standard Base64 for
exactly 32 SHA-256 digest bytes. The mock rejects whitespace, stray characters
and noncanonical encodings. SIGN_BYTES takes payloadBase64 and hashes once.
Both return ES256 signatures as Base64 DER sequences of two positive integers.

For SIGN_HASH input errors the mock follows unified-node. It returns
`invalid_request` with distinct details for missing or non-string input,
decoding failure (including empty input), and incorrect decoded length.
The dongle and host-identity firmware targets instead use `missing_digest`
and group decoding and length errors under `invalid_digest`. All three use
mbedTLS Base64 decoding, whose handling of noncanonical input may differ
from the mock's strict round-trip check.

Use only synthetic data. This simulation provides no hardware key protection.
Node 24.24 EC sign(null, digest, key) hashes the input again. For SIGN_HASH
only, Node generates a fresh P-256 key pair for each nonce and point.
The mock computes ECDSA scalars with variable-time BigInt and exports private
JWK values into JS memory, which cannot be reliably erased. Never reuse this
helper for production or persistent keys.

Run from the repository root in a clean checkout with Node 24.2+ and npm.
The separate regression suite uses temporary directories and invokes both
CLI commands, including verification after changing the payload.

```sh
node --test agent/scripts/mockDongle.test.js
node --test agent/scripts/baseline.test.js
node agent/scripts/baseline.js
```

For a standalone shell check, use a fresh temporary directory.

```sh
work=$(mktemp -d)
node agent/src/cli.js make-envelope --mock --state-dir "$work" esp02-synthetic > "$work/message.json"
node agent/src/cli.js verify-envelope --state-dir "$work" "$work/message.json"
```
