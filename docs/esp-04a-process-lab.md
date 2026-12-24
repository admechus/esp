# ESP-04A process isolation

Use Linux with Node 24.24.0, npm, IPv4 loopback, an OS temp directory
outside the checkout and no preloads or loopback proxy. From the root run

```sh
npm --prefix agent run lab:process
npm --prefix agent run lab:process
npm --prefix agent run lab:process -- --inject-failure
```

Expect 0, 0, 1. The last command deliberately throws in the supervisor
after the exchange. For a signal check launch node agent/scripts/processLab.js
as a child and send SIGTERM to that child after Ready relay. Expect exit 1
with FAILED SIGTERM. In both negative checks require three orderly closes
and Removed. Keep the ESP-01 baseline and ESP-02 and ESP-03 tests separate.

* Startup forks A, B and relay with separate state directories. Check IPC
  PID against the child handle and HTTP health against the role. Only public
  synthetic expectations, paths, readiness and control use IPC. Child stdio
  is discarded. B's signed introduction file is intentionally imported by A.
* SIMULATED A sends to B, checks acceptance before read, replays the pending
  bundle via the relay and checks deduplication. B forwards the read receipt.
  Check both stores and relay history before and after orderly close and
  fresh forks on the same stores. Historical recipientOwned survives.
  Both live mock identities change. No identity recovery is implied.
* Independent termination starts a fresh trio and directory per victim.
  Signal one child via its handle, require SIGTERM exit, then check both
  survivors over HTTP. No delivery attempts during partial availability.
* A phase has a 20 second work deadline. Cleanup requests API close and
  waits for child close, escalating only on those handles after 3 seconds
  to SIGTERM and another second to SIGKILL with a final 2 second wait.
  Escalation fails the run. Check connection refusal on released ports
  (1.5 second limit), then remove and check the directory. OS port reuse
  can cause a conservative failure. Uncatchable supervisor death or host
  failure may leave files. Do not use shared or real stores.

Both API factories hide the HTTP server and return configured port 0.
The shared ESP-03 helper subscribes to Node's diagnostic channel
`tracing:net.server.listen:asyncEnd` during the sole bind in each child,
reads server.address() without releasing the socket and requires a positive
loopback port. Missing events fail startup. This event is version-sensitive.
A separately reviewed alternative is to return server.address().port when
port is zero in both listen methods, retaining explicit ports unchanged.

VERIFIED process lifecycle applies to this host only. TD-01 covers selected
inputs, TD-02 fixes smoke at 82 and TD-03 uses fresh identities. See ESP-02
for TD-04 legacy firmware and noncanonical Base64 differences and test-only
mockP256. HARDWARE_PENDING for physical delivery and key continuity.
No builds, crash recovery, offline queue replay, durability, network faults,
concurrency or load tests. No recipient enforcement or receipt authentication
claims.
