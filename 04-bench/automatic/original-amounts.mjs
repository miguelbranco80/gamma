// Compare the two actual commands across inputs and schedules. Called by
// original-controls.mjs, independently of the compiler's verifier output.
import assert from "node:assert/strict";
import { SqliteGammaStore } from "@gamma/runtime";

export function compareAmounts(id,m) {
  const amounts = [1,2,37,91811,2**40,Number.MAX_SAFE_INTEGER];
  let starts=0, cancelled=0, comparisons=0, different=0, now=0;
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>now});
  try {
    for (const amount of amounts) for (const reverse of [false,true]) for (const approval of ["early","late","cancel"]) {
      const req = "voucher"+(++starts);
      now+=12;
      store.createInstance(m,req,{req,amount});
      const issue = ()=>store.claimPendingOutbox(req,now,m.protocol.command);
      const approve = ()=>store.dispatchEvent(m,req,{kind:"Approve",payload:{who:"sam",sig:"sig:"+req+":sam",epoch:1}});
      const settle = ({kind,attemptId,claimGen},tag,payload)=>
        assert.ok(store.dispatchEvent(m,req,{kind:kind+"::"+tag,attemptId,claimGen,payload}).accepted);
      if (approval==="early") assert.ok(approve().deferred);
      const checks = issue();
      assert.equal(checks.length,2);
      const compliance = checks.find(c=>c.kind==="Checks.run_compliance");
      assert.equal(compliance.payload.amount,id==="amount"?1:amount);
      if (reverse) checks.reverse();
      for (const c of checks) settle(c,"Pass");
      if (approval==="cancel") {
        assert.ok(store.dispatchEvent(m,req,{kind:"Cancel"}).accepted);
        assert.equal(store.getState(req).state.tag,"Cancelled");
        assert.deepEqual(issue(),[]);
        cancelled++;
        continue;
      }
      if (approval==="late") assert.ok(approve().accepted);
      for (let attempt=1;attempt<=3;attempt++) {
        const calls = issue();
        assert.equal(calls.length,1);
        const [bank] = calls;
        assert.equal(bank.kind,"Bank.bank_payout");
        assert.equal(bank.payload.amount,amount);
        assert.equal(bank.payload.token.req,compliance.payload.req);
        const differs = bank.payload.amount!==compliance.payload.amount;
        assert.equal(differs,id==="amount" && amount!==1);
        different+=Number(differs);
        comparisons++;
        if (attempt===3) { settle(bank,"Paid","receipt-"+req); break; }
        now+=10000;
        settle(bank,"TimedOut");
        const [lookup] = issue();
        assert.equal(lookup.kind,"Bank.bank_lookup");
        settle(lookup,"NotFound");
        now+=5000;
        const [timer] = store.findDueTimers(req,now);
        assert.ok(store.dispatchEvent(m,req,{kind:"RetryNow",timerId:timer.timerId,payload:{at:timer.dueAtMs}}).accepted);
      }
      assert.equal(store.getState(req).state.tag,"Paid");
    }
    assert.deepEqual([starts,cancelled,comparisons,different],[36,12,72,id==="amount"?60:0]);
    return {starts,cancelled,comparisons,different};
  } finally { store.close(); }
}
