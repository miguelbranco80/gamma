import assert from "node:assert/strict";
import { copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { paired } from "../../compiler/bin/core/paired.mjs";
import { checkKernel } from "../../compiler/bin/core/kernel.mjs";
import { queueInstance,reaction } from "../../compiler/bin/core/queue.mjs";
import { prefix } from "../../compiler/bin/core/tickets.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { Recipients,evidence } from "../exp4-payments/providers.ts";
import { gamma } from "./choice-cases.mjs";

const app = join(import.meta.dirname,"../exp4-payments");

async function setup(t,{workerEdit,taskEdit,trust=false,cuts}={}) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-transactions-"));
  let boot = 0,p,bank;
  t.after(()=>{p?.close();bank?.close();rmSync(dir,{recursive:true,force:true});});
  copyFileSync(join(app,"protocol.gamma"),join(dir,"protocol.gamma"));
  async function program(name,edit) {
    const source = readFileSync(join(app,name+".gamma"),"utf8");
    const path = join(dir,name+".gamma");
    if (edit) assert.equal(source.split(edit[0]).length,2);
    writeFileSync(path,edit ? source.replace(...edit) : source);
    return (await compile(gamma,path)).bindings;
  }
  const task = (await program("payout-v2",taskEdit)).payoutMachine;
  const worker = (await program("writer",workerEdit)).writerMachine;
  bank = new Recipients(join(dir,"recipient.sqlite"));
  const dbPath = join(dir,"service.sqlite");
  const session = { bank, beforeSend:null };
  function execute(claim) {
    session.beforeSend?.(claim);
    const [ext,name] = claim.kind.split(".");
    return bank.externals[ext][name](claim.payload,claim);
  }
  function reopen() {
    const prior = p?.checkpoint();
    p?.close();
    p = paired({task,worker,dbPath,execute,prior,nowMs:()=>0,bootId:"test-"+(++boot),
      verify:trust ? ()=>true : bank.verify});
    return p;
  }
  reopen();
  function submit(operation,payee) {
    bank.expect(operation,payee,10001);
    assert.ok(p.callers.create(operation,{operation,payee,currency:"CHF",gross:10001}).accepted);
  }
  cuts?.push({phase:"open",tickets:p.checkpoint().tickets});
  submit("A","Ann");
  submit("B","Bob");
  for (let i=0;i<2;i++) {
    if (cuts) for (const id of ["A","B"]) {
      await p.callers.pump(id);
      if (i) cuts.push({phase:"admit",tickets:p.checkpoint().tickets});
    }
    else await Promise.all(["A","B"].map(id=>p.callers.pump(id)));
  }
  assert.deepEqual(prefix(p.checkpoint()).waiting,["A","B"]);
  const id = p.flush();
  assert.ok(id);
  assert.equal(prefix(p.checkpoint()).assigned.length,2);
  cuts?.push({phase:"flush",tickets:p.checkpoint().tickets});
  return Object.assign(session,{p,id,reopen,submit});
}

test("reverse answer, commit one, reopen, reclaim the other and reject the old generation",async t=>{
  const s = await setup(t);
  const {bank,id,p} = s;
  const write = await p.step(id);
  assert.equal(write.error,undefined);
  const [a,b] = write.after.tickets;
  // Both calls have attempt 3. The ordered address includes the caller.
  assert.deepEqual(a.route,["A",3]);
  assert.deepEqual(b.route,["B",3]);
  bank.deliver = ()=>evidence(b.subject);
  const wrong = await p.step(id);
  assert.equal(wrong.error,undefined);
  assert.equal(wrong.evidence.length,0);
  assert.deepEqual(wrong.after.tickets,[a,b]);
  assert.deepEqual(wrong.decisions[0].result.outboxCmds[0].payload.item,a.subject);
  bank.deliver = r=>r;
  const first = await p.step(id);
  assert.deepEqual(first.published.route,a.route);
  assert.deepEqual(first.nested[0].event.payload,evidence(a.subject));
  assert.equal(first.after.owners.find(r=>r.id==="A").state.value.tag,"Paid");
  const [claim] = p.store.claimPendingOutbox(id,0);
  const old = {kind:claim.kind+"::Confirmed",attemptId:claim.attemptId,claimGen:claim.claimGen,payload:evidence(b.subject)};
  const next = s.reopen();
  let stale;
  s.beforeSend = replacement=>{
    assert.equal(replacement.attemptId,claim.attemptId);
    assert.equal(replacement.claimGen,claim.claimGen+1);
    stale = next.batches.dispatch(id,old);
  };
  const last = await next.step(id);
  assert.ok(stale.duplicate && !stale.accepted);
  assert.equal(last.stats.abandonedRecovered,1);
  assert.deepEqual(last.published.route,b.route);
  const final = s.reopen().checkpoint();
  assert.equal(prefix(final).active,null);
  assert.deepEqual(final.tickets.map(t=>t.answer),[evidence(a.subject),evidence(b.subject)]);
  assert.equal(bank.calls("write").length,1);
  const moved = structuredClone(final);
  moved.tickets.reverse();
  assert.throws(()=>prefix(moved,first.after),/Changed original/);
  const substituted = structuredClone(final);
  substituted.tickets[0].answer = final.tickets[1].answer;
  assert.throws(()=>prefix(substituted,first.after),/Changed published/);
});

