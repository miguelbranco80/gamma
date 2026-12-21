// A terminal state can store different constructors behind the same view.
// Compare every active field, including data carried across the lost answer.
import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { checkEquation,question } from "../../compiler/bin/model/receipt-equation.mjs";
import { receiptPaths } from "../../compiler/bin/model/receipt-paths.mjs";
import { invoke,stripped } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-receipt-variants-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test("a stripped transfer preserves the saved approval and the fresh receipt after either loss",async t=>{
  const dir = scratch(t), file = join(dir,"transfer.gamma");
  writeFileSync(file,stripped("04-bench/exp2-payout/tests/fixtures/transfer.gamma"));
  const p = await enforcedProgram(bin,file);
  const inputs = [{init:{id:"transfer-27",gross:300},atMs:0},
    {atMs:0,event:{kind:"Bank.approve::Approved",attemptId:1,claimGen:1,payload:"permit-92"}}];
  const seeds = {groups:new Map([[0,[inputs]]]),gaps:[]};
  const plan = inductionPlan(bin,file,p.info.digest,{});
  for (const loss of ["TimedOut","UncertainCrash"]) {
    const r = await receiptPaths(bin,file,p.info.digest,seeds,undefined,dir,loss);
    assert.equal(r.status,"sampled",r.error);
    const [row] = r.agreement.rows, [s] = r.samples;
    assert.equal(row.status,"proved",row.reason);
    assert.equal(s.sameTerminal,true);
    const receipt = s.direct.history.inputs[0].event.payload;
    assert.notEqual(receipt,"permit-92");
    const expected = {tag:"Returned",value:{tag:"Paid",value:{proof:"permit-92",receipt}}};
    assert.deepEqual(s.direct.ending.result,expected);
    assert.deepEqual(s.recovered.ending.result,expected);
    assert.equal(s.recovered.history.read.boot,loss==="TimedOut" ? 1 : 2);
    assert.equal(row.proof.build,p.info.digest);
    assert.equal(row.proof.digest,hash(readFileSync(join(dir,row.proof.file))));
    assert.deepEqual(invoke(dir,"z3",[row.proof.file]).stdout.trim().split(/\r?\n/),["sat","unsat"]);

    const q = question(s);
    const route = (plan,event)=>plan.handlers.find(h=>h.event===event).routes[0];
    // A missing link leaves the recovered proof free to differ. A missing
    // terminal projection must instead prevent the comparison entirely.
    const partial = structuredClone(plan);
    delete route(partial,q.loss).updates["saved.proof"];
    assert.equal(checkEquation(p,partial,q).status,"open");
    for (const damage of [
      r=>delete r.updates["saved.#is_Paid"], r=>r.updates["saved.#is_Unknown"]="true",
      r=>delete r.updates["saved.#as_Paid.receipt"],
      (_,s)=>delete s.slots["saved.#as_Paid.proof"], (_,s)=>s.slots["saved.#as_Paid.proof"]="Int",
      (_,s)=>delete s.slots["saved.#is_Cancelled"],
      r=>r.sends.push({}), r=>r.localReplies.push("true")
    ]) {
      const bad = structuredClone(plan);
      damage(route(bad,q.recovered),bad.states.find(s=>s.tag==="Returned"));
      assert.throws(()=>checkEquation(p,bad,q),/fully represented|Incomplete/);
    }
    // Even identical malformed replies cannot prove agreement.
    for (const flag of ["true","(= 1 2)"]) {
      const bad=structuredClone(plan);
      for (const event of [q.direct,q.recovered]) {
        const values=route(bad,event).updates;
        values["saved.#is_Paid"]=values["saved.#is_Cancelled"]=flag;
      }
      assert.notEqual(checkEquation(p,bad,q).status,"proved");
    }
  }
});

