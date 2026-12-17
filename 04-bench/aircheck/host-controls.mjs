import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expected, histories } from "./histories.mjs";

const here = import.meta.dirname;
const gamma = resolve(process.env.GAMMA ?? join(here, "../../compiler/bin/gamma"));
const dir = mkdtempSync(join(here, ".controls-"));
const driver = readFileSync(join(here, "run.mjs"), "utf8");
const controls = [
  ["ON CONFLICT DO NOTHING", "ON CONFLICT DO UPDATE SET body=excluded.body", "cue already in use"],
  ["const value = get(cue);", "const value = get(cue.toUpperCase());", "lost acknowledgement and slow read"],
];
try {
  const binding = join(dir, "desk.ts");
  copyFileSync(join(here, "histories.mjs"), join(dir, "histories.mjs"));
  execFileSync(gamma, ["build", join(here, "desk.gamma"), binding, "--local"]);
  const normal = await import("./run.mjs");
  for (const [i, [from, to, name]] of controls.entries()) {
    const story = histories.find(h => h.name === name);
    const target = join(dir, "host-" + i + ".mjs");
    assert.equal(driver.split(from).length, 2);
    writeFileSync(target, driver.replace(from, to));
    const altered = await import(pathToFileURL(target));
    assert.deepEqual(await normal.observe(binding, story), expected(story));
    assert.notDeepEqual(await altered.observe(binding, story), expected(story));
  }
  console.log("Both host controls detected");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
