// Mutate the observation terms alone. Stored fields, decisions and the
// implementation run by SQLite are the original Gamma program.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {compile} from "../../compiler/bin/model/load.mjs";
import {checkSourceGuards} from "../../compiler/bin/model/guard-source.mjs";
import {checkSourceViews as view} from "../../compiler/bin/model/view-source.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const account=`module Account
version 1

type Amounts { gross: Int, fee: Int }
type Panel { closed: Bool, amount: Int }
fn net(a: Amounts) -> Int { a.gross - a.fee }
event { Settle(Int) }
states v1 { Quoted(Amounts) terminal Paid(Amounts) terminal Cancelled }
machine Account(gross: Int, fee: Int) {
  init() => enter Quoted(Amounts { gross: gross, fee: fee })
  state Quoted(quote) {
    on Settle(received) => if received == quote.gross { enter Paid(quote) }
      else if received == quote.gross { enter Cancelled }
      else { stay Quoted(quote) }
  }
}
view v1 -> Panel {
  Quoted(a) => Panel { closed: false, amount: net(a) }
  Paid(a) => Panel { closed: true, amount: net(a) }
  Cancelled => Panel { closed: true, amount: 0 }
}
`;
import {withViews} from "../../compiler/bin/model/decision-coverage.mjs";
const raw=file=>withViews(JSON.parse(execFileSync(gamma,["__induction-plan",file],{maxBuffer:8<<20})));

function sum(p,route) {
  const id=route.views.fields["v1.amount"];
  const a=route.updates["saved.gross"],b=route.updates["saved.fee"];
  const old="(define-fun "+id+" () Int (- "+a+" "+b+"))";
  assert.ok(p.smt.includes(old));
  return {old,changed:old.replace("(- ","(+ ")};
}

test("a successful public read agrees before and after settlement, including a stay",async t=>{
  const {file,dir}=fixture(t,account);
  const p=raw(file),plan=inductionPlan(gamma,file,undefined,{views:true,guardOut:dir});
  assert.equal(plan.guards.checked,1);
  const report=plan.viewProjection;
  assert.deepEqual([report.checked,report.infeasible,report.open,report.pairs],[3,1,0,4]);
  assert.deepEqual(report.rows.map(x=>x.status),["checked","checked","infeasible","checked"]);
  const ok=["sat","sat","unsat","unsat"];
  rerunProof(report,dir,[...ok,...ok,"unsat","unsat","unsat","unsat",...ok]);

  const {bindings:{accountMachine:m,accountViews:v}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"read",nowMs:()=>0});
  try {
    db.createInstance(m,"order",{gross:100,fee:3});
    for (const payment of [undefined,99,100]) {
      if (payment) db.dispatchEvent(m,"order",{kind:"Settle",payload:payment});
      assert.deepEqual(v.v1(db.getState("order").state),{closed:payment===100,amount:97});
    }
  } finally {db.close();}

  for (const route of [p.handlers[0].routes[0],p.handlers[1].routes[0],p.handlers[1].routes[2]]) {
    const {old,changed}=sum(p,route);
    const mutated={...p,smt:p.smt.replace(old,changed)};
    assert.equal(checkSourceGuards(mutated).checked,1);
    assert.throws(()=>view(mutated),new RegExp("disagrees.*v1 in "+route.to));
    const fee=route.updates["saved.fee"];
    const same=p.smt.replace(old,changed.replace(" "+fee+"))"," (- "+fee+")))"));
    assert.notEqual(same,p.smt);
    assert.equal(view({...p,smt:same}).checked,3);
  }
  // The impossible branch and a successful but narrowed path cannot
  // justify full agreement with a wrong calculation.
  const lost=structuredClone(p);
  lost.handlers[1].routes[1].views.fields["v1.amount"]="33";
  assert.equal(view(lost).rows[2].status,"infeasible");
  const narrowed=structuredClone(p),h=narrowed.handlers[0],r=h.routes[0];
  const {old,changed}=sum(p,r);
  narrowed.smt=p.smt.replace(old,changed);
  h.valid="(= "+r.updates["saved.fee"]+" 0)";
  assert.equal(view(narrowed).rows[0].status,"open");
});

test("the right payout status cannot excuse a missing or substituted receipt",()=>{
  const file=resolve(import.meta.dirname,"../exp4-payments/payout.gamma");
  const p=raw(file),rows=p.handlers.flatMap(h=>h.routes);
  const paid=rows.find(r=>r.views.fields["v2.entry.#isSome"]==="true");
  const key="v2.entry.#Some",expected=paid.views.fields[key];
  const correct=view(p);
  assert.deepEqual([correct.checked,correct.pairs],[24,24]);
  paid.views.fields[key]=paid.views.fields["v2.receipt.#Some"];
  assert.throws(()=>view(p),/disagrees.*v2 in Returned/);
  delete paid.views.fields[key];
  assert.equal(view(p).checked,23);
  paid.views.fields[key]=expected;
  const pending=rows.find(r=>r.views.fields["v2.entry.#isSome"]==="false");
  pending.views.fields[key]="11";
  pending.views.shape[key]="String";
  assert.equal(view(p).checked,24);
  pending.views.fields["v2.entry.#isSome"]="true";
  assert.throws(()=>view(p),/disagrees.*v2/);
});

test("unsupported public fields and reads with no successful result earn no credit",t=>{
  const {file}=fixture(t,`module Read
