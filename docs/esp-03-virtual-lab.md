# ESP-03 virtual lab

From a clean checkout with Node 24.24.0 and npm, writable OS temporary
storage outside the repository and IPv4 loopback, run from the root

```sh
npm --prefix agent run lab
npm --prefix agent run lab
npm --prefix agent run lab -- --inject-failure
```

Expect exit 0 twice with distinct removed directories. The last run must
exit 1 after the exchange, close three listeners and remove its directory.
Check the printed paths for absence. A nonzero normal run is FAILED.
Run without preload hooks or network proxies for loopback. No install.

Each phase uses one fresh worker for two agent runtimes and their HTTP
servers plus a relay. Workers share only the temporary filesystem and
exchange expected public identifiers and timestamps via the parent.
Each server binds 127.0.0.1 port 0. Node's net.server.listen asyncEnd event
reports the bound port. Missing events fail the run without a port probe.
Server close runs in finally. The parent terminates a stuck worker after
20 seconds per phase and removes the tree after worker exit. A host crash
or uncatchable kill can leave temporary files.

SIMULATED only. B introduces itself via a signed file imported by A.
A sends addressed synthetic text through local-http-relay. Check acceptance
(accepted_remote and delivered_remote_ack) before reading. Replay the same
envelope through relay transport, checking B's deduplication. The replay
response goes to the test client. B then forwards read_remote via the relay.
Fresh workers reopen the same three stores and check the signed text,
inbox/outbox isolation, both receipts, read timestamp and relay transfer
history. This tests orderly restart, excluding queue replay and crash recovery.
Old recipientOwned is stored metadata. Both live mock identities must change.
No private key recovery, recipient enforcement or receipt authentication
is inferred. See esp-02-mock.md for test-only mockP256, unified-node vs legacy
errors and noncanonical Base64 differences.

Keep the 82-case baseline separate. Its clean-inputs check covers selected
paths only. Also inspect git status --porcelain --untracked-files=all.
HARDWARE_PENDING covers physical dongle signing and key continuity after
power cycling, firmware-specific invalid inputs and real device delivery
and read acknowledgements. No firmware build or hardware access here.
