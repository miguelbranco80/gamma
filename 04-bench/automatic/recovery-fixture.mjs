// Mutate a disposable copy only. Always execute the real build of the supplied program.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { invoke } from "./bare.mjs";

const root = resolve(import.meta.dirname, "../..");
export const gamma = join(root, "compiler/bin/gamma");

export function copyRuntimeAndCli(dir) {
  for (const path of ["compiler/bin", "compiler/tlc.mjs", "runtime/src"])
    cpSync(join(root,path), join(dir,path), { recursive: true });
}

export function fixture(t, text) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-probe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "app.gamma"), text);
  const original = new Map();
  copyRuntimeAndCli(dir);
  function mutate(path, from, to) {
    const file = join(dir, path);
    if (!original.has(file)) original.set(file, readFileSync(file, "utf8"));
    const code = original.get(file);
    assert.equal(code.split(from).length, 2, from);
    writeFileSync(file, code.replace(from, to));
  }
  function run(error) {
    const result = invoke(dir, process.execPath, ["compiler/bin/recover.mjs", gamma, "app.gamma", "--json"]);
    assert.equal(result.status, error ? 1 : 0, result.stderr + result.stdout.slice(-420));
    const r = JSON.parse(result.stdout);
    if (error) {
      assert.equal(r.status, "failed");
      assert.match(r.message, error);
    } else assert.equal(r.status, "sampled", r.message);
    return r;
  }
  return { dir, mutate, run };
}
