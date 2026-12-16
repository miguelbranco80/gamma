// All programs are copied without contracts, owner examples or policies.
// Vary data flow independently of control flow and inspect actual commands.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripped, invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const payments = "04-bench/exp4-payments/";
const checks = "04-bench/exp2-payout/";

function study(t, source, failure) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-origins-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "trial.gamma");
  writeFileSync(file, source);
  for (const [name, root] of [["protocol", payments], ["approval", checks]]) {
    writeFileSync(join(dir, name + ".gamma"), stripped(root + name + ".gamma"));
  }
  const verify = invoke(dir, gamma, ["verify", file, "--automatic", "--json"]);
  const report = JSON.parse(verify.stdout);
  assert.equal(verify.status, failure ? 1 : 0, verify.stdout + verify.stderr);
  if (failure) {
    assert.ok(report.diagnostics.some(d => d.code === failure), verify.stdout);
    assert.ok(!report.automatic);
  } else assert.equal(report.automatic.omittedContractItems, 0);
  const { fields, equal, truncated } = report.requestSources;
  assert.equal(truncated, false);
  const field = name => fields.find(f => f.name === name);
  for (const names of equal) {
    assert.ok(names.length > 1);
    for (const key of names) {
      assert.ok(field(key).stable && field(key).term);
      assert.deepEqual(field(key).term, field(names[0]).term);
    }
  }
  return { dir, file, field, fields, releases: report.requestSources.releases, same: (...names) => equal.some(g => names.every(n => g.includes(n))) };
}

function changed(old, next, path) {
  const out = invoke(old.dir, gamma, ["compare", old.file, next.file, "--json"]);
  assert.equal(out.status, 1, out.stdout);
  const { change } = JSON.parse(out.stdout);
  assert.equal(change.replayed, true);
  assert.equal(change.path, path);
}

test("approval, post, lookup and durable receipt refer to one computed order", t => {
  const text = stripped(payments + "payout-v2.gamma");
  const a = study(t, text);
  assert.ok(a.same("Approvals.check.order", "Bank.post.order", "Bank.lookup.order", "Ledger.record.item.payment"));
  assert.deepEqual(a.field("Bank.post.order.fee").term, ["/",["arg","gross"],["int",100]]);
  assert.deepEqual(a.field("Bank.post.permit").copyFrom, [["input","Approvals.check::Granted"]]);
  assert.equal(a.field("Bank.post.permit").stable, false);
  const posted = a.field("Ledger.record.item.posting");
  assert.deepEqual(posted.copyFrom, [["input","Bank.lookup::Found"],["input","Bank.post::Posted"]]);
  assert.equal(posted.term, null);
  assert.equal(a.field("Ledger.record.item").stable, false);
  // Swapping two Strings is perfectly well typed. A common field
  // remains valid but cannot imply equality of the entire record.
  const b = study(t, text.replace("payment(operation, payee, currency, gross), authorization",
    "payment(payee, operation, currency, gross), authorization"));
  assert.ok(b.same("Approvals.check.order.gross","Bank.post.order.gross"));
  assert.ok(!b.same("Approvals.check.order","Bank.post.order"));
  assert.deepEqual(b.field("Bank.post.order.operation").copyFrom, [["arg","payee"]]);
  changed(a, b, "pending[0].payload.order.operation");

  const c = study(t, text.replace("gross), authorization,", "gross), payee,"));
  assert.deepEqual(c.field("Bank.post.permit").term, ["arg","payee"]);
  assert.ok(c.same("Bank.post.order", "Approvals.check.order"));
  changed(a, c, "pending[0].payload.permit");
});

test("changing only the retry key invalidates a fact across sends", t => {
  const text = stripped(checks + "payout.gamma");
  const key = "Bank.bank_payout.key";
  const a = study(t, text);
  assert.ok(a.same(key, "Bank.bank_lookup.key"));
  assert.equal(a.field(key).lines.length, 2);
  const b = study(t, text.replace("amount, p.key, timeout:", 'amount, p.key + ":retry", timeout:'));
  assert.equal(b.field(key).stable, false);
  assert.equal(b.field(key).term, null);
  assert.ok(!b.same(key, "Bank.bank_lookup.key"));
  assert.ok(b.same("Bank.bank_payout.amount", "Checks.run_budget.amount"));
});

