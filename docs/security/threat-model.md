# Threat Model v1.0

Public copy. Sanitized for publication: the change history and the appendix with per-file finding locations are omitted; the requirements are unchanged. The unabridged working copy is kept outside the repository.

Status: **v1.0, approved by the project owner on 2026-12-26.** Changes from here need a new version number and a new owner approval. Authors: Claude (security model, source review of `dev`), ChatGPT/Codex (independent cross-review and confirmation of the findings; no objections). Decisions: project owner.
Scope: the **secure protocol version** (v2). Protocol v1 (`envelope-v1`, `transport-bundle-v1`, `receipts-v1`) is a **laboratory protocol** and carries no security claim.
Review limits: the source was read, not executed. No hardware was tested. The API review was done by code search, not a full audit. The full git history (54 commits) was scanned by pattern for private keys, tokens and key files; a pattern scan is not a guarantee.

## 0. Owner approval (v1.0)

On 2026-12-26 the owner approved:
1. The MUST/SHOULD/OUT tiers and the release sequencing in section 6, including Stage 0 in the order given there.
2. Keeping the repository history as it is, with no rewrite (question 10).
3. `firmware/unified-node` (`build-tdongle-s3`) as the token firmware target; `firmware/dongle` stays a laboratory reference until the migration is finished (question 11).

Questions 1-9 in section 8 remain open design questions for the v2 specification.

## 1. Project decisions

| # | Decision (owner) | Consequence |
|---|------------------|-------------|
| D1 | Long-term strategic goal: resistance to **censorship and blocking** | Kept. Architecture must allow it from day one. Full countermeasures are staged (section 6). |
| D2 | Content protection and metadata protection are both important and interdependent | Plaintext at relay is unacceptable. Wire format must not carry sender identity or stable identifiers. |
| D3 | Lost dongle = **new identity**. Backup/restore postponed | No key export in the first secure version. Contacts re-verify out-of-band. Because there is no recovery, accidental loss of the key must be prevented in firmware (R16). |
| D4 | Contacts exchanged **out-of-band**. Open search postponed | No discovery service in the first secure version. |

## 2. Assets

- A1: Root identity key (dongle).
- A2: Session/exchange keys and ratchet state.
- A3: Message content (in transit and stored).
- A4: Contact graph and metadata.
- A5: Availability under blocking.
- A6: Integrity of firmware and agent.
- A7: Continued existence of the identity (the key must survive updates and storage faults).

## 3. Adversaries

| ID | Adversary | Capabilities |
|----|-----------|--------------|
| T1 | Passive network observer (ISP, DPI) | Sees traffic on its path, fingerprints protocols, correlates timing/size. |
| T2 | Active network censor | Blocks IPs/domains/ports, throttles, resets, injects, MITMs, blocks known relays and overlay peers. |
| T3 | Malicious/compromised relay or overlay node | Reads, drops, delays, replays, reorders, logs everything it handles. |
| T4 | Malware on the PC | Reads agent storage and screen, calls the dongle API, impersonates the user in active sessions. |
| T5 | Physical access to a lost/stolen dongle | Dumps flash, probes USB/JTAG, tries to flash modified firmware. |
| T6 | Sybil/hostile swarm participants (future) | Many cheap identities, reputation manipulation. |
| T7 | Supply chain / firmware tampering | Modified firmware or agent build. |
| T8 | Local network or web attacker against the agent's HTTP API | Other host processes, malicious web pages talking to localhost, DNS rebinding. |

Non-adversarial failures (not attackers, but they destroy assets): firmware or SDK updates that change the NVS format, power loss during writes, concurrent writes to state files. These are covered by R7 and R16.

## 4. Trust assumptions

- The dongle hardware is genuine and the ESP32 is not attacked by glitching or side channels (out of scope).
- Out-of-band contact exchange is not controlled by the adversary.
- Standard primitives are used as designed.
- The user reads what the dongle displays before confirming.

## 5. Requirements

### 5.1 MUST (first secure version, "Stage A")

Identity and dongle
- R1: In secure mode the root key performs **no generic signing**: both `SIGN_HASH` and `SIGN_BYTES` are removed from the command set and from the advertised capabilities. Only typed requests are accepted, and the dongle itself enforces domain separation (context label inside the signed data). The signing code lives in **one shared component** used by every firmware target, not in per-target copies.
- R2: The root key signs only identity-level objects (contact bundle, subkey delegation, revocation), never session data.
- R3: Confirmation is for a **specific operation shown by the dongle itself** (operation type plus a short code or fingerprint). A bare "user is present" button press is not sufficient. Applies to: adding/changing a contact key, delegating or revoking a subkey, any export, factory reset (R16). Feasibility to be checked on the actual board.
- R4: Secure release of the S3 token uses **Secure Boot v2 + Flash Encryption + NVS Encryption**, and **JTAG debugging is disabled by eFuse**. The USB CDC channel used for the agent's typed commands stays available. Three separate settings, not one: (a) the JTAG function is disabled, (b) no debug or log output is written to the command channel in the release build, (c) the CDC command channel is kept. Which eFuse achieves (a) without breaking (c) is verified on the board before any burn. A plan for the signing key (storage, revocation slots, update path) must exist first. Everything is validated on a sacrificial board before any irreversible eFuse burn. Debug and release builds are separate configurations.
- R5: Delegated keys have **limited scope, an expiry time and revocation**. Revocation does not depend on the (postponed) root backup mechanism: while the dongle exists it can sign a revocation; if it is lost, D3 applies.
- R16: **The identity key is never erased automatically.** Startup code must not call a full NVS erase on init errors (`NO_FREE_PAGES`, `NEW_VERSION_FOUND` or similar). The identity lives in storage that is separate from general settings. Erasing it happens only through an explicit factory-reset command confirmed by R3. A firmware or SDK update that changes the NVS format must be tested on a board that already holds an identity and must not lose it. If the identity cannot be read, the device reports an error and stays recoverable; it never generates a replacement silently. `GEN_IDENTITY` on a device that already holds an identity is refused unless the factory-reset confirmation (R3) was given first.

