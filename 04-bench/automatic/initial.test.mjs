// No boot step between Init and the first committed snapshot. A proof
// covers all those snapshots, even where two source decisions coincide.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { graph, readArchive } from "./bounds/archive.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
function setup(t, code) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-initial-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "input.gamma"), out = join(dir, "archive");
  const run = (program, status, ...args) => {
    writeFileSync(file, program);
    const p = invoke(dir, gamma, ["verify", file, "--json", ...args]);
    const report = JSON.parse(p.stdout);
    assert.equal(report.status, status, p.stderr + JSON.stringify(report.diagnostics));
    assert.equal(p.status, status === "analyzed" || status === "bounded" ? 0 : 1);
    return report;
  };
  const automatic = run(code, "analyzed", "--automatic", "--out", out);
  const input = readArchive(out);
  return { automatic, file, out, dir, input, g: graph(input),
    verify: (claims, status) => run(code + "\ncontract { " + claims + " }", status),
    window: (program, status) => run(program, status, "--fixed-window", "Ops.fetch=6d"),
    policy: (program, claims, status) => {
      const path = join(dir, "owner.policy");
      writeFileSync(path, "contract { " + claims + " }");
      return run(program, status, "--policy", path);
    },
  };
}

const trial = `module Trial version 1
states v1 { terminal Done(Int) }
machine Trial(n: Int) {
  init() => {
    if n > 0 { enter Done(n) }
    else { enter Done(0) }
  }
}`;

test("a scalar choice is still reviewable when both initial leaves project to the same snapshot", t => {
  const { dir, file, input, g, automatic, verify } = setup(t, trial);
  const c = automatic.inputCoverage;
  assert.deepEqual([c.initialPaths, c.initialStates, c.states, c.edges], [2, 1, 1, 1]);
  assert.deepEqual(c.openGuards.map(g => g.line), [5]);
  assert.equal(g.starts.length, 1);
  assert.equal(g.edges[0].label, "TerminalStutter");
  assert.throws(() => graph({ ...input, log: input.log.replace("with 1 of them distinct", "with 2 of them distinct") }),
    /initial states/);
  const result = invoke(dir, gamma, ["review", file, "--json"]);
  assert.equal(result.status, 0, result.stderr + result.stdout.slice(0, 500));
  const { evidence } = JSON.parse(result.stdout);
  assert.equal(evidence.currentInduction.status, "proved");
  assert.equal(evidence.currentExecutions.status, "sampled");
  assert.equal(evidence.currentExecutions.explored.possibleVertices, 1);
  verify("invariant done: always is_terminal", "bounded");
});

test("disjoint targets, no hidden prior state, and a counterexample from only the second root", t => {
  const fork = trial.replace("Done(Int)", "Done(Int) terminal No").replace("enter Done(0)", "enter No");
  const { g, automatic, verify } = setup(t, fork);
  assert.deepEqual(g.starts.map(s => g.vertices[s.at].tag).sort(), ["Done", "No"]);
  assert.deepEqual(automatic.automatic.history.map(r => r.triggeredBy), [["Init"], ["Init"]]);
  const good = verify("witness done: in Done witness no: in No invariant terminal: always is_terminal", "bounded");
  assert.deepEqual(good.witnesses.map(w => w.trace.map(e => [e.action, e.state])),
    [[["Init","Done"]], [["Init","No"]]]);
  assert.equal(good.inputCoverage.witnessSteps, 2);
  const bad = verify("invariant first: always in Done", "counterexample");
  assert.equal(bad.claims[0].name, "Inv_first");
  assert.deepEqual(bad.trace.map(s => [s.action, s.state]), [["Init", "No"]]);
});

test("two starts with the same state, different saved facts and different continuations", async t => {
  const source = `module Bit version 1
event { Go }
states v1 { Open(Bool) terminal Won terminal Lost }
machine Bit(flag: Bool) {
  init() => { if flag { enter Open(true) } else { enter Open(false) } }
  state Open(s) { on Go => { if s { enter Won } else { enter Lost } } }
}`;
  const { file, input, out, g, verify } = setup(t, source);
  assert.deepEqual(g.starts.map(s => g.vertices[s.at].bits.value).sort(), [false, true]);
  assert.throws(() => graph({ ...input, tla: input.tla.replace("bit_value = 0\n", "bit_value = 1\n") }),
    /initial states/);
  const r = await crosscheck(gamma, file, out);
  assert.equal(r.status, "sampled", JSON.stringify(r.disagreement));
  assert.equal(r.explored.possibleVertices, 4);
  const good = verify("witness positive: in Won witness negative: in Lost", "bounded");
  assert.deepEqual(good.witnesses.map(w => w.trace[0].savedBooleans.value), [true, false]);
  assert.deepEqual(good.witnesses.map(w => w.trace.at(-1).state), ["Won", "Lost"]);
  const bad = verify("invariant never_lost: always !in Lost", "counterexample");
  assert.equal(bad.trace[0].savedBooleans.value, false);
  assert.equal(bad.trace[1].state, "Lost");
});

