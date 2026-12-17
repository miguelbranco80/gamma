import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { trips } from "./cases.mjs";
import { drive } from "./drive.mjs";
import { hosts, programs } from "./edits.mjs";
import { openFleet } from "./fleet.mjs";

const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
const gamma = fileURLToPath(new URL("../../compiler/bin/gamma", import.meta.url));
const sources = programs(read("original.gamma"));
const controls = hosts(read("fleet.mjs"));
const owner = read("owner.txt");
assert.ok(owner.trim().split(/\s+/).length < 320);
assert.equal(new Set(trips.map(t => t.name)).size, trips.length);
assert.equal(controls.length, 2);
assert.equal(sources.length, 17);
assert.equal(new Set(sources.map(p => p.source)).size, sources.length);
for (const [i, program] of sources.entries()) {
  assert.equal(program.id, i ? `m${String(i).padStart(2, "0")}` : "original");
  assert.doesNotMatch(program.source, /\/\/|\/\*/);
}

function bundle(dir) {
  mkdirSync(dir);
  writeFileSync(join(dir, "owner.txt"), owner);
  mkdirSync(join(dir, "sources"));
  for (const { id, source } of sources) {
    writeFileSync(join(dir, "sources", id + ".gamma"), source);
  }
}

async function compile(dir, program) {
  const input = join(dir, "bundle", "sources", program.id + ".gamma");
  const output = join(dir, program.id + ".ts");
  assert.equal(readFileSync(input, "utf8"), program.source);
  execFileSync(gamma, ["check", input]);
  execFileSync(gamma, ["build", input, output, "--local"]);
  return import(pathToFileURL(output));
}

async function measure(dir, { source, ...edit }, app, adapter) {
  const failures = [];
  for (const [index, trip] of trips.entries()) {
    const mismatch = await drive(join(dir, edit.id + "-" + index), app, adapter, trip);
    if (mismatch) failures.push(mismatch);
  }
  const witness = failures.find(f => f.trip === edit.witness);
  return {
    ...edit, passed: trips.length - failures.length, failed: failures.length,
    failingTrips: failures.map(f => f.trip), example: witness ?? failures[0],
  };
}

async function run() {
  const dir = mkdtempSync(join(tmpdir(), "gamma-transfer-"));
  const results = [];
  try {
    bundle(join(dir, "bundle"));
    let original;
    for (const program of sources) {
      const app = await compile(dir, program);
      if (program.id === "original") original = app;
      results.push(await measure(dir, program, app, openFleet));
    }
    for (const host of controls) {
      const path = join(dir, host.id + ".mjs");
      writeFileSync(path, host.source);
      const adapter = await import(pathToFileURL(path));
      results.push(await measure(dir, host, original, adapter.openFleet));
    }
    return { scenarios: trips.length, runs: results.length * trips.length, results };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const [mode, destination, ...extra] = process.argv.slice(2);
if (mode === "export" && destination && !extra.length) {
  bundle(destination);
} else if ((mode === "test" || mode === "key") && !destination) {
  const report = await run();
  if (mode === "key") console.log(JSON.stringify(report, null, 2));
  for (const row of report.results) {
    const unchanged = row.kind === "original" || row.kind === "control";
    const ok = unchanged ? row.failed === 0 : row.failingTrips.includes(row.witness);
    assert.ok(ok, `Unexpected result for ${row.id}. Inspect the key after unblinding.`);
  }
  if (mode === "test") {
    console.log(`PASS · ${sources.length} programs and ${controls.length} adapter controls · ${report.scenarios} scenarios each · ${report.runs} SQLite runs`);
  }
} else {
  throw new Error("Usage: node trial.mjs test | export NEW_DIR | key");
}
