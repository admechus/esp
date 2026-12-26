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

## Not yet decided

- Confirmation of the collaboration rules, version 0.2.
- Authorization of CI Phase 1 (see `docs/tasks/ci-stage0-checks.md`). Codex asks for a separate authorization, after the R16 review is resolved.
- Merge authorization for any pull request into `dev`.
