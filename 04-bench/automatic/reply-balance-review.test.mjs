import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {compile} from "../../compiler/bin/model/load.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {crosscheck} from "../../compiler/bin/model/crosscheck.mjs";
import {replyBalanceLines} from "../../compiler/bin/model/reply-balance-text.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {desk,variants,excess} from "./headsets/cases.mjs";

function review(t,source) {
  const {dir,file}=fixture(t,source),out=join(dir,"review");
  assert.deepEqual(readdirSync(dir),["only.gamma"]);
  const run=invoke(dir,gamma,["review","only.gamma","--brief","--out","review"]);
  assert.equal(run.status,0,run.stderr+run.stdout);
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"analyzed");
  const e=report.evidence;
  assert.equal(e.currentExecutions.status,"sampled");
  assert.equal(e.currentInduction.replyBalances.status,"proved");
  const [sample]=e.currentExecutions.explored.induction.replyBalances;
  assert.ok(sample.updates.every(n=>n>0));
  assert.ok(run.stdout.trim().split("\n").every(s=>s.length<=128));
  assert.equal(brief(report).split("\n").slice(0,-1).join("\n"),run.stdout.trim().split("\n").slice(0,-1).join("\n"));
  return {file,out,text:run.stdout,e,sample};
}

test("one file shows both changes and the pending split, challenged against actual generated decisions",async t=>{
  const {file,out,text,e,sample}=review(t,desk);
  assert.match(text,/In Ready, the saved value equals start.stock plus these changes since launch. Range 0 to start.stock/);
  assert.match(text,/Locker.loan::Dispensed .* subtracts the reply value/);
  assert.match(text,/Locker.deposit::Received .* adds reply.count/);
  assert.match(text,/In Dispensing, the same balance is saved.free \+ saved.reserved/);
  assert.ok(sample.both>0);
  assert.ok(sample.positive.every((n,i)=>n>0 && n<=sample.updates[i]));
  const {opening,added,subtracted,balance}=sample.example;
  assert.ok(added>0 && subtracted>0);
  assert.equal(opening+added-subtracted,balance);
  const shown=replyBalanceLines(e,true,out);
  assert.match(shown.at(-1),/Generated run/);
  assert.ok(text.includes(shown.at(-1)));
  assert.deepEqual(replyBalanceLines(e,true,out,shown.length-1),shown.slice(0,-1));
  const changed=structuredClone(e);
  const [copy]=changed.currentExecutions.explored.induction.replyBalances;
  // A different set of numbers can still satisfy the equation.
  Object.assign(copy.example,{opening:24,added:8,subtracted:9,balance:23});
  assert.deepEqual(replyBalanceLines(changed,true,out),shown.slice(0,-1));
  copy.positive[0]++;
  assert.deepEqual(replyBalanceLines(changed,true,out),[]);
  assert.match(replyBalanceLines(changed,false,out).join("\n"),/sample counts are unavailable/);
  const full=replyBalanceLines(e,false,out).join("\n");
  assert.match(full,/In Returning, the balance is saved.before/);
  assert.match(full,/Observation ends on entry to Audit/);
  assert.match(full,/limit on total debits remain unproved/);
  for (const edit of [
    x=>x.changes[0].field="saved.reserved",
    x=>x.changes[1].field="saved.offered",
    x=>x.changes[0].sign=1,
    x=>x.carrier.Dispensing=["saved.free"],
    x=>x.carrier.Returning=[]
  ]) {
    const f=structuredClone(e.currentInduction);
    edit(f.replyBalances.rows[0]);
    assert.deepEqual(replyBalanceLines({...e,currentInduction:f},true,out),[]);
    const bad=await crosscheck(gamma,file,join(out,"current"),undefined,f);
    assert.equal(bad.status,"disagreement",bad.error);
    assert.equal(bad.disagreement.reason,"Execution refutes a reply balance");
    assert.equal(bad.disagreement.replayed,true);
  }
  const x=e.currentExecutions;
  x.program.digest="other";
  assert.deepEqual(replyBalanceLines(e,false,out),[]);
});

