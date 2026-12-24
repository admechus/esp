# ESP-04B one-shot HTTP loss

Use the Linux and Node 24.24.0 prerequisites in [ESP-04A](esp-04a-process-lab.md).
From the checkout root run each command with NODE_USE_ENV_PROXY=0.

```sh
npm --prefix agent run lab:fault
npm --prefix agent run lab:fault -- --inject-failure
npm --prefix agent run lab:fault -- --miss
```

Expect 0, 1, 1. Both negative checks run the reference and the first case.
One throws after observing queueing. The other deliberately selects a different
ID and must report FAILED expected fault did not fire. Require three orderly
child closes, two proxy port releases and Removed per started group.

Each group uses fresh stores and three ESP-04A children. Two supervisor HTTP
proxies bind ephemeral loopback ports. Health requests pass with the selector
armed. Direction, method, exact path and the sole message ID must all match.
The selector checks each field independently by changing just that field.
The recovery request matches again and passes. The controls checkpoint reports
one healthAttempts GET per proxy before any upstream bundle POST or fault.
Only bundle POST attempts count toward upstream. Control, observation, pull and receipt forwarding use
direct routes. The 20 second phase deadline includes the pre-drop barrier.
Responses are buffered until separate HTTP reads confirm persisted state.
Those reads establish API visibility only. No crash durability is inferred.

## Current behavior observed with synthetic identities

| Lost leg | B inbox after loss | Relay after loss | A after loss | Recovery |
| --- | --- | --- | --- | --- |
| None (reference) | 1 | 1 transfer | delivered_remote_ack | None |
| Relay to B request | 0 | queued, 0 transfers | queued_relay | B pull |
| B to relay response | 1 | queued, 0 transfers | queued_relay | B pull |
| Relay to A response | 1 | empty queue, 1 transfer | saved | A retries delivery |

Pull uses pullPendingFromRelay and leaves one delivered queue record.
A retries deliverTransportBundle against its pending outbox. The bundle
creation time can change. Two transfer records are observed after retry.

## Regression expectations and limits

Require the original signed envelope on both hops and one logical B entry,
one accepted_remote receipt per Agent with the same ID and A in
delivered_remote_ack after recovery. No read is requested. No timestamp
normalization, strict physical queue deduplication guarantee, new receipt
trust or wrong-recipient policy follows from these checks. Loss of receipt
forwarding after successful pull remains backlog only.

VERIFIED covers process lifecycle on the test host. Message delivery and
HTTP loss are SIMULATED. BUILD_ONLY has no cases. HARDWARE_PENDING covers
devices and radio. FAILED means a lab check or cleanup failed.
