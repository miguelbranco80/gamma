import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFileSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,RefinementError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {checkLocalReplies,checkSourceAssignments as compare} from "../../compiler/bin/model/assignment-source.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {checkSourceGuards} from "../../compiler/bin/model/guard-source.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const app=join(import.meta.dirname,"../exp4-payments");
const zero="s.head.payment.gross - s.head.payment.gross";
async function pair(t,replacement) {
  const source=readFileSync(join(app,"writer.gamma"),"utf8");
  const {file,dir}=fixture(t,source.replace("reply Ledger.record(s.head, receipt)",
    "reply Ledger.record("+replacement+")"));
  const protocol=readFileSync(join(app,"protocol.gamma"),"utf8");
  writeFileSync(join(dir,"protocol.gamma"),protocol.replace("entry: String }","entry: String, stamp: Cents }"));
  const caller=join(dir,"payout.gamma");
  copyFileSync(join(app,"payout.gamma"),caller);
  const plan=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8"}));
  const result=compare(plan,dir);
  const answers=execFileSync("z3",[join(dir,result.proof.file)],{encoding:"utf8"}).trim().split(/\s+/);
  assert.deepEqual(answers,result.proof.expected);
  const row=result.rows.find(r=>r.at.includes("Storage.watch::Confirmed"));
  const domain=exit=>row.groups.filter(g=>g.slots[0].exit===exit).map(g=>g.domain);
  const h=plan.handlers.find(h=>h.event==="Storage.watch::Confirmed");
  const {machine:writer}=await enforcedProgram(gamma,file);
  const {machine:payout}=await enforcedProgram(gamma,caller);

  async function exercise(gross,blocked) {
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>10});
    try {
      // No extra rejection by a host verifier. Exercise the actual
      // protocol check inside the caller and Writer transaction.
      const queue=db.linkWriter(payout,writer,()=>true);
      const adapters={execEmit(){},async execSend({kind,payload}) {
        switch (kind) {
          case "Approvals.check": return {tag:"Granted",value:"ok"};
          case "Bank.post": return {tag:"Posted",value:"ref-"+payload.order.operation};
          case "Storage.write": return {tag:"Submitted"};
          case "Storage.watch": {
            const {payment,posting}=payload.item;
            return {tag:"Confirmed",value:{operation:payment.operation,posting,entry:"id",stamp:1}};
          }
          default: assert.fail(kind);
        }
      }};
      const p=createRunner(payout,db,adapters),w=createRunner(writer,db,adapters);
      for (const operation of ["A","B"]) {
        p.create(operation,{operation,payee:"p",currency:"CHF",gross});
        await p.pump(operation);
        await p.pump(operation);
      }
      const id=queue.flush();
      await w.pump(id);
      const head=()=>db.getState(id).state.value.head.payment.operation;
      assert.equal(head(),"A");
      if (blocked) await assert.rejects(w.pump(id),RefinementError);
      else await w.pump(id);
      assert.equal(db.getState("A").state.tag,blocked?"Recording":"Returned");
      assert.equal(db.getState("B").state.tag,"Recording");
      assert.equal(head(),blocked?"A":"B");
    } finally {db.close();}
  }
  const events=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8"}));
  return {plan,h,domain,result,exercise,events};
}

test("a rejected local subject or answer blocks every sibling assignment on that exit",async t=>{
  for (const call of [
    "s.head with {payment: s.head.payment with {gross:"+zero+"}}, receipt",
    "s.head, receipt with {stamp:"+zero+"}",
  ]) {
    const {plan,h,domain,exercise,result,events}=await pair(t,call);
    await exercise(1000,true);
    const local=checkLocalReplies(events);
    assert.deepEqual([local.fields,local.checked,local.inactive,local.open],[22,0,22,0]);
    assert.deepEqual(domain(1),["unsat","unsat"]);
    assert.deepEqual(domain(3),["sat","sat"]);
    assert.equal(result.open,0);
    // Selection happens before the protocol validates local transfers.
    assert.equal(checkSourceGuards(plan).checked,1);
    h.routes[0].sends[0].timeout="0";
    assert.equal(compare(plan).checked,result.checked);
    h.routes[2].sends[0].timeout="0";
    assert.throws(()=>compare(plan),CoverageError);
  }
});

test("a conditional reply restriction cannot hide an error on admitted payments",async t=>{
  const {plan,h,domain,exercise,result,events}=await pair(t,"s.head, receipt with {stamp: s.head.payment.gross - 10}");
  const local=checkLocalReplies(events);
  assert.deepEqual([local.fields,local.checked,local.inactive,local.open],[22,22,0,0]);
  const e=events.handlers.find(h=>h.event==="Storage.watch::Confirmed");
  const body=e.routes[0].localAnswers[0].answer,stamp=body["answer.stamp"];
  const at=n=>"(ite (= "+e.vars["saved.head.payment.gross"]+" "+n+") 77 "+stamp+")";
  body["answer.stamp"]=at(10);
  assert.equal(checkLocalReplies(events).checked,22);
  body["answer.stamp"]=at(11);
  assert.throws(()=>checkLocalReplies(events),/answer\.stamp/);
  await exercise(10,true);
  await exercise(11,false);
  assert.deepEqual(domain(1),["sat","unsat"]);
  const send=h.routes[0].sends[0],amount=h.vars["saved.head.payment.gross"];
  send.timeout="(ite (<= "+amount+" 10) 0 5000)";
  assert.equal(compare(plan).checked,result.checked);
  send.timeout="(ite (= "+amount+" 11) 0 5000)";
  assert.throws(()=>compare(plan),CoverageError);
});
