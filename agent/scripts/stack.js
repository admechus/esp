import { fork } from "node:child_process";
import { createServer } from "node:net";
import { readFileSync, readlinkSync } from "node:fs";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { localClient } from "../src/api/listeners.js";

const roles = ["sender", "receiver", "relay", "unified"];
const commands = ["serve", "serve", "serve-relay", "serve-unified"];

// A pseudo-terminal, a PowerShell host or a redirected stream cannot establish
// that the display is private. Only accept the active Linux virtual console.
export function privateConsole(mode) {
  try {
    if (mode !== "windows" || process.platform !== "linux" || !process.stdin.isTTY ||
        !process.stdout.isTTY || !process.stderr.isTTY || !process.stdin.readable ||
        typeof process.stdin.setRawMode !== "function") return false;
    const tty = readlinkSync("/proc/self/fd/0");
    const stat = readFileSync("/proc/self/stat", "utf8").split(") ").at(-1).split(" ");
    return /^\/dev\/tty[1-9]\d*$/.test(tty) && stat[2] === stat[5] &&
      tty === "/dev/" + readFileSync("/sys/class/tty/tty0/active", "utf8").trim() &&
      [1, 2].every(fd => readlinkSync("/proc/self/fd/" + fd) === tty);
  } catch {
    return false;
  }
}

// Definitions contain only nonsecret CLI arguments. Authentication comes from
// each newly forked process, never from a probe, PID file or existing listener.
export async function supervise(definitions, mode, signal, launch = fork) {
  const children = [];
  const pins = {};
  const stop = new AbortController();
  const abort = () => stop.abort();
  const failed = () => Error("Stack unavailable");
  signal.addEventListener("abort", abort, { once: true });
  let input;
  try {
    if (definitions.length !== 4 || new Set(definitions.map(d => d.Port)).size !== 4) throw failed();
    for (const [i, d] of definitions.entries()) {
      if (d.Name !== roles[i] || d.Command[2] !== commands[i] || !Number.isInteger(d.Port) ||
          d.Port < 1 || d.Port > 65535 || d.Url !== "http://127.0.0.1:" + d.Port) throw failed();
      const probe = createServer(socket => socket.destroy());
      probe.listen(d.Port, "127.0.0.1");
      await once(probe, "listening");
      await new Promise(resolve => probe.close(resolve));
    }
    for (const d of definitions) {
      if (signal.aborted || stop.signal.aborted) throw failed();
      const env = { ...process.env };
      for (const key of Object.keys(env)) {
        if (/^ESP_.*(TOKEN|ORIGIN|CODE)$/i.test(key) || /^NODE_(OPTIONS|DEBUG|V8_COVERAGE)$/i.test(key)) delete env[key];
      }
      if (d.Name === "unified") {
        for (const [role, pin] of Object.entries(pins)) {
          const prefix = "ESP_" + role.toUpperCase();
          env[prefix + "_TOKEN"] = pin.token;
          env[prefix + "_ORIGIN"] = pin.origin;
        }
      }
      const args = [...d.Command.slice(2), "--control-ipc", "--supervised"];
      const child = launch(fileURLToPath(new URL("../src/cli.js", import.meta.url)), args,
        { env, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
      children.push({ child, done: new Promise(resolve => child.once("close", resolve)) });
      child.on("error", abort).once("exit", abort).once("disconnect", abort);
      const [pin] = await once(child, "message", {
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(30000)])
      });
      if (pin?.role !== d.Name || pin.origin !== d.Url || Object.values(pins).some(p => p.token === pin.token)) throw failed();
      localClient(d.Name === "relay" || d.Name === "unified" ? d.Name : "agent", d.Url, pin);
      pins[d.Name] = pin;
    }
    if (stop.signal.aborted) throw failed();
    for (const role of roles) console.log(role, pins[role].origin);
    if (privateConsole(mode)) {
      console.log("Only on a private unrecorded console type show followed by a role. Type stop to end.");
      input = createInterface({ input: process.stdin });
      input.on("close", abort);
      input.on("line", line => {
        if (line === "stop") return abort();
        const role = /^show (sender|receiver|unified)$/.exec(line)?.[1];
        if (role && !stop.signal.aborted && privateConsole(mode)) {
          process.stdout.write(role + "\n" + pins[role].token + "\n");
        }
      });
    } else console.log("Tokens hidden. No verified interactive display.");
    await once(stop.signal, "abort");
    if (!signal.aborted && children.some(({ child }) => !child.connected)) throw failed();
  } catch {
    throw failed();
  } finally {
    signal.removeEventListener("abort", abort);
    input?.close();
    for (const { child } of children.reverse()) {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    await Promise.all(children.map(entry => entry.done));
  }
}

if (import.meta.main) {
  const stop = new AbortController();
  for (const event of ["SIGINT", "SIGTERM"]) process.on(event, () => stop.abort());
  try {
    const definitions = JSON.parse(Buffer.from(process.argv[2], "base64").toString("utf8"));
    await supervise(definitions, process.argv[3], stop.signal);
  } catch {
    console.error("Could not maintain the owned local stack.");
    process.exitCode = 1;
  }
}
