import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
test("both consoles include masked manual entry and logout", () => {
  for (const folder of ["ui", "unified-ui"]) {
    const html = read(folder + "/index.html");
    assert(html.includes('type="password"') && html.includes('id="logout"'));
  }
});
