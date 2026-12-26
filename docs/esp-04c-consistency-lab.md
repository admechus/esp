# ESP-04C synthetic consistency lab

Use the isolated Linux loopback namespace and Node 24.24.0 with npm 11.21.3
as in [the process lab](esp-04a-process-lab.md). From the repository root run

```sh
export NODE_USE_ENV_PROXY=0 NODE_DISABLE_COMPILE_CACHE=1
npm --prefix agent run lab:consistency
npm --prefix agent run lab:consistency -- --inject-failure
```

Expect exit 0 with six children across two phases, then exit 1 with
`FAILED injected supervisor exception` after the offline check and three
orderly child closes. Require port releases and Removed in both runs.

The proxy simulates an unavailable route to B while B keeps its mock identity.
A signs two messages sequentially. The lab rejects duplicate IDs and checks
both original envelopes in the relay queue before restoring connectivity.
It sends both captured downstream requests concurrently to B for first
acceptance, then uses ordinary relay pull for redelivery and receipt forwarding.
A second pull must be empty. Explicit concurrent replay repeats the exact
downstream POST bodies. Concurrent requests do not guarantee a particular
write interleaving. Relay forwards remain sequential because transfer IDs use
the current millisecond.

Counts are A outbox, B inbox, A receipts, B receipts, relay queue and transfers.
Each GET must match the corresponding parsed file records. Delivered queue
entries remain visible. Receipt IDs must stay linked even if timestamps change.
After all responses and checks, the supervisor kills only B with SIGKILL.
A and relay close normally. New processes reopen the same synthetic stores
and compare all six collections before checking that both mock identities
changed. This tests historical data, not delivery to a restarted identity.

Mid-write crash and power loss are NOT_TESTED. No deterministic public
checkpoint inside a write is available. The lab establishes neither crash
atomicity nor exactly-once transport. Unified shell HTTP is NOT_TESTED
because startup binds wildcard LAN UDP. Keep the [fault lab](esp-04b-fault-lab.md)
as the separate ordinary recovery control and three loss scenarios.