const issued = "Issued(Details { member_id: key, amount: n })";
const found = "on Index.lookup::Found(n) => {";
const source = `module Stamp
version 1
type Details { member_id: String, amount: Nat }
type Reply = Issued(Details) | Changed(Details) | Missing
external Index {
  send post(key: String, timeout: Duration) -> Accepted(Nat) | TimedOut | UncertainCrash
  send readonly lookup(key: String, timeout: Duration) -> Found(Nat) | TimedOut
}
states v1 { Posting Checking terminal Done(Reply) terminal Stopped }
machine Stamp(key: String) uses Index {
  init() => { send Index.post(key, timeout: 2s) enter Posting }
  state Posting {
    on Index.post::Accepted(n) => {
      if n == 0 { enter Done(Missing) }
      else { enter Done(${issued}) }
    }
    on Index.post::{TimedOut | UncertainCrash} => {
      send Index.lookup(key, timeout: 2s)
      enter Checking
    }
  }
  state Checking {
    ${found}
      if n == 0 { enter Done(Missing) }
      else { enter Done(${issued}) }
    }
    on Index.lookup::TimedOut => enter Stopped
  }
}
view v1 -> String { Posting | Checking => "pending" Done(outcome) => "closed" Stopped => "closed" }`;

async function run(dir,code) {
  const file = join(dir,"app.gamma");
  writeFileSync(file,code);
  const p = await enforcedProgram(bin,file);
  const groups = new Map([[0,[[{init:{key:"book"},atMs:0}]]]]);
  return receiptPaths(bin,file,p.info.digest,{groups,gaps:[]});
}

test("matching unit and record routes agree until a hidden tag or value changes",async t=>{
  const dir = scratch(t);
  assert.equal((await run(dir,source)).agreement.rows[0].status,"proved");
  for (const changed of ["Missing",issued.replace("Issued","Changed"),
    issued.replace("key",'"other"'),issued.replace("amount: n","amount: n + 1")]) {
    const r = await run(dir,source.replace(found,found+" if n == 409633 { enter Done("+changed+") } else"));
    assert.equal(r.status,"sampled",r.error);
    const [row] = r.agreement.rows, [s] = r.samples;
    assert.equal(row.status,"open");
    assert.equal(row.initial.sameTerminal,true);
    assert.equal(r.search.confirmed,1);
    assert.equal(s.direct.history.inputs[0].event.payload,409633);
    assert.equal(s.recovered.history.inputs[1].event.payload,409633);
    assert.equal(s.sameTerminal,false);
    assert.equal(s.difference,undefined);
  }
});

test("a changed constructor in SQLite invalidates the replay even behind a constant view",async t=>{
  const store = SqliteGammaStore.prototype, dispatch = store.dispatchEvent;
  t.mock.method(store,"dispatchEvent",function(machine,id,event) {
    const result = dispatch.call(this,machine,id,event);
    if (event.kind==="Index.lookup::Found") {
      this.db.prepare("UPDATE envelopes SET state_json=json_set(state_json,'$.value.tag','Changed') WHERE id=?").run(id);
    }
    return result;
  });
  const r = await run(scratch(t),source.replaceAll("n == 0","n < 0"));
  assert.equal(r.status,"unverified");
  assert.match(r.error,/Different committed state/);
  assert.deepEqual(r.samples,[]);
  assert.equal(r.agreement,undefined);
});

test("equal assembled members agree, but a rejected reply or eager failure supplies no evidence",async t=>{
  const dir = scratch(t);
  const joined = await run(dir,source.replaceAll(issued,issued.replace("key",'key + "!"')));
  assert.equal(joined.status,"sampled",joined.error);
  assert.equal(joined.agreement.rows[0].status,"proved");
  for (const [code,gap] of [
    [source+"\ncontract {\n  enforce accepted on Index.lookup::Found(k, n) => n < 0\n}\n","ContractError"],
    [source.replace(found,found+" let bad = 1 / (n - n)"),"ArithmeticError"]
  ]) {
    const r = await run(dir,code);
    assert.equal(r.status,"unreached",r.error);
    assert(r.gaps.includes(gap));
    assert.equal(r.agreement,undefined);
  }
});

