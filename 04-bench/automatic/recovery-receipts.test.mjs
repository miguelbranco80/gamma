import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { checkBodies } from "../../compiler/bin/model/recovery-bodies.mjs";
import { validateSettlements } from "../../compiler/bin/model/recovery-settlements.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke } from "./bare.mjs";
import { fixture, gamma } from "./recovery-fixture.mjs";

const binder = `module Bindery
version 1
type Address { bin: Nat, label: String }
type Parcel { key: String, place: Address, express: Bool }
type Stamp { code: String, sealed: Parcel }
external Dock {
  send store(box: Parcel, timeout: Duration) -> Filed | TimedOut | UncertainCrash
  send readonly check(id: String, timeout: Duration) -> Certain(Stamp) | Empty | TimedOut
}
states v1 { Filing(Parcel) Checking(Parcel) terminal Accepted(String) terminal Examine terminal Lost }
machine Bindery uses Dock {
  init() => {
    let parcel = Parcel { key: "A-4", place: Address { bin: 7, label: "red" }, express: true }
    send Dock.store(parcel, timeout: 5s)
    enter Filing(parcel)
  }
  state Filing(box) {
    on Dock.store::Filed => enter Accepted("direct")
    on Dock.store::{TimedOut | UncertainCrash} => {
      send Dock.check(box.key, timeout: 1s)
      enter Checking(box)
    }
  }
  state Checking(box) {
    on Dock.check::Certain(doc) => {
      if doc.sealed == box && doc.code != "" { enter Accepted(doc.code) }
      else { enter Examine }
    }
    on Dock.check::{Empty | TimedOut} => enter Lost
  }
}
view v1 -> String {
  Filing | Checking => "pending"
  Accepted(code) => code
  Examine => "verify"
  Lost => "missing"
}`;

function sites(report) {
  assert.equal(report.status,"sampled",report.message);
  assert.deepEqual(checkBodies(report.cases),report.bodies);
  validateSettlements(report);
  const selected = report.cases.filter(c=>c.recovery.receiptPrefixes);
  for (const c of selected) {
    const r = c.recovery;
    assert.ok(r.echoPrefixes+r.receiptPrefixes<=report.bounds.echoPrefixes);
    assert.ok(r.outcomes.slice(0,-r.receiptPrefixes).every(o=>!o.receipt));
    assert.ok(r.outcomes.slice(-r.receiptPrefixes).every(o=>o.receipt));
  }
  return selected;
}
const probes = c => c.recovery.outcomes.filter(o=>o.receipt);

test("two cold images accept a matching receipt and distinguish every single-field change", t=>{
  const supply = readFileSync(join(import.meta.dirname,"../auto-holdout/supply/app.gamma"),"utf8");
  const {dir} = fixture(t,supply);
  const result = invoke(dir,gamma,["recover","app.gamma","--out","saved"]);
  assert.equal(result.status,0,result.stderr+result.stdout);
  assert.match(result.stdout,/After Pool.move::TimedOut.*Pool.receipt::Found.*generation 2/);
  assert.match(result.stdout,/Copied load into move.*Done/);
  assert.match(result.stdout,/reference="".*move.stockRevision.*Investigate/);
  assert.match(result.stdout,/hypothetical answers.*independent/);
  const report = JSON.parse(readFileSync(join(dir,"saved/report.json")));
  const selected = sites(report);
  assert.deepEqual(selected.map(c=>c.cut),["after-write","read-in-flight"]);
  const held = report.cases.find(c=>c.cut==="before-write");
  assert.ok(held.recovery.outcomes.some(o=>o.delayedOriginal && !o.delayedOriginal.recordsAtRead.length));
  for (const [i,c] of selected.entries()) {
    const rows = probes(c);
    assert.equal(rows.length,9);
    assert.equal(c.recovery.outcomes.some(o=>!o.receipt && o.state.tag==="Done"),false);
    assert.equal(rows[0].receipt.loss,i ? "Pool.move::TimedOut" : "Pool.move::UncertainCrash");
    assert.deepEqual(rows[0].trace.at(-1).answer.move,held.interrupted.payload.load);
    assert.deepEqual(rows.map(o=>o.state.tag),["Done","Investigate","Done",...Array(6).fill("Investigate")]);
    assert.deepEqual(rows.slice(3).map(o=>o.receipt.changed[1]).sort(),Object.keys(held.interrupted.payload.load).sort());
    for (const o of rows) {
      assert.deepEqual(o.trace.at(-1).replyTo,{attemptId:4,claimGen:i+1});
      assert.deepEqual(o.writes,c.saved.writes);
      assert.equal(o.reason,"terminal");
      assert.equal(o.views.v1.phase,o.state.tag==="Done" ? "moved" : "review");
    }
  }
});

