import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {copyFileSync,readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "@gamma/runtime";
import {compile} from "../../compiler/bin/model/load.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {startRules as reviewStart} from "../../compiler/bin/model/start-replay.mjs";
import {checkedWriterCompletion,writerCompletion,writerCompletionLines} from "../../compiler/bin/model/writer-completion.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const payment=["exp4-payments","writer","payout-v2","Storage.watch","Confirmed"];
const catalog=["exp5-publish","indexer","publish","Repository.find","Known"];
const source=(folder,name)=>resolve(import.meta.dirname,"..",folder,name+".gamma");
const digest=f=>inductionPlan(gamma,f).digest;
const json=x=>JSON.parse(JSON.stringify(x));
const drop=s=>s.replace("head: head, tail: tail","head: head, tail: None");
const show=r=>writerCompletionLines(r,r.digest).join("\n");
function edit(t,[folder,name,peer],change) {
  const s=readFileSync(source(folder,name),"utf8");
  const {file,dir}=fixture(t,change(s));
  for (const f of ["protocol",peer]) copyFileSync(source(folder,f),join(dir,f+".gamma"));
  return {file,peer:join(dir,peer+".gamma")};
}
async function run(t,variant,change=s=>s) {
  const {file,peer}=edit(t,variant,change),d=digest(file);
  const startRules=await reviewStart(gamma,file,d,undefined,{direct:true,peer});
  assert.equal(startRules.status,"proved",startRules.error);
  const r=json(await writerCompletion(gamma,file,d,json({startRules}),peer));
  return {file,peer,d,startRules,r};
}

for (const pair of [payment,catalog]) {
  const [,name,,method,reply]=pair;
  test(name+" completes only after answering the actual last ticket",async t=>{
    const {r,d,startRules}=await run(t,pair);
    assert.equal(r.status,"sampled",r.error);
    assert.ok(checkedWriterCompletion(r,d));
    const [single,a,b]=r.cases;
    assert.deepEqual(a.callers,[...b.callers].reverse());
    assert.equal(single.callers[0],a.callers[0]);
    for (const c of r.cases) {
      assert.deepEqual(c.steps.filter(m=>m.for).map(m=>m.for),c.callers);
      assert.deepEqual(c.steps.filter(m=>m.for).map(m=>m.remaining),c===single?[0]:[1,0]);
      assert.ok(c.steps.slice(0,-1).every(m=>!m.terminal));
      assert.equal(c.steps.at(-1).terminal,true);
      assert.equal(c.steps.at(-1).reply.tag,reply);
      assert.equal(c.result,"finished");
    }
    assert.match(show(r),/examples/);
    assert.ok(checkedWriterCompletion(r,d,startRules));
    startRules.claim.assignment.caller="different";
    assert.equal(checkedWriterCompletion(r,d,startRules),undefined);
    assert.deepEqual(writerCompletionLines(r,d,startRules),[]);
  });

  test(name+" forgetting the tail blocks two callers, even after the nested answer was checked",async t=>{
    const {r,d}=await run(t,pair,drop);
    assert.equal(r.status,"blocked",r.error);
    assert.ok(checkedWriterCompletion(r,d));
    assert.deepEqual(r.cases.map(c=>c.remaining),[0,2,2]);
    for (const c of r.cases.slice(1)) {
      const last=c.steps.at(-1);
      assert.equal(last.request.kind,method);
      assert.equal(last.reply.tag,reply);
      assert.equal(last.for,c.callers[0]);
      assert.equal(last.proposedRemaining,1);
      assert.equal(last.terminal,true);
      assert.match(last.error,/Writer completion disagrees/);
      assert.equal(c.afterClaim,c.stored);
    }
    assert.match(show(r),/2 of 2 still waiting/);
    assert.deepEqual(writerCompletionLines(r,d+"old"),[]);
    for (const change of [
      x=>x.cases[1].steps.at(-1).reply.tag="Other",
      x=>x.cases[2].steps.at(-1).remaining=0,
      x=>x.cases[1].callers.reverse(),
      x=>x.status="sampled",
      x=>x.caller="another"
    ]) {
      const altered=json(r);
      change(altered);
      assert.deepEqual(writerCompletionLines(altered,d),[]);
    }
  });
}

test("continuing past the last reply can fail at the outgoing guard or at completion",async t=>{
  const again=s=>s.replace("None => enter Complete",
    "None => { send Storage.watch(batch, s.head, timeout: 5s) enter Watching(s) }");
  for (const change of [again,s=>again(s).split("\ncontract {")[0]]) {
    const {r}=await run(t,payment,change);
    assert.equal(r.status,"blocked",r.error);
    assert.deepEqual(r.cases.map(c=>c.remaining),[1,1,1]);
    for (const c of r.cases) {
      const last=c.steps.at(-1);
      assert.equal(last.for,c.callers.at(-1));
      assert.equal(last.proposedRemaining,0);
      assert.equal(last.terminal,false);
      assert.match(last.error,change===again?/Contract queued_item/:/Writer completion disagrees/);
      assert.equal(c.afterClaim,c.stored);
    }
    assert.match(show(r),change===again?/guard queued_item needs another caller/:/continue after the last answer/);
  }
});

test("an early terminal without a local reply still needs an empty queue",async t=>{
  const {r}=await run(t,payment,s=>s.replace(
    "send Storage.watch(batch, s.head, timeout: 5s)\n      enter Watching { head: s.head, tail: s.tail }",
    "enter Complete"));
  assert.equal(r.status,"blocked",r.error);
  assert.deepEqual(r.cases.map(c=>c.remaining),[1,2,2]);
  for (const c of r.cases) {
    assert.equal(c.steps.length,1);
    assert.equal(c.steps[0].for,undefined);
    assert.equal(c.steps[0].reply.tag,"Submitted");
    assert.equal(c.afterClaim,c.stored);
  }
});

test("no accepted final script or a different caller cannot support a completion claim",async t=>{
  const {r,file,peer,d,startRules}=await run(t,payment,s=>s.replace("if matches(s.head, receipt)","if false"));
  assert.equal(r.status,"open",r.error);
  assert.ok(r.gaps.some(g=>g.includes("No completion script")));
  assert.equal(checkedWriterCompletion(r,d),undefined);
  const alternate=await writerCompletion(gamma,file,d,{startRules},source(payment[0],"payout"));
  assert.equal(alternate.status,"open");
  assert.match(alternate.error,/same caller/);
  startRules.examples[1].assignment.assigned.reverse();
  const stale=await writerCompletion(gamma,file,d,{startRules},peer);
  assert.equal(stale.status,"open");
  assert.match(stale.error,/Changed Writer start/);
  assert.equal(await writerCompletion(gamma,file,d,{}),undefined);
});

test("changed transport or cold database withdraws the Writer evidence",async t=>{
  const {file,peer,d,startRules}=await run(t,payment,drop);
  const proto=SqliteGammaStore.prototype;
  const claim=proto.claimPendingOutbox,close=proto.close;
  t.after(()=>{ proto.claimPendingOutbox=claim; proto.close=close; });
  for (const mode of ["transport","queue","cold"]) {
    let hits=0;
    proto.claimPendingOutbox=function(...args) {
      const rows=claim.apply(this,args);
      if (this.bootId==="completion" && rows[0]?.kind==="Storage.watch" && mode!=="cold") {
        hits++;
        if (mode==="transport") rows[0].payload.item.posting="foreign";
        else this.db.exec("UPDATE local_calls SET subject_json='{}' WHERE seq=1");
      }
      return rows;
    };
    proto.close=function() {
      if (mode==="cold" && this.bootId==="completion" &&
        this.db.prepare("SELECT 1 FROM outbox WHERE status='Dispatched'").get()) {
        hits++;
        this.db.exec("UPDATE outbox SET status='Settled' WHERE status='Dispatched'");
      }
      close.call(this);
    };
    const failure=await writerCompletion(gamma,file,d,{startRules},peer);
    assert.ok(hits,mode);
    assert.equal(failure.status,"disagreement",failure.error);
    assert.equal(checkedWriterCompletion(failure,d),undefined);
    assert.equal(show(failure),"");
  }
});

// Independent drivers with real recipient state. Neither uses the search,
// its examples, or the echo verifier. The payment IDs and postings differ.
// Both catalogue edits target one channel, so the second must conflict.
for (const pair of [payment,catalog]) test(pair[1]+" against independent recipient records",async t=>{
  const bank=pair===payment;
  for (const mode of ["ok","drop","veto"]) {
    const {file,peer}=edit(t,pair,mode==="drop"?drop:s=>s);
    const w=(await compile(gamma,file)).bindings[bank?"writerMachine":"indexerMachine"];
    const p=(await compile(gamma,peer)).bindings[bank?"payoutMachine":"publishMachine"];
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>37});
    try {
      const records=new Map(), verified=[], ids=["order-7","order-9"];
      let revision="v1";
      const queue=store.linkWriter(p,w,(subject,value)=>{
        const id=bank?subject.payment.operation:subject.operation;
        assert.deepEqual(value,records.get(id));
        verified.push(id);
        return mode!=="veto";
      });
      const effects={
        execEmit(){assert.fail("Unexpected emit");},
        async execSend({kind,payload:q}) {
          switch (kind) {
            case "Approvals.check": return {tag:"Granted",value:"permit"};
            case "Bank.post": return {tag:"Posted",value:"post-"+q.order.operation};
            case "Storage.write":
              assert.equal(q.tail.tag,"Some");
              for (const item of [q.head,q.tail.value]) {
                const operation=item.payment.operation;
                assert.equal(item.posting,"post-"+operation);
                records.set(operation,{operation,posting:item.posting,entry:"journal-"+operation});
              }
              return {tag:"Submitted"};
            case "Storage.watch": return {tag:"Confirmed",value:records.get(q.item.payment.operation)};
            case "Objects.inspect": return {tag:"Present",value:q.blob};
            case "Repository.current": return {tag:"Head",value:revision};
            case "Repository.apply": {
              const previous=revision, accepted=q.edit.base===previous;
              assert.equal(q.observed,previous);
              assert.equal(q.accept,accepted);
              if (accepted) revision="v2";
              records.set(q.edit.operation,{change:q.edit,previous,accepted,revision});
              return {tag:"Stored"};
            }
            case "Repository.find": return {tag:"Known",value:records.get(q.edit.operation)};
            default: assert.fail(kind);
          }
        }
      };
      const caller=createRunner(p,store,effects), writer=createRunner(w,store,effects);
      for (const operation of ids) {
        caller.create(operation,bank?{operation,payee:"supplier",currency:"CHF",gross:1200}:
          {operation,channel:"daily",base:"v1",blob:"data-"+operation});
        await caller.pumpUntilQuiescent(operation);
      }
      const id=queue.flush();
      assert.ok(id);
      const run=writer.pumpUntilQuiescent(id);
      if (mode==="ok") {
        await run;
        assert.deepEqual(verified,ids);
        assert.deepEqual(ids.map(key=>caller.getState(key).state.value.tag),bank?["Paid","Paid"]:["Published","Conflict"]);
        assert.equal(writer.getState(id).state.tag,"Complete");
        assert.equal(records.size,2);
      } else {
        await assert.rejects(run,mode==="drop"?/Writer completion disagrees/:/Unconfirmed local evidence/);
        assert.deepEqual(verified,[ids[0]]);
        assert.equal(records.size,bank?2:1);
        assert.equal(writer.getState(id).state.tag,bank?"Watching":"Looking");
        assert.deepEqual(ids.map(key=>caller.getState(key).state.tag),Array(2).fill(bank?"Recording":"Committing"));
        assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM local_calls WHERE answer_json IS NULL").get().n,2);
        assert.equal(store.db.prepare("SELECT kind FROM outbox WHERE status='Dispatched'").get().kind,pair[3]);
      }
    } finally {store.close();}
  }
});

test("one-file CI fails on a real completion veto and names the uncommitted answer",t=>{
  const {file}=edit(t,payment,drop),out=file+".report";
  const job=spawnSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:180000});
  assert.equal(job.status,1,job.error?.message??job.stderr);
  assert.equal(job.stderr,"");
  assert.match(job.stdout,/^FAILED /);
  assert.match(job.stdout,/Storage\.watch::Confirmed L\d+ · tried to finish with 1 caller unanswered/);
  assert.match(job.stdout,/SQLite rolled back the reply\. 2 of 2 still waiting/);
  assert.match(job.stdout,/cannot undo an external write/);
  const {status,evidence:e}=JSON.parse(readFileSync(join(out,"report.json"),"utf8"));
  assert.equal(status,"failed");
  assert.equal(e.writerCompletion.status,"blocked");
  assert.ok(checkedWriterCompletion(e.writerCompletion,e.currentInduction.digest,e.startRules));
  assert.equal(e.current.status,"analyzed");
});
