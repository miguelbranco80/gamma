import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sha } from "./archive.mjs";

const local = resolve(import.meta.dirname, "../../../tools/lean-4.22.0/bin/lean");
const binary = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const lean = binary.includes("/") ? resolve(binary) : binary;

export function audit(out, file, code, names, pin) {
  assert.ok(["Bounds.lean","Elapsed.lean"].includes(file));
  const version = spawnSync(lean, ["--short-version"], { encoding: "utf8", timeout: 10000 });
  assert.ifError(version.error);
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), "4.22.0", "expected Lean 4.22.0");
  assert.doesNotMatch(code, /\b(?:axiom|unsafe|sorry|native_decide|admit|assume)\b/);
  writeFileSync(join(out, file), code);
  const call = spawnSync(lean, ["-DwarningAsError=true", "-j1", file],
    { cwd: out, encoding: "utf8", timeout: 60000, maxBuffer: 1024 * 1024 });
  const log = call.stdout + call.stderr;
  writeFileSync(join(out, "lean.log"), log);
  assert.ifError(call.error);
  assert.equal(call.status, 0, "Lean rejected the certificate. See lean.log");
  assert.deepEqual(log.trim().split(/\r?\n/), names.map(n => "'" + n + "' does not depend on any axioms"),
    "unexpected axiom audit");
  return { lean: "4.22.0", source: sha(code), template: pin, axioms: [] };
}