// Independent driver. Leave a real write or its subsequent lookup in
// flight, reopen under another boot, then answer only the actual claim.
async function oracle(p,path,lostRead,reply) {
  let now=0;
  const open = bootId=>new SqliteGammaStore({dbPath:path,bootId,nowMs:()=>now});
  const stop = new Error("stop");
  const first = open("first");
  try {
    const r = createRunner(p.machine,first,{async execSend(c) {
      if (!lostRead || c.readonly) throw stop;
      now += c.timeoutMs;
      return {tag:"TimedOut"};
    }});
    r.create("parcel",{});
    if (lostRead) await r.pump("parcel");
    await assert.rejects(r.pump("parcel"),stop);
  } finally {first.close();}
  const cold = open("next");
  try {
    const r = createRunner(p.machine,cold,{async execSend(c) {
      assert.deepEqual([c.kind,c.attemptId,c.claimGen,c.payload],["Dock.check",2,lostRead ? 2 : 1,{id:"A-4"}]);
      return structuredClone(reply);
    }});
    const result = await r.pump("parcel");
    assert.equal(result.abandonedRecovered,1);
    assert.equal(result.intentsDispatched,1);
    return r.getState("parcel").state;
  } finally {cold.close();}
}

test("a different service and a nested parcel agree with a separate SQLite driver",async t=>{
  const {dir,run} = fixture(t,binder);
  const p = await program(gamma,join(dir,"app.gamma"));
  const selected = sites(run());
  assert.equal(selected.length,2);
  let n=0;
  for (const c of selected) {
    const values = probes(c);
    assert.deepEqual(values.map(o=>o.receipt.changed.join(".")),
      ["","code","code","sealed.key","sealed.place.bin","sealed.place.label","sealed.express"]);
    const [baseline] = values;
    const stamp = baseline.trace.at(-1).answer;
    assert.deepEqual(stamp,{code:"code-1",sealed:{key:"A-4",place:{bin:7,label:"red"},express:true}});
    for (const o of values) {
      const reply = o.trace.find(t=>t.send).reply;
      const expected = o.receipt.changed.length===0 || reply.value.code==="code-2" ? "Accepted" : "Examine";
      assert.equal(o.state.tag,expected);
      const reconstructed = structuredClone(reply.value);
      const path = o.receipt.changed;
      if (path.length) {
        const get = root=>path.slice(0,-1).reduce((v,k)=>v[k],root);
        const k = path.at(-1);
        assert.notEqual(get(reconstructed)[k],get(stamp)[k]);
        get(reconstructed)[k]=get(stamp)[k];
      }
      assert.deepEqual(reconstructed,stamp);
      const state = await oracle(p,join(dir,"oracle-"+n+++".db"),c.cut==="read-in-flight",reply);
      assert.deepEqual(state,o.state);
    }
  }
});

