// An inspection sample can deliberately have a different count from the batch.
// Use the actual outbox with fresh inputs, including omitted and repeated jobs.
import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { requestConditions } from "../../compiler/bin/model/request-conditions.mjs";
import { requestValueLines } from "../../compiler/bin/model/request-values.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = `module Workshop
version 1
external Desk {
  send inspect(batch: String, piece_count: Int, timeout: Duration) -> Ready | TimedOut | UncertainCrash
  send pack(piece_count: Int, label: String, timeout: Duration) -> Sent | TimedOut | UncertainCrash
}
states v1 { Reviewing Packing terminal Finished }
machine Workshop(run_id: String, total_units: Int, proceed: Bool) uses Desk {
  init() => { send Desk.inspect(run_id, 3, timeout: 1s) enter Reviewing }
  state Reviewing {
    on Desk.inspect::Ready => if proceed {
      send Desk.pack(total_units,run_id,timeout: 1s)
      enter Packing
    } else { enter Finished }
    on Desk.inspect::{TimedOut | UncertainCrash} => enter Finished
  }
  state Packing {
    on Desk.pack::TimedOut => {
      send Desk.pack(total_units,run_id,timeout: 1s)
      enter Packing
    }
    on Desk.pack::{Sent | UncertainCrash} => enter Finished
  }
}`;

const explain = e=>requestValueLines(e,{includeCondition:true});
async function inspect(t,code) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-condition-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,code);
  const run = invoke(dir,gamma,["review","main.gamma","--out","out"]);
  assert.equal(run.status,0,run.stdout+run.stderr);
  const r = JSON.parse(readFileSync(join(dir,"out/report.json")));
  assert.equal(r.status,"analyzed");
  const { bindings,digest } = await compile(gamma,file);
  return { file,digest,e:r.evidence,m:bindings.workshopMachine,detail:run.stdout,short:brief(r) };
}

function observe(machine,totalUnits,proceed=true) {
  let now = 11;
  const s = new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>now});
  try {
    s.createInstance(machine,"i",{runId:"job",totalUnits,proceed});
    const claim = ()=>s.claimPendingOutbox("i",now,machine.protocol.command);
    const settle = ({kind,attemptId,claimGen},tag)=>
      assert.ok(s.dispatchEvent(machine,"i",{kind:kind+"::"+tag,attemptId,claimGen}).accepted);
    const [a] = claim();
    assert.equal(a.kind,"Desk.inspect");
    settle(a,"Ready");
    if (!proceed) {
      assert.deepEqual(claim(),[]);
      return [a.payload];
    }
    const [b] = claim();
    now += 1000;
    settle(b,"TimedOut");
    const [c] = claim();
    assert.deepEqual([b.kind,c.kind],["Desk.pack","Desk.pack"]);
    return [a.payload,b.payload,c.payload];
  } finally { s.close(); }
}

test("the same conditional difference holds for all retries, reversed roles and renamed fields",async t=>{
  const reversed = source.replace("Desk.inspect(run_id, 3","Desk.inspect(run_id, total_units")
    .replaceAll("Desk.pack(total_units,","Desk.pack(3,").replaceAll("piece_count","units");
  for (const [code,field] of [[source,"pieceCount"],[reversed,"units"]]) {
    const {e,m,detail,short,digest} = await inspect(t,code);
    const conditions = e.currentExchanges.requestConditions;
    assert.equal(conditions.digest,digest);
    assert.equal(conditions.rows.length,1);
    const row = conditions.rows[0];
    assert.deepEqual(row.whenDifferent,{a:"start.total_units",op:"!=",b:3});
    assert.equal(row.write.lines.length,2);
    assert.equal(row.request.field,field);
    const [replay,rule] = explain(e);
    assert.ok(replay.startsWith("SQLite replay"));
    assert.ok(rule.includes(field+" differs exactly when start.total_units != 3"));
    for (const text of [detail,short]) assert.ok(text.includes(replay)&&text.includes(rule),text);
    for (const amount of [Number.MIN_SAFE_INTEGER,-1,0,3,4,Number.MAX_SAFE_INTEGER]) {
      const [first,...later] = observe(m,amount);
      assert.equal(first[field],code===source ? 3 : amount);
      for (const next of later) assert.equal(first[field]!==next[field],amount!==3);
    }
    assert.equal(observe(m,4,false).length,1);
  }
});

test("matching sources, unlike fields and one changed constructor cannot produce the rule",async t=>{
  const equal = await inspect(t,source.replace("run_id, 3,","run_id, total_units,"));
  assert.deepEqual(explain(equal.e),[]);
  assert.ok(equal.e.current.requestSources.equal.some(g=>g.includes("Desk.inspect.pieceCount") && g.includes("Desk.pack.pieceCount")));
  const renamed = await inspect(t,source.replace("piece_count: Int","sample_size: Int"));
  assert.deepEqual(explain(renamed.e),[]);
  const branch = source.replace("init() =>","init() => if total_units == 3 { send Desk.inspect(run_id,4,timeout: 1s) enter Reviewing } else");
  const drift = source.replace("on Desk.pack::TimedOut => {\n      send Desk.pack(total_units,",
    "on Desk.pack::TimedOut => {\n      send Desk.pack(4,");
  for (const [code,expected] of [[branch,[4,3,3]],[drift,[3,3,4]]]) {
    const {e,m} = await inspect(t,code);
    assert.deepEqual(observe(m,3).map(p=>p.pieceCount),expected);
    assert.equal(e.currentExchanges.requestConditions,undefined);
    assert.deepEqual(explain(e),[]);
  }
});

test("lost source, mismatched evidence and missing send projections decline the generalization",async t=>{
  const {e,file,digest} = await inspect(t,source);
  const [replay,rule] = explain(e);
  assert.ok(rule);
  for (const edit of [
    (c)=>c.digest="another build",
    (c)=>c.rows[0].whenDifferent.b=2,
    (c)=>c.rows[0].write.lines.pop(),
    (c)=>c.rows[0].request.term=["int",2],
    (c)=>c.rows[0].write.term=["arg","other"],
  ]) {
    const copy = structuredClone(e);
    edit(copy.currentExchanges.requestConditions);
    assert.deepEqual(explain(copy),[replay]);
  }
  const plan = inductionPlan(gamma,file,digest,{exchange:true});
  for (const edit of [
    (s)=>delete s.fields["sent.piece_count"],
    (s)=>s.fields["sent.piece_count"]="3",
    (s)=>s.shape["sent.piece_count"]="String",
    (s)=>s.operation+=".another",
    (_,p)=>p.exchangeTerms.all.find(f=>f.name==="Desk.pack.pieceCount").lines.pop(),
  ]) {
    const copy = structuredClone(plan);
    const retry = copy.handlers.find(h=>h.event==="Desk.pack::TimedOut").routes[0].sends[0];
    edit(retry,copy);
    assert.equal(requestConditions(copy,e.currentExchanges.rows),undefined,String(edit));
  }
});
