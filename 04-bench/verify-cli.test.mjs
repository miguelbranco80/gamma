// Exercise the installed command, including the diagnostics seen by CI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const gamma = path.resolve(import.meta.dirname, "../compiler/bin/gamma");
const source = readFileSync(new URL("./exp2-payout/tests/fixtures/drain.gamma", import.meta.url), "utf8");
const wrong = source.replace("  ToRejected(why)\n", "  ToCancelled\n");

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "gamma 'verify-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "fixture.gamma");
  const out = path.join(dir, "model");
  function verify(code, args = [], env = process.env) {
    writeFileSync(input, code);
    const run = spawnSync(gamma, ["verify", input, "--json", ...args], { encoding: "utf8", env });
    assert.ifError(run.error);
    assert.match(run.stdout, /^\{/, run.stderr);
    const report = JSON.parse(run.stdout);
    assert.equal(report.schema, 1);
    assert.equal(report.file, input);
    assert.equal(run.status, report.status === "bounded" ? 0 : 1);
    return report;
  }
  return { verify, input, out };
}

test("bounded results include limits, assumptions and a replay command", t => {
  const { verify, out } = fixture(t);
  const report = verify(source, ["--out", out, "--require", "Inv_failure_is_not_cancellation", "--require", "Live_finish_drain"]);
  assert.equal(report.status, "bounded", JSON.stringify(report.diagnostics));
  assert.ok(report.distinctStates > 1);
  assert.deepEqual(report.bounds, { instances: 1, maxDeferred: 2 });
  assert.equal(report.assumptions[0].name, "cancellation_progress");
  assert.equal(report.claims.length, 3);
  assert.ok(report.claims.every(c => c.status === "bounded"));
  assert.match(report.weakFairness.join("\n"), /Drained/);
  assert.match(report.replay, /--require 'Live_finish_drain'/);
  assert.match(readFileSync(path.join(out, "tlc.log"), "utf8"), /No error has been found/);
  assert.match(readFileSync(path.join(out, "Drain.cfg"), "utf8"), /CHECK_DEADLOCK TRUE/);
  assert.match(readFileSync(path.join(out, "Drain.tla"), "utf8"), /Step_Checking_Failed/);
  assert.equal(verify(wrong, ["--out", out]).status, "unverified");
  assert.deepEqual(JSON.parse(readFileSync(path.join(out, "report.json"), "utf8")), report);
});

test("contracts check pending sends in a scalar outbox and reject unobservable selectors", t => {
  const { verify, out, input } = fixture(t);
  const add = atom => source.replace("contract {", "contract {\n  invariant outstanding: always (in Draining ==> " + atom + ")");
  const good = verify(add("pending(Compliance.cancel)"), ["--out", out, "--require", "Inv_outstanding"]);
  assert.equal(good.status, "bounded", JSON.stringify(good.diagnostics));
  assert.match(readFileSync(path.join(out, "Drain.tla"), "utf8"),
    /Inv_outstanding == .*outbox = "Compliance\.cancel"/);
  const lost = verify(add("pending(Compliance.cancel)").replace("send Compliance.cancel(s.job.id, timeout: 5s)", ""));
  assert.equal(lost.status, "counterexample", JSON.stringify(lost.diagnostics));
  assert.equal(lost.claims.find(c => c.status === "violated")?.name, "Inv_outstanding");
  const external = 'external Audit { emit log() }\n';
  for (const atom of ["holds(Checking.job)", "holds(Draining.target)", "holds(Missing.job)",
    "pending(Compliance.missing)", "pending(Audit.log)"]) {
    const invalid = verify(add(atom).replace("external Compliance", external + "external Compliance")
      .replace("uses Compliance", "uses Audit, Compliance"));
    assert.equal(invalid.status, "invalid", atom);
    assert.ok(invalid.diagnostics.some(d => d.code === "E0704" && d.message.includes(atom)),
      JSON.stringify(invalid.diagnostics));
  }
  const app = path.join(import.meta.dirname, "exp4-payments");
  writeFileSync(path.join(path.dirname(input), "protocol.gamma"), readFileSync(path.join(app, "protocol.gamma")));
  const local = verify(readFileSync(path.join(app, "payout.gamma"), "utf8")
    .replace("contract {", "contract {\n  invariant local: always pending(Ledger.record)"));
  assert.ok(local.diagnostics.some(d => d.code === "E0704" && d.message.includes("Ledger.record")),
    JSON.stringify(local.diagnostics));
});

test("holds follows a named option and only the current state can own the field", t => {
  const { verify } = fixture(t);
  const program = `module Jobs
version 1
linear type Job { id: String }
event { Move }
states v1 { First { job: Option<Job> } Second { job: Option<Job> } }
machine Jobs() {
  init() => {
    let job = Job { id: "x" }
    let reserved = Some(job)
    enter First { job: reserved }
  }
  state First(s) { on Move => enter Second { job: s.job } }
  state Second(s) { on Move => enter First { job: s.job } }
}
contract {
  invariant one: always (holds(First.job) || holds(Second.job))
  invariant unique: always !(holds(First.job) && holds(Second.job))
}`;
  const good = verify(program);
  assert.equal(good.status, "bounded", JSON.stringify(good.diagnostics));
  const wrong = verify(program.replace(" || holds(Second.job)", ""));
  assert.equal(wrong.status, "counterexample", JSON.stringify(wrong.diagnostics));
  assert.equal(wrong.claims.find(c => c.status === "violated")?.name, "Inv_one");
  assert.equal(wrong.trace.at(-1).state, "Second");
});

