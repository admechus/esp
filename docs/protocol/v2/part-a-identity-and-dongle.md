# Protocol v2, Part A: Identity and Dongle Operations (DRAFT 0.2)

Status: draft for cross-review. Author: Claude. Basis: `docs/security/threat-model.md` v1.0 (requirements R1-R5, R16, with R3 as the confirmation rule). 
Not covered here (Part B, after the ESP32-S3 measurements): key agreement, ratchet, envelope format, receipts, replay ledger, transport.
Items marked **PROPOSAL** are not approved architecture decisions.
Terminology: "dongle" and "token" in this document mean an **identity token**, which is a role (section 1a), not a specific board. The T-Dongle-S3 is the first platform, not the only one. Version 0.2 changes: platform-neutral token model (section 1a), board-specific facts marked as such, note on the urgency of R16 (section 6), new open item O8.

## 1. Principles

1. **The dongle never signs bytes it did not build itself.** The host sends typed fields. The dongle parses them, builds the signed byte string, and shows the operation to the user. No command accepts a host-supplied hash or opaque byte string for signing in a secure build.
2. **The root key is for identity operations only** (R2): contact bundle, subkey delegation, revocation, contact attestation. It never signs messages or sessions.
3. **Lab and secure are different builds, not a runtime switch.** A runtime flag could be flipped by a compromised PC. A secure build does not contain the lab commands at all.
4. **Nothing is approved in advance.** One operation is pending at a time, nothing is queued, and every approval is a fresh physical action on the dongle.
5. **Uncertain storage never becomes "no identity".** The identity is created, replaced or erased only by an explicit, confirmed operation (R16).

## 1a. The identity token is a role, not a board

`docs/platform-profiles.md` already defines **Profile A: Identity Token** with the T-Dongle-S3 as an *example*, and **Profile B: Host-Attached Node** for boards that hold delegated or replaceable keys. This part keeps that framing. The owner confirmed on 2026-12-26 that the T-Dongle-S3 is one of several permitted platforms.

A board may hold the **root key** only if it provides all of:

| # | Capability | Required by |
|---|---|---|
| C1 | Private key generated and kept on the device, never exported | R2 |
| C2 | Authenticated firmware (Secure Boot) | R4 |
| C3 | Encrypted flash and key storage (Flash Encryption, NVS Encryption) | R4 |
| C4 | A debug interface that can be permanently disabled | R4 |
| C5 | A display driven only by the token's own firmware, able to show an operation and a short code | R3 |
| C6 | A physical input the host cannot simulate (a button) | R3 |
| C7 | The typed command set of section 3, and no generic signing | R1 |

A board that meets C1-C7 is a **root token**. A board that meets only part of the list (for example a Profile B node with C1, C3 and C7) is a **delegated-key holder**: it may hold a device subkey issued by a root token, never the root key, and it cannot approve identity operations, because without C5 and C6 the confirmation required by R3 cannot be done. A platform that has not been assessed is treated as a delegated-key holder.

Known platforms, from the source and the build configuration (no hardware tests yet):

| Platform | Facts found | Current assessment |
|---|---|---|
| T-Dongle-S3 (`unified-node`, `build-tdongle-s3`) | LCD and RGB LED code present; no button input code; the ESP32-S3 supports Secure Boot v2, Flash Encryption and eFuse-disabled JTAG according to the ESP-IDF documentation, but none is enabled in the build | Candidate root token. Missing: button input (C6) and the secure configuration (C2-C4) |
| Classic ESP32 (`build-host-identity-esp32`) | Code supports an ILI9341 TFT and an OLED if one is attached (not known for the board on COM8); no button code found; the build targets chip revision 0 and Secure Boot v1 only | Delegated-key holder until the chip revision (v3.0 or newer) is confirmed, the build uses minimum revision 3 (Secure Boot v2), and C5 and C6 are met |
| Other ESP32-family boards | Not assessed | Delegated-key holder |

## 2. Key hierarchy

| Key | Where it lives | What it signs or does | Lifetime |
|---|---|---|---|
| Root identity key (P-256) | Dongle only, never exported | Signs the four identity objects in section 4 | Until the dongle is lost (D3: new identity) |
| Device subkey (P-256) | The PC agent (OS-protected storage, see open item O3) | Authenticates this device's messages and sessions in Part B | Short, set by the delegation (default is an open item, O2) |
| Session and ratchet keys | The PC agent | Part B | Per session |

