import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore,createRunner } from "../../runtime/src/index.ts";
import { load } from "../../compiler/bin/core/load.mjs";
import { executable,snapshot } from "../../compiler/bin/core/replay.mjs";
import { account,workerLog } from "../../compiler/bin/core/transport.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const file = join(import.meta.dirname,"handoff/browse.gamma");

// Real adapter loss on the first boot. No state, dispatch status,
// generation or recovered input is installed by the test.
async function recover(t,event,expire=false) {
  const {dir} = fixture(t,"");
  const p = await executable(gamma,file,load(gamma,file).graph.plan);
  const dbPath = join(dir,"execution.db"), id = "sample";
  let now = 0, delivery = {claims:[],calls:[]};
  const history = [], replies = [];
  const machine = {...p.machine,step(...args) {
    const decision = p.machine.step(...args);
    replies.push(structuredClone(args[1]));
    return decision;
  }};
  class Store extends SqliteGammaStore {
    claimPendingOutbox(...args) {
      const group = super.claimPendingOutbox(...args);
      delivery.claims.push(...structuredClone(group));
      return group;
    }
  }
  for (const bootId of ["one","two"]) {
    const store = new Store({dbPath,bootId,nowMs:()=>now});
    try {
      const runner = createRunner(machine,store,{execSend(c) {
        delivery.calls.push({...c,atMs:now});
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
  const reopened = new Store({dbPath,bootId:"three",nowMs:()=>now});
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
