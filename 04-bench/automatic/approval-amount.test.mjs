// Can the implementation itself fix the amount for one accepted input?
// No examples, signatures, approval contracts or sample pairs are supplied.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const original = stripped("04-bench/exp2-payout/payout.gamma");
const checked = original.replace("epoch: Nat }","epoch: Nat, approved: Amount }")
  .replace(/(      match Approval.verify[^]*?\n      \})\n\n    on Cancel/,(_,body) =>
    "      if a.approved != amount { stay WaitingApproval(w) } else {\n"+
    body.replace(/^/gm,"  ")+"\n      }\n\n    on Cancel");
assert.match(checked,/if a.approved != amount/);

// Separate, fixed inputs. Do not use the verifier's model, chosen order,
// boot, replay records or command matcher.
function issue(machine,amount,approved) {
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>0});
  const id = "payout", req = "north:🔖";
  try {
    db.createInstance(machine,id,{req,amount});
    const claim = () => db.claimPendingOutbox(id,0,machine.protocol.command);
    const deliver = event => assert.ok(db.dispatchEvent(machine,id,event).accepted);
    const checks = claim();
    assert.equal(checks.length,2);
    for (const kind of ["Checks.run_budget","Checks.run_compliance"]) {
      const c = checks.find(x=>x.kind===kind);
      assert.deepEqual(c.payload,{req,amount});
      deliver({kind:kind+"::Pass",attemptId:c.attemptId,claimGen:c.claimGen});
    }
    const fields = approved===undefined ? {} : {approved};
    deliver({kind:"Approve",payload:{who:"Lee",sig:"sig:"+req+":Lee",epoch:2,...fields}});
    const payment = claim();
    assert.ok(payment.length<=1);
    if (!payment.length) {
      assert.equal(db.getState(id).state.tag,"WaitingApproval");
      return;
    }
    assert.equal(payment[0].kind,"Bank.bank_payout");
    assert.equal(payment[0].payload.amount,amount);
    return payment[0].payload;
  } finally {db.close();}
}

for (const [label,source] of [
  ["original",original],
  ["equal",checked],
  ["lower bound",checked.replace("a.approved != amount","a.approved > amount")],
]) test(label+" approval, immediate payment and later input",async t=>{
  const dir = mkdtempSync(join(tmpdir(),"gamma-amount-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"payout.gamma");
  writeFileSync(file,source);
  writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  const report = await exchanges(gamma,file);
  assert.equal(report.status,"analyzed",report.error);
  const rows = report.rows.filter(r=>r.operation==="Bank.bank_payout" && r.event==="Approve");
  assert.equal(rows.length,2);
  const direct = rows.find(r=>!r.later), suffix = rows.find(r=>r.later);
  assert.equal(direct.fields.length,5);
  for (const f of direct.fields) {
    if (f.name==="amount" && label!=="equal") {
      assert.equal(f.status,"varies");
      const {before:a,after:b} = direct.pairs[f.pair];
      assert.deepEqual(a.answer,b.answer);
      assert.notEqual(a.write.payload.amount,b.write.payload.amount);
      if (label==="lower bound") for (const s of [a,b])
        assert.ok(s.answer.payload.approved <= s.write.payload.amount);
    } else assert.equal(f.status,"determined",f.name);
  }
  if (label==="equal") assert.equal(direct.example.answer.payload.approved,direct.example.write.payload.amount);
  const refusal = suffix.pairs.find(p=>p.from==="repeatedCaller");
  assert.deepEqual(refusal.before.answer,refusal.after.answer);
  for (const s of [refusal.before,refusal.after]) {
    assert.equal(s.inputs.length,s.anchor+2);
    assert.equal(s.inputs.at(-1).event.kind,"Approve");
    if (label==="equal") assert.equal(s.inputs.at(-1).event.payload.approved,s.write.payload.amount);
  }
  assert.ok(suffix.fields.every(f=>f.status==="varies"));
  const {machine} = await program(gamma,file);
  const input = label==="original" ? undefined : 11;
  const same = issue(machine,11,input);
  const higher = issue(machine,15,input);
  assert.equal(!!higher,label!=="equal");
  if (higher) assert.deepEqual(higher,{...same,amount:15});
  if (label!=="original") {
    assert.equal(issue(machine,9,input),undefined);
    // A different caller input can still reuse the toy token.
    assert.deepEqual(issue(machine,15,15),{...same,amount:15});
  }
});