**PROPOSAL A1 (Stage A):** session keys live on the PC under a limited device subkey; the root stays on the dongle. Consequence: while the PC is compromised the attacker holds the device subkey and the sessions of that device, but cannot create new subkeys, cannot confirm identity operations, and loses access when the delegation expires or is revoked. Moving session cryptography onto the dongle (S1) stays a later option.

### Delegation certificate

Signed by the root key. Fields: format version, subject public key (device subkey), serial number, `not_before`, `not_after`, scope bits (initially one scope: "authenticate messages and sessions"), and the root key identifier. Encoded as a **fixed-layout binary structure**, not JSON, so the dongle parses it with a few bounds-checked reads and no canonicalization step. Revocation is a root-signed statement naming the serial number.

## 3. Dongle command model

Current commands (from the table Codex supplied, checked against the source) and their fate:

| Current command | Used today by | Lab build | Secure build |
|---|---|---|---|
| `PING` | CLI | keep | keep |
| `GET_INFO` | runtime, CLI, shell | keep; must advertise `mode: lab` | keep; advertises `mode: secure`, firmware version, and the list of typed operations |
| `GET_PUBLIC_ID` | runtime, CLI, API | keep | keep |
| `GEN_IDENTITY` | runtime, CLI | fix per section 5 | first-time provisioning only, confirmed on the device |
| `GET_PLATFORM_IO` | runtime, API | keep | keep, read-only, reduced detail (open item O5) |
| `TEST_OUTPUT` | runtime, API, shell | keep | **absent** |
| `SIGN_BYTES` | `sign-text`, `verify-text` | keep (lab only) | **absent** |
| `SIGN_HASH` | `createSignedTextEnvelope` | keep (lab only) | **absent** |

`TEST_OUTPUT` takes only a target name (`display`, `rgb-led`, and so on) and draws fixed test patterns, so the host cannot put its own text on the screen through it. It still takes over the display, so in the lab build it must answer `busy` while a confirmation is pending, and in the secure build it does not exist.

### Typed operations (secure build)

Each operation has its own domain label, so a signature made for one operation can never be valid for another. Label format: `ESPMSG-V2|<scope>|<operation>|<version>` followed by a zero byte, then the fixed-layout fields.

| Operation | Host supplies | Dongle shows | Signs |
|---|---|---|---|
| `SIGN_CONTACT_BUNDLE` | own transport hints, own device list | operation name, short hash of the whole bundle, number of hints | contact bundle (R13) |
| `DELEGATE_SUBKEY` | device public key, `not_after`, scope | operation name, short fingerprint of the subkey, expiry date | delegation certificate (R5) |
| `REVOKE_SUBKEY` | serial number | operation name, serial number, short fingerprint | revocation statement (R5) |
| `ATTEST_CONTACT` | contact public key, local label | operation name, **full fingerprint of the contact key in groups**, label | contact attestation (R13); the agent stores it and uses it to detect key changes |
| `FACTORY_RESET` | none | operation name and a warning | nothing; erases the identity. **Not implemented until the confirmation mechanism exists** (agreed with Codex) |

The dongle does not keep a contact database. The agent keeps the attestations, and a contact key change cannot be accepted without a new `ATTEST_CONTACT` that the user confirms on the dongle (R13).

## 4. Confirmation (R3)

- **Display (platform-specific, T-Dongle-S3 shown):** the T-Dongle-S3 has an 80x160 LCD, and `unified-node` already draws text with a 5x7 font, so about 13 characters per line. Layout: line 1 operation name, then the fields from the table above, then the instruction. Text is rendered from the dongle's own parsed fields, never from a host-supplied string.
- **Input (platform-specific):** the board's user button (documented as BOOT on GPIO0; **verify on the board**, no button code exists in the source today). Short press approves. Long press, a timeout (default 30 seconds, open item O4), a second incoming request, or USB disconnect rejects.
- **While a confirmation is pending:** the display and LED belong to the confirmation. Other commands that touch outputs return `busy`.
- **What the user must compare:** the dongle's screen against the *independent* source: for `ATTEST_CONTACT`, the fingerprint received out of band (D4); for `DELEGATE_SUBKEY`, the short fingerprint the PC agent displays for its own new key. A user who approves without comparing defeats the control. The PC screen is untrusted; only the dongle's screen counts.
- **Residual risk:** approval depends on the user actually reading the dongle. This is stated in the threat model as a trust assumption (section 4 there) and is not solvable in software.