test("TLC identifies the claim and three Gamma source locations", t => {
  const { verify, input } = fixture(t);
  const report = verify(wrong);
  assert.equal(report.status, "counterexample", JSON.stringify(report.diagnostics));
  assert.deepEqual(report.trace.map(s => [s.event, s.state]),
    [["init", "Checking"], ["Failed", "Draining"], ["Compliance.cancel::Drained", "Cancelled"]]);
  assert.deepEqual(report.claims.filter(c => c.status === "violated").map(c => c.name),
    ["Inv_failure_is_not_cancellation"]);
  for (const step of report.trace) assert.equal(step.source, wrong.split("\n")[step.line - 1].trim());
  const human = spawnSync(gamma, ["verify", input], { encoding: "utf8" });
  assert.equal(human.status, 1);
  assert.match(human.stdout, /Inv_failure_is_not_cancellation/);
  assert.match(human.stdout, /Drained -> Cancelled.*enter Cancelled/);
});

test("temporal attribution also works with a TLC release that omits names", t => {
  const { verify } = fixture(t);
  const report = verify(wrong.replace(/^  invariant failure_.*$/m, ""));
  assert.equal(report.status, "counterexample", JSON.stringify(report.diagnostics));
  assert.equal(report.claims.find(c => c.status === "violated")?.name, "Live_finish_drain");
  assert.ok(report.trace.some(s => s.state === "Draining"));
});

test("two startup paths to an identical projection preserve every Drain claim", t => {
  const { verify } = fixture(t);
  const init = "enter Checking { job: job }";
  const result = verify(source.replace(init, 'if id == "" { ' + init + " } else { " + init + " }"));
  assert.equal(result.status, "bounded", JSON.stringify(result.diagnostics));
  assert.equal(result.inputCoverage.initialPaths, 2);
  assert.equal(result.inputCoverage.initialStates, 1);
  assert.equal(result.inputCoverage.openGuards.length, 1);
  assert.equal(result.claims.length, 3);
  assert.ok(result.claims.every(c => c.status === "bounded"));
});

