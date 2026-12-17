import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const here = import.meta.dirname;

export async function compile(source = join(here, "original.gamma")) {
  const dir = mkdtempSync(join(here, ".build-"));
  try {
    const out = join(dir, "meter.ts");
    execFileSync(join(here, "../../compiler/bin/gamma"), ["build", source, out]);
    return await import(pathToFileURL(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