version 1
states v1 { terminal Done(Int) }
machine Read(x: Int) { init() => enter Done(x) }
view v1 -> Int { Done(n) => 100 / (n - n) }
`);
  const p=raw(file);
  assert.equal(view(p).rows[0].status,"no result");
  const omitted=raw(fixture(t,account).file);
  delete omitted.viewReads;
  assert.throws(()=>view(omitted),/missing view inventory/);
  const partial=raw(fixture(t,account).file);
  delete partial.handlers[1].routes[0].views.fields["v1.amount"];
  assert.equal(view(partial).rows[1].status,"open");
});

test("the projected public label preserves the order of its joined parts",()=>{
  const p=raw(resolve(import.meta.dirname,"../auto-holdout/badge.gamma"));
  const labels=view(p).rows.filter(x=>x.at.includes("Collected"));
  assert.equal(labels.length,2);
  assert.ok(labels.every(x=>x.status==="checked" && x.text==="consistent concatenations"));
  const route=p.handlers.flatMap(h=>h.routes).find(x=>x.to==="Collected");
  const join=p.joins.find(([id])=>id===route.views.fields.v1);
  [join[1],join[2]]=[join[2],join[1]];
  assert.throws(()=>view(p),/disagrees.*v1 in Collected/);
});

test("a conflicting public read in the shared plan stops CLI review",t=>{
  const {file,dir}=fixture(t,account),p=raw(file),bad=join(dir,"broken.mjs");
  const {old,changed}=sum(p,p.handlers[1].routes[0]);
  writeFileSync(bad,`#!/usr/bin/env node
import {spawnSync} from "node:child_process";
const args=process.argv.slice(2);
const r=spawnSync(${JSON.stringify(gamma)},args,{encoding:"utf8",maxBuffer:16<<20});
process.stdout.write(["__core-plan","__induction-plan"].includes(args[0])?r.stdout.replace(${JSON.stringify(old)},${JSON.stringify(changed)}):r.stdout);
process.stderr.write(r.stderr);
process.exitCode=r.status;
`,{mode:0o755});
  const cli=resolve(import.meta.dirname,"../../compiler/bin/review.mjs");
  const r=spawnSync(process.execPath,[cli,bad,file,"--json"],{encoding:"utf8",maxBuffer:16<<20});
  assert.equal(r.status,1,r.stderr);
  const report=JSON.parse(r.stdout);
  assert.equal(report.status,"failed",report.error);
  assert.match(report.error,/v1.amount disagrees.*v1 in Paid/);
});

test("public read correspondence leaves an executable overflow outside the proof",async t=>{
  const {file,dir}=fixture(t,account);
  const out=join(dir,"reports");
  const cli=spawnSync(gamma,["review",file,"--json","--out",out],{encoding:"utf8",maxBuffer:16<<20});
  const report=JSON.parse(cli.stdout);
  // The two calculations agree whenever net succeeds. The executable
  // must still reject a gross and fee whose difference overflows.
  assert.equal(cli.status,0,cli.stderr);
  const c=report.evidence.core;
  assert.ok(c.scope.some(s=>s.includes("totality of public views")));
  const {bindings:{accountMachine:m,accountViews:v}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"read",nowMs:()=>0});
  try {
    db.createInstance(m,"order",{gross:Number.MAX_SAFE_INTEGER,fee:-1});
    const state=db.getState("order").state;
    assert.ok(!Number.isSafeInteger(state.value.gross-state.value.fee));
    assert.throws(()=>v.v1(state), {name:"ArithmeticError"});
  } finally { db.close(); }
  const {assignments,guards,views:viewProjection}=c.subjects[0].correspondence;
  assert.equal(guards.checked,1);
  assert.ok(assignments.checked>0);
  assert.equal(viewProjection.checked,3);
  assert.equal(viewProjection.infeasible,1);
  for (const r of [assignments,guards,viewProjection]) {
    rerunProof(r,join(out,"core"),r.proof.expected);
  }
});

test("changing the display cannot renumber decision inputs, omit a commit or change an earlier proof",t=>{
  const {file}=fixture(t,account);
  const code=inductionPlan(gamma,file);
  const view=inductionPlan(gamma,file,code.digest,{views:true});
  assert.equal(view.smt,code.smt+code.observations.smt);
  assert.deepEqual(view.strings.slice(0,code.strings.length),code.strings);
  assert.equal(view.guards.proof.digest,code.guards.proof.digest);
  const data=()=>JSON.parse(execFileSync(gamma,["__induction-plan",file],{maxBuffer:8<<20}));
  for (const change of [r=>r.pop(),r=>r.reverse(),r=>r.push(r[0]),r=>r[0].to="absent"]) {
    const p=data();
    change(p.observations.rows);
    assert.throws(()=>withViews(p),/public answer/);
  }
  code.observations.rows.pop();
  assert.throws(()=>withViews(code),/changed effects/);
});
