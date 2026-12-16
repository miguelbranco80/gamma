// Check in an empty directory with no contracts, examples, policy or companion.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(process.env.GAMMA_CORPUS ?? join(import.meta.dirname, "../.."));
const files = [
  "exp1-scheduler/scheduler",
  "exp2-payout/approval", "exp2-payout/payout", "exp2-payout/intro/payout", "exp2-payout/intro/review",
  "exp2-payout/tests/fixtures/drain", "exp2-payout/tests/fixtures/transfer",
  "exp4-payments/payout", "exp4-payments/payout-v2", "exp4-payments/protocol", "exp4-payments/writer",
  "exp5-publish/protocol", "exp5-publish/indexer", "exp5-publish/publish",
  ...["appointments", "files", "library", "print", "repairs", "rooms"].map(n => "exp6-first-use/" + n + "/main"),
  "exp7-pi/driver/deadline", "exp7-pi/driver/parallel", "exp7-pi/proposal", "exp7-pi/wake",
].map(n => "04-bench/" + n).concat(["compiler/starter/machine/main", "compiler/starter/main"]);

export function stripped(file) {
  const source = readFileSync(join(root, file), "utf8");
  // This is a fixture transformation, not a parser. Every block in this
  // corpus ends with a brace in column zero. Preserve following public views.
  const text = source.replace(/^contract \{[^\n]*\n[^]*?^\}[ \t]*$/gm, match => match.replace(/[^\n]/g, ""));
  assert.doesNotMatch(text, /^\s*contract\b/m, file);
  assert.equal((source.match(/^view\b/gm) ?? []).length, (text.match(/^view\b/gm) ?? []).length);
  return text;
}

export function corpus(out) {
  mkdirSync(out);
  return files.map(name => {
    const file = name + ".gamma";
    const text = stripped(file);
    mkdirSync(dirname(join(out, file)), { recursive: true });
    writeFileSync(join(out, file), text);
    return { file, executable: /^(machine|task) /m.test(text), sha256: createHash("sha256").update(text).digest("hex") };
  });
}

export function invoke(out, bin, args) {
  const p = spawnSync(bin, args, { cwd: out, encoding: "utf8", timeout: 90000, maxBuffer: 8 * 1024 * 1024 });
  assert.ifError(p.error);
  assert.ok(p.status === 0 || p.status === 1, p.stderr + p.stdout);
  return p;
}

function baseline(out, bin) {
  const rows = corpus(out);
  for (const entry of rows) {
    const p = invoke(out, bin, ["check", entry.file]);
    assert.equal(p.status, 0, p.stderr);
    if (!entry.executable) continue;
    const v = invoke(out, bin, ["verify", entry.file, "--json"]);
    const report = JSON.parse(v.stdout);
    entry.status = report.status;
    entry.codes = report.diagnostics.map(d => d.code);
    assert.equal(v.status, 1, entry.file);
    assert.ok(entry.codes.includes("E0805"), entry.file);
    assert.equal(report.distinctStates, null);
    console.log(entry.file, entry.codes.join(","));
  }
  writeFileSync(join(out, "baseline.json"), JSON.stringify(rows, null, 2) + "\n");
  console.log(rows.length, "valid sources,", rows.filter(x => x.executable).length, "executables without a requested property");
}

if (resolve(process.argv[1]) === resolve(import.meta.filename)) {
  assert.equal(process.argv.length, 4, "usage: node bare.mjs NEW_DIR BASELINE_CLI");
  baseline(resolve(process.argv[2]), resolve(process.argv[3]));
}
