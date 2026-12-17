// A satisfiable expression query is only a reason to try an input.
// The independent oracle below sends the reported values through the store.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { ArithmeticError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { expressionReplay } from "../../compiler/bin/model/expression-replay.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { proposals, prefixLimits } from "../../compiler/bin/model/source-prefix.mjs";
import { model } from "../../compiler/bin/model/solver-values.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-prefix-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.gamma");
  const check = code => {
    writeFileSync(file, code);
    const proof = sourceFacts(gamma, file);
    assert.equal(proof.status, "proved", proof.error);
    assert.equal(proof.evaluation.status, "analyzed", proof.evaluation.error);
    return proof;
  };
  const run = code => expressionReplay(gamma, file, check(code));
  const review = (...args) => invoke(dir, gamma, ["review",file,...args]);
  return { dir, file, check, run, review };
}

const weighing = `module Weigh
version 1
event { SetWeight(Int) Lock(Int) }
type Weight = Int where self >= 0 && self <= 20000
states v1 { First Second(Int) terminal Done(Int) }
machine Weigh(x: Weight) {
  init() => enter First
  state First {
    on SetWeight(y) => {
      if y > 0 && y < 50000 && y > x && x > 12000 && x < 12346 {
        enter Second(y)
      } else { enter Done(0) }
    }
    ignore Lock
  }
  state Second(w) {
    ignore SetWeight
    on Lock(v) => {
      if v > x && v < 60000 && w + v == 70001 && v == 34567 {
        enter Done(1 / (w - 35434))
      } else { enter Done(0) }
    }
  }
}`;

test("derive two coordinated caller values missed by ordinary sampling, reproduce the failure and roll back", async t => {
  const { file, check, review } = setup(t);
  const proof = check(weighing);
  const r = review("--json");
  const { evidence: e, status } = JSON.parse(r.stdout);
  assert.equal(r.status, 1, r.stderr);
  assert.equal(status, "failed");
  assert.equal(e.current.status, "analyzed");
  assert.equal(e.currentExecutions.status, "sampled");
  assert.ok(e.currentExecutions.explored.decisions > 0);
  const { trace, target, replayed, name, event, from } = e.currentExpressions.firstFailure;
  assert.equal(replayed, true);
  assert.deepEqual([name,from,event,target.label], ["ArithmeticError","Second","Lock","Done"]);
  const [{ init }, a, b] = trace;
  assert.ok(init.x > 12000 && init.x < 12346);
  assert.deepEqual([a.event,b.event], [{ kind:"SetWeight",payload:35434 },{ kind:"Lock",payload:34567 }]);
  assert.match(brief(JSON.parse(r.stdout)), /Replay · .*start .*SetWeight 35434 → .*Lock 34567/);
  assert.equal(proof.digest, e.currentExpressions.program.digest);
  const text = review().stdout;
  assert.match(text, /^FAILED.*\n.*division by zero during Second on Lock/);
  assert.match(text, /SetWeight 35434\n.*Lock 34567/);

  const { bindings: { weighMachine: m } } = await compile(gamma,file);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "independent", nowMs: () => 0 });
  try {
    db.createInstance(m, "test", init);
    db.dispatchEvent(m,"test",a.event);
    assert.throws(() => db.dispatchEvent(m,"test",b.event), ArithmeticError);
    assert.deepEqual(db.getState("test").state, { tag: "Second", value: 35434 });
    db.dispatchEvent(m,"test",{ kind:"Lock",payload:34568 });
    const result = db.getState("test");
    assert.equal(result.state.tag,"Done");
    assert.equal(result.state.value,0);
  } finally { db.close(); }
});

test("a safe rewrite and a stale proof cannot supply a failure", async t => {
  const { file, check, run } = setup(t);
  const baseline = check(weighing);
  const changed = weighing.replace("w - 35434","w - 35433");
  const good = check(changed);
  assert.deepEqual(good.evaluation.sites.map(s => [s.label,s.status]),
    [["condition","proved"],["Done","proved"]]);
  assert.equal(await expressionReplay(gamma,file,good),undefined);
  // Excluding one exact weight on the previous step is harder to
  // express as an interval. Preserve the no-satisfying-path control.
  const filtered = await run(weighing.replace("y > 0 &&", "y != 35434 && y > 0 &&"));
  assert.equal(filtered.status,"no-replay");
  assert.ok(!filtered.firstFailure);
  assert.equal(filtered.explored.satisfiable,0);
  const stale = await expressionReplay(gamma,file,baseline);
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/changed/);
});