test("reopening alone leaves the original outstanding read deliverable until recovery replaces it",async t=>{
  const {p,id,reopen} = await setup(t);
  const a = (await p.step(id)).after.tickets[0];
  const [claim] = p.store.claimPendingOutbox(id,0);
  const next = reopen();
  const original = {kind:claim.kind+"::Confirmed",attemptId:claim.attemptId,claimGen:claim.claimGen,payload:evidence(a.subject)};
  assert.ok(next.batches.dispatch(id,original).accepted);
  assert.ok(next.batches.dispatch(id,original).duplicate);
  assert.equal(prefix(next.checkpoint()).published,1);
});

test("a weak predicate and a stale follow-up each fail before storage evidence is consulted",async t=>{
  for (const [workerEdit,expected,changePosting] of [
    [[" && item.posting == receipt.posting",""],/own_receipt/,true],
    [["Storage.watch(batch, next, timeout","Storage.watch(batch, s.head, timeout"],/queued_item/]
  ]) {
    const {p,id,bank,reopen} = await setup(t,{workerEdit});
    await p.step(id);
    if (changePosting) bank.deliver = r=>({...r,posting:"other"});
    const s = await p.step(id);
    assert.match(s.error.message,expected);
    assert.ok(s.rolledBack);
    assert.equal(s.evidence.length,0);
    assert.equal(s.decisions[0].result.transfers.length,1);
    assert.deepEqual(reopen().checkpoint(),s.before);
  }
});

const replaced = ["reply Ledger.record(s.head, receipt)",
  'reply Ledger.record(s.head, Evidence { operation: receipt.operation, posting: receipt.posting, entry: "other" })'];

test("a forged reference with the correct operation and posting reaches only the evidence check",async t=>{
  for (const trust of [false,true]) {
    const {p,id,bank,reopen} = await setup(t,{workerEdit:replaced,trust});
    await p.step(id);
    const s = await p.step(id);
    const [seen] = s.evidence;
    assert.equal(seen.answer.entry,"other");
    assert.equal(bank.verify(seen.subject,seen.answer),false);
    if (trust) {
      assert.equal(s.published.answer.entry,"other");
      const {state} = reopen().checkpoint().owners.find(r=>r.id==="A");
      assert.equal(state.value.tag,"Paid");
      assert.equal(state.value.value.entry,"other");
    } else {
      assert.match(s.error.message,/Unconfirmed local evidence/);
      assert.ok(s.rolledBack);
      assert.deepEqual(reopen().checkpoint(),s.before);
    }
  }
});

test("retaining the first subject commits a good first answer but strands the second",async t=>{
  const {p,id} = await setup(t,{workerEdit:[
    "enter Watching { head: next, tail: None }","enter Watching { head: s.head, tail: None }"]});
  await p.step(id);
  const first = await p.step(id);
  assert.equal(first.published.route[0],"A");
  assert.equal(first.after.owners.find(o=>o.id===id).state.value.head.payment.operation,"A");
  const second = await p.step(id);
  assert.match(second.error.message,/queued_item/);
  assert.ok(second.rolledBack);
  assert.deepEqual(prefix(second.after).waiting,["B"]);
});

test("a trap in the resumed task rolls back the answer even after evidence passes",async t=>{
  const {p,id,reopen} = await setup(t,{taskEdit:["return Paid(receipt)",
    "return if gross / (gross - gross) == 1 { Cancelled } else { Paid(receipt) }"]});
  await p.step(id);
  const s = await p.step(id);
  assert.equal(s.evidence[0].ok,true);
  assert.match(s.error.message,/division by zero/);
  assert.equal(s.failed.owner,"task");
  assert.equal(s.failed.attempt.event.kind,"Ledger.record::Recorded");
  assert.deepEqual(s.failed.attempt.event.payload,s.evidence[0].answer);
  assert.ok(s.rolledBack);
  assert.deepEqual(reopen().checkpoint(),s.before);
});

