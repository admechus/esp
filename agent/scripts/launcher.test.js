import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const entry = fileURLToPath(new URL("./stack.js", import.meta.url));

function launch(version) {
  // Model older ESM loaders without installing another Node runtime.
  const preload = `
    import { registerHooks } from "node:module";
    Object.defineProperty(process.versions, "node", { value: "${version}" });
    registerHooks({ load(url, context, next) {
      const result = next(url, context);
      if (!url.endsWith("/stack.js")) return result;
      return { ...result, source: String(result.source).replaceAll("import.meta.main", "undefined") };
    } });
  `;
  const args = version ? ["--import", "data:text/javascript," + encodeURIComponent(preload)] : [];
  return spawnSync(process.execPath, [...args, entry, "invalid", "background"],
    { encoding: "utf8", timeout: 5000 });
}

test("unsupported direct launcher fails before plan processing without import.meta.main", () => {
  for (const version of ["20.11.0", "24.1.0"]) {
    const result = launch(version);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Node.js 24\.2\.0 or newer/);
    assert.equal(result.stdout, "");
  }
});

test("supported direct launcher rejects invalid plans without echoing arguments", () => {
  for (const version of [undefined, "24.2.0"]) {
    const result = launch(version);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), "Could not maintain the owned local stack.");
    assert.equal(result.stdout, "");
  }
});