test("an answer can charge the quantity requested or leave the opening cap unproved",t=>{
  const asked=review(t,variants.asked);
  assert.match(asked.text,/Locker.loan::Dispensed .* subtracts saved.reserved/);
  const offered=review(t,variants.offered);
  assert.match(offered.text,/Locker.deposit::Received .* adds saved.offered/);
  const larger=review(t,desk.replace("r.units <= stock - n","r.units <= 32 - n"));
  assert.match(larger.text,/opening cap remains unproved/);
  assert.doesNotMatch(larger.text,/Range 0 to start.stock/);
});

test("a proved equation can receive only zero amounts in the generated runs",async t=>{
  // Keep 19 legal without naming it as an input literal. The default
  // probes reach both committed transitions but miss the positive case.
  const credit=desk.replace("m.count <= r.offered",
    "m.count <= r.offered && (m.count == 0 || m.count + m.count == 38)");
  const one=review(t,credit);
  assert.ok(one.sample.positive[0]>0);
  assert.equal(one.sample.positive[1],0);
  assert.doesNotMatch(one.text,/plus these changes since launch/);
  const source=credit.replace("k <= d.reserved","k <= d.reserved && (k == 0 || k + k == 38)")
    .replace("r.units <= stock - n","r.units <= 32 - n");
  const {file,e,out,text,sample}=review(t,source);
  assert.deepEqual(sample.positive,[0,0]);
  assert.equal(sample.both,0);
  assert.equal(sample.example,undefined);
  assert.doesNotMatch(text,/plus these changes since launch/);
  const full=replyBalanceLines(e,false,out).join("\n");
  assert.match(full,/Proved on fresh commits/);
  assert.match(full,/only zero amounts on Locker.loan::Dispensed/);
  assert.match(full,/only zero amounts on Locker.deposit::Received/);
  sample.positive=[1,1];
  assert.deepEqual(replyBalanceLines(e,true,out),[]);

  const {bindings:{deskMachine:m}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  try {
    db.createInstance(m,"desk",{stock:24});
    for (const take of [true,false]) {
      const input={kind:take?"Take":"Return",payload:{units:19}};
      assert.equal(db.dispatchEvent(m,"desk",input).accepted,true);
      const [cmd]=db.claimPendingOutbox("desk",0,m.protocol.command);
      const reply={kind:take?"Locker.loan::Dispensed":"Locker.deposit::Received",
        attemptId:cmd.attemptId,claimGen:cmd.claimGen,payload:take?19:{count:19,available:24}};
      assert.equal(db.dispatchEvent(m,"desk",reply).accepted,true);
      assert.deepEqual(db.getState("desk").state,{tag:"Ready",value:take?5:24});
    }
  } finally {db.close();}
});

test("positive amounts on disjoint launches cannot supply a combined example",t=>{
  const source=desk.replace("r.units <= stock - n","r.units <= 32 - n && stock == 1")
    .replace("t.units <= n","t.units <= n && stock > 1");
  const {sample,text,e,out}=review(t,source);
  assert.ok(sample.positive.every(n=>n>0));
  assert.equal(sample.both,0);
  assert.equal(sample.example,undefined);
  assert.match(text,/plus these changes since launch/);
  assert.doesNotMatch(text,/Generated run ·/);
  assert.match(replyBalanceLines(e,false,out).join("\n"),/No single run showed both/);
});

test("a balance equation on committed steps cannot excuse a failing refinement",t=>{
  const {dir}=fixture(t,excess);
  const run=invoke(dir,gamma,["review","only.gamma","--brief","--out","review"]);
  assert.equal(run.status,1);
  assert.match(run.stdout,/Refinement check failed for Units/);
  assert.doesNotMatch(run.stdout,/plus these changes since launch/);
  const report=JSON.parse(readFileSync(join(dir,"review","report.json")));
  assert.equal(report.status,"failed");
  const r=report.evidence.currentInduction.replyBalances;
  assert.equal(r.status,"proved");
  assert.equal(r.rows[0].capped,false);
});