test("static errors, unmodeled decisions, missing claims and missing tools never pass", t => {
  const { verify, out } = fixture(t);
  const send = "send Compliance.cancel(s.job.id, timeout: 5s)";
  for (const [code, expected, status] of [
    ["module Broken version", "E0001", "invalid"],
    [source.replace(/enter Draining \{[^\n]+/, "enter Rejected(why)"), "E0204", "invalid"],
    [source.replace("ToRejected(why)", 'if why == "" { ToCancelled } else { ToRejected(why) }'), "E0802", "unverified"],
    [source.replace(send, send + "\n      " + send), "E0804", "unverified"],
    [source.slice(0, source.indexOf("contract {")), "E0805", "unverified"],
  ]) {
    const report = verify(code);
    assert.equal(report.status, status, expected + JSON.stringify(report.diagnostics));
    assert.ok(report.diagnostics.some(d => d.code === expected), JSON.stringify(report.diagnostics));
    assert.ok(report.claims.every(c => c.status === "unverified"));
  }
  const dropped = verify(source.replace(/^  invariant failure_.*$/m, ""), ["--require", "Inv_failure_is_not_cancellation"]);
  assert.equal(dropped.diagnostics[0].code, "E0806");
  assert.equal(dropped.status, "unverified");
  const noJar = verify(source, [], { ...process.env, TLC_JAR: out });
  assert.equal(noJar.status, "unverified");
  assert.equal(noJar.diagnostics[0].code, "E0808");
});

test("a set cannot represent two requests of one kind or a cancellation by attempt ID", async t => {
  const { input, verify } = fixture(t);
  const { SqliteGammaStore } = await import("@gamma/runtime");
  const app = path.join(import.meta.dirname, "exp2-payout");
  const source = readFileSync(path.join(app, "payout.gamma"), "utf8");
  writeFileSync(path.join(path.dirname(input), "approval.gamma"), readFileSync(path.join(app, "approval.gamma")));
  const keep = "stay Checking { budget: None, compliance: Some(ch) }";
  for (const [edit, code, expected] of [
    ["cancel 2", "E0813", []],
    ["send Checks.run_compliance(req, amount, timeout: 10s)", "E0804", [2, 3]],
  ]) {
    const report = verify(source.replace(keep, "{ " + edit + " " + keep + " }"));
    assert.equal(report.status, "unverified", JSON.stringify(report.diagnostics));
    assert.equal(report.diagnostics[0].code, code);
    assert.ok(report.diagnostics[0].source.includes(edit));
    assert.ok(report.claims.every(c => c.status === "unverified"));

    // Observe actual rows. The normalized set of operation names erases multiplicity.
    const binding = path.join(path.dirname(input), code + ".ts");
    const result = spawnSync(gamma, ["build", input, binding, "--runtime-import", import.meta.resolve("@gamma/runtime")],
      { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const { payoutFlowMachine: machine } = await import(pathToFileURL(binding).href);
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: code, nowMs: () => 100 });
    try {
      store.createInstance(machine, "p", { req: "p", amount: 200 });
      const first = store.claimPendingOutbox("p", 100).find(c => c.kind === "Checks.run_budget");
      const step = store.dispatchEvent(machine, "p", {
        kind: "Checks.run_budget::Pass", attemptId: first.attemptId, claimGen: first.claimGen,
      });
      assert.equal(step.accepted, true);
      assert.equal(step.state.value.compliance.tag, "Some");
      const rows = store.db.prepare(`SELECT attempt_id FROM outbox WHERE kind = 'Checks.run_compliance'
        AND status IN ('Pending','Dispatched') ORDER BY attempt_id`).all();
      assert.deepEqual(rows.map(r => r.attempt_id), expected);
    } finally { store.close(); }
  }
});

test("outbox coverage follows a surviving sibling through successive replacements", t => {
  const { verify } = fixture(t);
  const program = `module Requests
version 1
external API {
  send readonly a(timeout: Duration) -> TimedOut
  send readonly b(timeout: Duration) -> TimedOut
  send readonly c(timeout: Duration) -> TimedOut
}
event { Again }
states v1 { Open terminal Done }
machine Requests uses API {
  init() => { send API.a(timeout: 1s) send API.b(timeout: 1s) enter Open }
  state Open {
    ignore Again
    on API.a::TimedOut => { send API.c(timeout: 1s) stay Open }
    on API.b::TimedOut => enter Done
    on API.c::TimedOut => { send API.a(timeout: 1s) stay Open }
  }
}
contract { invariant kept: always (in Open ==> pending(API.b)) }`;
  const good = verify(program);
  assert.equal(good.status, "bounded", JSON.stringify(good.diagnostics));
  for (const bad of [
    program.replace("send API.a(timeout: 1s) stay", "send API.b(timeout: 1s) stay"),
    program.replace("ignore Again", "on Again => { send API.a(timeout: 1s) stay Open }"),
  ]) {
    const report = verify(bad);
    assert.equal(report.status, "unverified", JSON.stringify(report.diagnostics));
    assert.equal(report.diagnostics[0].code, "E0804");
  }
});

test("compat compares actual releases including each tree's own imports", t => {
  const { input } = fixture(t);
  const app = path.join(import.meta.dirname, "exp4-payments");
  const prior = path.join(app, "payout.gamma");
  const next = readFileSync(path.join(app, "payout-v2.gamma"), "utf8");
  const protocol = readFileSync(path.join(app, "protocol.gamma"), "utf8");
  function compare(candidate, library = protocol, original = prior) {
    writeFileSync(input, candidate);
    writeFileSync(path.join(path.dirname(input), "protocol.gamma"), library);
    const proc = spawnSync(gamma, ["compat", original, input, "--json"], { encoding: "utf8" });
    assert.ifError(proc.error);
    const report = JSON.parse(proc.stdout);
    assert.equal(proc.status, report.status === "compatible" ? 0 : 1);
    return report;
  }
  assert.equal(compare(next).status, "compatible");
  const wrong = compare(next.replace("Posting(s) => Posting", "Posting(s) => Looking"));
  assert.equal(wrong.status, "incompatible");
  assert.ok(wrong.diagnostics.some(d => d.file === input && d.code === "E0415" && /Bank.post::Posted/.test(d.message)));
  const dependency = compare(next, protocol.replace("self > 0", "self > 10"));
  assert.ok(dependency.diagnostics.some(d => d.code === "E0412"));
  assert.equal(compare(next.replace("view v1", "view v3")).diagnostics[0].code, "E0416");
  assert.equal(compare(next, protocol, input + ".missing").status, "invalid");
  assert.equal(compare("module Unfinished").status, "invalid");
  assert.equal(compare(next.replace('status: "Posted"', 'status: "Pending"')).status, "compatible");
});

test("Unicode source literals survive compilation, string operations and a SQLite restart", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "gamma-text-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "住所.gamma");
  const binding = path.join(dir, "labels.ts");
  const source = String.raw`module Labels
version 1
fn city() -> String {"東京"}
fn label() -> String {
  "Zürich → " + city() + " 💶\n\"café\"\\\tend"
}
states v1 { terminal Done(String) }
machine Labels {
  init() => enter Done(label())
}`;
  writeFileSync(input, source);
  const run = spawnSync(gamma, ["build", input, binding, "--runtime-import", import.meta.resolve("@gamma/runtime")],
    { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const program = await import(pathToFileURL(binding).href);
  const expected = "Zürich → 東京 💶\n\"café\"\\\tend";
  assert.equal(program.label(), expected);
  const opts = { db: path.join(dir, "labels.sqlite"), externals: {} };
  const first = program.createLabels(opts);
  try { first.create("Müller", {}); } finally { await first.close(); }
  const second = program.createLabels(opts);
  try {
    assert.deepEqual(second.get("Müller").state, { tag: "Done", value: expected });
    assert.equal(second.get("Mu\u0308ller"), null); // exact request keys, no implicit normalization
  } finally { await second.close(); }
  for (const [text, reason] of [
    [source.replace("東京", String.raw`\q`), /line 3: unknown string escape/],
    [source.replace("東京", "東京\n京都").replace("fn label", "… label"), /line 5: unexpected character '…'/],
  ]) {
    writeFileSync(input, text);
    const check = spawnSync(gamma, ["check", input], { encoding: "utf8" });
    assert.equal(check.status, 1, check.stderr);
    assert.match(check.stderr, reason);
  }
});

test("a pure library validates direct JavaScript arguments, helper calls and computed results", async t => {
  const { input } = fixture(t);
  const binding = path.join(path.dirname(input), "orders.ts");
  writeFileSync(input, `module Orders
version 1
type Cents = Int where self > 0 && self <= 1000000000000
type Order { payee: String, gross: Cents }
fn amount(order: Order) -> Cents { order.gross }
fn format(gross: Cents) -> Order { Order { payee: "Ann", gross: gross } }
fn divide(gross: Cents) -> Cents { gross / 2 }
fn via(gross: Cents) -> Order { format(gross - gross) }
fn invalid(gross: Cents) -> Order { Order { payee: "Ann", gross: gross - gross } }`);
  const run = spawnSync(gamma, ["build", input, binding, "--runtime-import", import.meta.resolve("@gamma/runtime")],
    { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const lib = await import(pathToFileURL(binding).href);
  assert.equal(lib.amount({ payee: "Ann", gross: 10001 }), 10001);
  assert.deepEqual(lib.format(1), { payee: "Ann", gross: 1 });
  assert.throws(() => lib.amount({ payee: 42, gross: 1 }), { name: "ProtocolError", path: "amount.order.payee" });
  assert.throws(() => lib.amount({ payee: "Ann", gross: 1, more: 2 }), { name: "ProtocolError" });
  assert.throws(() => lib.format(-1), { name: "RefinementError" });
  assert.throws(() => lib.divide(1), { name: "RefinementError" });
  assert.throws(() => lib.via(42), { name: "RefinementError" });
  assert.throws(() => lib.invalid(42), { name: "RefinementError" });
  let reads = 0;
  assert.equal(lib.amount({ payee: "Ann", get gross() { return ++reads === 1 ? 200 : 0; } }), 200);
  assert.equal(reads, 1);
});

test("compiled equality survives decoding independent copies of an address", async t => {
  const { input } = fixture(t);
  writeFileSync(input, `module Routing
version 1
type Address { key: String, serial: Int }
fn same(a: Address, b: Address) -> Bool { a == b }
fn different(a: Option<Address>, b: Option<Address>) -> Bool { a != b }
`);
  const file = input + ".ts";
  const result = spawnSync(gamma, ["build", input, file, "--runtime-import", import.meta.resolve("@gamma/runtime")],
    { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const { same, different } = await import(pathToFileURL(file).href);
  const address = { key: "a", serial: 0 };
  assert.ok(same(address, address));
  assert.ok(same(address, { serial: -0, key: "a" }));
  assert.ok(!same(address, { ...address, serial: 1 }));
  const value = { tag: "Some", value: address };
  assert.ok(!different(value, structuredClone(value)));
  assert.ok(different(value, { tag: "Some", value: { ...address, key: "b" } }));
  assert.ok(different(value, { tag: "None" }));
});

test("a runtime guard can stop a command that the bounded model admits", async t => {
  const { input, verify, out } = fixture(t);
  const guarded = source.replace("contract {", "contract {\n  enforce same_job on Compliance.cancel(job) => job == id");
  const edited = guarded.replace("cancel(s.job.id,", 'cancel("other",');
  assert.notEqual(edited, guarded);
  const report = verify(edited, ["--out", out]);
  assert.equal(report.status, "bounded", JSON.stringify(report.diagnostics));
  assert.equal(report.claims.length, 3);
  assert.deepEqual(report.runtimeOnly.map(({ name, target }) => [name, target]), [["same_job", "Compliance.cancel"]]);
  const binding = input + ".ts";
  const build = spawnSync(gamma, ["build", input, binding, "--runtime-import", import.meta.resolve("@gamma/runtime")],
    { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  const { drainMachine: m } = await import(pathToFileURL(binding).href);
  const { SqliteGammaStore } = await import("@gamma/runtime");
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "guard" });
  t.after(() => store.close());
  store.createInstance(m, "job", { id: "expected" });
  assert.throws(() => store.dispatchEvent(m, "job", { kind: "Failed", payload: "aborted" }),
    /Contract same_job failed on Compliance.cancel/);
  assert.equal(store.getState("job").state.tag, "Checking");
  assert.equal(store.db.prepare("SELECT 1 FROM outbox").get(), undefined);
  assert.equal(verify(edited, ["--require", "Inv_same_job"]).status, "unverified");
});

test("same-typed edits fail on both initial and restored payout commands", async t => {
  const { input } = fixture(t);
  const { SqliteGammaStore } = await import("@gamma/runtime");
  const app = path.join(import.meta.dirname, "exp2-payout");
  const source = readFileSync(path.join(app, "payout.gamma"), "utf8");
  writeFileSync(path.join(path.dirname(input), "approval.gamma"), readFileSync(path.join(app, "approval.gamma")));
  const cancel = /on Cancel => \{[^}]*\}[^}]*Checks.cancel_compliance\(req, ch\.check_id,/;
  for (const [name, changed] of [
    ["compliance_target", source.replace(cancel, text => text.replace("ch.check_id", "req"))],
    ["compliance_order", source.replace("Checks.run_compliance(req, amount,", "Checks.run_compliance(req, 1,")],
    ["unchanged", source.replace("Checks.run_compliance(req, amount,", "Checks.run_compliance(req, amount + 0,")],
  ]) {
    assert.notEqual(changed, source, name);
    writeFileSync(input, changed);
    const file = input + "." + name + ".ts";
    const build = spawnSync(gamma, ["build", input, file, "--runtime-import", import.meta.resolve("@gamma/runtime")],
      { encoding: "utf8" });
    assert.equal(build.status, 0, build.stderr);
    const { payoutFlowMachine: m } = await import(pathToFileURL(file).href);
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: name });
    t.after(() => store.close());
    const submit = () => store.createInstance(m, "job", { req: "x", amount: 100 });
    const stop = () => store.dispatchEvent(m, "job", { kind: "Cancel" });
    if (name === "compliance_order") {
      assert.throws(submit, /Contract compliance_order/);
      assert.equal(store.getState("job"), null);
    } else if (name === "compliance_target") {
      submit();
      assert.throws(stop, /Contract compliance_target/);
      assert.equal(store.getState("job").state.tag, "Checking");
      assert.deepEqual(store.claimPendingOutbox("job", 0).map(c => c.kind), ["Checks.run_budget", "Checks.run_compliance"]);
    } else {
      submit();
      stop();
      store.db.prepare("UPDATE outbox SET payload_json=? WHERE kind='Checks.cancel_compliance'")
        .run(JSON.stringify({ req: "x", checkId: "x:budget" }));
      assert.throws(() => store.upgrade(m), /Contract compliance_target/);
    }
  }
});

test("eventual local delivery is an explicit assumption on the caller", t => {
  const { verify } = fixture(t);
  const text = `module Save
version 1
external Store { call save(item: String) -> Stored(String) }
task Save(item: String) -> String uses Store {
  let result: String = await Store.save(item) as Waiting {
    Stored(answer) => resume answer
  }
  return result
}
contract {
  assumes available: "The worker always responds."
  liveness done: always (in Waiting ~> in Returned)
}`;
  const add = line => text.replace("  assumes", "  " + line + "\n  assumes");
  const lost = verify(text);
  assert.equal(lost.status, "counterexample");
  assert.equal(lost.claims[0].status, "violated");
  assert.ok(lost.trace.some(step => step.state === "Waiting"));
  const fair = verify(add("fair Store.save"));
  assert.equal(fair.status, "bounded", JSON.stringify(fair.diagnostics));
  assert.ok(fair.weakFairness.some(action => action.includes("Step_Waiting_Store_save__Stored")));
  assert.ok(fair.assumptions.some(a => a.name === "fair Store.save"));
  for (const invalid of [add("fair Store.missing"), add("fair Store.save::Stored"), add("fair Store.save fair Store.save"),
    source.replace("contract {", "contract { fair Compliance.cancel")]) {
    assert.ok(verify(invalid).diagnostics.some(d => d.code === "E0706"));
  }
});

test("seen remembers a handled reply from the specified operation, without making delivery fair", t => {
  const { verify, out } = fixture(t);
  const add = name => source.replace("contract {", "contract {\n  invariant evidence: always " +
    "(is_terminal ==> (seen(Failed) && seen(" + name + ")))");
  const good = verify(add("Compliance.cancel::Drained"), ["--out", out, "--require", "Inv_evidence"]);
  assert.equal(good.status, "bounded", JSON.stringify(good.diagnostics));
  const tla = readFileSync(path.join(out, "Drain.tla"), "utf8");
  assert.match(tla, /ObservedReplies == \{"Compliance.cancel::Drained"\}/);
  assert.match(tla, /seen' = seen \\cup \{"Compliance.cancel::Drained"\}/);
  const denied = verify(add("Compliance.cancel::TimedOut"));
  assert.equal(denied.status, "counterexample", JSON.stringify(denied.diagnostics));
  assert.deepEqual(denied.weakFairness, good.weakFairness);
  assert.equal(denied.trace.at(-1).event, "Compliance.cancel::Drained");
  assert.equal(denied.claims.find(c => c.status === "violated").name, "Inv_evidence");
  for (const name of ["NotAnEvent", "Compliance.cancel::Other", "Compliance.start::Drained", "Unused.cancel::Drained"]) {
    const wrong = verify(add(name).replace("external Compliance", "external Unused { send cancel(id: String, " +
      "timeout: Duration) -> Drained | TimedOut | UncertainCrash }\nexternal Compliance"));
    assert.equal(wrong.status, "invalid", name);
    assert.ok(wrong.diagnostics.some(d => d.code === "E0607" && d.message.includes(name)),
      JSON.stringify(wrong.diagnostics));
  }
});

test("a reachability witness needs a named trace, including an initial or timed-out state", t => {
  const { verify, out, input } = fixture(t);
  const add = items => source.replace("contract {", "contract {\n" + items);
  const items = "witness begin: in Checking\nwitness cancel: pending(Compliance.cancel)\n" +
    "witness try_again: seen(Compliance.cancel::TimedOut) && pending(Compliance.cancel)";
  const good = verify(add(items), ["--out", out, "--require", "Reach_cancel"]);
  assert.equal(good.status, "bounded", JSON.stringify(good.diagnostics));
  assert.deepEqual(good.witnesses.map(w => [w.name, w.status, w.trace.map(s => s.event)]), [
    ["Reach_begin", "reached", ["init"]],
    ["Reach_cancel", "reached", ["init", "Failed"]],
    ["Reach_try_again", "reached", ["init", "Failed", "Compliance.cancel::TimedOut"]],
  ]);
  assert.match(readFileSync(path.join(out, "Drain.Reach_cancel.cfg"), "utf8"), /INVARIANT Never_Reach_cancel/);
  assert.match(readFileSync(path.join(out, "Reach_begin.log"), "utf8"), /Never_Reach_begin/);
  assert.doesNotMatch(readFileSync(path.join(out, "Drain.cfg"), "utf8"), /INVARIANT Never/);
  const generated = path.join(path.dirname(input), "tla");
  const exported = spawnSync(gamma, ["tla", input, generated], { encoding: "utf8" });
  assert.equal(exported.status, 0, exported.stderr);
  for (const file of ["Drain.cfg", "Drain.tla", ...good.witnesses.map(w => "Drain." + w.name + ".cfg")]) {
    assert.deepEqual(readFileSync(path.join(out, file)), readFileSync(path.join(generated, file)));
  }
  const missing = verify(add("witness cancelled: in Cancelled"));
  assert.equal(missing.status, "unverified");
  assert.equal(missing.diagnostics[0].code, "E0814");
  assert.equal(missing.witnesses[0].status, "unreachable");
  assert.deepEqual(missing.witnesses[0].trace, []);
  assert.equal(verify(source, ["--require", "Reach_cancel"]).diagnostics[0].code, "E0806");
  assert.equal(verify(add(items + "\nwitness begin: is_terminal")).diagnostics[0].code, "E0707");
  assert.equal(verify(add("witness invalid: in Checking ~> in Rejected")).diagnostics[0].code, "E0701");
  const unsafe = verify(add(items).replace("  ToRejected(why)\n", "  ToCancelled\n"));
  assert.equal(unsafe.status, "counterexample");
  assert.ok(unsafe.witnesses.every(w => w.status === "unverified"));
});

test("an independent policy can add public obligations but cannot alter scheduling or replace a claim", t => {
  const { input, verify, out } = fixture(t);
  const policy = path.join(path.dirname(input), "operator's rules.policy");
  const run = (rules, args = []) => {
    writeFileSync(policy, "contract {\n" + rules + "\n}\n");
    return verify(source, ["--policy", policy, ...args]);
  };
  const ok = run("invariant exit: always (is_terminal ==> seen(Compliance.cancel::Drained))\n" +
    "witness request: pending(Compliance.cancel)", ["--out", out, "--require", "Reach_request"]);
  assert.equal(ok.status, "bounded", JSON.stringify(ok.diagnostics));
  assert.equal(ok.policy, policy);
  assert.deepEqual(ok.claims.map(c => c.file), [input, input, input, policy]);
  assert.equal(ok.witnesses[0].file, policy);
  assert.equal(ok.witnesses[0].line, 3);
  assert.match(ok.replay, /--policy/);
  assert.deepEqual(readFileSync(policy), readFileSync(path.join(out, "owner.policy")));
  const bad = run("invariant exit: always !seen(Compliance.cancel::Drained)");
  assert.equal(bad.status, "counterexample");
  assert.equal(bad.diagnostics[0].file, policy);
  assert.equal(bad.diagnostics[0].line, 2);
  assert.match(bad.diagnostics[0].source, /invariant exit/);
  assert.match(bad.trace.at(-1).source, /enter Rejected/);
  const cli = spawnSync(gamma, ["verify", input, "--policy", policy], { encoding: "utf8" });
  assert.equal(cli.status, 1);
  assert.ok(cli.stdout.includes(policy + ":2  error[E0807] (line 2)"));
  assert.ok(cli.stdout.includes(input + ":" + bad.trace.at(-1).line));
  for (const [rules, code] of [
    ["", "E0708"], ["invariant exit: always in Checking", "E0708"],
    ["witness leak: is_terminal && !linear_live", "E0708"], ["witness hidden: holds(Draining.job)", "E0708"],
    ["fair Compliance.cancel", "E0708"], ["fair Compliance.cancel::Drained", "E0708"], ['assumes fake: "win"', "E0708"],
    ["enforce changed on Compliance.cancel(id) => true", "E0708"],
    ["witness request: seen(Compliance.cancel::Wrong)", "E0607"],
    ["invariant no_early_exit: always is_terminal", "E0707"],
    ["witness invalid: seen(Failed) ~> is_terminal", "E0701"],
    ["witness leaked: is_terminal } contract { witness more: is_terminal", "E0708"],
  ]) {
    const r = run(rules);
    assert.equal(r.status, "invalid", rules);
    assert.equal(r.diagnostics[0].code, code, JSON.stringify(r.diagnostics));
    assert.equal(r.diagnostics[0].file, policy);
    assert.ok(r.diagnostics[0].line <= 3);
  }
  const missing = verify(source, ["--policy", policy + ".missing"]);
  assert.equal(missing.status, "unverified");
  assert.equal(missing.diagnostics[0].code, "E0808");
});

test("seen_since forgets only the selected fact, while the lifetime memory survives", t => {
  const { verify, out, input } = fixture(t);
  const file = path.join(path.dirname(input), "rounds.policy");
  const timeout = "Compliance.cancel::TimedOut", crash = "Compliance.cancel::UncertainCrash";
  const exited = "Compliance.cancel::Drained";
  const condition = "seen_since(Failed, " + timeout + ")";
  const facts = "invariant before: always (!seen(Failed) ==> !" + condition + ")\n" +
    "invariant previous: always (seen(" + timeout + ") ==> (seen(Failed) && !" + condition + "))\n" +
    "invariant after: always (is_terminal ==> seen_since(" + exited + ", Failed))\n" +
    "witness keep: seen(" + crash + ") && " + condition + "\n" +
    "witness changed: seen(" + timeout + ") && seen_since(" + crash + ", " + timeout + ")\n" +
    "witness cleared: seen_since(" + timeout + ", " + crash + ") && !seen_since(" + crash + ", " + timeout + ")";
  const inline = source.replace("contract {", "contract {\n" + facts);
  const result = verify(inline, ["--out", out]);
  assert.equal(result.status, "bounded", JSON.stringify(result.diagnostics));
  assert.deepEqual(result.witnesses[1].trace.map(s => s.event), ["init", "Failed", timeout, crash]);
  assert.equal(result.witnesses[2].trace.at(-1).event, timeout);
  writeFileSync(file, "contract {\n" + facts + "\n}");
  const external = verify(source, ["--policy", file]);
  assert.equal(external.status, "bounded");
  assert.equal(external.distinctStates, result.distinctStates);
  for (const pair of ["Failed, Failed", "Failed, Other", "Other, Failed", "Failed, Compliance.cancel::Bad"]) {
    writeFileSync(file, "contract {\n witness wrong: seen_since(" + pair + ")\n}");
    const bad = verify(source, ["--policy", file]);
    assert.equal(bad.status, "invalid");
    assert.equal(bad.diagnostics[0].code, "E0607");
    assert.equal(bad.diagnostics[0].line, 2);
    assert.equal(bad.diagnostics[0].file, file);
  }
});

test("seen_since counts deferred input only upon handling and skips ignored replay", t => {
  const { verify, out } = fixture(t);
  const code = `module Inbox
version 1
event { Early IgnoreThis Activate }
states v1 {
  Cold
  Ready
  terminal Done
}
machine Inbox() {
  init() => enter Cold
  state Cold {
    defer Early, IgnoreThis
    on Activate => enter Ready
  }
  state Ready {
    ignore IgnoreThis, Activate
    on Early => enter Done
  }
}
contract {
  invariant not_yet: always (in Cold ==> !seen_since(Early, Activate))
  invariant skipped: always !seen_since(IgnoreThis, Activate)
  invariant at_exit: always (in Done ==> seen_since(Early, Activate))
  witness complete: is_terminal
}`;
  const report = verify(code, ["--out", out]);
  assert.equal(report.status, "bounded", JSON.stringify(report.diagnostics));
  const tla = readFileSync(path.join(out, "Inbox.tla"), "utf8");
  const action = name => tla.split(name + " ==\n")[1].split("\n\n")[0];
  assert.match(action("Defer_Cold_Early"), /UNCHANGED <<.*recent/);
  assert.match(action("ReplayIgnore_Ready_IgnoreThis"), /UNCHANGED <<.*recent/);
  assert.match(action("Replay_Ready_Early"), /recent' = .*"Early since Activate"/);
});

test("a closing reply permits a release without promising progress", t => {
  const { verify } = fixture(t);
  const fair = "fair Compliance.cancel::Drained";
  const base = source.replace(fair, "");
  const missing = verify(base);
  assert.equal(missing.status, "counterexample");
  assert.equal(missing.claims.find(c => c.status === "violated").name, "Live_finish_drain");
  assert.ok(missing.assumptions.some(a => a.name === "cancellation_progress"));
  const ok = verify(source);
  assert.equal(ok.status, "bounded");
  assert.ok(ok.assumptions.some(a => a.name === fair));
  assert.equal(ok.distinctStates, missing.distinctStates);
  assert.deepEqual(ok.weakFairness.filter(f => !missing.weakFairness.includes(f)).length, 1);
  for (const other of [fair + " " + fair, "fair Compliance.cancel::NoSuchReply", "fair No.cancel::Drained"]) {
    const result = verify(source.replace(fair, other));
    assert.equal(result.status, "invalid");
    assert.ok(result.diagnostics.some(d => d.code === "E0706"));
  }
});

test("an ignored timeout retires the attempt and can defeat progress", async t => {
  const { input, verify } = fixture(t);
  const app = `module Ignored
version 1
external API { send readonly a(timeout: Duration) -> Ok | TimedOut }
event { Cancel }
states v1 { Open terminal Done }
machine Ignored uses API {
  init() => { send API.a(timeout: 1s) enter Open }
  state Open {
    on Cancel => enter Done
    on API.a::Ok => enter Done
    ignore API.a::TimedOut
  }
}
contract {
  invariant kept: always (in Open ==> pending(API.a))
  invariant unseen: always (!seen(API.a::TimedOut))
  liveness finishes: always (in Open ~> is_terminal)
}`;
  const kept = verify(app);
  assert.equal(kept.status, "counterexample", JSON.stringify(kept.diagnostics));
  assert.equal(kept.trace.at(-1).event, "API.a::TimedOut");
  assert.equal(kept.trace.at(-1).source, "ignore API.a::TimedOut");
  assert.equal(kept.claims.find(c => c.name === "Inv_kept").status, "violated");

  const { SqliteGammaStore } = await import("@gamma/runtime");
  const binding = path.join(path.dirname(input), "ignored.ts");
  const build = spawnSync(gamma, ["build", input, binding, "--runtime-import", import.meta.resolve("@gamma/runtime")],
    { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  const { ignoredMachine: m } = await import(pathToFileURL(binding).href);
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "ignored", nowMs: () => 100 });
  t.after(() => store.close());
  store.createInstance(m, "test", {});
  const [a] = store.claimPendingOutbox("test", 100);
  const reply = { kind: "API.a::TimedOut", attemptId: a.attemptId, claimGen: a.claimGen };
  const step = store.dispatchEvent(m, "test", reply);
  assert.equal(step.accepted, true);
  assert.equal(step.state.tag, "Open");
  assert.equal(store.db.prepare("SELECT status FROM outbox").get().status, "Settled");
  assert.equal(store.dispatchEvent(m, "test", reply).accepted, false);

  const progress = verify(app.replace(/^  invariant kept:.*$/m, ""));
  assert.equal(progress.status, "counterexample", JSON.stringify(progress.diagnostics));
  assert.equal(progress.claims.find(c => c.name === "Live_finishes").status, "violated");
  const fixed = verify(app.replace("ignore API.a::TimedOut", "on API.a::TimedOut => enter Done")
    .replace(/^  invariant unseen:.*$/m, ""));
  assert.equal(fixed.status, "bounded", JSON.stringify(fixed.diagnostics));

  const parallel = verify(app.replace("Ok | TimedOut }", "Ok | TimedOut send readonly b(timeout: Duration) -> TimedOut }")
    .replace("enter Open", "send API.b(timeout: 1s) enter Open")
    .replace("ignore API.a", "on API.b::TimedOut => enter Done\n    ignore API.a")
    .replace("==> pending(API.a)", "==> pending(API.b)")
    .replace("  liveness finishes", `  invariant recent: always (!seen_since(API.a::TimedOut, Cancel))
  witness sibling: in Open && pending(API.b) && !pending(API.a)
  liveness finishes`));
  assert.equal(parallel.status, "bounded", JSON.stringify(parallel.diagnostics));
  assert.equal(parallel.witnesses[0].trace.at(-1).event, "API.a::TimedOut");
});

test("a match on an event field cannot use a saved enum with the same name", async t => {
  const { input, verify } = fixture(t);
  const route = `module Route
version 1
type Color = Red | Green
type Choice { target: Color }
event { Pick(Choice) }
states v1 { Open { target: Color } terminal Yes terminal No }
machine Route {
  init() => enter Open { target: Red }
  state Open(s) {
    on Pick(fresh) => match fresh.target {
      Red => enter No
      Green => enter Yes
    }
  }
}
contract { invariant denied: always !(in Yes) }`;
  const { SqliteGammaStore } = await import("@gamma/runtime");
  const s = new SqliteGammaStore({ dbPath: ":memory:", bootId: "route", nowMs: () => 1 });
  t.after(() => s.close());
  const cases = [
    ["event", route, "Yes"],
    ["shadow", route.replaceAll("fresh", "s"), "Yes"],
    ["saved", route.replace("fresh.target", "s.target"), "No"],
    ["alias", route.replace("match fresh.target", "{ let old = s let color = old.target match color")
      .replace("Green => enter Yes", "Green => enter Yes }"), "No"],
  ];
  for (const [id, src, expected] of cases) {
    const checked = verify(src);
    assert.equal(checked.status, expected === "Yes" ? "counterexample" : "bounded", JSON.stringify(checked.diagnostics));
    if (expected === "Yes") assert.equal(checked.trace.at(-1).state, "Yes");
    const binding = path.join(path.dirname(input), id + ".ts");
    const build = spawnSync(gamma, ["build", input, binding, "--runtime-import", import.meta.resolve("@gamma/runtime")],
      { encoding: "utf8" });
    assert.equal(build.status, 0, build.stderr);
    const { routeMachine: m } = await import(pathToFileURL(binding).href);
    s.createInstance(m, id, {});
    const step = s.dispatchEvent(m, id, { kind: "Pick", payload: { target: { tag: "Green" } } });
    assert.equal(step.state.tag, expected);
  }

  // A statement-level if let can change which requests are installed too.
  const send = route.replace("event {", "external API { send readonly book(timeout: Duration) -> TimedOut }\nevent {")
    .replace("machine Route {","machine Route uses API {")
    .replace("terminal Yes", "Sent terminal Yes")
    .replace(/=> match fresh.target [^}]+}/, `=> {
      if let Green = fresh.target { send API.book(timeout: 1s) }
      enter Sent
    }
  }
  state Sent {
    on Pick(fresh) => enter No
    on API.book::TimedOut => enter No`)
    .replace("!(in Yes)", "!pending(API.book)");
  const result = verify(send);
  assert.equal(result.status, "counterexample", JSON.stringify(result.diagnostics));
  assert.equal(verify(send.replace("fresh.target", "s.target")).status, "bounded");
});