test("test a rare initial branch directly, independently of the control graph", async t => {
  const { run } = setup(t);
  const narrow = `module Trial
version 1
type Score = Int where self >= 0 && self < 100000
states v1 { terminal Done(Int) }
machine Trial(n: Score) {
  init() => {
    if n * 2 > 24689 && n * 2 < 24691 { enter Done(12 / (n - 12345)) }
    else { enter Done(0) }
  }
}`;
  const r = await run(narrow);
  assert.equal(r.status, "failed", r.error);
  assert.deepEqual(r.firstFailure.trace,[{ init:{n:12345},atMs:0 }]);
  assert.equal(r.firstFailure.from,null);
  assert.equal(await run(narrow.replace("n - 12345","n - 12344")),undefined);
  const early = await run(narrow.replace("enter Done(12 / (n - 12345))","let ignored = 9007199254740991 + n enter Done(0)"));
  assert.equal(early.firstFailure.target.label,"let ignored");
  assert.equal(early.firstFailure.name,"ArithmeticError");
});

const read = `module SensorReading
version 1
external Sensor { send readonly read(timeout: Duration) -> Reading(Int) | TimedOut }
states v1 { Waiting terminal Done(Int) }
machine SensorReading uses Sensor {
  init() => { send Sensor.read(timeout: 3s) enter Waiting }
  state Waiting {
    on Sensor.read::Reading(n) => enter Done(42 / n)
    on Sensor.read::TimedOut => enter Done(0)
  }
}`;

test("require a delivered reply on a live request and respect executable guards", async t => {
  const { run } = setup(t);
  const r = await run(read);
  assert.equal(r.status,"failed", JSON.stringify(r));
  assert.deepEqual(r.firstFailure.trace[1].event,{kind:"Sensor.read::Reading",attemptId:1,claimGen:1,payload:0});
  const guarded = await run(read + "\ncontract { enforce positive on Sensor.read::Reading(n) => n > 0 }");
  assert.equal(guarded.status, "sampled", guarded.error);
  assert.ok(guarded.explored.guarded > 0);
  assert.ok(!guarded.firstFailure);
  const timed = await run(read.replace("42 / n","42").replace("::TimedOut => enter Done(0)", "::TimedOut => enter Done(42 / 0)"));
  assert.equal(timed.firstFailure.atMs,3000);
  assert.equal(timed.firstFailure.event,"Sensor.read::TimedOut");
});

test("a protocol-valid duration can still be an invalid timeout for this call", async t => {
  const { run } = setup(t);
  const variable = read.replace("SensorReading uses", "SensorReading(d: Duration) uses").replace("timeout: 3s","timeout: d")
    .replace("42 / n", "42");
  const r = await run(variable);
  assert.equal(r.status,"failed",JSON.stringify(r));
  assert.equal(r.firstFailure.name,"ProtocolError");
  const d = r.firstFailure.trace[0].init.d;
  assert.ok(Number.isSafeInteger(d) && (d === 0 || d > 2147483647));
  assert.equal(await run(variable.replace("timeout: d","timeout: 7s")),undefined);
});

test("carry init fields and typed caller records through a real alarm", async t => {
  const { run } = setup(t);
  const timed = `module Weight
version 1
event { Weigh { batch_id: String, total: Nat } }
states v1 { Pause(Int) Ready(Int) terminal Done(Int) }
machine Weight(batch_id: String) {
  init(item_weight: Int) => enter Pause(item_weight)
  state Pause(w) after 7ms => Start {
    ignore Weigh
    on Start => enter Ready(w)
  }
  state Ready(w) {
    on Weigh(job) => {
      if job.batch_id == batch_id && batch_id == "shipment" && w == 5432 && job.total == 12345 {
        enter Done(job.total / (w - 5432))
      } else { enter Done(0) }
    }
  }
}`;
  const report = await run(timed);
  assert.equal(report.status,"failed",JSON.stringify(report));
  const [a,b,c] = report.firstFailure.trace;
  assert.deepEqual(a.init, { batchId:"shipment", itemWeight:5432 });
  assert.deepEqual(b,{atMs:7,event:{kind:"Start",timerId:1,payload:{at:7}}});
  assert.deepEqual(c.event.payload,{batchId:"shipment",total:12345});
  assert.ok(c.atMs >= 7);
});

