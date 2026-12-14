// Test a runtime change in a disposable copy, leaving generated decisions alone.
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

function edit(file, before, after) {
  const code = readFileSync(file, "utf8");
  assert.equal(code.split(before).length, 2, "Check prototype against the current source: " + before);
  writeFileSync(file, code.replace(before, after));
}

export function prototype(dir) {
  const src = join(dir, "runtime");
  cpSync(resolve(import.meta.dirname, "../../../runtime/src"), src, { recursive: true });
  const runner = join(src, "runner.ts");
  edit(runner, "  effects: RunnerEffects,\n", "  effects: RunnerEffects,\n  workChanged?: () => void,\n");
  edit(runner, "    for (const cmd of acc.emits)",
    "    if (acc.accepted && !acc.duplicate) workChanged?.();\n    for (const cmd of acc.emits)");
  edit(runner, "    // Keep ownership of the round", "    if (claims.length) workChanged?.();\n    // Keep ownership of the round");
  edit(join(src, "client.ts"), "  });\n\n  // Built-in", "  }, nudge);\n\n  // Built-in");
}

// Link the same generated module to the private runtime without changing its code.
export async function relink(file) {
  const source = readFileSync(file, "utf8");
  const patched = source.replace(/from "[^"]*runtime\/src\/index\.ts";/, 'from "./runtime/index.ts";');
  assert.notEqual(patched, source);
  const copy = file.replace(/\.ts$/, "-prototype.ts");
  writeFileSync(copy, patched);
  return import(copy);
}
