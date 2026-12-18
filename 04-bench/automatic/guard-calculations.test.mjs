// The store is the independent oracle for the distinction between a
// normal rule refusal, arithmetic that throws and an accepted decision.
import assert from "node:assert/strict";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {compile} from "../../compiler/bin/model/load.mjs";
import {guardCalculations,checkedRules,ruleQueries} from "../../compiler/bin/model/guard-calculations.mjs";
import {guardPlan} from "../../compiler/bin/model/guard-provenance.mjs";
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
    const {m,rows:[row]}=await inspect(t,[rule],extra);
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
    assert.equal(r.evaluations.counts.total,r.evaluations.counts.proved);
    const {rules:analysis}=r.evaluations;
    rerunProof(analysis,dir+"/proof/evaluations",analysis.proof.expected);
    return r;
  };
  assert.equal(check([positive,minimum],0).evaluations.status,"proved");
  const refused=check([minimum,positive],1);
  assert.equal(refused.evaluations.rules.rows[0].protocol.tuple.request.cases,0);
  const literal=check([minimum],1,source.replace("Carrier.quote(count,","Carrier.quote(5,"));
  assert.equal(literal.evaluations.status,"incomplete");
  assert.deepEqual(literal.diagnostics.map(d=>d.code),["E0831"]);
  assert.match(literal.evaluations.summary,/Reachability unconfirmed/);
  assert.equal(literal.evaluations.failure,undefined);
});
