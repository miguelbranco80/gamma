import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const gamma = resolve(import.meta.dirname, "../compiler/bin/gamma");
const intro = join(import.meta.dirname, "exp2-payout/intro");
const contract = join(intro, "payout.outcomes.json");
const read = path => readFileSync(path, "utf8");
const json = path => JSON.parse(read(path));
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma owner's outcomes "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function run(args, status, env = process.env) {
  const p = spawnSync(gamma, [...args, "--json"], { encoding: "utf8", timeout: 90000, env });
  assert.ifError(p.error);
  assert.equal(p.status, status, p.stdout + p.stderr);
  return JSON.parse(p.stdout);
}

test("audit exits distinguish matched, contradicted, inconclusive and malformed evidence", t => {
  const file = join(temp(t), "log.json");
  const h = json(join(intro, "history.json"));
  const audit = status => {
    writeFileSync(file, JSON.stringify(h));
    return run(["audit", contract, file, "--require", "Outcome_Payment"], status);
  };
  assert.equal(audit(0).status, "matched");
  h.statement.entries[0].body.id = "other";
  assert.equal(audit(1).problems[0].reason, "wrong-request");
  h.statement.entries.push(structuredClone(h.statement.entries[0]));
  assert.ok(audit(1).problems.some(p => p.reason === "duplicate-commit"));
  h.statement.entries = [];
  h.statement.complete = false;
  assert.equal(audit(2).status, "inconclusive");
  h.orders = [];
  assert.equal(audit(3).status, "invalid");
  assert.match(run(["audit", contract, file, "--require", "Outcome_Other"], 3).message, /required/);
});
