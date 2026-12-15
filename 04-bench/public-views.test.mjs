import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { project } from "./verify-program.mjs";

const appointment = readFileSync(new URL("./exp6-first-use/appointments/main.gamma", import.meta.url), "utf8");
const policy = `contract {
  invariant honest_arrival: always (view(v1.status) == "checked-in" ==> seen(CheckIn))
  invariant done: always (is_terminal ==> view(v1.finished) == true)
  invariant waiting: always (!is_terminal ==> view(v1.finished) == false && view(v1.status) == "waiting")
  liveness answer: always (view(v1.status) == "waiting" ~> view(v1.status) != "waiting")
  witness positive: view(v1.status) == "checked-in"
  witness absent: view(v1.status) == "no-show"
}`;

async function visit({ appointmentMachine, appointmentViews }, at, expectedTag) {
  let now = 111;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "v1", nowMs: () => now });
  try {
    const worker = createRunner(appointmentMachine, store, {
      execEmit: assert.fail, execSend: assert.fail,
    });
    const present = () => appointmentViews.v1(worker.getState("one").state);
    worker.create("one", {});
    const waiting = present();
    assert.deepEqual(waiting, { status: "waiting", deadline: 3111, finished: false });
    now += at;
    if (at < 3000) assert(worker.dispatch("one", { kind: "CheckIn" }).accepted);
    await worker.pumpUntilQuiescent("one");
    assert.equal(worker.getState("one").state.tag, expectedTag);
    return present();
  } finally { store.close(); }
}