test("an initial completion removes a prerequisite, while the other choice can wait forever", t => {
  const app = `module Maybe version 1
event { Finish }
states v1 { Waiting terminal Done }
machine Maybe(finished: Bool) {
  init() => { if finished { enter Done } else { enter Waiting } }
  state Waiting { on Finish => enter Done }
}`;
  const { automatic, verify } = setup(t, app);
  const { history, callerWaits } = automatic.automatic;
  assert.deepEqual(history[0].triggeredBy, ["Finish", "Init"]);
  assert.deepEqual(history[0].alwaysHandled, []);
  assert.deepEqual(callerWaits, ["Waiting"]);
  const bad = verify("liveness must_finish: always (in Waiting ~> is_terminal)", "counterexample");
  assert.equal(bad.trace[0].state, "Waiting");
  const safety = verify("invariant honest: always (is_terminal ==> seen(Finish))", "counterexample");
  assert.equal(safety.trace.length, 1);
  assert.equal(safety.trace[0].state, "Done");
});

test("a policy may split a startup result into two readings and must justify them both", t => {
  const source = `module Finish version 1
type Answer = Confirmed | Refused
states v1 { terminal Done(Answer) }
machine Finish(flag: Bool) {
  init() => enter Done(if flag { Confirmed } else { Refused })
}
view v1 -> String { Done(x) => match x { Confirmed => "yes" Refused => "no" } }`;
  const { g, policy, verify } = setup(t, source);
  // Automatic review projects both answers without requiring the policy.
  // Ordinary verification still uses only the requested observations.
  assert.equal(g.starts.length, 2);
  assert.deepEqual(g.starts.map(s => g.vertices[s.at].visible.v1).sort(), ["no", "yes"]);
  assert.equal(verify("witness done: is_terminal", "bounded").distinctStates, 1);
  const cases = 'witness yes: view(v1) == "yes" witness no: view(v1) == "no"';
  const a = policy(source, cases, "bounded");
  assert.equal(a.policyPreservation.status, "preserved");
  assert.equal(a.policyPreservation.states, 1);
  assert.equal(a.policyPreservation.observedStates, 2);
  assert.deepEqual(a.witnesses.map(w => w.trace[0].viewVariant), ["Confirmed", "Refused"]);
  assert.deepEqual(a.witnesses.map(w => w.trace[0].views.v1), ["yes", "no"]);
  const bad = policy(source, 'invariant always_yes: always view(v1) == "yes"', "counterexample");
  assert.equal(bad.trace[0].viewVariant, "Refused");
  const unknown = source.replace("flag: Bool", "flag: Answer")
    .replace("if flag { Confirmed } else { Refused }", "flag");
  assert.equal(policy(unknown, cases, "unverified").diagnostics[0].code, "E0823");
});

test("equivalent control roots can preserve different deadlines, both must reach the retry", t => {
  const code = `module Lease version 1
external Ops { send readonly fetch(timeout: Duration, safe_until: Instant) -> Ready | TimedOut | Expired }
states v1 { Fetching { original: Instant } Paused { stamp: Instant } terminal Done }
machine Lease(short: Bool) uses Ops {
  init() => {
    let limit = now + 6d
    if short {
      send Ops.fetch(timeout: 5ms, safe_until: limit)
      enter Fetching { original: limit }
    } else {
      send Ops.fetch(timeout: 5ms, safe_until: limit)
      enter Fetching { original: now + 7d }
    }
  }
  state Fetching(s) {
    on Ops.fetch::TimedOut => enter Paused { stamp: s.original }
    on Ops.fetch::{Ready | Expired} => enter Done
  }
  state Paused(p) after 5ms => Go {
    on Go => {
      send Ops.fetch(timeout: 5ms, safe_until: p.stamp)
      enter Fetching { original: p.stamp }
    }
  }
}`;
  const { automatic, window } = setup(t, code);
  assert.equal(automatic.inputCoverage.initialPaths, 2);
  assert.equal(automatic.inputCoverage.initialStates, 1);
  const [finding] = automatic.automatic.timing.windows;
  assert.equal(finding.status, "unverified");
  assert.match(finding.gap.reason, /not established on every path/);
  assert.equal(window(code, "unverified").diagnostics[0].code, "E0822");
  window(code.replace("now + 7d", "limit"), "bounded");
});