Cryptography
- R6: End-to-end encryption with an authenticated key agreement bound to verified identity keys, and **forward secrecy for intercepted traffic** (Double Ratchet-style for async messaging; Noise or equivalent for channel setup). Post-compromise recovery holds only after the attacker loses control of the device and fresh key material is established.
- R7: **Crypto state durability, fail closed.** Crash, concurrent access or storage recovery must never cause key/nonce reuse or ratchet rollback. On uncertain state the session is terminated safely and must be re-established. Atomic persistence, monotonic counters, single-writer discipline.
- R8: **Persistent replay ledger** (bounded window plus per-sender counters or equivalent), message uniqueness/ordering, padding to size classes, bounded envelope sizes. The envelope is **bound to a recipient**: in v2 the recipient is mandatory and covered by authentication, so an envelope cannot be accepted by anyone else.
- R9: Versioned wire format with explicit **downgrade protection**: v2 peers never fall back to v1 silently.

Metadata (architecture level)
- R10: **Sender identity lives inside the encrypted envelope.** No static user identifier on the wire; mailbox/route identifiers are per-contact and rotatable. Claim limited to: the relay does not learn plaintext or sender from the protocol. Network addresses and traffic characteristics are not hidden by this.

Transport (architecture level)
- R11: **Transport abstraction**: protocol logic does not depend on one transport; a transport is a plugin.
- R12: No hardcoded relay. Transport hints travel in the out-of-band contact bundle and can be replaced. Best effort: no plaintext magic strings or fixed headers that are trivially fingerprinted. No claim of unobservability.

Contacts
- R13: Contact bundle = identity public key, fingerprint, transport hints, signed by the root key. Verification by fingerprint/QR. A contact key change triggers an explicit warning and dongle confirmation (R3).

API and receipts
- R14: The agent's local API (agent, relay and unified shell servers alike):
  - requires authentication (a per-session secret or token) on every state-changing and every data-reading route;
  - binds to loopback by default and **refuses a non-loopback bind** unless an explicit unsafe flag is given;
  - validates the `Host` header against an allowlist and rejects unexpected `Origin` values (CSRF and DNS rebinding);
  - accepts only the expected content type for state-changing calls;
  - enforces a maximum request body size and other resource limits;
  - never builds URLs from the client-supplied `Host` header;
  - is implemented **once**, as a shared protective component used by the agent, relay and unified-shell servers, not as three separate copies.
- R15: Delivery receipts are **cryptographically authenticated end to end** (signed by the recipient, bound to the message and envelope, protected from forgery by the relay or anyone with API access). A relay acknowledgement is never treated as proof that the recipient received the message. Receipt identifiers are not derived from guessable hashes alone.

Repository and build
- R17: Build output and runtime state are **not tracked**. `.gitignore` is effective (files that are already tracked are removed from the index). Signing keys, key material and device state never enter the repository, and a secret scan runs before commits or in CI. The Secure Boot signing key (R4) is generated and stored outside the repository.

### 5.2 SHOULD (planned; designed for, not required in Stage A)

- S1: Session cryptography on a dedicated module separate from the PC.
- S2: Stronger metadata protection: onion/mix layer, cover traffic, sealed sender with delivery tokens, contact-graph hiding.
- S3: Censorship resistance mechanisms: traffic obfuscation, pluggable transports, domain fronting-like tunnels. Treated as **research and iteration**, not as a guarantee.
- S4: Overlay (Yggdrasil) as a transport, node roles, local reputation (subjective, decaying, fast penalty, slow recovery).
- S5: Secure Boot v2 on classic ESP32. The current build for that board is configured for chip revision 0 and offers Secure Boot v1 only. Using v2 requires a build with minimum revision 3 and confirmation that the physical chip is revision v3.0 or newer. Until then the classic ESP32 stays a test endpoint, not a token.
- S6: Backup/restore of identity.
- S7: Open contact discovery.
- S8: Encryption of stored message history on the PC, optional disappearing messages. (A ratchet does not protect locally stored plaintext.)

### 5.3 OUT OF SCOPE