test("a public policy survives private names and catches the same machine reporting the wrong result", async t => {
  const { verify, build } = project(t);
  for (const name of ["NoShow", "MissedVisit"]) {
    const app = appointment.replaceAll("NoShow", name);
    const { report, out } = verify(app, policy, "bounded");
    assert.equal(report.projection.views["v1.status"][name], "no-show");
    assert.equal(report.projection.views["v1.finished"][name], true);
    assert.deepEqual(Object.keys(report.projection.views).sort(), ["v1.finished", "v1.status"]);
    const tla = readFileSync(join(out, "Appointment.tla"), "utf8");
    assert.match(tla, /Inv_honest_arrival == \(\(state \\in \{"Present"\}\)/);
    const client = await build();
    for (const [tag, time, witness] of [["Present", 2999, "Reach_positive"], [name, 3000, "Reach_absent"]]) {
      const actual = await visit(client, time, tag);
      const end = report.witnesses.find(w => w.name === witness).trace.at(-1);
      assert.equal(end.state, tag);
      assert.deepEqual(end.views, { "v1.finished": actual.finished, "v1.status": actual.status });
    }
  }

  // Only a returned literal changes. All private transitions are identical.
  const wrong = appointment.replace('"no-show"', '"checked-in"');
  verify(wrong, null, "bounded");
  const { report } = verify(wrong, policy, "counterexample");
  assert.equal(report.claims.find(c => c.status === "violated").name, "Inv_honest_arrival");
  const last = report.trace.at(-1);
  assert.equal(last.event, "Expired");
  assert.equal(last.state, "NoShow");
  assert.equal(last.views["v1.status"], "checked-in");
  assert.equal((await visit(await build(), 3000, "NoShow")).status, "checked-in");
});

const simple = `module Trip
version 1
event { Stop }
states v1 { Active terminal Done }
machine Trip {
  init() => enter Active
  state Active { on Stop => enter Done }
}
view v1 -> String { Active => "à bord" Done => "fini" }
view v2 -> Bool { Active => false Done => true }
`;
test("scalar public views work inline and in policies without exporting their text to TLA+", async t => {
  const { verify, build } = project(t);
  const rule = `contract {
    invariant start: always (view(v1) == "à bord" ==> view(v2) == false)
    witness end: view(v1) != "à bord" && view(v2) == true
  }`;
  for (const [app, owner] of [[simple, rule], [simple + rule, null]]) {
    const { report, out } = verify(app, owner, "bounded");
    const visits = report.witnesses[0].trace;
    assert.deepEqual(visits.map(s => s.views), [{ v1: "à bord", v2: false }, { v1: "fini", v2: true }]);
    assert.doesNotMatch(readFileSync(join(out, "Trip.tla"), "utf8"), /à bord|fini/);
    const { tripViews } = await build();
    for (const { views, state } of visits) for (const [name, expected] of Object.entries(views)) {
      assert.equal(tripViews[name]({ tag: state }), expected);
    }
  }
  const typo = verify(simple, 'contract { witness spelling: view(v1) == "FINI" }', "unverified");
  assert.equal(typo.report.witnesses[0].status, "unreachable");
});

test("unknown views, wrong fields and computed labels cannot pass as constant observations", t => {
  const { verify } = project(t);
  for (const [formula, code] of [
    ['view(v99.status) == "absent"', "E0710"], ['view(v1.reason) == "busy"', "E0710"],
    ['view(v1) == "waiting"', "E0710"], ['view(v1.finished) == "false"', "E0710"],
    ["view(v1.status) == false", "E0710"], ["view(v1.deadline) == true", "E0710"],
    ["in NoShow", "E0708"], ["view(v1.status) == 1", "E0708"], ["view(v1.status) >= true", "E0708"],
  ]) {
    const { report } = verify(appointment, "contract {\n  witness bad: " + formula + "\n}", "invalid");
    assert.equal(report.diagnostics[0].code, code, formula);
    assert.equal(report.diagnostics[0].line, 2);
    assert.match(report.diagnostics[0].file, /owner\.policy$/);
  }
  const computed = appointment.replace('"waiting"', '"wait" + "ing"');
  const { report } = verify(computed, policy, "unverified");
  assert.equal(report.diagnostics[0].code, "E0823");
  assert.equal(report.diagnostics[0].line, 2);
  assert.match(report.diagnostics[0].file, /owner\.policy$/);
  assert.match(report.diagnostics[0].message, /v1.status.*Waiting/);
  verify(computed, 'contract { witness final: view(v1.finished) == true }', "bounded");
});

const results = `module Finish
version 1
type ResultKind = Confirmed | Refused
event { Go(Bool) }
states v1 { Open { viewResult: ResultKind } terminal Done(ResultKind) }
machine Finish() {
  init() => enter Open { viewResult: Confirmed }
  state Open(s) {
    on Go(decision) => enter Done(if decision { Confirmed } else { Refused })
  }
}
view v1 -> String {
  Open => "waiting"
  Done(result) => match result { Confirmed => "yes" Refused => "no" }
}
`;
const resultPolicy = `contract {
  invariant honest: always (is_terminal ==> seen(Go))
  liveness finished: always (seen(Go) ~> view(v1) != "waiting")
  witness success: view(v1) == "yes"
  witness failure: view(v1) == "no"
}`;
test("two results of the same step survive even with a real field named viewResult", async t => {
  const { verify, build } = project(t);
  const { report, out } = verify(results, resultPolicy, "bounded");
  assert.equal(report.distinctStates, 3);
  assert.match(report.inputCoverage.openGuards[0].source, /if decision/);
  const tla = readFileSync(join(out, "Finish.tla"), "utf8");
  assert.match(tla, /slot_viewResult,/);
  assert.match(tla, /slot_viewResult_/);
  assert.deepEqual(report.projection.views.v1.Done, { Confirmed: "yes", Refused: "no" });
  const { finishMachine, finishViews } = await build();
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "results", nowMs: () => 81 });
  try {
    for (const [flag, tag, status, name] of [
      [true, "Confirmed", "yes", "Reach_success"], [false, "Refused", "no", "Reach_failure"],
    ]) {
      store.createInstance(finishMachine, tag, {});
      const step = store.dispatchEvent(finishMachine, tag, { kind: "Go", payload: flag });
      assert.equal(step.state.value.tag, tag);
      assert.equal(finishViews.v1(step.state), status);
      const entry = report.witnesses.find(w => w.name === name).trace.at(-1);
      assert.equal(entry.viewVariant, tag);
      assert.equal(entry.views.v1, status);
    }
  } finally { store.close(); }
  const constant = verify(results.replace("if decision", "if false"), resultPolicy, "unverified").report;
  assert.equal(constant.witnesses[0].status, "unreachable");
  assert.deepEqual(constant.inputCoverage.openGuards, []);
  const hidden = results.replace("if decision { Confirmed } else { Refused }", "s.viewResult");
  assert.equal(verify(hidden, resultPolicy, "unverified").report.diagnostics[0].code, "E0823");
});

test("a view of an initial result needs no reply or prior state", async t => {
  const { verify, build } = project(t);
  const app = results.replace("enter Open { viewResult: Confirmed }", "enter Done(Refused)");
  const check = verify(app, 'contract { witness immediate: view(v1) == "no" }', "bounded");
  assert.equal(check.report.distinctStates, 1);
  const step = check.report.witnesses[0].trace[0];
  assert.equal(step.viewVariant, "Refused");
  assert.equal(step.views.v1, "no");
  const { finishViews, finishMachine } = await build();
  assert.equal(finishViews.v1(finishMachine.init({}, () => 1, 81).nextState), "no");
});
