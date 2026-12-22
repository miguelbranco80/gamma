// The store is the independent oracle for the distinction between a
// normal rule refusal, arithmetic that throws and an accepted decision.
import assert from "node:assert/strict";
import {test} from "node:test";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {copyFileSync,readFileSync,writeFileSync} from "node:fs";
import {certifiedInputs,inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {guardCalculations,checkedRules,includeRuleChecks,ruleQueries} from "../../compiler/bin/model/guard-calculations.mjs";
import {calculationPlan,guardPlan,requestPlan} from "../../compiler/bin/model/guard-provenance.mjs";
import {program} from "../../compiler/bin/model/upgrade-store.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const source=`module Freight
version 1
type Cases = Int where self >= 0 && self <= 500
event { Plan(Cases) }
external Carrier { send readonly quote(cases: Cases, timeout: Duration) -> Tariff(Cases) | TimedOut }
states v1 { Ready Pricing terminal Done(Int) }
machine Freight uses Carrier {
  init() => enter Ready
  state Ready {
    on Plan(count) => {
      send Carrier.quote(count, timeout: 3s)
      enter Pricing
    }
  }
  state Pricing {
    ignore Plan
    on Carrier.quote::Tariff(price) => enter Done(price / 2)
    on Carrier.quote::TimedOut => enter Done(0)
  }
}`;
const request="enforce price on Carrier.quote(cases) => ";
const reply="enforce service on Carrier.quote::Tariff(cases, price) => ";
const positive=request.replace("price","positive")+"cases > 0";
const minimum=request+"120 / cases > 0";
const enough=reply.replace("service","positive")+"price > 0";
const amount=reply+"120 / price > 0";

async function inspect(t,rules,extra="") {
  const {file,dir}=fixture(t,source.replace("event { Plan",extra+"\nevent { Plan")+"\ncontract {\n"+rules.join("\n")+"\n}");
  const {bindings:{freightMachine:m},digest}=await compile(gamma,file);
  const report=await guardCalculations(gamma,file,digest,dir,rules.length);
  assert.ok(report.proof,report.error);
  rerunProof(report,dir,report.proof.expected);
  const rows=checkedRules(report,digest,rules.length);
  assert.equal(rows.length,rules.length);
  return {m,file,digest,report,rows};
}

function run(m,x,y=1) {
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"freight",nowMs:()=>0});
  try {
    db.createInstance(m,"job",{});
    const read=()=>[db.getState("job"),db.db.prepare("select * from outbox order by attempt_id").all()];
    let snapshot=read();
    try {
      db.dispatchEvent(m,"job",{kind:"Plan",payload:x});
      const [claim]=db.claimPendingOutbox("job",0,m.protocol.command);
      assert.deepEqual(claim.payload,{cases:x});
      snapshot=read();
      db.dispatchEvent(m,"job",{kind:"Carrier.quote::Tariff",payload:y,
        attemptId:claim.attemptId,claimGen:claim.claimGen});
      assert.deepEqual(db.getState("job").state,{tag:"Done",value:Math.trunc(y/2)});
      return "accepted";
    } catch(e) {
      if (!["ContractError","ArithmeticError"].includes(e.name)) throw e;
      assert.deepEqual(read(),snapshot);
      return e.name;
    }
  } finally {db.close();}
}

test("earlier request and reply checks protect only later calculations",async t=>{
  const cases=[
    [[positive,minimum],0,1,"ContractError",["proved","proved"]],
    [[minimum,positive],0,1,"ArithmeticError",["open","proved"]],
    [[enough,amount],1,0,"ContractError",["proved","proved"]],
    [[amount,enough],1,0,"ArithmeticError",["open","proved"]],
    [[positive,reply+"120 / cases > 0"],0,1,"ContractError",["proved","proved"]],
    [[request+"cases > 0 && 120 / cases > 0"],0,1,"ContractError",["proved"]],
    [[request.replace("price","too_many")+"cases > 500",minimum],0,1,"ContractError",["proved","excluded"]]
  ];
  for (const [rules,x,y,expected,statuses] of cases) {
    const {m,rows}=await inspect(t,rules);
    assert.deepEqual(rows.map(r=>r.status),statuses);
    assert.equal(run(m,x,y),expected);
    assert.equal(rows[0].protocol?.name,expected==="ArithmeticError"?expected:undefined);
    if (!statuses.includes("excluded")) {
      assert.equal(run(m,1,1),"accepted");
      assert.equal(run(m,500,500),"ContractError");
    }
  }
});

test("reconstruct rare, paired, helper and overflow errors on a real request and response",async t=>{
  for (const [rule,extra] of [[request+"1000 / (cases - 411) > 0"],
      [reply+"120 / (price - cases) > 0"],
      [reply+"affordable(price)","fn affordable(n: Int) -> Bool { 120 / n > 0 }"],
      [request+"9007199254740991 + cases >= 1"]]) {
    const {m,rows:[row],report}=await inspect(t,[rule],extra);
    assert.equal(report.status,"failed",JSON.stringify(report.replay));
    const f=report.replay.firstFailure;
    assert.equal(f.replayed,true);
    assert.equal(f.target.label,row.name);
    assert.equal(f.name,"ArithmeticError");
    const [,call,answer]=f.trace;
    assert.equal(call.event.kind,"Plan");
    if (rule.includes("411")) assert.equal(call.event.payload,411);
    if (answer) {
      assert.equal(answer.event.attemptId,1);
      assert.equal(answer.event.claimGen,1);
      assert.equal(answer.event.kind,"Carrier.quote::Tariff");
    }
    assert.equal(run(m,call.event.payload,answer?.event.payload),"ArithmeticError");
    assert.equal(row.status,"open");
    const {request:{cases},result}=row.protocol.tuple;
    if (rule.includes("411")) assert.equal(cases,411);
    assert.equal(run(m,cases,result?.value),"ArithmeticError");
    assert.equal(run(m,1,2),rule.includes("411")?"ContractError":rule.includes("9007")?"ArithmeticError":"accepted");
  }
});

test("calculation evidence needs the correct order, result, program and rule inventory",async t=>{
  const {file,digest,report}=await inspect(t,[positive,minimum]);
  const p=await program(gamma,file),plan=guardPlan(gamma,[file,file]);
  plan.checks[0].query.oldRules.reverse();
  assert.throws(()=>ruleQueries(p,plan.checks),/reordered/);
  assert.equal(checkedRules(report,digest,1),undefined);
  assert.equal(checkedRules(report,"0".repeat(64),2),undefined);
  const bad=structuredClone(report);
  bad.proof.expected[1]="sat";
  assert.equal(checkedRules(bad,digest,2),undefined);
  const stale=await guardCalculations(gamma,file,"0".repeat(64));
  assert.equal(stale.status,"unavailable");
});

test("the Writer checks assigned inputs, payout still needs room for the key",async()=>{
  for (const [file,count] of [["writer",2],["payout",6]]) {
    const path=fileURLToPath(new URL(file==="writer"?"../exp4-payments/writer.gamma":"../exp2-payout/payout.gamma",import.meta.url));
    const {digest}=await compile(gamma,path);
    const r=await guardCalculations(gamma,path,digest,undefined,count);
    const checks=checkedRules(r,digest,count);
    assert.equal(checks.length,count);
    assert.equal(checks.filter(x=>x.status==="proved").length,2);
    for (const row of checks.filter(x=>x.status==="string-margin")) {
      assert.equal(row.text.limit-row.text.maxInput,row.name==="compliance_target"?11:7);
      assert.equal(row.protocol,undefined);
    }
    assert.equal(checks.filter(x=>x.status==="string-margin").length,count-2);
  }
});

test("strict verification checks the guard even when all listed handler calculations pass",t=>{
  const check=(rules,exit,base=source)=>{
    const {file,dir}=fixture(t,base+"\ncontract {\n"+rules.join("\n")+"\n}");
    const p=invoke(dir,gamma,["verify",file,"--json","--out","proof","--require","Evaluations"]);
    assert.equal(p.status,exit,p.stdout);
    const r=JSON.parse(p.stdout);
    const {total,proved,excluded}=r.evaluations.counts;
    assert.equal(total,proved+excluded);
    const {rules:analysis}=r.evaluations;
    rerunProof(analysis,dir+"/proof/evaluations",analysis.proof.expected);
    for (const {atSource} of analysis.rows) if (atSource)
      rerunProof(atSource,dir+"/proof/evaluations",["sat","unsat"]);
    return r;
  };
  assert.equal(check([positive,minimum],0).evaluations.status,"proved");
  const refused=check([minimum,positive],1);
  assert.equal(refused.evaluations.rules.rows[0].protocol.tuple.request.cases,0);
  assert.equal(refused.evaluations.failure.trace[1].event.payload,0);
  assert.deepEqual(refused.diagnostics.map(d=>d.code),["E0830"]);
  const fixed=source.replace("Carrier.quote(count,","Carrier.quote(5,");
  const literal=check([minimum],0,fixed);
  assert.equal(literal.evaluations.status,"proved");
  assert.equal(literal.evaluations.rules.rows[0].protocol.tuple.request.cases,0);
  assert.match(literal.evaluations.summary,/safe on every issued request/);
  assert.equal(literal.evaluations.rules.rows[0].atSource.sites.length,1);
  assert.equal(check([reply+"120 / cases > 0"],0,fixed).evaluations.status,"proved");
  assert.equal(check([reply+"120 / (price - cases) > 0"],1,fixed)
    .evaluations.rules.rows[0].atSource,undefined);

  const two=source.replace("send Carrier.quote(count, timeout: 3s)\n      enter Pricing",
    "if count > 0 { send Carrier.quote(count, timeout: 3s) enter Pricing } "+
    "else { send Carrier.quote(3, timeout: 3s) enter Pricing }");
  const safe=check([minimum],0,two).evaluations.rules;
  assert.equal(safe.rows[0].atSource.sites.length,2);
  const stale=structuredClone(safe);
  stale.rows[0].atSource.sites.pop();
  assert.equal(checkedRules(stale,safe.digest,1),undefined);
  for (const bad of [two.replace("count > 0","count >= 0"),two.replace("quote(3,","quote(0,")])
    assert.equal(check([minimum],1,bad).evaluations.rules.rows[0].atSource,undefined);
});

test("use an offered quote for this actual order even when the protocol example uses a different one",t=>{
  const condition="120 / (price - cases) > 0";
  for (const repair of [false,true]) {
    const rule=reply+(repair?"price != cases && ":"")+condition;
    const {file,dir}=fixture(t,source.replace("quote(count,","quote(5,")+
      "\ncontract {\n  liveness finishes: always (in Pricing ~> in Done)\n  "+rule+"\n}");
    const p=invoke(dir,gamma,["verify",file,"--json","--require","Live_finishes"]);
    assert.equal(p.status,repair?0:1,p.stdout);
    const v=JSON.parse(p.stdout);
    assert.equal(v.claims[0].status,"bounded");
    assert.equal(v.evaluations.status,repair?"proved":"failed",v.evaluations.summary);
    const review=spawnSync(gamma,["review",file,"--json"],{cwd:dir,encoding:"utf8",maxBuffer:16<<20});
    const core=JSON.parse(review.stdout).evidence.core;
    const ruleId="receive/Carrier.quote/service";
    // An example that never asks for a quote cannot establish safe arithmetic.
    writeFileSync(dir+"/only.test.gamma",'use "only.gamma"\ntest opening { start {} expect state Ready }\n');
    const ci=spawnSync(gamma,["ci",file,"--json"],{cwd:dir,encoding:"utf8",maxBuffer:16<<20});
    const report=JSON.parse(ci.stdout);
    assert.equal(report.tests.status,"passed");
    assert.equal(ci.status,repair?0:1);
    assert.equal(report.failures.some(f=>f.id===ruleId),!repair);
    assert.ok(core.required.includes(ruleId));
    const q=core.subjects[0].questions.find(q=>q.id===ruleId);
    if (repair) {
      assert.equal(review.status,0,JSON.stringify(core.failures));
      assert.equal(q.status,"proved");
      continue;
    }
    assert.equal(v.controlStatus,"bounded");
    assert.deepEqual(v.diagnostics.map(x=>x.code),["E0830"]);
    const f=v.evaluations.failure;
    assert.deepEqual(f.trace.at(-1).event,{kind:"Carrier.quote::Tariff",attemptId:1,claimGen:1,payload:5});
    assert.equal(f.from,"Pricing");
    assert.equal(f.replayed,true);
    assert.equal(review.status,2);
    assert.notEqual(q.status,"proved");
    assert.ok(core.failures.some(f=>f.id===ruleId));
  }
});

test("a protocol example or a changed replay cannot supply a failing execution",async t=>{
  const {report,digest}=await inspect(t,[minimum]);
  const safe={status:"proved",summary:"All handlers checked.",digest};
  assert.equal(includeRuleChecks(safe,report,1).status,"failed");
  for (const change of [r=>delete r.replay,r=>r.replay.program.digest="0".repeat(64),
      r=>r.replay.firstFailure.trace.pop(),r=>r.replay.firstFailure.target.label="other",
      r=>r.replay.program.ignoredEnforcements++]) {
    const edited=structuredClone(report);
    change(edited);
    const unconfirmed=includeRuleChecks(safe,edited,1);
    assert.equal(unconfirmed.status,"incomplete");
    assert.equal(unconfirmed.failure,undefined);
  }
});

test("every stored value can protect a later request, including arbitrarily many order changes",async t=>{
  const base=source.replace("Plan(Cases)","Plan(Cases) Edit(Cases)")
    .replace("v1 { Ready ","v1 { Ready(Cases) ").replace("enter Ready","enter Ready(5)")
    .replace("state Ready {","state Ready(n) {\n    on Edit(x) => if x > 0 { stay Ready(x) } else { stay Ready(n) }")
    .replace("send Carrier.quote(count,","send Carrier.quote(n,").replace("ignore Plan","ignore Plan ignore Edit");
  for (const update of ["safe","start","edit"]) {
    const text=update==="safe"?base:update==="start"?base.replace("Ready(5)","Ready(0)"):base.replace("x > 0","x >= 0");
    const {file,dir}=fixture(t,text+"\ncontract { "+minimum+" }");
    const p=invoke(dir,gamma,["verify",file,"--json","--require","Evaluations","--out","proof"]);
    assert.equal(p.status,update==="safe"?0:1,p.stdout);
    const v=JSON.parse(p.stdout),a=v.evaluations;
    const {atSource,protocol}=a.rules.rows[0];
    assert.equal(protocol.tuple.request.cases,0);
    if (update==="safe") {
      const root=dir+"/proof/evaluations";
      const {facts}=JSON.parse(readFileSync(root+"/checks.json","utf8"));
      assert.equal(a.status,"proved");
      assert.equal(atSource.induction,facts.proof.digest);
      rerunProof(facts,root,["sat","unsat"]);
      rerunProof(atSource,root,["sat","unsat"]);
      const plan=inductionPlan(gamma,file,a.digest);
      assert.equal(certifiedInputs(plan,facts).digest,atSource.induction);
      const stale=structuredClone(facts);
      stale.states[0].excluded=!stale.states[0].excluded;
      assert.equal(certifiedInputs(plan,stale),undefined);
      const open=await guardCalculations(gamma,file,a.digest,undefined,1,stale);
      assert.equal(open.status,"incomplete");
      assert.equal(open.rows[0].atSource,undefined);
      assert.equal(open.replay.firstFailure,undefined);
      // 120 / n can be calculated safely. For a large n it still
      // returns zero, violating the separate business requirement.
      const review=spawnSync(gamma,["review",file,"--json"],{cwd:dir,encoding:"utf8",maxBuffer:16<<20});
      assert.equal(review.status,2);
      const e=JSON.parse(review.stdout).evidence;
      assert.ok(e.core.failures.some(f=>f.id==="send/Carrier.quote/price" && f.reason==="refuted"));
      continue;
    }
    assert.equal(atSource,undefined);
    assert.equal(a.status,"failed",a.summary);
    const actions=a.failure.trace.slice(1).map(x=>x.event);
    assert.deepEqual(actions.map(e=>e.kind),update==="start"?["Plan"]:["Edit","Plan"]);
    if (update==="edit") assert.equal(actions[0].payload,0);
  }
});

const payout=new URL("../exp4-payments/payout-v2.gamma",import.meta.url);

test("the two local obligations belong to the task without changing the remote or request plans",async()=>{
  const file=fileURLToPath(payout),p=await program(gamma,file);
  const {checks,localChecks}=calculationPlan(gamma,file);
  assert.deepEqual(checks,guardPlan(gamma,[file,file]).checks);
  assert.deepEqual(localChecks.map(q=>q.reply),[null,"Recorded"]);
  assert.deepEqual(requestPlan(gamma,file).localRequests.map(q=>q.reply),[null]);
  const intact=ruleQueries(p,checks,localChecks);
  assert.equal(intact.flatMap(g=>g.tests).length,5);
  for (const stale of [[],localChecks.slice(0,1),localChecks.slice(1),localChecks.concat(localChecks),
      localChecks.map(c=>({...c,readonly:true}))])
    assert.throws(()=>ruleQueries(p,checks,stale),/local/);
  const changed=structuredClone(localChecks);
  changed[1].query.oldRules[0].name="ledger_order";
  assert.throws(()=>ruleQueries(p,checks,changed),/reordered/);
  for (const path of [file,fileURLToPath(new URL("../exp5-publish/publish.gamma",import.meta.url))]) {
    const r=invoke(import.meta.dirname,gamma,["verify",path,"--json","--require","Evaluations"]);
    assert.equal(r.status,0,r.stdout);
    const {evaluations:a}=JSON.parse(r.stdout);
    assert.equal(a.status,"proved");
    assert.equal(checkedRules(a.rules,a.digest,5).filter(x=>x.local).length,path===file?2:3);
  }
});

function ledger(t,source) {
  const {file,dir}=fixture(t,source);
  copyFileSync(new URL("protocol.gamma",payout),dir+"/protocol.gamma");
  const r=invoke(dir,gamma,["verify",file,"--json","--out","proof","--require","Evaluations"]);
  const {evaluations:a,diagnostics}=JSON.parse(r.stdout);
  const at=dir+"/proof/evaluations";
  rerunProof(a.rules,at,a.rules.proof.expected);
  assert.equal(a.counts.total,43);
  assert.equal(a.counts.proved,43);
  return {a,diagnostics,exit:r.status,at};
}

test("typed local task requests and answers can fail before any workflow example is confirmed",t=>{
  const body=readFileSync(payout,"utf8");
  const danger="120 / (item.payment.gross - gross) > 0";
  for (const [name,match] of [["ledger_order","item.payment == payment(operation, payee, currency, gross)"],
        ["own_receipt","proof.operation == operation && proof.posting == item.posting"]]) {
    for (const safe of [false,true]) {
      const rule=safe?"(item.payment.gross == gross || "+danger+")":danger;
      const {a,diagnostics,exit}=ledger(t,body.replace(match,match+" && "+rule));
      const row=a.rules.rows.find(x=>x.name===name);
      assert.equal(row.local,true);
      assert.equal(exit,safe?0:1,a.summary);
      assert.equal(a.status,safe?"proved":"incomplete");
      assert.equal(a.failure,undefined);
      assert.deepEqual(diagnostics.map(d=>d.code),safe?[]:["E0831"]);
      if (safe) continue;
      assert.equal(row.protocol.name,"ArithmeticError");
      const {request,result,context}=row.protocol.tuple;
      assert.equal(request.payment.gross,context.gross);
      assert.equal(!!result,name==="own_receipt");
      if (!result) assert.equal(a.rules.rows.at(-1).status,"excluded");
    }
  }
});

test("inactive Paid fields on cancellation leave two actual ledger sends to check",t=>{
  const body=readFileSync(payout,"utf8").replace("=> item.payment ==",
    "=> 120 / (item.payment.gross - gross + 1) > 0 && item.payment ==");
  for (const changed of [false,true]) {
    const {a,at,exit}=ledger(t,changed?body.replace(
      "payment: payment(operation, payee, currency, gross), posting:",
      "payment: payment(operation, payee, currency, 1), posting:"):body);
    const row=a.rules.rows.find(x=>x.name==="ledger_order");
    assert.equal(row.protocol.name,"ArithmeticError");
    assert.equal(exit,changed?1:0,a.summary);
    if (changed) {
      assert.equal(row.atSource,undefined);
      assert.equal(a.status,"incomplete");
      continue;
    }
    const {facts}=JSON.parse(readFileSync(at+"/checks.json","utf8"));
    assert.equal(facts.assignments.inactive,6);
    assert.equal(row.atSource.assignments,facts.assignments.proof.digest);
    assert.deepEqual(row.atSource.sites.map(s=>s.event).sort(),["Bank.lookup::Found","Bank.post::Posted"]);
    assert.ok(row.atSource.sites.every(s=>s.linked.includes("request.item.payment.gross")));
    rerunProof(row.atSource,at,["sat","unsat"]);
    assert.equal(a.status,"proved");
  }
});