test("an expression choosing a terminal constructor must preserve every guarded arm",async t=>{
  const dir = scratch(t);
  const before = found+"\n      if n == 0 { enter Done(Missing) }\n      else { enter Done("+issued+") }";
  const variant = other=>source.replace(before,found+" enter Done(if n == 0 { Missing } else "+other+")");
  const good = await run(dir,variant("{ "+issued+" }"));
  assert.equal(good.agreement.rows[0].status,"proved");
  const edit = body=>variant("if n == 409633 { "+body+" } else { "+issued+" }");
  const changed = await run(dir,edit(issued.replace("Issued","Changed")));
  assert.equal(changed.agreement.rows[0].status,"open");
  assert.equal(changed.search.confirmed,1);
  assert.equal(changed.samples[0].direct.history.inputs[0].event.payload,409633);
  const changedMember = await run(dir,edit(issued.replace("key",'key + "!"')));
  assert.equal(changedMember.agreement.rows[0].status,"open");
  assert.equal(changedMember.search.confirmed,1);
  assert.equal(changedMember.samples[0].sameTerminal,false);
  assert.equal(changedMember.samples[0].recovered.history.inputs[1].event.payload,409633);
  const opaque = await run(dir,variant('if key + "x" == "x" { Missing } else { '+issued+" }"));
  assert.equal(opaque.agreement.rows[0].status,"unsupported");
});

test("matching assembled room details need every join in the same plan with and without public reads",async t=>{
  const dir = scratch(t), file = join(dir,"rooms.gamma");
  writeFileSync(file,stripped("04-bench/exp6-first-use/rooms/main.gamma"));
  const p = await enforcedProgram(bin,file);
  const init = {operation:JSON.stringify(["scope","test-42"]),room:"Séance β",slot:"15:00",customer:"Pat"};
  const inputs = [{init,atMs:0},{atMs:0,event:{kind:"Calendar.check::Known",attemptId:1,claimGen:1}}];
  const seeds = {groups:new Map([[0,[inputs]]]),gaps:[]};
  const plan = inductionPlan(bin,file,p.info.digest,{views:true});
  const prior = inductionPlan(bin,file,p.info.digest);
  for (const loss of ["TimedOut","UncertainCrash"]) {
    const r = await receiptPaths(bin,file,p.info.digest,seeds,undefined,dir,loss);
    assert.equal(r.status,"sampled",r.error);
    const [row] = r.agreement.rows, [s] = r.samples;
    assert.equal(row.status,"proved",row.reason);
    const holder = s.direct.history.inputs[0].event.payload;
    const match = holder===init.operation;
    const expected = {status:match?"Booked":"Conflict",
      detail:"Séance β 15:00 "+(match?"for Pat":"is already taken")};
    for (const side of [s.direct,s.recovered]) {
      assert.deepEqual(side.ending.result,{tag:"Returned",value:expected});
      assert.deepEqual(side.ending.views.v1,{...expected,done:true});
    }
    const script = readFileSync(join(dir,row.proof.file));
    assert.equal(row.proof.digest,hash(script));
    assert.match(script.toString(),/declare-fun joinText/);
    assert.deepEqual(invoke(dir,"z3",[row.proof.file]).stdout.trim().split(/\r?\n/),["sat","unsat"]);
    const q = question(s);
    for (const model of [prior,plan]) {
      // The ordinary scalar plan now includes both returned strings.
      // Recreate the old omission on each side of the equation.
      assert.equal(checkEquation(p,model,q).status,"proved");
      for (const event of [q.direct,q.recovered]) {
        const partial=structuredClone(model);
        const result=partial.handlers.find(h=>h.event===event).routes[0].updates;
        assert.ok(Object.hasOwn(result,"saved.detail"));
        delete result["saved.detail"];
        assert.throws(()=>checkEquation(p,partial,q),/fully represented|Incomplete terminal/);
      }
      assert.equal(checkEquation(p,{...model,joins:[]},q).status,"open");
    }
  }
});

test("reordering components changes a hidden identifier even without changing its public view",async t=>{
  const post = source.replaceAll("n == 0","n < 0").replaceAll(issued,issued.replace("key",'key + "!"'));
  const cut = post.indexOf(found);
  const alter = post.slice(0,cut)+post.slice(cut).replace('key + "!"','"!" + key');
  const r = await run(scratch(t),alter);
  assert.equal(r.status,"sampled",r.error);
  assert.equal(r.agreement.rows[0].status,"open");
  assert.equal(r.samples[0].sameTerminal,false);
  assert.equal(r.samples[0].difference,undefined);
});