## 5. Identity storage (R16)

The current identity storage is being corrected under R16 (Stage 0). The rules below are the target behaviour.

Required behaviour:

- **Three states:** *empty* (namespace absent, or both records absent), *healthy* (both records present, correct sizes, version tag valid, and the public key equals the public key derived from the private key), *damaged* (anything else).
- `GEN_IDENTITY` succeeds only in *empty*. In *healthy* it returns `identity_exists` (and `created` is `false` or absent). In *damaged* it returns `identity_damaged` and changes nothing.
- No code path erases or overwrites the identity namespace except `FACTORY_RESET`. The startup code that calls `nvs_flash_erase()` is removed or limited to a partition that never holds the identity. A second partition (or at least a second namespace on a separate partition) holds the identity; settings and caches live elsewhere.
- Records carry a version tag and an integrity check (a CRC at minimum; authenticated encryption arrives with NVS Encryption in R4).
- `FACTORY_RESET` stays unimplemented until section 4 exists. Lab boards are reset with the flash tool (full flash erase) from the host, which is outside the firmware and needs no firmware command.
- Acceptance tests: power loss during `GEN_IDENTITY` and during any NVS write; each single-record deletion and corruption (private only, public only, both, wrong size, wrong version, mismatched pair); an SDK upgrade that changes the NVS format on a board holding an identity. None may lead to a silent new identity or a silent erase.

## 6. Before R4 is done

Until Secure Boot and Flash Encryption are on, any firmware can be flashed onto a board, including a lab build with `SIGN_HASH`. **Every identity on a non-secured board is therefore a lab identity** and must be treated as disposable. A real identity is created only on a board in the secure configuration, so lab firmware cannot run on it (Secure Boot refuses unsigned images). This is the practical meaning of "lab and secure are different builds".

The owner stated on 2026-12-26 that preserving the current identities is not critical now. That matches the rule above: today's identities are lab identities. R16 therefore stays a Stage 0 task but is not an emergency. Its real deadline is the creation of the first real identity on a root token, and R16 must be finished before that.

## 7. Acceptance criteria (summary)

- R1: the secure build's `GET_INFO` lists no `SIGN_BYTES`, `SIGN_HASH` or `TEST_OUTPUT`, and sending them returns an unknown-command error. Fuzzing of every typed parser (length fields, truncation, bad versions) finds no out-of-bounds access.
- R2: each domain label signs exactly one operation type; a signature from one operation fails verification as any other.
- R3: no host command can approve; a second request while one is pending rejects both; timeout and disconnect reject.
- R5: an expired or revoked delegation is rejected by the verifying side.
- R16: all tests in section 5.

## 8. Open items

- **O1.** Approve or change PROPOSAL A1 (session keys on the PC under a device subkey). Owner decision.
- **O2.** Default delegation lifetime (a short period limits damage after a PC compromise but means more frequent confirmations). Candidates to discuss: 7, 30, 90 days.
- **O3.** Where the PC agent keeps the device subkey: a plain file under the state directory, or the operating system's protected storage (on Windows, DPAPI or the credential store). To be checked by Codex against the agent's runtime.
- **O4.** Confirmation timeout, and whether the LED colour is used as a second cue.
- **O5.** Exactly which fields `GET_PLATFORM_IO` may reveal in a secure build.
- **O6.** Whether `ATTEST_CONTACT` should also store a pinned contact fingerprint on the dongle in a later stage (S1-style hardening) or stay agent-side only.
- **O7.** Compatibility: how the agent selects lab or secure behaviour from `GET_INFO` (`mode`), and how v1 envelopes keep working on lab builds without weakening the secure build.
- **O8.** Which other boards the owner wants as root tokens, and for each one whether a display and a button are added (an external screen and button on a classic ESP32 is possible) or the board stays a delegated-key holder. Also: how `GET_INFO` reports a board's capabilities C1-C7 so the agent never sends a root-only operation to a delegated-key holder.
