// A task compiles to a machine with an explicit frame for each wait.
// Compare the solver with those typed assignments, including retries.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {resolve} from "node:path";
import {test} from "node:test";
import {checkSourceAssignments as compare} from "../../compiler/bin/model/assignment-source.mjs";
import {checkSourceGuards} from "../../compiler/bin/model/guard-source.mjs";
import {gamma} from "./choice-cases.mjs";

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
