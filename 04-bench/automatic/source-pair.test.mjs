// Find a joint input, then exercise both actual machines independently.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { sourcePair } from "../../compiler/bin/model/source-pair.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

function setup(t, before, after) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-product-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [join(dir,"old.gamma"),join(dir,"next.gamma")];
  writeFileSync(files[0],before);
  writeFileSync(files[1],after);
  const proofs = files.map(file => sourceFacts(gamma,file));
  for (const p of proofs) assert.equal(p.status,"proved",p.error);
  const e = { compatibility:{ status:"compatible" }, proof:{ status:"unverified" },
    previousInduction:proofs[0], currentInduction:proofs[1] };
  return { files, e, review:(...args) => invoke(dir,gamma,["review",...files,...args]),
    run:(extra = {}) => sourcePair(gamma,files,{ ...e, ...extra }) };
}

const original = `module Weigh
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
        enter Done(1)
      } else { enter Done(0) }
    }
  }
}`;
const edited = original.replace("Done(1)","Done(2)");

test("a shared three-input execution distinguishes two successful decisions missed by ordinary comparison", async t => {
  const { files,review } = setup(t,original,edited);
  const r = review("--json");
  const { evidence:e, status } = JSON.parse(r.stdout);
  assert.equal(r.status,1,r.stderr);
  assert.equal(status,"changed");
  assert.equal(e.proof.status,"unverified");
  assert.equal(e.search.status,"sampled");
  assert.ok(!e.search.change);
  assert.equal(e.sourceReplay.status,"changed");
  const { inputs, path, before, after, sharedInputs } = e.sourceReplay.change;
  assert.deepEqual([path,before,after,sharedInputs],["result.value",1,2,3]);
  const [{ init }, first, last] = inputs;
  assert.ok(init.x > 12000 && init.x < 12346);
  assert.deepEqual([first.event,last.event],[{ kind:"SetWeight",payload:35434 },{ kind:"Lock",payload:34567 }]);
  for (const [i,file] of files.entries()) {
    const { bindings:{ weighMachine:m } } = await compile(gamma,file);
    const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"independent", nowMs:() => 0 });
    try {
      for (const [id, n] of [["match",34567],["neighbor",34568]]) {
        db.createInstance(m,id,init);
        db.dispatchEvent(m,id,{ kind:"SetWeight",payload:35434 });
        db.dispatchEvent(m,id,{ kind:"Lock",payload:n });
        assert.deepEqual(db.getState(id).state,{ tag:"Done",value: n === 34567 ? i+1 : 0 });
      }
    } finally { db.close(); }
  }
  const text = review().stdout;
  assert.match(text,/^CHANGED.*\n.*SQLite · result.value 1 → 2.*\n.*start.*\n.*SetWeight 35434\n.*Lock 34567/);
  assert.doesNotMatch(text,/No differing execution|Equivalence remains/);
});

test("independent old and new saved values and tags can reconverge behind a view", async t => {
  const view = `
view v1 -> String {
  First => "weighing"
  Second(w) => "locked"
  Done(v) => "ready"
}`;
  const renamed = edited.replaceAll("Second","Recorded").replace("Recorded(y)","Recorded(y + 1)")
    .replace("w + v == 70001","w + v == 70002");
  const exposed = await setup(t,original,renamed).run();
  assert.equal(exposed.status,"changed",JSON.stringify(exposed));
  assert.deepEqual(exposed.change.inputs.slice(1).map(i => i.event.payload),[35434,34567]);
  const {run} = setup(t, original + view, renamed + view.replace("Second","Recorded"));
  const hidden = await run();
  assert.equal(hidden.status,"sampled",JSON.stringify(hidden));
  assert.ok(hidden.explored.completed > 0);
  assert.equal(hidden.change,undefined);
});

test("treat string literals by value even when the two compilations number them differently", async t => {
  const source = `module Choice
version 1
event { Pick(String) }
states v1 { Ready terminal Done(String) }
machine Choice {
  init() => enter Ready
  state Ready {
    on Pick(n) => {
      if n == "amber" || n == "green" { enter Done("accepted") }
      else { enter Done("rejected") }
    }
  }
}`;
  const reordered = source.replace('n == "amber" || n == "green"','n == "green" || n == "amber"');
  const same = await setup(t,source,reordered).run();
  assert.equal(same.explored.satisfiable,0,JSON.stringify(same));
  const altered = await setup(t,source,reordered.replace('"amber"','"blue"')).run();
  assert.equal(altered.status,"changed",JSON.stringify(altered));
  const choice = altered.change.inputs[1].event.payload;
  assert.ok(["amber","blue"].includes(choice));
  assert.deepEqual([altered.change.before,altered.change.after],choice === "amber"
    ? ["accepted","rejected"] : ["rejected","accepted"]);
});

const read = `module TestRead
version 1
external Sensor { send readonly read(timeout: Duration) -> Reading(Int) | TimedOut }
states v1 { Waiting terminal Done(Int) }
machine TestRead uses Sensor {
  init() => { send Sensor.read(timeout: 3s) enter Waiting }
  state Waiting {
    on Sensor.read::Reading(n) => {
      if n == 24691 { enter Done(1) } else { enter Done(0) }
    }
    on Sensor.read::TimedOut => enter Done(0)
  }
}`;

