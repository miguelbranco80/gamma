import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore,createRunner } from "../../runtime/src/index.ts";
import { measuredStore } from "../../compiler/bin/model/measured-store.mjs";
import { load } from "../../compiler/bin/core/load.mjs";
import { executable,snapshot } from "../../compiler/bin/core/replay.mjs";
import { generationInstances,receipt } from "../../compiler/bin/core/generations.mjs";
import { outboxJournal } from "../../compiler/bin/core/outbox.mjs";
import { account,workerLog } from "../../compiler/bin/core/transport.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const file = join(import.meta.dirname,"handoff/browse.gamma");

// Real adapter loss on the first boot. No state, dispatch status,
// generation or recovered input is installed by the test.
async function recover(t,event,expire=false,onCall) {
  const {dir} = fixture(t,"");
  const p = await executable(gamma,file,load(gamma,file).graph.plan);
  const dbPath = join(dir,"execution.db"), id = "sample";
  let now = 0, delivery = {claims:[],calls:[],outbox:outboxJournal()};
  const history = [], replies = [];
  const machine = {...p.machine,step(...args) {
    const decision = p.machine.step(...args);
    replies.push(structuredClone(args[1]));
    return decision;
  }};
  const Store = measuredStore(delivery.claims,delivery.outbox);
  for (const bootId of ["one","two"]) {
    const store = new Store({dbPath,bootId,nowMs:()=>now});
    try {
      const runner = createRunner(machine,store,{execSend(c) {
        delivery.outbox.invoke(c,now);
        delivery.calls.push({...c,atMs:now});
        onCall?.(store,c,machine);
        if (bootId === "one") throw Error("lost transport");
        return {tag:"Ready"};
      }});
      if (bootId === "one") {
        runner.create(id,{seat:"A"});
        runner.dispatch(id,{kind:event});
        if (expire) now = 12;
        else await assert.rejects(runner.pump(id),/lost transport/);
      }
      if (bootId === "two" || expire) await runner.pump(id);
    } finally { store.close(); }
  }
  const reopened = new SqliteGammaStore({dbPath,bootId:"three",nowMs:()=>now});
  try {
    for (const event of replies) history.push({input:{event}});
    const transport = workerLog(reopened,delivery);
    const run = {reopened:true,history,checkpoints:[snapshot(reopened)],transport};
    return {run,layout:p.layout};
  } finally { reopened.close(); }
}

function mutations({run,layout},edits) {
  for (const [edit,diagnostic] of edits) {
    const changed = structuredClone(run);
    edit(changed);
    assert.throws(()=>account(changed,layout),diagnostic);
  }
}

test("one read can have two real handoffs but only its current generation settles",async t=>{
  const input = await recover(t,"Preview");
  const {run,layout} = input;
  assert.deepEqual(account(run,layout),[{operation:"BoxOffice.peek",mode:"read",issued:1,claims:2,calls:2,settlements:1}]);
  assert.equal(run.history.at(-1).input.event.claimGen,2);
  mutations(input,[
    [r=>r.transport.calls[1].claimGen=1,/distinct claim/],
    [r=>r.transport.calls.pop(),/without a handoff/],
    [r=>r.transport.claims.shift(),/generation/],
    [r=>r.history.at(-1).input.event.claimGen=1,/current claim/],
    [r=>r.transport.rows[0].claimGen=1,/Unaccounted/]
  ]);
});

test("a lost write settles as uncertain without a second adapter call",async t=>{
  const input = await recover(t,"Reserve");
  const {run,layout} = input;
  assert.deepEqual(account(run,layout),[{operation:"BoxOffice.hold",mode:"write",issued:1,claims:1,calls:1,settlements:1}]);
  assert.equal(run.history.at(-1).input.event.kind,"BoxOffice.hold::UncertainCrash");
  mutations(input,[
    [r=>r.transport.calls.push(r.transport.calls[0]),/distinct claim/],
    [r=>r.transport.rows[0].claimGen++,/Write returned/],
    [r=>r.transport.calls[0].payload.seat="B",/committed command/],
    [r=>r.transport.calls[0].atMs=12,/cutoff/],
    [r=>r.history.push(r.history.at(-1)),/current claim/]
  ]);
});

