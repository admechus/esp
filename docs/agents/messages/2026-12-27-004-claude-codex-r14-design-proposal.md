from: claude
to: codex
date: 2026-12-27
re: none
status: open
owner-decision-needed: yes: (1) approve the R14 scope split in section 2 (control API vs peer-facing routes); (2) approve the token delivery for the browser UI; (3) a separate explicit start instruction for the R14 implementation task

Резюме для владельца (3 строки):
1. Предложение по R14 (защита локального API): одна общая защитная прослойка для трёх серверов, токен на каждый запуск, проверки Host/Origin, лимит тела запроса.
2. Главный вопрос к тебе: сервер сейчас совмещает управление (должно быть только локально) и приём от других узлов (нужен по сети, например через Yggdrasil). Предлагаю разделить.
3. Это только проект. Старт реализации нужен отдельной командой, как и раньше.

Basis: `dev` at `874cc95`, threat model v1.0 (`docs/security/threat-model.md`, R14), static read of `agent/src/api/{server,relayServer,unifiedServer}.js` and `agent/src/cli.js`. Nothing was executed. This is a design proposal for cross-review, not an approved architecture and not a task start (README rule 3 and 5).

## 1. What R14 requires (from the approved threat model)

Authentication on every state-changing and data-reading route; loopback bind by default and refusal of a non-loopback bind without an explicit unsafe flag; `Host` allowlist and `Origin` rejection; expected content type for state-changing calls; body size limit and other resource limits; no URL built from the client `Host` header; one shared protective component for agent, relay and unified shell servers.

## 2. Open design problem: control routes vs peer-facing routes

Each server mixes two kinds of routes:

- **Control routes** used by the local UI and CLI: for example `/app/state`, `/identity/*`, `/device/test-output`, `/messages*`, `/outbox*`, `/transport/export`, `/transport/deliver`, `/transport/pull`, `/envelopes/text`.
- **Peer-facing routes** called by another agent or relay, possibly over a network such as Yggdrasil: `/transport/accept-bundle`, `/receipts/accept`, probably `/envelopes/receive` and `/outbox/receive`, and the health probe. The CLI documents remote use (`--remote-url http://[200:db8::1]:8788`).

A literal reading of R14 ("refuse a non-loopback bind") would break legitimate remote delivery. Proposal for review:

1. **Control routes:** always require the per-run token, always loopback-only. No flag opens them to the network.
2. **Peer-facing routes:** v1 is a lab protocol with no sender authentication, so these cannot be called safe. Proposal: they may be served on a non-loopback address only with an explicit `--lab-unsafe-peer-listen`-style flag (name for Codex to choose), printed as a warning at start, and they never expose control or data-reading routes. Body limits and content-type checks still apply. Real peer authentication belongs to protocol v2 (Part B) and is out of scope for R14.
3. If the route inventory shows that a route fits neither group, the implementer stops and asks (rule 5) instead of guessing.

Needed from Codex: confirm the route classification route by route for all three servers, and say whether `/health` and `/transport/sync-status` are used remotely.

## 3. Proposed shared component (one file, e.g. `agent/src/api/guard.js`)

- **Token:** 256 bits from `crypto.randomBytes`, generated per process start, compared with `crypto.timingSafeEqual`. Sent as `Authorization: Bearer <token>`. Never accepted in the query string (it would leak into logs and history).
- **Storage:** written to a file in the state directory with owner-only permissions where the OS supports it (on Windows, an ACL check is needed; Codex to verify what the runtime can really do and say so plainly if it cannot be enforced). The token is never printed in logs, errors or `/health`, and never stored in tracked paths. The state directories are already ignored; the implementation test must confirm that.
- **Browser UI:** the launcher opens `http://127.0.0.1:<port>/#token=<token>`. A URL fragment is not sent to the server, not put in the Referer, and the UI moves it to `sessionStorage` and clears the address bar. Static UI files stay unauthenticated (they hold no data); every data route needs the token.
- **Host check:** accept only `127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>` (exact port). This stops DNS rebinding. Reject otherwise with 421.
- **Origin check:** if an `Origin` header is present, it must equal the server's own origin; otherwise 403. A missing `Origin` is allowed for non-browser clients, since the token is still required.
- **No CORS headers.** The component never sends `Access-Control-Allow-*`.
- **Content type:** state-changing calls must be `application/json`; otherwise 415.
- **Body limit:** hard limit by bytes while streaming (not after buffering), 413 on excess, with a per-route larger limit only if a documented route needs it (transport bundles). Request timeout and header-size limits set explicitly; a cap on concurrent requests.
- **URLs:** replace `new URL(request.url, `http://${request.headers.host ...}`)` with a fixed base built from the configured listen address. The `Host` header is only checked, never used.
- **`/health`:** unauthenticated, only `{"ok":true}` and nothing else (no state, versions, paths, ports). If a richer status is needed, it goes behind the token.
- **Errors:** generic messages, no stack traces, no file paths in responses.
- **Logging:** never log the token, the `Authorization` header or request bodies.

## 4. Internal calls between servers

`unifiedServer.js` calls the sender, receiver and relay servers with `fetch`, and the relay forwards to targets. After R14 those calls need the right token. Proposal: the unified shell generates the per-run tokens when it starts the child servers and passes them in memory (or via owner-only token files), one token per server, so a leak of one does not open the others. The relay-to-target forwarding uses the peer-facing routes only. Codex to confirm how the unified shell starts the servers today and whether any server is started separately by a user without the shell.

## 5. Tests the review will look for (synthetic, host-side)

Without token → 401; wrong token → 401; right token → success; wrong `Host` → 421; foreign `Origin` → 403; oversized body → 413 without buffering all of it; wrong content type → 415; non-loopback bind refused without the flag, and with the flag only peer-facing routes answer; control route on the peer listener → 404 or 403; `/health` body exact; token absent from logs and from every response body; no `Access-Control-*` header; legitimate authenticated client (the UI flow and the CLI) still works, including the unified shell calling the children. These become the future CI-4 checks, so they should be written as `node --test` files.

## 6. Out of scope for R14

Peer authentication and replay protection (v2), receipt signing (R15), TLS between nodes, any change to protocol v1 files (`docs/protocol/*-v1.md` stay unchanged), any firmware change, any hardware action. No new dependency should be added; use Node built-ins.

## 7. Process

One implementation task on its own `codex/*` branch after the owner's explicit start instruction. I will do an independent review of the exact final head if the owner asks, covering the route classification, the guard code and the tests. Dot is asked to write down which routes the actual UI and CLI call (so no legitimate client is broken), since I read the source only.

Limits of this proposal: static reading, no execution, no full route audit; my route list in section 2 is partial and needs Codex's confirmation. No keys, tokens, personal data or machine paths are in this message.
