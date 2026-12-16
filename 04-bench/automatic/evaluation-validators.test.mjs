// The oracle is the public store and an explicit truth table. Never
// select cases from the compiler's expression list or its model values.
import assert from "node:assert/strict";
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { ProtocolError,RefinementError,SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { printInduction } from "../../compiler/bin/model/induction-text.mjs";
import { expressionReplay } from "../../compiler/bin/model/expression-replay.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const record = 'Edit { delta: saved - 17, note: "old" }';
const binding = "let draft = "+record;
const option = "if saved == 17 { Some(0 - 1) } else { None }";

function framed(type,body,extra="") {
  return `module Adjustment
version 1
type Delta = Int where self != 0
type Edit { delta: Delta, note: String }
type Box { item: Edit }
type Named = Set(Delta) | Skip
${extra}
event { Apply }
states v1 { Ready(Nat) terminal Applied(${type}) }
machine Adjustment(n: Nat) {
  init() => enter Ready(n)
  state Ready(saved) {
    on Apply => {
      ${body}
    }
  }
}`;
}

function fixture(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-validation-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  return {dir,file};
}

async function truth(file,problem) {
  const {bindings:{adjustmentMachine:m}} = await compile(gamma,file);
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"oracle",nowMs:()=>0});
  try {
    const read = store.db.prepare("SELECT state_json,ver FROM envelopes WHERE id=?");
    for (const n of [...Array(34).keys(),Number.MAX_SAFE_INTEGER]) {
      const id = String(n);
      store.createInstance(m,id,{n});
      const before = read.get(id);
      const apply = () => store.dispatchEvent(m,id,{kind:"Apply"});
      if (problem && n===17) {
        assert.throws(apply,problem);
        assert.deepEqual(read.get(id),before);
        assert.deepEqual(store.claimPendingOutbox(id,0,m.protocol.command),[]);
      } else assert.ok(apply().accepted);
    }
  } finally { store.close(); }
}

async function probe(t,source,{problem=RefinementError,unsupported=false,valid=false}={}) {
  const {file} = fixture(t,source);
  await truth(file,valid ? undefined : problem);
  const r = sourceFacts(gamma,file);
  assert.equal(r.status,"proved",r.error);
  assert.equal(r.evaluation.status,"analyzed",r.evaluation.error);
  const sites = r.evaluation.sites;
  if (unsupported) {
    const missing = sites.find(s=>s.kind==="validator" && s.status==="unsupported");
    assert.equal(missing?.label,"Applied.Set",source);
    assert.match(missing.reason,/Could not model/);
    const lines = [];
    printInduction(r,line=>lines.push(line));
    assert.match(lines.join("\n"),/Could not check L\d+ Applied\.Set against the destination type/);
    return;
  }
  if (valid) {
    assert.ok(sites.every(s=>["proved","excluded"].includes(s.status)),JSON.stringify(sites));
    assert.equal(await expressionReplay(gamma,file,r),undefined);
    return;
  }
  assert.ok(sites.some(s=>s.status==="open"),source);
  const replay = await expressionReplay(gamma,file,r);
  assert.equal(replay.status,"failed",JSON.stringify(replay));
  const hit = replay.firstFailure;
  assert.equal(hit.replayed,true);
  assert.equal(hit.name,problem.name);
  assert.deepEqual(hit.trace,[{atMs:0,init:{n:17}},{atMs:0,event:{kind:"Apply"}}]);
  return hit;
}

test("an alias, inherited field or eager helper result cannot hide rejection at the destination", async t=>{
  const cases = [
    ["Delta","enter Applied(saved - 17)"],
    ["Edit","enter Applied("+record+")"],
    ["Edit",binding+" enter Applied(draft)"],
    ["Edit",binding+' enter Applied(draft with {note: "new"})'],
    ["Edit",'let changed = if saved == 17 { '+record+' } else { Edit {delta: 1,note:"ok"} } enter Applied(changed)'],
    ["Box",binding+" enter Applied(Box {item:draft})"],
    ["Edit","enter Applied(pack(saved))","fn pack(saved: Nat) -> Edit { "+binding+" draft }"],
    ["Option<Delta>","enter Applied(Some(saved - 17))"],
    ["Result<Delta,String>","enter Applied(Ok(saved - 17))"],
    ["Result<String,Delta>","enter Applied(Err(saved - 17))"],
    ["Result<Option<Edit>,String>",binding+" enter Applied(Ok(Some(draft)))"],
  ];
  for (const c of cases) await probe(t,framed(...c));
  await probe(t,framed("Option<Nat>","let answer = "+option+" enter Applied(answer)"),{problem:ProtocolError});
});

test("a repaired draft and an inactive payload have no failing validator", async t=>{
  await probe(t,framed("Edit",binding+" enter Applied(draft with {delta:1})"),{valid:true});
  await probe(t,framed("Option<Delta>","enter Applied(if saved == 17 { None } else { Some(saved - 17) })"),{valid:true});
  await probe(t,framed("Result<Delta,String>",'enter Applied(if saved == 17 { Err("zero") } else { Ok(saved - 17) })'),{valid:true});
});

