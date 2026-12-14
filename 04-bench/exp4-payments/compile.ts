// Compile isolated fixtures through the CLI. Keep generated code and source
// together in the caller's scratch directory so diagnostics are replayable.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

interface Sources {
  "payout": typeof import("./generated/payout.ts");
  "payout-v2": typeof import("./generated/payout-v2.ts");
  "writer": typeof import("./generated/writer.ts");
}

export type Edit = readonly [before: string, after: string];

export function replaceOnce(text: string, [before, after]: Edit) {
  if (before === after || text.split(before).length !== 2) throw new Error("Inapplicable control edit: " + before);
  return text.replace(before, () => after);
}

export async function compile<T extends keyof Sources>(dir: string, name: T, edit?: Edit, control?: Edit): Promise<Sources[T]> {
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(import.meta.dirname, "protocol.gamma"), join(dir, "protocol.gamma"));
  const source = name + ".gamma";
  const raw = readFileSync(join(import.meta.dirname, source), "utf8");
  const edited = edit ? replaceOnce(raw, edit) : raw;
  writeFileSync(join(dir, source), control ? replaceOnce(edited, control) : edited);
  const output = name + ".ts";
  const result = spawnSync(join(import.meta.dirname, "../../compiler/bin/gamma"),
    ["build", source, output, "--runtime-import", import.meta.resolve("@gamma/runtime")],
    { cwd: dir, encoding: "utf8", timeout: 10000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
  return import(pathToFileURL(join(dir, output)).href);
}