test("losing the write before handoff can leave two honest callers waiting",async t=>{
  const {p,id,bank,reopen} = await setup(t);
  const [claimed] = p.store.claimPendingOutbox(id,0);
  assert.equal(claimed.readonly,false);
  const next = reopen();
  const recovery = await next.step(id);
  assert.equal(recovery.stats.abandonedRecovered,1);
  assert.equal(recovery.decisions[0].event.kind,"Storage.write::UncertainCrash");
  const first = recovery.after.owners.find(o=>o.id===id).state;
  for (let i=0;i<8;i++) {
    const s = await next.step(id);
    assert.equal(s.error,undefined);
    assert.deepEqual(s.after.owners.find(o=>o.id===id).state,first);
    assert.deepEqual(prefix(s.after).waiting,["A","B"]);
  }
  assert.equal(bank.calls("write").length,0);
  assert.equal(bank.calls("watch").length,9);
});

test("Lean checks two SQLite batches, admission during a flush, and reopens between answers",async t=>{
  const cuts = [];
  const {p,id,reopen,submit,bank} = await setup(t,{cuts});
  const save = (phase,runner)=>cuts.push({phase,tickets:runner.checkpoint().tickets});
  cuts.push(reaction(await p.step(id)));
  submit("C","Eve");
  for (let i=0;i<2;i++) await p.callers.pump("C");
  save("admit",p);
  cuts.push(reaction(await p.step(id)));
  const next = reopen();
  save("reopen",next);
  cuts.push(reaction(await next.step(id)));
  const batch = next.flush();
  save("flush",next);
  cuts.push(reaction(await next.step(batch)));
  cuts.push(reaction(await next.step(batch)));
  save("reopen",reopen());
  const publications = paths=>paths.filter(x=>x.phase==="publish");
  assert.deepEqual(publications(cuts).map(x=>x.resumed.route),[["A",3],["B",3],["C",3]]);
  assert.equal(bank.calls("write").length,2);
  const prove = rows=>checkKernel([queueInstance(0,rows)]);
  assert.equal(prove(cuts).theorems.at(-1).name,"Local0.separate");
  for (const damage of [
    (c,x,y)=>x.proposed.subject=y.proposed.subject,
    (c,x,y)=>x.resumed.route=y.resumed.route,
    (c,x,y)=>x.resumed.delivered=y.resumed.delivered,
    (c,x)=>x.accepted.ok=false,
    (c,x,y)=>x.accepted.answer=y.accepted.answer,
    (c,x,y)=>x.tickets[0].answer=y.tickets[1].answer,
    (c,x,y)=>c.at(-1).tickets[0].answer=y.tickets[1].answer,
    c=>c.find(x=>x.phase==="reopen").tickets.pop()
  ]) {
    const copy = structuredClone(cuts);
    damage(copy,...publications(copy));
    assert.throws(()=>prove(copy),/Lean rejected the evidence/);
  }
});

test("the sampled queue law depends on acceptance and allows a dishonest oracle",async t=>{
  const samples = [];
  for (const trust of [false,true]) {
    const cuts = [];
    const {p,id,reopen,bank} = await setup(t,{workerEdit:replaced,trust,cuts});
    cuts.push(reaction(await p.step(id)));
    const step = await p.step(id);
    assert.equal(bank.verify(step.evidence[0].subject,step.evidence[0].answer),false);
    const action = reaction(step);
    assert.equal(action.phase,trust ? "publish" : "rollback");
    cuts.push(action,{phase:"reopen",tickets:reopen().checkpoint().tickets});
    samples.push(queueInstance(samples.length,cuts));
  }
  assert.equal(checkKernel(samples).theorems.at(-1).name,"Local1.separate");
});

test("an ill-typed storage reply fails before either participant evaluates a calculation",async t=>{
  const {p,id,bank,reopen} = await setup(t);
  await p.step(id);
  bank.deliver = r=>({...r,entry:33});
  const s = await p.step(id);
  assert.equal(s.error.name,"ProtocolError");
  assert.equal(s.decisions.length,0);
  assert.equal(s.failed,undefined);
  assert.deepEqual(reopen().checkpoint(),s.before);
});
