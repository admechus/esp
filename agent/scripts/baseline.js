import { spawnSync } from "node:child_process";
import { realpathSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { arch, platform, release, tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const agent = fileURLToPath(new URL("../", import.meta.url));
const identityProbe = `
  const { createAgentRuntime } = await import(process.argv[1]);
  const runtime = createAgentRuntime({ stateDir: process.cwd() });
  async function readKey() {
    const reply = await runtime.sendCommand("GET_PUBLIC_ID", {}, { mock: true });
    const key = reply.publicKeyBase64;
    if (reply.ok !== true || reply.algorithm !== "ES256" || typeof key !== "string" ||
        Buffer.from(key, "base64").length !== 65 || Buffer.from(key, "base64")[0] !== 4) {
      throw new Error("Invalid mock response");
    }
    return key;
  }
  console.log(JSON.stringify({ stable: (await readKey()) === (await readKey()) }));
`;

export function classify(id, child) {
  const unexpected = { category: "FAILED", unexpected: true };
  const simulated = { category: "SIMULATED" };
  if (child.error || child.signal) return unexpected;
  if (id === "make-envelope" && child.status === 1 && !child.stdout.trim() &&
      child.stderr.trim() === "SIGN_HASH failed: Unsupported command SIGN_HASH") {
    return { category: "FAILED", known: "SIGN_HASH unsupported" };
  }
  if (child.status !== 0) return unexpected;
  if (id === "syntax") return { category: "VERIFIED" };

  let data;
  try {
    data = JSON.parse(child.stdout);
  } catch {
    return unexpected;
  }
  if (id === "identity") {
    if (data?.stable === false) return { category: "FAILED", known: "GET_PUBLIC_ID key changed" };
    return data?.stable === true ? simulated : unexpected;
  }
  if (id === "make-envelope") {
    return data?.locallyVerified === true && data.kind === "signed-envelope" &&
      data.payload?.bodyBase64 === Buffer.from("esp01-synthetic").toString("base64") && data.signatureBase64 ? simulated : unexpected;
  }
  if (data?.ok !== true) return unexpected;
  if (id === "ping" && data.result === "PONG") return simulated;
  if (id === "info" && data.device === "mock-dongle" && data.transport === "mock") return simulated;
  if (id === "smoke" && data.suite === "transport-smoke" && Array.isArray(data.results)) {
    const passed = data.results.filter(r => r?.ok === true && typeof r.name === "string" && r.name.trim());
    const names = passed.map(r => r.name);
    if (data.results.length === 82 && new Set(names).size === 82) return { ...simulated, names };
    return { ...unexpected, total: data.results.length, passed: passed.length };
  }
  return unexpected;
}

export function exitStatus(checks) {
  if (checks.some(c => c.category === "FAILED" && !c.known)) return 1;
  return checks.some(c => c.known) ? 2 : 0;
}

function baseline(root) {
  const checks = [];
  const report = {
    timestamp: new Date().toISOString(), node: process.version,
    os: [platform(), release(), arch()].join(" "), checks,
    hardware: { category: "HARDWARE_PENDING", firmwareBuild: "not attempted" }
  };

  function run(id, command, executable, args, cwd, accept) {
    const start = performance.now();
    const env = { ...process.env, TMPDIR: cwd, TEMP: cwd, TMP: cwd };
    if (id === "smoke") env.NODE_USE_ENV_PROXY = "0";
    const child = spawnSync(executable, args, { cwd, env, encoding: "utf8", timeout: 120000 });
    const outcome = accept
      ? { category: !child.error && child.status === 0 && accept(child.stdout.trim()) ? "VERIFIED" : "FAILED" }
      : classify(id, child);
    checks.push({
      id, command, durationMs: Math.round(performance.now() - start),
      exit: child.status, signal: child.signal, error: child.error?.code, ...outcome
    });
    return outcome.category === "VERIFIED" ? child.stdout.trim() : null;
  }

  report.sha = run("sha", "git rev-parse HEAD", "git", ["rev-parse", "HEAD"], agent,
    value => /^[a-f0-9]{40}$/.test(value));
  const paths = ["src", "package.json", "scripts/baseline.js", "scripts/transport-smoke.js"];
  const status = ["status", "--porcelain", "--untracked-files=all", "--", ...paths];
  run("clean-inputs", "git " + status.join(" "), "git", status, agent, value => !value);
  const win = platform() === "win32";
  report.npm = run("npm", "npm --version", win ? "cmd.exe" : "npm",
    win ? ["/d", "/s", "/c", "npm --version"] : ["--version"], root,
    value => /^\d+\.\d+\.\d+$/.test(value));

  function node(id, command, args) {
    const cwd = join(root, String(checks.length));
    mkdirSync(cwd);
    run(id, command, process.execPath, args, cwd);
  }
  const sources = readdirSync(join(agent, "src"), { recursive: true })
    .filter(file => file.endsWith(".js")).sort();
  if (!sources.length) throw new Error("No sources");
  for (const file of sources) {
    node("syntax", "node --check src/" + file, ["--check", join(agent, "src", file)]);
  }
  node("smoke", "node scripts/transport-smoke.js", [join(agent, "scripts/transport-smoke.js")]);
  for (const id of ["ping", "info", "make-envelope"]) {
    const args = [id, "--mock", "--state-dir", "./state"];
    if (id === "make-envelope") args.push("esp01-synthetic");
    node(id, "node src/cli.js " + args.join(" "), [join(agent, "src/cli.js"), ...args]);
  }
  node("identity", "node --input-type=module -e <identityProbe> <agentRuntime URL>",
    ["--input-type=module", "-e", identityProbe, new URL("../src/runtime/agentRuntime.js", import.meta.url).href]);
  return report;
}

if (import.meta.main === undefined) throw new Error("Requires Node.js 24.2+");

if (import.meta.main) {
  const start = performance.now();
  let root;
  let report;
  try {
    const temp = realpathSync(tmpdir());
    const location = relative(join(agent, ".."), temp);
    if (!location || (!location.startsWith(".." + sep) && location !== ".." && !isAbsolute(location))) {
      throw new Error("Temporary storage must be outside the checkout");
    }
    root = mkdtempSync(join(temp, "esp01-"));
    report = baseline(root);
  } catch (error) {
    report = { checks: [{ id: "runner", category: "FAILED", error: error.code }] };
  } finally {
    try {
      if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      report.checks.push({ id: "cleanup", category: "FAILED", error: error.code });
    }
  }
  report.durationMs = Math.round(performance.now() - start);
  process.exitCode = report.exit = exitStatus(report.checks);
  console.log(JSON.stringify(report, null, 2));
}