test("matching field names and matching input kinds are insufficient for equality", t => {
  const s = stripped("04-bench/exp1-scheduler/scheduler.gamma").replaceAll("closes ChildHandle(child_id)", "closes ChildHandle");
  const a = study(t, s);
  const cancel = "ChildRuntime.cancel_child.childId";
  assert.ok(a.same(cancel, "ChildRuntime.run_child.childId"));
  const b = study(t, s.replace("cancel_child(task_id, r.child.child_id", "cancel_child(task_id, task_id"));
  assert.ok(!b.same(cancel, "ChildRuntime.run_child.childId"));
  const link = { field: "child_id", argument: "child_id", guarded: false };
  assert.equal(a.releases.length, 4);
  for (const r of a.releases) assert.deepEqual(r.links, [link]);
  assert.deepEqual(b.releases.filter(r => !r.links.length).map(r => r.reply), ["ChildRuntime.cancel_child::Drained"]);
  assert.deepEqual(b.field(cancel).copyFrom, [["arg","childId"],["arg","taskId"]]);
  const c = study(t, `module Repeat
version 1
event { Read(String) }
external API { send readonly get(left: String, right: String, timeout: Duration) -> OkRead | TimedOut }
states v1 { Empty Full(String) Sending }
machine Repeat() uses API {
  init() => enter Empty
  state Empty { on Read(v) => enter Full(v) }
  state Full(older) {
    on Read(later) => { send API.get(older, later, timeout: 1s) enter Sending }
  }
  state Sending { ignore Read on API.get::{OkRead | TimedOut} => enter Empty }
}`);
  assert.deepEqual(c.field("API.get.left").copyFrom, c.field("API.get.right").copyFrom);
  assert.ok(!c.same("API.get.left", "API.get.right"));
  assert.equal(c.field("API.get.left").stable, false);
});

test("a refusal to collapse two attempts never implies a control proof", t => {
  const s = stripped(checks + "intro/payout.gamma").replace("    enter Paying",
    "    send Bank.pay(id, cents, timeout: 5s)\n    enter Paying");
  const a = study(t, s, "E0804");
  assert.ok(a.same("Bank.lookup.id", "Bank.pay.id"));
  assert.equal(a.field("Bank.pay.id").lines.length, 2);
});

test("a nested field sorted first cannot hide an equal top-level request argument", t => {
  const example = study(t, `module Hidden
version 1
type Order { id: String }
external Sink { send readonly save(order: Order, reference: String, timeout: Duration) -> Saved | TimedOut }
states v1 { Sending terminal Done }
machine Trial(id: String) uses Sink {
  init() => { send Sink.save(Order { id: id }, id, timeout: 5s) enter Sending }
  state Sending { on Sink.save::{Saved | TimedOut} => enter Done }
}`);
  assert.ok(example.same("Sink.save.order.id", "Sink.save.reference"));
  const text = invoke(example.dir, gamma, ["verify", example.file, "--automatic"]);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Sink\.save\.order\.id = Sink\.save\.reference = arg\.id/);
});

test("equality found from the code and an explicit delivery guard are separate facts", t => {
  const plain = stripped(checks + "tests/fixtures/drain.gamma").replace("closes Check(id)", "closes Check");
  const renamed = plain.replace("cancel(id: String", "cancel(subject: String");
  const a = study(t, renamed);
  const b = study(t, renamed.replace("closes Check", "closes Check(id: subject)"));
  for (const [job, guarded] of [[a, false], [b, true]]) {
    assert.equal(job.releases.length, 1);
    const [r] = job.releases;
    assert.equal(r.resource, "Check");
    assert.equal(r.reply, "Compliance.cancel::Drained");
    assert.deepEqual(r.links, [{ field: "id", argument: "subject", guarded }]);
  }
  const drift = study(t, renamed.replace("cancel(d.job.id,", 'cancel("other",'));
  assert.deepEqual(drift.releases[0].links, []);
});
