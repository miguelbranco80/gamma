// Run the released binary against isolated .gamma files. The two readers
// get exactly the printed reports in a reproducible opaque order. Keep
// expected results, application labels and even filenames out of the room.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { subjects, corpusHash, digest } from "./subjects.mjs";

const frozen = JSON.parse(readFileSync(new URL("./freeze.json", import.meta.url)));
assert.equal(corpusHash, frozen.corpusSHA256);
assert.equal(process.argv.length, 4, "node readout.mjs single|pair NEW_DIRECTORY");
const [mode, output] = process.argv.slice(2);
assert.ok(["single", "pair"].includes(mode));
const pair = mode === "pair";
const gamma = resolve(process.env.GAMMA ?? join(import.meta.dirname, "../../compiler/bin/gamma"));
const runs = subjects.map(({ source, previous, id }) => ({
  code: digest(corpusHash + "|" + id).slice(0, 6), id, source, previous,
})).sort((a, b) => a.code < b.code ? -1 : 1);
assert.equal(new Set(runs.map(r => r.code)).size, subjects.length);
mkdirSync(output);
const bundle = [], keys = [];
for (const { code, id, source, previous } of runs) {
  const cwd = mkdtempSync(join(tmpdir(), "gamma-reader-"));
  try {
    writeFileSync(join(cwd, "app.gamma"), source);
    if (pair) writeFileSync(join(cwd, "previous.gamma"), previous);
    const args = pair ? ["previous.gamma", "app.gamma"] : ["app.gamma", "--recover"];
    const run = spawnSync(gamma, ["review", ...args, "--out", "audit"], {
      cwd, encoding: "utf8", timeout: 180000, maxBuffer: 16 * 1024 * 1024,
    });
    assert.ifError(run.error);
    assert.equal(run.signal, null);
    assert.ok([0,1,2].includes(run.status), run.stderr);
    const report = JSON.parse(readFileSync(join(cwd, "audit/report.json")));
    writeFileSync(join(output, code + ".json"), JSON.stringify({ exit: run.status, stderr: run.stderr, report }, null, 2) + "\n");
    bundle.push("### " + code + "\n" + run.stdout.trimEnd());
    keys.push({ code, id, sourceSHA256: digest(source), previousSHA256: digest(previous) });
    console.log(mode, keys.length, code);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}
writeFileSync(join(output, "read.txt"), bundle.join("\n\n") + "\n");
writeFileSync(join(output, "keys.json"), JSON.stringify(keys, null, 2) + "\n");
