// A task compiles to a machine with an explicit frame for each wait.
// Compare the solver with those typed assignments, including retries.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {checkSourceAssignments as compare} from "../../compiler/bin/model/assignment-source.mjs";
import {checkSourceGuards} from "../../compiler/bin/model/guard-source.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {fixture,gamma} from "./choice-cases.mjs";

const raw=file=>JSON.parse(execFileSync(gamma,["__induction-plan",resolve(import.meta.dirname,"..",file+".gamma")]));

for (const name of ["payout","payout-v2"]) {
  test(name+" keeps its payment and posting through the generated checkpoints",()=>{
    const p=raw("exp4-payments/"+name);
    assert.equal(checkSourceGuards(p).branches,0);
    const result=compare(p);
    assert.equal(result.task,true);
    assert.equal(result.fields,91);
    assert.equal(result.open,0);
    const changed=(event,mutate,expected)=>{
      const q=structuredClone(p),h=q.handlers.find(h=>h.event===event);
      mutate(h.routes[0]);
      assert.throws(()=>compare(q),expected);
    };
    changed(null,r=>r.sends[0].fields["sent.order.fee"]="0",/Approvals.check.*sent.order.fee/);
    changed("Bank.post::TimedOut",r=>r.sends[0].fields["sent.order.net"]="1",/Bank.lookup.*sent.order.net/);
    for (const event of ["Bank.post::Posted","Bank.lookup::Found"]) {
      changed(event,r=>r.updates["saved.posting"]=r.sends[0].fields["sent.item.payment.operation"],
        /Recording saved.posting/);
      changed(event,r=>r.sends[0].fields["sent.item.posting"]=r.sends[0].fields["sent.item.payment.operation"],
        /Ledger.record.*sent.item.posting/);
    }
    changed("Ledger.record::Recorded",r=>r.updates["saved.#as_Paid.operation"]=r.updates["saved.#as_Paid.entry"],
      /Returned saved\.#as_Paid.operation/);
  });
}

test("the publication task compares both active results of the final expression",()=>{
  const p=raw("exp5-publish/publish");
  const result=compare(p);
  assert.equal(result.task,true);
  assert.equal(result.open,0);
  assert.equal(result.fields,27);
  const h=p.handlers.find(h=>h.event==="Catalog.publish::Decided");
  for (const tag of ["Conflict","Published"]) {
    const key="saved.#as_"+tag;
    const copy=structuredClone(p);
    copy.handlers[p.handlers.indexOf(h)].routes[0].updates[key]=h.vars["start.operation"];
    assert.throws(()=>compare(copy),/Returned saved\.#as_/);
  }
});

test("a recovered receipt and an explicit reuse of the approval survive two SQLite reopens",async t=>{
  const transfer=readFileSync(resolve(import.meta.dirname,"../exp2-payout/tests/fixtures/transfer.gamma"),"utf8");
  for (const reuse of [false,true]) {
    const source=reuse?transfer.replace("Found(r) => resume r","Found(r) => resume proof"):transfer;
    const {file,dir}=fixture(t,source);
    const plan=JSON.parse(execFileSync(gamma,["__induction-plan",file]));
    const h=plan.handlers.find(x=>x.event==="Bank.lookup::Found");
    assert.equal(compare(plan).open,0);
    assert.equal(h.routes[0].updates["saved.#as_Paid.receipt"],h.vars[reuse?"saved.proof":"input"]);
    const {bindings:{transferMachine:m}}=await compile(gamma,file);
    const open=bootId=>new SqliteGammaStore({dbPath:join(dir,"db"),bootId,nowMs:()=>100});
    let db=open("start");
    const id="ticket";
    function claim(op) {
      const claims=db.claimPendingOutbox(id,100,m.protocol.command);
      assert.equal(claims.length,1);
      assert.equal(claims[0].kind,"Bank."+op);
      return claims[0];
    }
    function reply({kind,attemptId,claimGen},tag,payload) {
      return db.dispatchEvent(m,id,{kind:kind+"::"+tag,attemptId,claimGen,payload});
    }
    try {
      db.createInstance(m,id,{id:"pay-7",gross:500});
      assert.ok(reply(claim("approve"),"Approved","approval-A").accepted);
      const payment=claim("pay");
      db.close();
      db=open("after-write");
      const [stale]=db.findAbandonedDispatched(id,100);
      assert.equal(stale.attemptId,payment.attemptId);
      assert.ok(reply(stale,"UncertainCrash",{attemptId:stale.attemptId}).accepted);
      const old=claim("lookup");
      assert.ok(reply(old,"TimedOut").accepted);
      db.close();
      db=open("after-retry");
      const fresh=claim("lookup");
      assert.notEqual(fresh.attemptId,old.attemptId);
      assert.equal(reply(old,"Found","stale").accepted,false);
      assert.ok(reply(fresh,"Found","receipt-B").accepted);
      assert.deepEqual(db.getState(id).state.value,{tag:"Paid",value:{
        proof:"approval-A",receipt:reuse?"approval-A":"receipt-B"
      }});
    } finally {db.close();}
  }
});
