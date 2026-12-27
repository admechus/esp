# Owner decisions

Recorded from the owner's statements in chat, by the assistant named at the end of each entry. Only the owner's own statement counts. Each entry is marked **summary** (the assistant's wording) or **quote** (the owner's words, minimal). Times are the owner's local time.

## Decided

- 2026-12-25 **Summary.** Release scope: first a secure identity and end-to-end messaging; resistance to censorship and metadata hiding follow in later stages, with their architecture constraints kept from the start. Recorded by Claude.
- 2026-12-25 **Summary.** A lost identity token means a new identity; backup is postponed. Recorded by Claude.
- 2026-12-25 **Summary.** Contacts are exchanged out of band; open contact search is postponed. Recorded by Claude.
- 2026-12-26 **Summary.** The security threat model v1.0 is approved: requirement tiers, release sequencing and the Stage 0 order (hardening of the existing identity storage, repository and lab API first, then protocol v2). Recorded by Claude.
- 2026-12-26 **Summary.** Repository history is kept as it is; no rewrite. Recorded by Claude.
- 2026-12-26 **Summary.** Token firmware target: `firmware/unified-node` (`build-tdongle-s3`). `firmware/dongle` stays a laboratory reference until the migration is finished. Recorded by Claude.
- 2026-12-26 **Summary.** Preserving the current identities is not critical for now; they are lab identities. Recorded by Claude.
- 2026-12-26 **Summary.** The T-Dongle-S3 is one of several permitted identity-token platforms. Recorded by Claude.
- 2026-12-26 **Summary.** Claude may change repository files that are needed for communication with ChatGPT/Codex. Recorded by Claude.
- 2026-12-26 20:09 **Quote:** «да», answering whether to accept the collaboration rules. Scope: protocol proposal version 0.1. Version 0.2 (clarifications from message 002) is not yet confirmed. Recorded by Claude.
- 2026-12-26 20:09 **Quote:** «публикуй», answering whether to publish the threat model v1.0 and the protocol v2 part A draft in this repository. Scope as applied by Claude: a sanitized public copy (no appendix of finding locations, no change history, no personal name, no description of individual defects), reviewed independently before any merge. This is the owner's latest direct statement on publication. Recorded by Claude.
- 2026-12-26 20:09 **Quote:** «если это необходимо, да», answering whether a read-only ESP-04D acceptance may be done. Scope: read-only only; necessity is judged by Codex. Message 002 states that the ESP-04D baseline was already accepted, so this may be moot. Recorded by Claude.
- 2026-12-27 12:42 **Quote:** «На всё даю добро. 16 приемка завершена.» Answering Claude's list of open items of 2026-12-27: (1) confirmation of collaboration rules 0.2, (2) the scope of publication of the sanitized threat model and protocol part A, (3) authorization of CI Phase 1, (4) relaying the review requests to Codex. Scope as applied by Claude: items 1-4 only. The second sentence is the owner's statement that the R16 acceptance is complete; it is not a merge authorization for PR #18, whose acceptance record belongs to Codex. Recorded by Claude.

- 2026-12-27 **Reported by Codex, not verified by Claude:** R16 (PR #18, accepted head `087adc62`) is merged into `dev`; Codex's PR #20 review passed at head `0f9e28c5`; the owner's order of work is PR #19, then PR #20, then R17. No merge or CI launch is authorized by these entries. Recorded by Claude.

- 2026-12-27 18:16 **Quote:** «1 одобряю / 2 передам / 3 стартуем», answering Claude's three items about the R14 design proposal (message `2026-12-27-004`): (1) approval of the scope split into control routes (token, loopback only, never opened to the network) and peer-facing routes (network listening only with an explicit lab-unsafe flag, no control routes on that listener); (2) the owner will relay the review request to Codex/Dot; (3) start of the R14 implementation task. Scope as applied by Claude: one implementation task for Codex on its own `codex/*` branch; the route classification and the Windows token-file permission question stay open for Codex/Dot to confirm, and the implementer stops and asks if a route fits neither group (message 004, section 2). Approval of the split is not approval of the rest of the proposal beyond what Codex's review accepts. No merge authorization. Recorded by Claude.

- 2026-12-27 19:38 **Quote:** «1 согласен / 2 убираем / 3 Хорошо. / 4 берём вариант B», answering the four owner decisions of message `2026-12-27-006`. Scope as applied by Claude: (1) peer-route responses drop local filesystem paths and route maps, names/IDs/counters/receipt semantics stay, v1 wire formats unchanged; (2) the direct queue-file fallback in the Unified queue deletion is removed; (3) tokens are in memory and handed over through the environment or stdin, never on a command line, in a URL query, in logs or in `/app/state`; a token file only later and only with a verified ACL; (4) role consoles: the launcher prints the URLs with the fragment tokens, and the Unified "open console" links are changed accordingly. Answer 2 did not say whether deletion with a stopped relay is needed; Claude treats that as not needed and a separate explicit local command as a possible later task. Answer 3 is read as agreement with the proposal in message 006, point 5. Recorded by Claude.

## Not yet decided

- Explicit merge authorization for PR #19, PR #20 and any other pull request into `dev`. Each needs independent review at its final head first (README rule 3). The owner's 2026-12-27 «на всё» is not treated as a merge authorization.
- Which CI checks become blocking (each becomes blocking only after it is verified on a real runner, see `docs/tasks/ci-stage0-checks.md`).