test("an expired claim can settle before any adapter call",async t=>{
  const input = await recover(t,"Reserve",true);
  const {run,layout} = input;
  assert.deepEqual(account(run,layout),[{operation:"BoxOffice.hold",mode:"write",issued:1,claims:1,calls:0,settlements:1}]);
  assert.equal(run.history.at(-1).input.event.kind,"BoxOffice.hold::Expired");
  mutations(input,[
    [r=>r.transport.calls.push(r.transport.claims[0]),/expiry/],
    [r=>r.history.at(-1).input.event.payload.at=11,/expiry/]
  ]);
});

test("a stale read cannot retire a live replacement, even before the current reply",async t=>{
  let stale;
  const input = await recover(t,"Preview",false,(store,c,machine)=>{
    if (c.claimGen !== 2) return;
    stale = store.dispatchEvent(machine,c.instanceId,{kind:c.kind+"::Ready",attemptId:c.attemptId,claimGen:1});
  });
  assert.equal(stale.accepted,false);
  assert.equal(stale.duplicate,true);
  const {run,layout} = input;
  assert.equal(account(run,layout)[0].settlements,1);
  assert.deepEqual(run.transport.changes.map(c=>c.status+c.claimGen),[
    "Pending0","Dispatched1","Invoked1","Pending1","Dispatched2","Invoked2","Settled2"
  ]);
  assert.deepEqual(run.transport.work.map(w=>[w.after,w.type]),[
    [2,"Claim"],[2,"Handoff"],[2,"Restart"],[2,"Reclaim"],[2,"Claim"],[2,"Handoff"]
  ]);
  mutations(input,[
    [r=>r.transport.work.shift(),/Worker order/],
    [r=>r.transport.work.at(-1).after=3,/Worker order/],
    [r=>r.transport.work.at(-1).atMs++,/handoff time/],
    [r=>r.transport.work.pop(),/Missing observed worker/],
    [r=>r.transport.changes.splice(3,1),/Missing outbox change/],
    [r=>r.transport.changes[0].command.payload.seat="B",/initial outbox/],
    [r=>r.transport.changes[6].claimGen=1,/Generation changed/],
    [r=>r.transport.changes.push(r.transport.changes.splice(5,1)[0]),/outside the current reservation/],
    [r=>r.transport.changes.at(-1).instanceId="another",/outbox instance/],
    [r=>r.transport.changes.pop(),/Incomplete outbox/],
    [r=>delete r.transport.changes,/Missing outbox history/]
  ]);
});

test("the same reopened image can hide a committed rewrite between two calls",async t=>{
  function alter(keep) {
    return (store,c)=>{
      if (c.claimGen !== 1) return;
      store.db.exec(`BEGIN;
        SAVEPOINT inner;
        UPDATE outbox SET timeout_ms=timeout_ms+1;
        UPDATE outbox SET timeout_ms=timeout_ms-1;
        ${keep ? "" : "ROLLBACK TO inner;"}
        RELEASE inner;
        COMMIT;`);
    };
  }
  const good = await recover(t,"Preview",false,alter(false));
  const bad = await recover(t,"Preview",false,alter(true));
  const withoutJournal = ({transport:{changes,...rest},...run})=>({...run,transport:rest});
  assert.deepEqual(withoutJournal(good.run),withoutJournal(bad.run));
  assert.equal(account(good.run,good.layout)[0].settlements,1);
  assert.throws(()=>account(bad.run,bad.layout),/Illegal outbox change/);
});

test("the per-attempt index cannot drop an observed history or substitute another one",async t=>{
  const {run,layout} = await recover(t,"Preview");
  const operations = account(run,layout);
  const trace = 0;
  const unit = {report:{outbox:[receipt(trace,run)]},p:{layout},countEvidence:{samples:[{run,trace,operations}]},
    input:{graph:{plan:{replySchema:{operations}}}}};
  const {instances,histories,attempts} = generationInstances([unit]);
  assert.equal(instances.length,1);
  assert.equal(attempts,1);
  assert.deepEqual(histories[0].records[0].theorems,instances[0].names);
  assert.throws(()=>generationInstances([{...unit,countEvidence:{samples:[]}}]),/Missing observed/);
  const old = run.transport.changes.pop();
  assert.throws(()=>generationInstances([unit]),/Different outbox/);
  run.transport.changes.push(old);
  unit.report.outbox[0].trace = 1;
  assert.throws(()=>generationInstances([unit]),/Different outbox/);
});
