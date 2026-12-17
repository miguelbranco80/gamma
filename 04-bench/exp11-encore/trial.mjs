import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { candidates } from "./variants.mjs";

const read = name => readFileSync(join(import.meta.dirname, name), "utf8");
const original = read("original.gamma"), host = read("playlist.mjs");
const all = candidates(original, host);
const edits = all.filter(c => c.kind !== "host");
const sources = new Map([["original.gamma", original], ...edits.map(c => [c.id + ".gamma", c.source])]);
assert.equal(sources.size, 17);
assert.equal(new Set(sources.values()).size, sources.size);
assert.equal(all.length, 18);

const digest = files => createHash("sha256").update(JSON.stringify([...files])).digest("hex");
const blind = new Map([["owner.txt", read("owner.txt")], ...sources]);

function exportBundle(dir) {
  mkdirSync(dir, { recursive: true });
  assert.equal(readdirSync(dir).length, 0, "Export directory must be empty");
  const folder = join(dir, "sources");
  mkdirSync(folder);
  writeFileSync(join(dir, "owner.txt"), read("owner.txt"), { flag: "wx" });
  for (const [file, source] of sources) writeFileSync(join(folder, file), source, { flag: "wx" });
  console.log("Wrote owner.txt and 17 files in sources/");
}

async function run(withKey) {
  const { assess } = await import("./owner.mjs");
  const gamma = process.env.GAMMA || "gamma";
  const temp = mkdtempSync(join(import.meta.dirname, ".encore-"));
  const key = [];
  let runs = 0;
  try {
    const bindings = new Map();
    for (const [file, source] of sources) {
      const path = join(temp, file), out = path.replace(/\.gamma$/, ".ts");
      writeFileSync(path, source);
      execFileSync(gamma, ["check", path]);
      execFileSync(gamma, ["build", path, out, "--local"]);
      bindings.set(source, await import(pathToFileURL(out)));
    }
    const baseline = { id: "original", kind: "baseline", source: original, adapter: host };
    for (const item of [baseline, ...all]) {
      const path = join(temp, item.id + ".mjs");
      writeFileSync(path, item.adapter);
      const { playlist } = await import(pathToFileURL(path));
      const suite = policy => assess(temp, bindings.get(item.source), playlist, policy);
      const result = await suite("station");
      runs += result.count;
      const misses = result.failures.map(f => f.name);
      if (item.witness) {
        assert.ok(misses.includes(item.witness), item.id + " missed its required counterexample");
      } else if (misses.length) {
        throw result.failures[0].error;
      }
      if (["ten", "challenger"].includes(item.kind)) {
        const revised = await suite(item.kind);
        runs += revised.count;
        if (revised.failures.length) throw revised.failures[0].error;
      }
      if (item !== baseline) key.push([item.id, item.kind, item.description, item.witness ?? "-", misses.length]);
    }
    console.log("Checked and built 17 Gamma programs. Ran " + runs + " scenarios. All required failures and clean runs matched.");
    if (withKey) {
      console.log("id\tclass\tedit\trequired witness\tfailed station scenarios");
      for (const row of key) console.log(row.join("\t"));
    }
  } finally {
    rmSync(temp, { recursive: true });
  }
}

const [action, dir, extra] = process.argv.slice(2);
if (action === "export" && dir && !extra) exportBundle(dir);
else if ((action === "test" || action === "key") && !dir) await run(action === "key");
else throw new Error("Usage: node trial.mjs test | key | export EMPTY_DIRECTORY");
console.log("Bundle SHA-256", digest(blind));
console.log("Trial SHA-256", digest(new Map([...blind,
  ...["playlist.mjs", "variants.mjs", "owner.mjs", "trial.mjs"].map(name => [name, read(name)])])));