test("a named constructor carried through a let checks only the selected payload",async t=>{
  const source = framed("Named","let value = Set(saved-17) enter Applied(value)");
  const hit = await probe(t,source);
  assert.equal(hit.target.label,"Applied.Set");
  await probe(t,source.replace("= Set(saved-17)", "= if saved == 17 { Skip } else { Set(saved-17) }"),{valid:true});
  // An incomplete tag set must still surface an unsupported obligation.
  const wide = Array.from({length:64},(_,i)=>"Case"+i).join(" | ");
  await probe(t,source.replace("| Skip","| "+wide),{unsupported:true});
});

test("an anonymous state update, emit and send must pass their destination schemas",async t=>{
  const anonymous = framed("Int","stay Ready(saved with {delta:saved.n-17})")
    .replace("Ready(Nat)","Ready { n:Nat, delta:Delta }")
    .replace("enter Ready(n)","enter Ready { n:n,delta:1 }");
  const update = await probe(t,anonymous);
  assert.equal(update.target.label,"Ready.delta");
  assert.equal(update.target.kind,"value");
  const roundTrip = await probe(t,anonymous.replace("stay Ready(saved with {delta:saved.n-17})",
    "let changed = saved with {delta:saved.n-17} stay Ready(changed)"));
  assert.equal(roundTrip.target.kind,"validator");
  const emit = framed("Int",binding+" emit Work.note(draft) enter Applied(0)",
    "external Work { emit note(edit: Edit) }")
    .replace("Adjustment(n: Nat) {","Adjustment(n: Nat) uses Work {");
  const note = await probe(t,emit);
  assert.equal(note.target.label,"Work.note.edit.delta");
  const send = framed("Int",binding+" send Work.save(draft,timeout:1s) enter Waiting",
    "external Work { send save(edit: Edit,timeout: Duration) -> Ack | TimedOut | UncertainCrash }")
    .replace("Adjustment(n: Nat) {","Adjustment(n: Nat) uses Work {")
    .replace("Ready(Nat)","Ready(Nat) Waiting")
    .replace("  state Ready(saved)", "  state Waiting { ignore Apply on Work.save::{Ack | TimedOut | UncertainCrash} => enter Applied(0) }\n  state Ready(saved)");
  const call = await probe(t,send);
  assert.equal(call.target.label,"Work.save.edit.delta");
});

test("review finds a failing prior launch even though Apply has nothing to vary",t=>{
  for (const [type,body,field] of [
    ["Edit",binding+" enter Applied(draft)","Applied.delta"],
    ["Option<Nat>","let answer = "+option+" enter Applied(answer)","Applied.Some"],
  ]) {
    const {file,dir} = fixture(t,framed(type,body));
    const review = invoke(dir,gamma,["review",file,"--json"]);
    assert.equal(review.status,1);
    const {status,evidence} = JSON.parse(review.stdout);
    assert.equal(status,"failed");
    const hit = evidence.currentExpressions.firstFailure;
    assert.ok(hit.replayed);
    assert.equal(hit.target.kind,"validator");
    assert.equal(hit.target.label,field);
    assert.equal(hit.event,"Apply");
    assert.equal(hit.trace[0].init.n,17);
    assert.ok(evidence.currentInduction.evaluation.sites.some(s=>s.kind==="expression" && s.status==="proved"));
  }
});

test("a resumed task checks the record before reading even one of its fields",async t=>{
  for (const repair of [false,true]) {
    const {file}=fixture(t,`module Roster
version 1
type Row { active: Bool }
type Active = Row where self.active
external Desk { send readonly lookup(id: String, timeout: Duration) -> Found(Row) | TimedOut }
task Roster(ticket: String) -> Bool key ticket uses Desk {
  let selected: Active = await Desk.lookup(ticket, timeout: 1s) as Checking {
    Found(row) => resume ${repair?"row with { active: true }":"row"}
    TimedOut => retry
  }
  return selected.active
}
view v1 -> Bool { Checking => false Returned(on_call) => on_call }`);
    const {bindings:{rosterMachine:m}}=await compile(gamma,file);
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"reader",nowMs:()=>0});
    t.after(()=>store.close());
    store.createInstance(m,"job",{ticket:"job"});
    const [{attemptId,claimGen}]=store.claimPendingOutbox("job",0,m.protocol.command);
    const reply=active=>store.dispatchEvent(m,"job",{
      kind:"Desk.lookup::Found",attemptId,claimGen,payload:{active},
    });
    if (!repair) {
      assert.throws(()=>reply(false),RefinementError);
      assert.equal(store.getState("job").state.tag,"Checking");
      assert.equal(store.db.prepare("SELECT status FROM outbox").get().status,"Dispatched");
    }
    assert.deepEqual(reply(!repair).state,{tag:"Returned",value:true});
    const result=sourceFacts(gamma,file);
    const check=result.evaluation.sites.find(s=>s.label==="let selected");
    assert.equal(check?.status,repair?"proved":"open");
    const failure=await expressionReplay(gamma,file,result);
    if (repair) assert.equal(failure,undefined);
    else {
      assert.equal(failure.status,"failed");
      assert.equal(failure.firstFailure.name,"RefinementError");
      assert.deepEqual(failure.firstFailure.trace.at(-1).event.payload,{active:false});
    }
  }
});
