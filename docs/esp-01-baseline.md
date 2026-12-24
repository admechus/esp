# ESP-01 local baseline

Use a clean Git checkout of this commit, Node.js 24.2+ (tested on 24.24.0),
npm and Git on PATH, writable system temporary storage outside the checkout,
and IPv4 and IPv6 loopback with ephemeral ports. No install or ESP-IDF required.
Run from the repository root in a standard Node environment without preload hooks.

```sh
node agent/scripts/baseline.js > ../esp01.json
```

Read the exit status immediately with `echo $?` in Bash or `$LASTEXITCODE`
in PowerShell. Use a fresh output filename for each run. Run the separate
classifier tests with `node --test agent/scripts/baseline.test.js`.

| Exit | Meaning |
| --- | --- |
| 0 | All executed checks passed |
| 1 | Unexpected failure, including dirty inputs, incomplete smoke or setup errors |
| 2 | Only known failures remain (expected on this revision) |

The JSON records UTC start, Git HEAD, OS, Node/npm, total duration and exit.
Each check records a logical command, elapsed milliseconds, child exit
(null if unavailable), signal and classification. Commands use agent-relative
source paths. The identity command references the inline probe in baseline.js.
Child output and generated identities are omitted. Each child has a 120 s timeout.
Inspect FAILED rows even when the child exited zero. Only exact known symptoms
carry a known field. A resolved symptom must pass its functional check.

| Check | Evidence |
| --- | --- |
| VERIFIED | Git revision, clean agent inputs, npm version and individual node --check results under agent/src |
| SIMULATED | Unmodified transport-smoke, exactly 82 distinct successful names, including recovery, dedup and timeout. Mock CLI ping requires PONG and info requires the mock device and transport. |
| FAILED | Synthetic make-envelope exits 1 with unsupported SIGN_HASH. A successful response must contain the synthetic signed payload and local verification. |
| FAILED | Two sequential mock GET_PUBLIC_ID calls on one runtime return different public keys. The probe exits zero when it completes the comparison. |
| BUILD_ONLY | Reserved for actual build evidence. No firmware build attempted here. |
| HARDWARE_PENDING | No device or external network tests. Historical two-host Stage 5 covered /health only. Delivery remains unverified. |

Each Node check gets a fresh working directory and temporary environment
(TMPDIR, TEMP, TMP). CLI state is relative to that directory. Smoke uses its
own temporary roots and loopback servers with NODE_USE_ENV_PROXY=0 only in
that child. No repository state directories serve as fixtures. The runner
removes its temporary tree on normal completion, including failed checks.
Forced termination may leave an esp01- directory in system temporary storage.
