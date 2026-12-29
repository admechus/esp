# Tools

Project-local environment helpers for `ESP-IDF` and `Arduino ESP32`.

## Recommended Usage

In PowerShell, load the environment into the current session:

```powershell
. .\tools\setup-env.ps1
```

Validate what became available:

```powershell
.\tools\check-env.ps1
```

Run `idf.py` without manually preparing the shell:

```powershell
.\tools\idf.ps1 --version
.\tools\idf.ps1 set-target esp32s3
```

Flash the dongle with the project default port:

```powershell
.\tools\flash-dongle.ps1
.\tools\flash-dongle.ps1 -Port COM9
```

Build and flash the classic `ESP32` host identity node:

```powershell
.\tools\build-host-identity.ps1
.\tools\flash-host-identity.ps1 -Port COM8
```

Build and flash the unified firmware base for either board profile:

```powershell
.\tools\build-unified-node.ps1 -Board tdongle-s3
.\tools\build-unified-node.ps1 -Board host-identity-esp32
.\tools\flash-unified-node.ps1 -Board tdongle-s3 -Port COM9
.\tools\flash-unified-node.ps1 -Board host-identity-esp32 -Port COM8
```

Run `esptool` with the same environment:

```powershell
.\tools\esptool.ps1 --chip esp32s3 version
```

## Local lab stack

Use a private interactive PowerShell terminal from the repository root.
Check the lab device and port defaults below before starting. The launcher
requires Node.js 24.2.0 or newer and checks the first `node.exe` on PATH.

```powershell
.\tools\lab-stack.ps1 -Action start -LaunchMode windows
```

To select an existing trusted executable, replace the placeholder with its
absolute local path and use this command instead. No installation or system
PATH change is required.

```powershell
.\tools\lab-stack.ps1 -Action start -NodeExecutable 'C:\path\to\node.exe'
```

One supervisor stays in the owning console. It checks all four ports, starts
fresh children and stops its own stack if a role fails. It never adopts an
existing listener or saves PID files or role logs.

In the default `windows` mode, keep stdin, stdout and stderr attached to an
interactive TTY. Wait for the hidden prompt and enter one fresh strong launch
secret for this run. Open the printed sender, receiver or Unified URL manually
and enter that same secret in the masked field. Never enter a service bearer.
See [manual sign-in and supervision](../agent/README.md#manual-sign-in-and-supervision)
for session limits and logout. The launcher does not open a browser, save
credentials, pass them on the command line, log them or use the clipboard.

With `-LaunchMode background` or redirected streams, browser login is disabled.
The supervisor still stays attached. In a second console, inspect status with

```powershell
.\tools\lab-stack.ps1 -Action status
```

Status only observes listeners. It cannot establish ownership. Press Ctrl+C
in the owning console to stop. To restart, wait for shutdown and run start
again. Separate stop and restart actions are refused.

Default lab roles

- `sender` on `COM9` / `127.0.0.1:8787`
- `receiver` on `COM8` / `127.0.0.1:8788`
- `relay` on `127.0.0.1:8790`
- `unified shell` on `127.0.0.1:8796`

These are laboratory defaults. Verify hardware separately before use.

## Local Overrides

If the framework or tools move, copy [tools/esp-env.local.example.ps1](C:/Users/Keal/Documents/Codex/2026-05-14/esp/tools/esp-env.local.example.ps1) to `tools/esp-env.local.ps1` and set the paths there.
