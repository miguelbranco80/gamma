import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { ownership } from "../../compiler/bin/model/ownership.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke } from "./bare.mjs";
import { observe, source, variants } from "./close-matrix.mjs";
import { gamma, inspect, twins } from "./ownership-cases.mjs";

const send = "send Rack.clear(y.label, timeout: 1s)";
const crossed = twins.replace("Ticket(label)", "Ticket")
  .replace("send Rack.clear(order, timeout: 1s)", `let x = Ticket { label: order }
    let y = Ticket { label: order }
    ${send}`)
  .replace("left: Ticket { label: order }, right: Ticket { label: order }", "left: x, right: y")
  .replace("stay Busy { left: s.right, right: s.left }", "stay Busy(s)");
const direct = crossed.replace("clear(y.label", "clear(x.label");
const fromLabel = [{ argument: "label", field: "label" }];

async function check(t, text, status) {
  const context = inspect(t, text, status);
  const result = await ownership(gamma, context.file, context.report);
  assert.equal(result.status, "sampled", result.error);
  assert.ok(!result.fieldSource.error, result.fieldSource.error);
  return { ...context, result, proof: context.sites[0].continuity, field: result.fieldSource };
}

test("a single possible close can differ from the handle that supplied the field, even with a key", async t => {
  for (const keyed of [false, true]) {
    const text = keyed ? crossed.replace("closes Ticket", "closes Ticket(label)") : crossed;
    const { file, dir, field, result, proof, releases: [release] } = await check(t, text);
    assert.deepEqual(release.links, [{ ...fromLabel[0], guarded: keyed }]);
    assert.deepEqual(release.risks, []);
    assert.equal(proof.status, "carried");
    assert.deepEqual(proof.fromHandle, []);
    assert.equal(result.choice, undefined);
    assert.equal(field.status, "replayed");
    const w = field.witness;
    assert.equal(w.restarted, true);
    assert.equal(w.guarded, keyed);
    assert.equal(w.command.attemptId, 1);
    assert.deepEqual(w.slots, [["value", "left"]]);
    assert.deepEqual(w.reads[0].slot, ["value", "right"]);
    assert.deepEqual(w.handle, w.reads[0].handle);
    assert.equal(w.handoff.claim.payload.label, w.reads[0].handle.label);
    assert.equal(w.handoff.claim.claimGen, w.trace.at(-1).event.claimGen);
    assert.equal(text.split("\n")[w.sendLine - 1].trim(), send);
    assert.match(field.message, /Rack.clear #1 was queued, Busy.right.label supplied request.label.*Ticket originally in Busy.left.*identical/);
    if (!keyed) {
      const run = invoke(dir, gamma, ["review", file]);
      assert.ok(run.stdout.includes(field.message), run.stdout);
      const summary = invoke(dir, gamma, ["review", file, "--brief"]);
      assert.match(summary.stdout, /Rack.clear #1 used Busy.right.label\. Its reply closed the handle from Busy.left\. All fields matched\./);
      const plain = await compile(gamma, file);
      assert.equal(plain.bindings.$fieldSources, undefined);
      assert.doesNotMatch(plain.bindings.twinMachine.init.toString(), /\$read|\$argument|\$fieldSources/);
    }
  }
});

test("a retry, a shadowed local, a helper copy and the actual selected branch", async t => {
  const retry = direct.replace("::TimedOut => stay Busy(s)", "::TimedOut => { send Rack.clear(s.right.label, timeout: 1s) stay Busy(s) }");
  const alias = crossed.replace(send, `let code = y.label
    let use_it = code
    let code = x.label
    send Rack.clear(use_it, timeout: 1s)`);
  const selected = crossed.replace("order: String)", "order: String, choose: Bool)")
    .replace("clear(y.label", "clear(if choose { x.label } else { y.label }");
  const mixed = selected.replace("choose { x.label }", "choose { order }");
  const pass = crossed.replace("external Rack", "fn pass(t: Ticket) -> Ticket { t }\nexternal Rack")
    .replace("left: x, right: y", "left: pass(x), right: pass(y)");
  const copied = crossed.replace("external Rack", "fn copy(id: String) -> Ticket { Ticket { label: id } }\nexternal Rack")
    .replace("let y = Ticket { label: order }", "let y = copy(x.label)");
  for (const text of [retry, alias, selected, mixed, pass, copied]) {
    const { proof, field } = await check(t, text);
    assert.deepEqual(proof.fromHandle, []);
    const w = field.witness;
    assert.ok(w, JSON.stringify(field));
    assert.equal(w.command.attemptId, text === retry ? 2 : 1);
    if (text === retry) assert.equal(w.trace[1].event.kind, "Rack.clear::TimedOut");
    if (text === alias) assert.ok(w.reads[0].line < w.sendLine);
    if (text === selected || text === mixed) assert.equal(w.trace[0].init.choose, false);
    assert.deepEqual(w.reads[0].slot, ["value", "right"]);
  }
  const rebuilt = pass.replace("{ t }", "{ let id = t.label t with { label: id } }");
  const plain = crossed.replace("external Rack", "type Note { label: String }\nexternal Rack")
    .replace("right: Ticket }", "right: Ticket, note: Note }").replace("right: y }", "right: y, note: a }")
    .replace(send, "let a = Note { label: order } send Rack.clear(a.label, timeout: 1s)");
  const shadow = alias.replace("clear(use_it", "clear(code");
  for (const text of [direct, shadow, rebuilt, plain]) {
    const { proof, field } = await check(t, text);
    assert.equal(field.witness, undefined);
    assert.equal(field.replays, 0);
    if (text === direct || text === shadow) assert.deepEqual(proof.fromHandle, fromLabel);
    if (text === plain || text === rebuilt) assert.equal(field.comparisons, 0);
  }
});

test("a common projected field survives aliases, but a new binding shadows its source", async t => {
  const swap = crossed.replace("order: String)", "order: String, choose: Bool)");
  const same = swap.replace(send, `let code = if choose { x.label } else { x.label }
    let code = code
    send Rack.clear(code, timeout: 1s)`);
  const hidden = same.replace("let code = code", "let code = order");
  const borrowed = crossed.replace("order: String)", "order: String, alt: Option<String>)").replace(send, `
    let code = y.label
    if let Some(code) = alt {
      send Rack.clear(code, timeout: 1s)
    } else {
      send Rack.clear(x.label, timeout: 1s)
    }`);
  for (const text of [same, hidden, borrowed]) {
    const { proof, field } = await check(t, text);
    assert.deepEqual(proof.fromHandle, text === same ? fromLabel : []);
    assert.equal(field.witness, undefined);
    if (text === hidden) assert.equal(field.comparisons, 0);
  }
  const prior = crossed.replace(send, "let code = y.label let code = send Rack.clear(code, timeout: 1s)");
  const { field } = await check(t, prior);
  assert.deepEqual(field.witness.reads[0].slot, ["value", "right"]);
});

test("two arguments can read different originals even when the declared key comes from the closed handle", async t => {
  const split = crossed.replace("Ticket { label: String }", "Ticket { label: String, n: Nat }")
    .replace("Ticket { label: order }", "Ticket { label: order, n: 101 }")
    .replace("Ticket { label: order }", "Ticket { label: order, n: 202 }")
    .replace("clear(label: String,", "clear(label: String, n: Nat,")
    .replace("closes Ticket", "closes Ticket(n)")
    .replace("clear(y.label,", "clear(y.label, x.n,")
    .replace("clear(s.right.label,", "clear(s.right.label, s.right.n,")
    .replace("clear(t.label,", "clear(t.label, t.n,");
  const { proof, field } = await check(t, split);
  assert.deepEqual(proof.fromHandle, [{ argument: "n", field: "n" }]);
  const w = field.witness;
  assert.deepEqual(w.reads.map(r => [r.argument, r.handle.n, r.different]), [["label", 202, true], ["n", 101, false]]);
  assert.equal(w.handoff.claim.payload.n, 101);
  assert.equal(w.handle.n, 101);
  assert.doesNotMatch(field.message, /identical/);
});

test("two overlapping writes on one line keep their own field reads", async t => {
  const write = direct.replace("send readonly clear", "send clear")
    .replace("| TimedOut", "| TimedOut | UncertainCrash")
    .replace("state Busy(s) {", "state Busy(s) {\n    ignore Rack.clear::UncertainCrash")
    .replace("state Last(t) {", "state Last(t) {\n    ignore Rack.clear::UncertainCrash")
    .replace("enter Busy", send + " enter Busy").replace("\n    " + send, " " + send);
  for (const text of [write, write.replace("clear(y.label", "clear(x.label")]) {
    const { field, proof, report } = await check(t, text, "unverified");
    assert.ok(report.diagnostics.some(d => d.code === "E0804"));
    assert.equal(proof.sends.length, 1);
    if (text === write) {
      assert.deepEqual(proof.fromHandle, []);
      assert.equal(field.witness.command.attemptId, 2);
      assert.equal(field.witness.handoff.claim.readonly, false);
      assert.equal(field.witness.trace.at(-1).event.attemptId, 2);
    } else {
      assert.deepEqual(proof.fromHandle, fromLabel);
      assert.equal(field.witness, undefined);
    }
  }
});

test("a rejected exchange, changed SQLite row or wrong source claim cannot supply an example", async t => {
  const denied = inspect(t, crossed + "\ncontract { enforce reject on Rack.clear::Cleared(item) => item != order }");
  const blocked = await ownership(gamma, denied.file, denied.report);
  assert.ok(blocked.fieldSource.rejected);
  assert.equal(blocked.fieldSource.witness, undefined);
  const { file, report, sites } = inspect(t, crossed);
  const proto = SqliteGammaStore.prototype, owns = proto.ownsClaim;
  const hook = t.mock.method(proto, "ownsClaim", function(claim) {
    const result = owns.call(this, claim);
    this.db.prepare("UPDATE outbox SET payload_json = ? WHERE attempt_id = ?")
      .run(JSON.stringify({ label: "changed" }), claim.attemptId);
    return result;
  });
  const changed = await ownership(gamma, file, report);
  assert.equal(changed.fieldSource.witness, undefined);
  assert.match(changed.fieldSource.error, /original attempt did not settle/);
  hook.mock.restore();
  sites[0].continuity.fromHandle = fromLabel;
  const inconsistent = await ownership(gamma, file, report);
  assert.equal(inconsistent.status, "disagreement");
  assert.equal(inconsistent.fieldSource?.witness, undefined);
  sites[0].continuity.fromHandle = [];
  sites[0].continuity.sends[0].line++;
  const wrongLine = await ownership(gamma, file, report);
  assert.equal(wrongLine.status, "disagreement");
  assert.equal(wrongLine.fieldSource?.witness, undefined);
});

// Give both jobs the same label and remove both the key and the emit.
// No branch in this matrix reads a label. The separate ordinary build
// numbers the jobs A and B and emits the actual label at the close.
test("equal-label matrix against independently distinguishable SQLite jobs", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-field-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "shift.gamma");
  const counts = { programs: 0, releases: 0, direct: 0, choice: 0, different: 0 };
  const full = process.env.GAMMA_OWNER_FULL === "1";
  for (const [i, variant] of [...variants()].entries()) {
    if (!full && i % 7) continue;
    const numbered = source(variant).replace("closes Job(id: subject)", "closes Job");
    const bare = numbered.replace("id: x.second", "id: x.first")
      .replace("emit release(id: String)", "").replace("emit Jobs.release(h.id)", "");
    writeFileSync(file, bare);
    const report = JSON.parse(invoke(dir, gamma, ["verify", file, "--automatic", "--json"]).stdout);
    const [release] = report.requestSources.releases;
    assert.equal(release.links.length, 1);
    assert.deepEqual(release.risks, []);
    const actual = await ownership(gamma, file, report);
    assert.equal(actual.status, "sampled", actual.error);
    assert.ok(!actual.fieldSource.error, actual.fieldSource.error);
    writeFileSync(file, numbered);
    const outcomes = observe((await compile(gamma, file)).bindings.shiftMachine);
    const crossed = outcomes.some(r => r.issued !== r.closed);
    const w = actual.fieldSource.witness;
    const proof = release.sites.find(s => s.state === "Pending").continuity;
    const detail = JSON.stringify({ variant, proof, crossed });
    assert.equal(!!w, crossed, detail);
    assert.deepEqual(proof.fromHandle, crossed ? [] : [{ argument: "subject", field: "id" }], detail);
    if (w) {
      const schedule = w.trace.slice(1, -1).map(t => ({ Open: "O", Flip: "F" })[t.event.kind]).join("");
      const row = outcomes.find(r => r.schedule === schedule && r.attemptId === w.command.attemptId);
      assert.ok(row && row.issued !== row.closed, detail);
      assert.deepEqual(w.handle, w.reads[0].handle);
      assert.notDeepEqual(w.reads[0].slot, w.slots[0]);
    }
    counts.programs++;
    counts.releases += outcomes.length;
    counts.direct += proof.fromHandle.length;
    counts.choice += Number(!!actual.choice?.witness);
    counts.different += Number(!!w);
  }
  t.diagnostic(JSON.stringify(counts));
  if (full) assert.deepEqual(counts, { programs: 96, releases: 752, direct: 24, choice: 24, different: 72 });
});
