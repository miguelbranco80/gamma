import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { guardEvidence } from "../../../compiler/bin/model/guard-evidence.mjs";

const gamma = resolve(import.meta.dirname, "../../../compiler/bin/gamma");
const payout = resolve(import.meta.dirname, "../../exp2-payout");
const path = join(payout, "payout.gamma");
const source = readFileSync(path, "utf8");

function bank(t, expression, helper = "") {
  const dir = mkdtempSync(join(tmpdir(), "gamma-text-guard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(join(payout, "approval.gamma"), join(dir, "approval.gamma"));
  const file = join(dir, "payout.gamma");
  writeFileSync(file, source.replaceAll('bank_key == "payout:" + req', "bank_key == " + expression)
    .replace("external Host {", helper + "\nexternal Host {"));
  return file;
}

async function compare(files, status) {
  const result = await guardEvidence(gamma, files);
  assert.equal(result.status, status, JSON.stringify(result));
  assert.equal(result.checks.length, 6);
  assert.ok(result.checks.filter(r => r.operation.startsWith("Checks.")).every(r => r.status === "equal"));
  const bank = result.checks.filter(r => r.operation.startsWith("Bank."));
  assert.equal(bank.length, 2);
  return bank;
}

test("all six retained Payout requests, including helper extraction with solver-like names", async t => {
  const extracted = bank(t, "lookup_key(req)",
    'fn lookup_key(x0: RequestId) -> String { let t0 = "payout:" + x0 t0 }');
  const rows = await compare([path, extracted], "equal");
  for (const r of rows) {
    assert.deepEqual(r.answers, { common: "sat", lost: "unsat", added: "unsat" });
    assert.equal(r.abstractJoins, 2);
    assert.equal(r.common.request.key, "payout:" + r.common.context.req);
  }
});

test("changing only a key helper literal rejects the old key on payment and lookup", async t => {
  const prefix = s => bank(t, "lookup_key(req)", 'fn lookup_key(t0: RequestId) -> String { "' + s + '" + t0 }');
  const rows = await compare([prefix("payout:"), prefix("payout-v2:")], "loss");
  for (const r of rows) {
    assert.deepEqual(r.answers, { common: "unsat", lost: "sat", added: "sat" });
    assert.equal(r.lost.request.key, "payout:" + r.lost.context.req);
    assert.equal(r.lost.after.error, "ContractError");
    assert.equal(r.added.request.key, "payout-v2:" + r.added.context.req);
  }
});

test("preserve evaluation grouping and allow equal text with different splits", async t => {
  const grouped = await compare([bank(t, '("payout:" + req) + ":ledger"'),
    bank(t, '"payout:" + (req + ":ledger")')], "unverified");
  const split = await compare([bank(t, '"a" + "bc"'), bank(t, '"ab" + "c"')], "unverified");
  for (const r of [...grouped, ...split]) {
    // Different boundaries have independent success conditions. A possible
    // mismatch in that abstraction must not become a reported failure.
    assert.equal(r.answers.common, "sat");
    assert.equal(r.answers.lost, "sat");
    assert.equal(r.status, "unverified");
    assert.ok(r.unreplayed.includes("lost"));
    assert.equal(r.lost, undefined);
  }
  for (const r of split) assert.equal(r.common.request.key, "abc");
});
