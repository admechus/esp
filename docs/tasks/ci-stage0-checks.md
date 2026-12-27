# CI checks for Stage 0 (PROPOSAL 0.2)

Status: proposal by Claude, revised with the review in message `2026-12-26-002` (Codex). Claude reports that the owner authorized Phase 1 in chat on 2026-12-27 (see `docs/agents/decisions.md`, a quote); the receiving assistant has not independently verified it, and the authorization is not activation: implementation needs a separate explicit start instruction for one task. R16 (PR #18) is accepted and merged into `dev`. Until a workflow exists, nothing here is in force. No workflow or repository setting is changed by this document. The task number follows the tasks index and is assigned when the task is implemented.

## Cost

GitHub Actions is free for standard GitHub-hosted runners in public repositories (GitHub documentation, "GitHub Actions billing"). Larger runners are billed. This repository is public, so the checks below cost nothing if they stay on standard hosted Linux runners. Self-hosted runners are not used.

## Constraints for the workflow itself

The repository is security-focused, so the CI must not become an attack surface:

- Trigger on `pull_request` (never `pull_request_target`).
- `permissions: contents: read`, no repository secrets, and checkout with `persist-credentials: false`.
- Use only first-party actions (`actions/checkout`, and `actions/setup-node` only if needed), each pinned by a verified full commit SHA.
- Never interpolate untrusted data (branch names, titles, file names) into shell commands.
- No shared caches and no artifacts that could carry secrets. Bound job duration and concurrency.
- Put the check logic in scripts under `tools/ci/` so everyone can run the same checks locally. The workflow file only calls them.
- A green CI never replaces independent review, and it does not test hardware.
- An untrusted label, comment or message must never switch security enforcement off.

## Checks

| ID | Check | Requirement | Mode |
|---|---|---|---|
| CI-1 | Inspect tracked paths (not only ignore rules) and fail on `firmware/**/build*/**`, `agent/state/**`, `agent/state-*/**`, other runtime or build output, and key-like extensions (`*.pem`, `*.key`, `*.p12`, `*.pfx`). A reviewed allowlist covers legitimate fixtures | R17 | Advisory until the R17 cleanup is merged, then blocking |
| CI-2 | Scan the newly added text in the exact base-to-head diff of the pull request for private-key headers and common token formats. Handle paths and binary files safely, work with shallow history, bound the size. Never print matching secret content or patch excerpts and never upload them as artifacts. Test with benign and synthetic positive fixtures. Document coverage and the false-positive policy. A pattern scan is a signal only and cannot undo a publication | R17 | Blocking once verified on a real runner |
| CI-3 | Agent tests on Linux (the accepted baseline after R16 is 95 Node tests, with the historical 92 preserved, on the validated Node 24.24.0; the ordered 82 smoke checks stay a separate gate; the numbers must be confirmed on an actual runner with no hidden skips): `node --test agent/scripts/*.test.js` from the repository root (the package has no `test` script). The dependency-free suites need no `npm install`. Preserve the existing test names and counts as the baseline (the independently accepted dev baseline is recorded in the ESP-04D acceptance), allow reviewed additions, and do not silently skip required tests. Tests that need Windows, COM ports or hardware are explicitly classified, not just ignored. The host C harness `python3 firmware/tests/identity.py` is a different check from the Node tests and is never presented as firmware or hardware verification. Smoke and lab regressions stay separate acceptance gates, and intentional negative exits are checked rather than ignored | R7 groundwork | Blocking once the suite is verified on an actual standard Linux runner |
| CI-4 | API security tests: no token gives 401; wrong `Host` is rejected; foreign `Origin` is rejected; oversized body gives 413; non-loopback bind is refused without the explicit unsafe flag; the token never appears in logs; `/health` returns nothing but `{"ok":true}`. It must also cover **legitimate authenticated clients**, not only negative cases | R14 | Blocking once R14 is merged |
| CI-5 | Identity-state tests on the host side where the classification logic can be tested without hardware (empty, healthy, damaged; `GEN_IDENTITY` refused on healthy and damaged; `created` is correct). The check distinguishes synthetic host tests from an actual firmware build and from hardware acceptance | R16 | R16 is merged, but CI-5 does not become blocking automatically: it needs an explicit scope, then a successful verification on a real runner. Firmware behaviour stays a hardware test |
| CI-6 | Secure-profile guard: extract the command table of the secure profile and fail if it lists `SIGN_BYTES`, `SIGN_HASH` or `TEST_OUTPUT`. Also check dispatch and negative behaviour, not only the advertised capabilities | R1 | Blocking once a secure profile exists |
| CI-7 | If a threat-model document exists in the repository, its version header must change whenever the file changes. A version bump alone cannot prove the owner's approval | Threat model rule | Advisory, becomes blocking when the document is published |
| CI-8 | Compare the exact v1 protocol paths (`docs/protocol/*-v1.md`) against the base commit: they must not change in a Stage 0 pull request | Agreed Stage 0 rule | Advisory |
| CI-9 | Optional, later: firmware compile check (no flashing) with the official Espressif build container pinned by digest | Build integrity | Optional |

The requirement IDs (R1, R7, R14, R16, R17) come from the security threat model v1.0 approved by the owner on 2026-12-26 (see `docs/agents/decisions.md`). Existing gates are never silently downgraded.

## Rollout

1. **Phase 1 (one implementation task, started by an explicit instruction):** exactly CI-2 and CI-3, plus CI-1 and CI-8 in advisory mode. Nothing else. Each is first verified on a real standard Linux runner before it becomes blocking.
2. **Phase 2 (each gate needs its own explicit scope and a successful real-runner verification):** CI-1 may become blocking after R17; CI-4 with R14; CI-5 with the identity host tests. A merged task does not turn its gate on by itself.
3. **Phase 3 (later):** CI-6 when the secure profile exists; CI-7 when the threat-model document is published; CI-9 if compile errors keep slipping through.

Changes to the workflow or check scripts themselves need independent review (README rule 3).

## What CI cannot do

It cannot burn eFuses, test the real boards, check the display or button, or judge a design. Hardware results keep their `HARDWARE_PENDING` status until someone runs them on a board.
