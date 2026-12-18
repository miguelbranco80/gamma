import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {code,delayed} from "./sources.mjs";
import test from "node:test";
import {createRunner,SqliteGammaStore} from "../../../../runtime/src/index.ts";
import {enforcedProgram} from "../../../../compiler/bin/model/compare-rules.mjs";
import {CoverageError} from "../../../../compiler/bin/model/decision-coverage.mjs";
import {inductionPlan} from "../../../../compiler/bin/model/induction.mjs";
import {copy} from "../../../../compiler/bin/model/order-formula.mjs";
import {receiptEquation} from "../../../../compiler/bin/model/receipt-equation.mjs";
import {checkedViewFields,viewFindings} from "../../../../compiler/bin/model/receipt-view-proof.mjs";
import {callerDuringRead,interventionScript,proveIntervention} from "../../../../compiler/bin/model/receipt-intervention-proof.mjs";
import {fixture,gamma,rerunProof} from "../../choice-cases.mjs";

const q={from:"Filing",direct:"Studio.register::Filed",loss:"Studio.register::TimedOut",
  checking:"Checking",recovered:"Studio.find::Listed"};
const proposal={target:{path:"v1.status",before:"Filed",after:"Check"},tests:[
  {key:"input.batch",other:"start.batch",equal:true},
  {key:"input.pieces",other:"start.packed",equal:false}
]};

async function setup(t,source) {
  const {file,dir}=fixture(t,source);
  const p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest,{views:true});
  const fields=checkedViewFields(plan,p);
  const args=[p,plan,q,"Recount",fields];
  function check(input) {
    const answers=execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);
    return viewFindings(fields,[],answers).all;
  }
  return {p,plan,args,dir,check};
}

test("a caller cannot be bypassed by linking the read to the pre-correction value",async t=>{
  const {p,plan,args,dir,check}=await setup(t,code);
  const r=proveIntervention(...args,proposal,dir,0);
  rerunProof(r,dir,r.proof.expected);
  assert.deepEqual(r.needed,proposal.tests);
  assert.deepEqual(r.forced,proposal.target);
  const unknown={...proposal,target:{...proposal.target,before:"absent"}};
  assert.throws(()=>interventionScript(...args,unknown),/Missing public value/);
  const script=interventionScript(...args,{tests:[]});
  assert.equal(check(script),"open");
  const {c}=receiptEquation(p,plan,q),d=copy(callerDuringRead(p,plan,q,"Recount"),3);
  const old="(= "+c.vars.saved+" "+d.vars.saved+")";
  assert.equal(check(script.replace("(= "+c.vars.saved+" "+d.routes[0].updates.saved+")",old)),"equal");
  assert.throws(()=>interventionScript(...args.slice(0,-1),args.at(-1).slice(1),proposal),/scalar display/);
  plan.handlers.find(h=>h.event==="Recount").routes.pop();
  assert.throws(()=>interventionScript(...args,proposal),CoverageError);
});

test("requiring a larger count defeats sufficiency even when both facts remain necessary",async t=>{
  const source=code.replace("if c.batch == batch {","if c.batch == batch && c.pieces > total {");
  const {args}=await setup(t,source);
  const r=proveIntervention(...args,proposal);
  assert.deepEqual(r.needed,proposal.tests);
  assert.equal(r.forced,undefined);
  assert.equal(r.proof.expected.at(-1),"sat");
});

test("a difference need not mean the sampled status when two rejections are possible",async t=>{
  const source=code.replace("terminal Inspect","terminal Inspect terminal Escalate")
    .replace("Inspect => Board",'Escalate => Board { status: "Hold", pieces: 0, rack: "" }\n  Inspect => Board')
    .replace("else { enter Inspect }","else { if packed == 2 { enter Inspect } else { enter Escalate } }")
    .replace("if confirms(s, batch, total) { enter Stored(s) }\n      else { enter Inspect }",
      "if confirms(s, batch, total) { enter Stored(s) } else { if total == 2 { enter Inspect } else { enter Escalate } }");
  const {args}=await setup(t,source);
  const r=proveIntervention(...args,proposal);
  assert.deepEqual(r.needed,proposal.tests);
  assert.equal(r.forced,undefined);
  const hold={...proposal,target:{...proposal.target,after:"Hold"}};
  assert.equal(proveIntervention(...args,hold).forced,undefined);
});

test("state entry can cancel the lookup, even when the state name is unchanged",async t=>{
  for (const action of ["enter Checking(c.pieces)","enter Inspect"]) {
    const {args}=await setup(t,code.replace("stay Checking(c.pieces)",action));
    assert.throws(()=>interventionScript(...args,proposal),/must stay/);
  }
});

test("holding both clocks equal would hide a single millisecond change",async t=>{
  const {p,plan,args,check}=await setup(t,delayed);
  const script=interventionScript(...args,{tests:[]});
  const {b}=receiptEquation(p,plan,q),d=copy(callerDuringRead(p,plan,q,"Recount"),3);
  assert.equal(check(script),"open");
  const tie="(assert (= "+d.vars.now+" "+b.vars.now+"))\n";
  assert.equal(check(script.replace("(push 1)",tie+"(push 1)")),"equal");

  const b2=await enforcedProgram(gamma,p.info.file,p);
  for (const [delay,status] of [[0,"Filed"],[1,"Check"]]) {
    let now=7;
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"desk",nowMs:()=>now});
    try {
      const runner=createRunner(b2.machine,store,{execEmit:assert.fail,async execSend(c) {
        if (c.kind==="Studio.register") {now+=1000;return {tag:"TimedOut"};}
        assert.equal(c.kind,"Studio.find");
        now+=delay;
        runner.dispatch("r",{kind:"Recount",payload:{batch:"B",pieces:4}});
        now=1009;
        return {tag:"Listed",value:{batch:"B",pieces:3,rack:"C3"}};
      }});
      runner.create("r",{batch:"B",packed:3});
      await runner.pumpUntilQuiescent("r",3);
      assert.equal(b2.views.v1(runner.getState("r").state).status,status);
    } finally {store.close();}
  }
});
