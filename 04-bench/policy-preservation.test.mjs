// No fixture names, generated action correspondences or extra policy maps.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { project } from "./verify-program.mjs";

const audition = `module Audition
version 1
event { Stage(String) Open Cycle }
states v1 { Intake Review terminal Chosen terminal Closed }
machine Audition {
  init() => enter Intake
  state Intake after 2s => Bell {
    defer Stage, Bell
    on Cycle => stay Intake
    on Open => enter Review
  }
  state Review after 3s => Bell {
    on Stage(instrument) => if instrument == "viola" { enter Chosen } else { stay Review }
    on Bell => enter Closed
    on Open | Cycle => enter Review
  }
}
view v1 -> String { Intake | Review => "wait" Chosen => "chosen" Closed => "closed" }`;

test("an owner-only policy preserves the queue, open data choice and timer generations", async t => {
  const { verify, build } = project(t);
  const { report, out } = verify(audition, `contract {
    invariant chosen: always (view(v1) == "chosen" ==> seen(Stage))
    invariant closed: always (seen(Bell) ==> view(v1) == "closed")
    witness tried: seen(Bell) && seen_since(Stage, Cycle)
  }`, "bounded");
  const match = report.policyPreservation;
  assert.equal(match.status, "preserved");
  assert.equal(match.observedStates, report.distinctStates);
  assert.equal(match.observedEdges, report.inputCoverage.edges);
  assert.equal(match.fairnessGroups, report.weakFairness.length);
  assert.ok(match.states < match.observedStates);
  assert.ok(match.edges < match.observedEdges);
  assert.ok(report.weakFairness.some(c => c.includes("timerTurn = 2")));
  assert.equal(report.inputCoverage.openGuards.length, 1);
  const plain = readFileSync(join(out, "ordinary", "Audition.tla"), "utf8");
  assert.doesNotMatch(plain, /Inv_chosen|RecentFacts/);
  assert.match(plain, /Replay_Review_Bell/);
  assert.match(readFileSync(join(out, "ordinary", "Control.dot"), "utf8"), /Defer_Intake_Bell/);

  const { auditionMachine } = await build();
  let now = 0;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "stage", nowMs: () => now });
  t.after(() => store.close());
  const runner = createRunner(auditionMachine, store, { execEmit: assert.fail, execSend: assert.fail });
  for (const name of ["oboe", "viola"]) {
    runner.create(name, {});
    assert.ok(runner.dispatch(name, { kind: "Stage", payload: name }).deferred);
    now += 2000;
    assert.equal((await runner.pump(name)).timersFired, 1);
    const state = runner.dispatch(name, { kind: "Open" }).state;
    assert.equal(state.tag, name === "oboe" ? "Closed" : "Chosen");
    assert.equal(store.findDueTimers(name, now + 3000).length, 0);
  }
});

const gate = `module Seats
version 1
type Decision { available: Bool }
external Gate { send readonly capacity(timeout: Duration) -> Answer(Decision) | TimedOut }
event { Again }
states v1 { Polling terminal Ready terminal Declined }
machine Seats uses Gate {
  init() => { send Gate.capacity(timeout: 1s) enter Polling }
  state Polling {
    on Again => { send Gate.capacity(timeout: 1s) enter Polling }
    on Gate.capacity::TimedOut => { send Gate.capacity(timeout: 1s) stay Polling }
    on Gate.capacity::Answer(d) => if d.available { enter Ready } else { enter Declined }
  }
}
view v1 -> String { Polling => "checking" Ready => "ready" Declined => "full" }
contract {
  invariant started: always (sent(Gate.capacity) >= 1)
  invariant old_history: always (seen_since(Gate.capacity::TimedOut, Again) ==> seen(Gate.capacity::TimedOut))
}`;
const yes = "seen(Gate.capacity::Answer where available == true)";
const no = "seen(Gate.capacity::Answer where available == false)";
const promise = `contract {
  invariant seats: always (${yes} ==> view(v1) == "ready")
  invariant old_request: always (seen_since(Gate.capacity::Answer, Again) ==> sent(Gate.capacity) >= 1)
  witness later: sent(Gate.capacity) >= 3 && ${no}
}`;

// Two independent reply fields give four ordinary assignments.
// Reading backup changes the route but both paths still decline.
const withBackup = text => text.replace("available: Bool", "available: Bool, backup: Bool")
  .replace("} else { enter Declined }\n  }", "} else { if d.backup { enter Declined } else { enter Declined } }\n  }");

