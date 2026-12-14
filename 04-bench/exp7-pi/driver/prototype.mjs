// Isolate the effect of suppressing a wake in a disposable runtime copy.
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function missRelease(dir) {
  const src = join(dir, "runtime");
  cpSync(resolve(import.meta.dirname, "../../../runtime/src"), src, { recursive: true });
  const file = join(src, "execution.ts");
  const code = readFileSync(file, "utf8");
  assert.equal(code.split("changed(store);").length, 2);
  writeFileSync(file, code.replace("changed(store);", ""));
}

// Link the same generated module to the private runtime without changing its code.
export async function relink(file) {
  const source = readFileSync(file, "utf8");
  const patched = source.replace(/from "[^"]*runtime\/src\/index\.ts";/, 'from "./runtime/index.ts";');
  assert.notEqual(patched, source);
  const copy = file.replace(/\.ts$/, "-variant.ts");
  writeFileSync(copy, patched);
  return import(copy);
}
