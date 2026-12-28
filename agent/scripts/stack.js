import { realpathSync } from "node:fs";
import { fork } from "node:child_process";
import { createServer } from "node:net";
import { validSecret } from "../src/api/session.js";
import { emitKeypressEvents } from "node:readline";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { localClient } from "../src/api/listeners.js";

const roles = ["sender", "receiver", "relay", "unified"];
const commands = ["serve", "serve", "serve-relay", "serve-unified"];

// No credential display, even on an interactive console.
export function privateConsole(mode) {
  return mode === "windows" && !!(process.stdin.isTTY && process.stdout.isTTY &&
    process.stderr.isTTY && process.stdin.readable && process.stdin.setRawMode);
}

async function prompt(mode, signal) {
  if (!privateConsole(mode)) return undefined;
  const input = process.stdin;
  const wasRaw = input.isRaw;
  const chars = [];
  input.setRawMode(true);
  try {
    emitKeypressEvents(input);
    console.log("Enter a fresh password-manager secret for all consoles (20–128 characters, max 128 UTF-8 bytes). Input hidden.");
    return await new Promise((resolve, reject) => {
      function finish(value) {
        input.off("keypress", keypress).off("end", cancel).off("error", cancel);
        signal.removeEventListener("abort", cancel);
        if (validSecret(value)) resolve(value);
        else reject(Error("Invalid launch input"));
      }
      const cancel = () => finish();
      let invalid = false;
      function keypress(text, key) {
        if (key?.name === "return" || key?.name === "enter") return finish(invalid ? undefined : chars.join(""));
        if (key?.name === "backspace") return void chars.pop();
        if (key?.ctrl && key.name === "c") return cancel();
        if (!text || key?.ctrl || key?.meta || chars.length >= 128) {
          invalid = true;
          return;
        }
        chars.push(text);
      }
      input.on("keypress", keypress).once("end", cancel).once("error", cancel);
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    });
  } finally {
    chars.fill("");
    input.pause();
    input.setRawMode(wasRaw);
  }
}

// Definitions contain only nonsecret CLI arguments. Authentication comes from
// each newly forked process, never from a probe, PID file or existing listener.
export async function supervise(definitions, mode, signal, launch = fork, ask = prompt) {
  const children = [];
  const pins = {};
  const stop = new AbortController();
  const abort = () => stop.abort();
  const failed = () => Error("Stack unavailable");
  signal.addEventListener("abort", abort, { once: true });
  let secret;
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
    secret = await ask(mode, signal);
    if (secret !== undefined && !validSecret(secret)) throw failed();
    for (const d of definitions) {
      if (signal.aborted || stop.signal.aborted) throw failed();
      const env = { ...process.env };
      for (const key of Object.keys(env)) {
        if (/^ESP_.*(TOKEN|ORIGIN|CODE)$/i.test(key) || /^NODE_(OPTIONS|DEBUG|V8_COVERAGE)$/i.test(key)) delete env[key];
      }
      const args = [...d.Command.slice(2), "--control-ipc", "--supervised"];
      const login = !!secret && d.Name !== "relay";
      if (login) args.push("--login-stdin");
      const child = launch(fileURLToPath(new URL("../src/cli.js", import.meta.url)), args,
        { env, execArgv: [], windowsHide: true, stdio: [login ? "pipe" : "ignore", "ignore", "ignore", "ipc"] });
      children.push({ child, done: new Promise(resolve => child.once("close", resolve)) });
      child.on("error", abort).once("exit", abort).once("disconnect", abort);
      if (login) {
        const frame = Buffer.alloc(2 + Buffer.byteLength(secret));
        frame.writeUInt16BE(frame.length - 2);
        frame.write(secret, 2);
        child.stdin.on("error", abort).end(frame, () => frame.fill(0));
      }
      if (d.Name === "unified") child.send({ credentials: pins }, error => {
        if (error) abort();
      });
      const [pin] = await once(child, "message", {
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(30000)])
      });
      if (pin?.role !== d.Name || pin.origin !== d.Url || Object.values(pins).some(p => p.token === pin.token)) throw failed();
      localClient(d.Name === "relay" || d.Name === "unified" ? d.Name : "agent", d.Url, pin);
      pins[d.Name] = pin;
    }
    if (stop.signal.aborted) throw failed();
    for (const role of roles) console.log(role, pins[role].origin);
    console.log(secret ? "Sign in with the launch secret." : "Service only. Browser login disabled.");
    secret = undefined;
    await once(stop.signal, "abort");
    if (!signal.aborted && children.some(({ child }) => !child.connected)) throw failed();
  } catch {
    throw failed();
  } finally {
    signal.removeEventListener("abort", abort);
    secret = undefined;
    for (const { child } of children.reverse()) {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    await Promise.all(children.map(entry => entry.done));
  }
}

function isEntry() {
  if (import.meta.main !== undefined) return import.meta.main;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

const [major, minor] = process.versions.node.split(".").map(Number);
const direct = isEntry();
if (direct && !(major > 24 || (major === 24 && minor >= 2))) {
  console.error("Node.js 24.2.0 or newer is required. Run with a supported node executable.");
  process.exitCode = 1;
} else if (direct) {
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
