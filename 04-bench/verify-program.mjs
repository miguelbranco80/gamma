// Verify a fresh program through the public command and load the same source as a SQLite machine.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const gamma = resolve(import.meta.dirname, "../compiler/bin/gamma");
export function project(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-verify-program-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "app.gamma");
  let n = 0;
  function run(...args) {
    const p = spawnSync(gamma, args, { encoding: "utf8", timeout: 60000 });
    assert.ifError(p.error);
    return p;
  }
  function verify(program, policy, expected, ...options) {
    writeFileSync(input, program);
    const owner = join(dir, "owner.policy");
    if (policy) writeFileSync(owner, policy);
    const out = join(dir, "check-" + ++n);
    const p = run("verify", input, ...(policy ? ["--policy", owner] : []), ...options, "--json", "--out", out);
    assert.match(p.stdout, /^\{/, p.stderr);
    const report = JSON.parse(p.stdout);
    assert.equal(report.status, expected, JSON.stringify(report.diagnostics));
    assert.equal(p.status, expected === "bounded" ? 0 : 1);
    return { report, out };
  }
  async function build() {
    const binding = join(dir, "model-" + n + ".ts");
    const p = run("build", input, binding, "--runtime-import", import.meta.resolve("@gamma/runtime"));
    assert.equal(p.status, 0, p.stderr);
    return import(pathToFileURL(binding).href);
  }
  return { verify, build, dir };
}