- Global passive adversary and full traffic-analysis resistance.
- Glitching, fault injection and side-channel attacks on the ESP32.
- Simultaneous compromise of PC and dongle.
- Compromised display/keyboard/OS input path on the user device.
- Strong anonymity guarantees.

## 6. Release sequencing

Strategic order of goals: (1) reliability and integrity, (2) secure identity and E2EE, (3) transport independence, (4) resistance to blocking and censorship, (5) metadata and contact-graph hiding.

- **Stage 0 (now, independent of protocol design).** These protect the existing identity and repository and do not depend on any open design question. Order:
  1. Finish and independently accept the storage fixes already in progress (R7 groundwork).
  2. R16: protection against accidental loss of the identity.
  3. R17: clean the repository index (build output and runtime state).
  4. R14: loopback-only binding, authentication, header checks and body limits for the lab API.
  5. Regression acceptance of Stage 0.
  One branch per task, independent review, merge only into `dev`. The v1 protocol specification is not changed.
- **Stage A (first secure release):** R1-R15. Secure identity, E2EE, durable crypto state, safe API and receipts. Transport independence and "sender inside envelope" are included only as **architecture constraints**, because retrofitting them later would break the wire format.
- **Stage B:** concrete alternative transports, entry-point rotation, S3 mechanisms, S4 overlay transport.
- **Stage C:** S2 metadata/contact-graph hiding, roles, reputation, swarm.

Stage A does **not** promise availability under blocking (see RR5). That is a deliberate scoping choice, not a change of the project goal (D1).

## 7. Residual risks

- **RR1 (T4):** a compromised PC can read plaintext displayed by the client and act in **active sessions** as the user. Target: the attacker does not obtain the root identity, cannot confirm sensitive identity operations without the user, and cannot decrypt **intercepted past traffic** (forward secrecy). Locally stored history is protected only by S8.
- **RR2:** today the key is a plain blob in NVS, Secure Boot and Flash Encryption are off, and JTAG is on. Anyone with physical access to the token can extract the key or replace the firmware, until R4 is done in a secure build.
- **RR3 (T3):** the relay still learns timing, size class and the recipient mailbox identifier. Network addresses and traffic characteristics are visible to T1/T2.
- **RR4 (D3):** losing the dongle means a new identity and manual re-verification with every contact.
- **RR5 (T2):** in Stage A a censor that blocks the transport used by the user stops communication. Mitigation arrives with Stage B.
- **RR6:** protocol v1 and the current lab HTTP API are not secure (no authentication, plaintext payloads, unsigned receipts) and must not be exposed outside a lab environment.
- **RR7:** until R16 is done, a firmware or SDK update can erase the identity without warning.
- **RR8:** the public repository history already contains local build paths and lab test data. Removing files from the current tree does not remove them from history. The owner decided on 2026-12-26 not to rewrite it (question 10).

## 8. Open design questions

1. Session keys on the PC under a dongle-signed device subkey (proposal for Stage A) vs on the dongle (S1)?
2. P-256 vs X25519 for key agreement: decide after measurements on ESP32-S3 (speed, RAM, library support).
3. One scheme for channel and messages (Noise + ratchet), or Noise for channels and a ratchet for messages?
4. How a replaced identity is announced when there is no backup (minimum: out-of-band notice).
5. Envelope padding size classes and the encrypted sender field format.
6. What the relay must see for delivery without learning the sender; what the receipt format looks like (R15).
7. R3 hardware: `firmware/unified-node` drives the 80x160 LCD and the APA102 RGB LED (the `dongle` firmware has no display code), so showing the operation is feasible. No button input handling was found in the source; the board's user button must be added and checked on the hardware.
8. Signing key management for Secure Boot v2 (R4): where it lives, how it is backed up, what happens if it is lost.
9. How to share the signing/identity code between the three firmware targets (shared ESP-IDF component?) and how to test it once.
10. Repository history: keep it as is (the exposed data is low sensitivity) or rewrite it. A rewrite of a public repository is hard to undo and affects every clone. A pattern scan of all 54 commits found no private keys, tokens or key files. Both reviewers recommend keeping the history. **Decided by the owner on 2026-12-26: keep the history as it is.**
11. Which S3 firmware is the identity-token target going forward: `firmware/dongle` or `firmware/unified-node` (`build-tdongle-s3`)? R1, R4 and R16 must be implemented in that one. Recommendation from the second reviewer, which Claude shares because R3 needs a display: `unified-node` (`build-tdongle-s3`) is the token target, and `firmware/dongle` stays a laboratory reference until the migration is finished. **Decided by the owner on 2026-12-26: accepted.**

## 9. Next steps

1. Owner confirms section 6 (sequencing, including the new Stage 0) and the MUST/SHOULD/OUT tiers.
2. Stage 0 work by Codex on separate branches, one change per branch: R16, R17, loopback and authentication for the lab API.
3. Done: this threat model is frozen as v1.0 (2026-12-26). Both reviewers had no open objections to the findings.
4. Write the secure protocol spec (v2) against it.
5. Measurements on ESP32-S3 for the key agreement choice.
6. Implementation, starting with R1-R5 on the dongle and R7 (state durability) in the agent.