test("delivered replies need real attempts and both versions must accept them", async t => {
  const diff = read.replace("Done(1)","Done(2)");
  const r = await setup(t,read,diff).run();
  assert.equal(r.change.after,2);
  assert.deepEqual(r.change.inputs[1].event,{ kind:"Sensor.read::Reading",attemptId:1,claimGen:1,payload:24691 });
  const rule = "\ncontract { enforce low on Sensor.read::Reading(n) => n < 20000 }";
  for (const versions of [[read + rule,diff],[read,diff + rule]]) {
    const sample = await setup(t,...versions).run();
    assert.equal(sample.status,"no-replay",JSON.stringify(sample));
    assert.ok(sample.gaps.includes("unreplayed") || sample.explored.guarded > 0);
    assert.equal(sample.change,undefined);
  }
  const missing = s => s.replace("send Sensor.read(timeout: 3s) ","");
  const without = await setup(t,missing(read),missing(diff)).run();
  assert.equal(without.status,"no-replay");
  assert.ok(without.gaps.includes("no matching input"));
});

test("find the first changed issued amount even if both machines stay on the same route", async t => {
  const source = read.replace("read(timeout: Duration)","read(count: Int, timeout: Duration)")
    .replace("send Sensor.read(timeout:","send Sensor.read(1, timeout:")
    .replace("enter Done(1)", "send Sensor.read(n, timeout: 3s) enter Waiting");
  const sample = await setup(t,source,source.replace("read(n,", "read(n + 1,")).run();
  assert.equal(sample.status,"changed",JSON.stringify(sample));
  assert.deepEqual([sample.change.path, sample.change.before, sample.change.after],
    ["requests[0].payload.count",24691,24692]);
});

test("a preserved edit, a stale program or an unavailable proof must not gain a verdict from search", async t => {
  const { e,files,run } = setup(t,original,original);
  assert.equal(await run({ proof:{status:"proved"} }),undefined);
  assert.equal(await run({ currentInduction:{status:"unverified"} }),undefined);
  assert.equal(await run({ compatibility:{status:"incompatible"} }),undefined);
  const same = await run();
  assert.equal(same.explored.satisfiable,0,JSON.stringify(same));
  writeFileSync(files[0],edited);
  const stale = await run();
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/changed/);
  assert.equal(await run({ search:{ change:{} } }),undefined);
  assert.equal(e.currentInduction.digest,(await compile(gamma,files[1])).digest);
  assert.notEqual(e.previousInduction.digest,(await compile(gamma,files[0])).digest);
});

test("a joint answer can require several independent writes before the question", async t => {
  const code = `module Weights
version 1
type Mass = Nat where self <= 100
type Bin { left: Mass, middle: Mass, right: Mass }
event { Left(Mass) Middle(Mass) Right(Mass) Weigh }
states v1 { Open(Bin) terminal Total(Nat) }
machine Weights {
  init() => enter Open(Bin { left: 0, middle: 0, right: 0 })
  state Open(b) {
    on Left(n) => stay Open(b with { left: n })
    on Middle(n) => stay Open(b with { middle: n })
    on Right(n) => stay Open(b with { right: n })
    on Weigh => {
      if b.left + b.middle == 137 && b.left - b.middle == 11 && b.right + b.middle == 100 {
        enter Total(b.left + b.middle + b.right)
      } else { stay Open(b) }
    }
  }
}`;
  const edited = code.replace("+ b.right)", "+ b.left)");
  const { review } = setup(t, code, edited);
  const { status, evidence } = JSON.parse(review("--json").stdout);
  assert.equal(status, "changed");
  const { change, explored, bounds } = evidence.sourceReplay;
  assert.ok(explored.paths <= bounds.paths && explored.assignments <= bounds.assignments);
  assert.deepEqual(change.inputs.slice(1).map(x => x.event), [
    { kind: "Left", payload: 74 }, { kind: "Middle", payload: 63 },
    { kind: "Right", payload: 37 }, { kind: "Weigh" },
  ]);
  assert.deepEqual([change.before, change.after], [174, 211]);
  // Without the last writer the differing exit is unreachable.
  const block = source => source.replace("stay Open(b with { right: n })", "stay Open(b)");
  const blocked = await setup(t, block(code), block(edited)).run();
  assert.equal(blocked.status, "no-replay", blocked.error);
  assert.equal(blocked.explored.satisfiable, 0);
});

test("a later timer change needs a real wake and a common clock", async t => {
  const code = `module Inspection
version 1
states v1 { Paused Delayed terminal Done }
machine Inspection(batch: Int) {
  init() => enter Paused
  state Paused after 5ms => Start {
    on Start => { if batch == 99817 { enter Delayed } else { enter Done } }
  }
  state Delayed after 7ms => Stop { on Stop => enter Done }
}`;
  const r = await setup(t,code,code.replace("7ms","9ms")).run();
  assert.equal(r.status,"changed",JSON.stringify(r));
  assert.deepEqual(r.change.inputs,[{ init:{batch:99817},atMs:0 },
    { event:{kind:"Start",timerId:1,payload:{at:5}},atMs:5 }]);
  assert.deepEqual([r.change.path,r.change.before,r.change.after],["timers[0].dueAtMs",12,14]);
});