test("existing schedules stay in order and get all echo slots first",t=>{
  const {dir,run,mutate} = fixture(t,binder);
  const full = run();
  for (const c of sites(full)) {
    c.recovery.outcomes=c.recovery.outcomes.filter(o=>!o.receipt);
    delete c.recovery.receiptPrefixes;
  }
  const search = "compiler/bin/model/recovery-search.mjs";
  mutate(search,"bounds.echoPrefixes-echoPrefixes","0");
  const ordinary = run();
  assert.deepEqual(ordinary.cases,full.cases);
  assert.deepEqual(ordinary.discovery,full.discovery);
  assert.deepEqual(ordinary.bounds,full.bounds);
  mutate(search,"echoPrefixes: 16","echoPrefixes: 2");
  const limited = run();
  assert.deepEqual(sites(limited).map(c=>c.recovery.receiptPrefixes),[2,2]);
  assert.ok(limited.gaps.includes("Receipt echo reached its prefix limit"));

  // A scalar echo generated from a nested read body needs both slots
  // to get to the actual repeated write. It retains first priority.
  const mixed = binder.replace("check(id: String","check(where: Address")
    .replace("Certain(Stamp) | Empty","Certain(Stamp) | Counter(Nat) | Empty")
    .replace("Dock.check(box.key,","Dock.check(box.place,")
    .replace("on Dock.check::{Empty", "on Dock.check::Counter(n) => { send Dock.store(box, timeout: 5s) enter Filing(box) } on Dock.check::{Empty");
  writeFileSync(join(dir,"app.gamma"),mixed);
  const {recovery} = run().cases.find(c=>c.cut==="after-write");
  assert.equal(recovery.echoPrefixes,2);
  assert.equal(recovery.receiptPrefixes,undefined);
  assert.ok(recovery.outcomes.some(o=>o.echo==="Dock.check::Counter" && o.trace.some(s=>s.repeat)));
});

test("guards, nominal types, service boundaries and actual application logic matter",t=>{
  const {run,dir} = fixture(t,binder);
  const inspect = text=>{
    writeFileSync(join(dir,"app.gamma"),text);
    return sites(run()).flatMap(probes);
  };
  const weak = binder.replace("doc.sealed == box","doc.sealed.key == box.key");
  const changes = inspect(weak).filter(o=>o.receipt.changed.join(".")==="sealed.place.label");
  assert.deepEqual(changes.map(o=>o.state.tag),["Accepted","Accepted"]);
  writeFileSync(join(dir,"app.gamma"),binder+"\ncontract { enforce guarded on Dock.check::Certain(k,doc) => doc.sealed.key == k && doc.code != \"\" }");
  const report = run();
  assert.ok(report.gaps.includes("An ordinary trial found no accepted sample for Dock.check::Certain. A receipt probe succeeded."));
  assert.equal(report.gaps.includes("No accepted sample for Dock.check::Certain"),false);
  const guarded = sites(report).flatMap(probes);
  assert.equal(guarded.length,10);
  assert.ok(!guarded.some(o=>o.trace.at(-1).answer.code==="" || o.receipt.changed.join(".")==="sealed.key"));
  for (const source of [
    weak.replace("type Stamp","type Copy { key: String, place: Address, express: Bool }\ntype Stamp").replace("sealed: Parcel","sealed: Copy"),
    binder.replace("box: Parcel, timeout","box: Parcel, other: Parcel, timeout").replace("parcel, timeout","parcel, parcel, timeout"),
    binder.replace("send readonly check","}\nexternal Index { send readonly check").replace("uses Dock","uses Dock, Index").replaceAll("Dock.check","Index.check"),
  ]) assert.deepEqual(inspect(source),[]);
});

test("scripts and adapter replies cannot change after selection",t=>{
  const {run,mutate} = fixture(t,binder);
  const source = "compiler/bin/model/recovery-search.mjs";
  const push = "receipts.push([{ ...path[0], ...probe }])";
  for (const edit of ["probe.receipt.claimGen++","probe.atMs=37","probe.replies[0].value.sealed.place.bin++"]) {
    mutate(source,push,"{ "+edit+"; "+push+"; }");
    run(/Lookup receipt or live handoff changed/);
  }
  mutate(source,push,push);
  const seen = "const reply = machine.protocol ? snapshotValue(response) : response;";
  mutate("runtime/src/runner.ts",seen,'if (response.value?.code==="code-2") response.value.code="altered";\n    '+seen);
  run(/did not settle exactly one recovered lookup/);
});
