import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compile, here } from "./build.mjs";
import { examples } from "./oracle.mjs";
import { failures } from "./run.mjs";

const read = file => readFileSync(join(here, file), "utf8");
const hash = source => createHash("sha256").update(source).digest("hex");

function change(source, { line, replacement, sha256 }) {
  const lines = source.split("\n");
  assert(line > 0 && line <= lines.length && !replacement.includes("\n"));
  assert.notEqual(lines[line - 1], replacement);
  lines[line - 1] = replacement;
  const changed = lines.join("\n");
  assert.equal(hash(changed), sha256);
  return changed;
}

function exportBlind(dir) {
  const original = read("original.gamma");
  const files = new Map([["original.gamma", original]]);
  for (const [id, edit] of Object.entries(candidates)) {
    assert.match(id, /^c[0-9a-f]{10}$/);
    files.set(id + ".gamma", change(original, edit));
  }
  assert.equal(new Set(files.values()).size, files.size);
  if (!existsSync(dir)) mkdirSync(dir);
  const existing = readdirSync(dir);
  if (existing.length) {
    assert.deepEqual(existing.sort(), [...files.keys()].sort(), "use a new directory");
    for (const [file, source] of files) assert.equal(hash(readFileSync(join(dir, file))), hash(source));
  } else {
    for (const [file, source] of files) writeFileSync(join(dir, file), source, { flag: "wx" });
  }
}

async function test(dir) {
  const base = await compile(join(dir, "original.gamma"));
  const mismatches = await failures(base);
  if (mismatches.size) throw mismatches.values().next().value;
  for (const [id, edit] of Object.entries(candidates)) {
    const errors = await failures(await compile(join(dir, id + ".gamma")));
    if (edit.intent === "equivalent") assert.equal(errors.size, 0, id);
    else assert(errors.has(edit.witness), id);
  }
  const host = join(dir, "host.mjs");
  writeFileSync(host, change(read("audio.mjs"), adapter));
  const { Audio } = await import(pathToFileURL(host));
  assert((await failures(base, Audio)).has(adapter.witness), "adapter fault escaped");
  console.log(`Owner checks passed for ${examples.length} examples, the original, ${Object.keys(candidates).length} candidates and a separate adapter fault.`);
}

for (const row of read("SHA256SUMS").trim().split("\n")) {
  const [expected, file] = row.split("  ");
  assert.equal(hash(read(file)), expected, file);
}
const { candidates, adapter } = JSON.parse(read("sealed/answers.json"));
const [command, destination] = process.argv.slice(2);
if (command === "export" && destination) {
  exportBlind(resolve(destination));
  console.log("Blinded Gamma sources ready.");
} else if (command === "test" && !destination) {
  const dir = mkdtempSync(join(here, ".trial-"));
  try {
    exportBlind(dir);
    await test(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else {
  throw new Error("Usage: node trial.mjs test | export <directory>");
}