test("the policy retains joint reply choices, and counters retain their original cap", t => {
  const { verify } = project(t);
  const { report, out } = verify(gate, promise, "bounded");
  assert.equal(report.policyPreservation.status, "preserved");
  assert.equal(report.policyPreservation.fairnessGroups, 2);
  assert.equal(report.policyPreservation.splitActions, 0);
  assert.ok(report.weakFairness.every(f => f.includes("retryTurns")));
  const reordered = verify(withBackup(gate), promise, "bounded");
  assert.equal(reordered.report.policyPreservation.status, "preserved");
  assert.equal(reordered.report.policyPreservation.splitActions, 0);
  const order = path => [...readFileSync(join(reordered.out, path, "Seats.tla"), "utf8")
    .matchAll(/^Step_Polling_Gate_capacity__Answer_\d+ ==\n(?: .+\n)+/gm)]
    .map(([body]) => body.match(/state' = "(\w+)"/)[1]);
  assert.deepEqual(order("ordinary"), ["Declined", "Declined", "Ready", "Ready"]);
  assert.deepEqual(order("."), order("ordinary"));
  const graph = path => readFileSync(join(out, path, "Control.dot"), "utf8");
  assert.match(graph("ordinary"), /sent_4_Gate_capacity = 2/);
  assert.doesNotMatch(graph("ordinary"), /sent_4_Gate_capacity = 3/);
  assert.match(graph("."), /sent_4_Gate_capacity = 4/);
  assert.match(graph("ordinary"), /Gate.capacity::TimedOut since Again/);
  assert.doesNotMatch(graph("ordinary"), /Gate.capacity::Answer since Again/);
});

test("conditional results can split a step or refine an existing public view", t => {
  const { verify } = project(t);
  const computed = gate.replace("type Decision", "type Offer = Free | Taken\ntype Decision")
    .replace("terminal Ready terminal Declined", "terminal Resolved(Offer)")
    .replace("if d.available { enter Ready } else { enter Declined }",
      "enter Resolved(if d.available { Free } else { Taken })")
    .replace('Ready => "ready" Declined => "full"', 'Resolved(x) => match x { Free => "ready" Taken => "full" }');
  const oldView = computed.replace("invariant started:", 'invariant public: always (is_terminal ==> view(v1) != "checking")\n  invariant started:');
  for (const [source, count] of [[computed, 1], [oldView, 0]]) {
    const { report } = verify(source, promise, "bounded");
    assert.equal(report.policyPreservation.splitActions, count);
    assert.equal(report.policyPreservation.fairnessGroups, 2);
  }
});

const repeated = gate.replace("{ enter Ready }", "{ if d.available { enter Ready } else { enter Declined } }");

test("the ordinary model already excludes contradictory reads of one reply field", t => {
  const { verify } = project(t);
  const { report, out } = verify(repeated, promise, "bounded");
  assert.equal(report.policyPreservation.status, "preserved");
  assert.equal(report.policyPreservation.fairnessGroups, 2);
  assert.equal(report.policyPreservation.splitActions, 0);
  const ordinary = readFileSync(join(out, "ordinary", "Seats.tla"), "utf8");
  assert.equal((ordinary.match(/^Step_Polling_Gate_capacity__Answer_\d+ ==$/gm) ?? []).length, 2);
  for (const bit of [true, false]) assert.ok(ordinary.includes("Reply input available = " + bit));
  const joint = verify(withBackup(repeated), promise, "bounded").report;
  assert.equal(joint.policyPreservation.status, "preserved");
  assert.equal(joint.policyPreservation.splitActions, 0);
  assert.deepEqual(joint.projection.replyInputs, { "Gate.capacity::Answer": ["available", "backup"] });
});

test("a policy cannot silently erase an open path even with the same endpoints", t => {
  const { verify } = project(t);
  // A formula with 33 terms exceeds the ordinary expression budget.
  // Observing the bit directly can eliminate a nested choice.
  const ambiguous = repeated.replaceAll("d.available", Array(17).fill("d.available").join(" && "));
  const { report } = verify(ambiguous, promise, "unverified");
  assert.equal(report.policyPreservation, null);
  assert.equal(report.diagnostics[0].code, "E0826");
  assert.match(report.diagnostics[0].message, /ordinary choice .* has no policy counterpart/);
  assert.ok(report.claims.every(c => c.status === "unverified"));
  assert.ok(report.witnesses.every(w => w.status === "unverified"));
  // Both exports agree when the ordinary contract already selects the bit.
  const precise = ambiguous.replace("contract {",
    "contract {\n  invariant bit: always (" + yes + " ==> seen(Gate.capacity::Answer))");
  assert.equal(verify(precise, promise, "bounded").report.policyPreservation.status, "preserved");
});
