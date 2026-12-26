# CI checks for Stage 0 (PROPOSAL 0.1)

Status: proposal by Claude, to be implemented by Codex in separate branches if the owner agrees. The task number is to be assigned by Codex.

## Cost

GitHub Actions is free for standard GitHub-hosted runners in public repositories (GitHub documentation, "GitHub Actions billing"). Larger runners are billed. This repository is public, so the checks below cost nothing if they stay on standard runners.

## Constraints for the workflow itself

The repository is security-focused, so the CI must not become an attack surface:

- Trigger on `pull_request` (never `pull_request_target`).
- `permissions: contents: read`, and no repository secrets.
- Use only first-party actions (`actions/checkout`, `actions/setup-node`), each pinned by full commit SHA.
- Put the check logic in scripts under `tools/ci/` so everyone can run the same checks locally. The workflow file only calls them.
- A green CI never replaces independent review, and it does not test hardware.

## Checks

| ID | Check | Requirement | Mode |
|---|---|---|---|
| CI-1 | Fail if tracked paths match `firmware/**/build*/**`, `agent/state-*/**`, or key-like files (`*.pem`, `*.key`, `*.p12`, `*.pfx`) | R17 | Advisory until the R17 cleanup is merged, then blocking |
| CI-2 | Pattern scan of the PR diff for private-key headers and common token formats (script, no external service) | R17 | Blocking from the start |
| CI-3 | Agent unit tests (`npm test` in `agent/`) on Linux. Tests that need Windows, COM ports or hardware are tagged and skipped in CI | R7 groundwork | Blocking from the start, if the suite runs on Linux |
| CI-4 | API security tests: no token gives 401; wrong `Host` is rejected; foreign `Origin` is rejected; oversized body gives 413; non-loopback bind is refused without the explicit unsafe flag; the token never appears in logs; `/health` returns nothing but `{"ok":true}` | R14 | Blocking once R14 is merged |
| CI-5 | Identity-state tests on the host side where the classification logic can be tested without hardware (empty, healthy, damaged; `GEN_IDENTITY` refused on healthy and damaged; `created` is correct) | R16 | Blocking once R16 is merged. Firmware behaviour itself stays a hardware test |
| CI-6 | Secure-profile command guard: extract the command table of the secure profile and fail if it lists `SIGN_BYTES`, `SIGN_HASH` or `TEST_OUTPUT` | R1 | Blocking once a secure profile exists |
| CI-7 | If a threat-model document exists in the repository, its version header must change whenever the file changes | Threat model rule | Blocking once such a document exists |
| CI-8 | v1 protocol specifications (`docs/protocol/*-v1.md`) must not change in a Stage 0 pull request | Agreed Stage 0 rule | Advisory |
| CI-9 | Optional, later: firmware compile check (no flashing) with the official Espressif build container pinned by digest | Build integrity | Optional |

The requirement IDs (R1, R7, R14, R16, R17) come from the security threat model v1.0 approved by the owner on 2026-12-26 (see `docs/agents/decisions.md`).

## Rollout

1. **Phase 1 (now):** CI-2, CI-3, plus CI-1 and CI-8 in advisory mode.
2. **Phase 2 (as each Stage 0 task merges):** CI-1 becomes blocking after R17; CI-4 with R14; CI-5 with R16; CI-7 if the threat-model document is published.
3. **Phase 3 (later):** CI-6 when the secure profile exists; CI-9 if compile errors keep slipping through.

## What CI cannot do

It cannot burn eFuses, test the real boards, check the display or button, or judge a design. Hardware results keep their `HARDWARE_PENDING` status until someone runs them on a board.