test("an opaque condition and a merely possible saved counter are not evidence of failure", async t => {
  const { check, file, run } = setup(t);
  const hidden = `module Hidden
version 1
states v1 { terminal Done(Int) }
machine Hidden(name: String, n: Int) {
  init() => { if name + "x" == "z" { enter Done(1 / n) } else { enter Done(1) } }
}`;
  const r = await run(hidden);
  assert.ok(r.explored.satisfiable);
  assert.equal(r.status,"sampled");
  assert.equal(r.firstFailure,undefined);
  const scheduler = await run(stripped("04-bench/exp1-scheduler/scheduler.gamma"));
  assert.equal(scheduler.open,3);
  assert.ok(scheduler.explored.paths > 0);
  assert.equal(scheduler.status,"no-replay");
  assert.ok(!scheduler.firstFailure);
  const base = check(weighing);
  const plan = inductionPlan(gamma, file, base.digest);
  const target = plan.handlers.find(h => h.event === "Lock");
  const gaps = new Set();
  const queries = [...proposals(plan, [{h:target,goal:"true"}], {explored:{}}, gaps, { ...prefixLimits, steps:2 })];
  assert.deepEqual(queries,[]);
  assert.ok(gaps.has("steps"));
});

test("solver values require complete, unambiguous typed assignments", () => {
  const q = { strings:["a","input-2"], variables:[
    {id:"x0_1",type:"string",field:"start.id"},{id:"x1_1",type:"string",field:"input.id"},
    {id:"x2_3",type:"number",field:"input.n"},{id:"x3_4",type:"boolean",field:"input.retry"},
  ]};
  const sample = "((x0_1 2) (x1_1 2) (x2_3 (- 7)) (x3_4 false))";
  const values = model(q,sample);
  assert.equal(values["start.id"],values["input.id"]);
  assert.ok(!q.strings.includes(values["start.id"]));
  assert.equal(values["input.n"],-7);
  assert.equal(values["input.retry"],false);
  for (const bad of [sample.replace("x0_1","x1_1"),sample.replace("7","9007199254740992"),sample.replace("false","2"),sample + "()"]) {
    assert.throws(() => model(q,bad));
  }
});

test("a legal duration can overflow the first addition at time one", async t => {
  const { run, review, file } = setup(t);
  const scheduler = stripped("04-bench/exp1-scheduler/scheduler.gamma");
  const mutant = scheduler.replace("if now > 9007199254740991 - window_ms", "if false");
  assert.notEqual(mutant, scheduler);
  const result = await run(mutant);
  assert.equal(result.status, "failed", result.error);
  const f = result.firstFailure;
  assert.deepEqual([f.event, f.atMs, f.target.label, f.name], ["init", 1, "let safe_until_ms", "ArithmeticError"]);
  assert.equal(f.trace.length, 1);
  const args = f.trace[0].init;
  assert.deepEqual(args.safeWindowMs, { tag:"Some", value:Number.MAX_SAFE_INTEGER });
  const fail = review("--json");
  assert.equal(fail.status, 1);
  assert.equal(JSON.parse(fail.stdout).status, "failed");

  const repaired = await run(scheduler);
  assert.ok(!repaired.firstFailure);
  const { bindings:{ taskSchedulerMachine:m } } = await compile(gamma, file);
  for (const now of [0, 1, 1700000000000]) {
    const store = new SqliteGammaStore({ dbPath:":memory:", bootId:"new", nowMs:() => now });
    try {
      const last = Number.MAX_SAFE_INTEGER - now;
      const create = (id, value) => store.createInstance(m, id, { ...args, safeWindowMs:{ tag:"Some", value } });
      assert.equal(create("exact", last).state.tag, "Running");
      const row = store.db.prepare("SELECT safe_until_ms FROM outbox WHERE instance_id='exact'").get();
      assert.equal(row.safe_until_ms, Number.MAX_SAFE_INTEGER);
      if (!now) continue;
      const failed = create("late", last + 1);
      assert.deepEqual(failed.state, { tag:"TimedOut", value:"window_out_of_range" });
      for (const table of ["outbox", "timers"]) {
        const n = store.db.prepare("SELECT COUNT(*) AS n FROM " + table + " WHERE instance_id='late'").get().n;
        assert.equal(n, 0);
      }
      assert.deepEqual(failed.emits, []);
    } finally { store.close(); }
  }
});

test("a failure at one absolute start and a later timer need only three seconds of elapsed time", async t => {
  const { run } = setup(t);
  const r = await run(`module Day
version 1
states v1 { Waiting(Int) terminal Done(Int) }
machine Day {
  init() => enter Waiting(if now == 1700000000017 { 0 } else { 1 })
  state Waiting(n) after 3s => Tick {
    on Tick => enter Done(1 / n)
  }
}`);
  assert.equal(r.status, "failed", r.error);
  assert.deepEqual(r.firstFailure.trace.map(s => s.atMs), [1700000000017, 1700000003017]);
  assert.equal(r.firstFailure.event, "Tick");
});
