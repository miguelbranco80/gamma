import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { id, open } from "./service.mjs";

const root = resolve(import.meta.dirname,"../../..");
const cli = join(root,"compiler/bin/gamma");
const service = join(import.meta.dirname,"service.mjs");
const times = [0,4,8,12,16,20,24,28];
const regression = (phase, observedMs, minimumMs) =>
  ({name:"ClockRegressionError",phase,observedMs,minimumMs});

function example(t, mutation) {
  const folder = mkdtempSync(join(tmpdir(),"ticket-clock-"));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  let runtime = join(root,"runtime/src");
  if (mutation === "gate") {
    const copy = join(folder,"runtime");
    cpSync(runtime,copy,{recursive:true});
    runtime = copy;
    const runner = join(copy,"runner.ts");
    const code = readFileSync(runner,"utf8");
    const gate = "store.checkHandoff(claim, claimedAt, sendNow)";
    assert.equal(code.split(gate).length,2);
    writeFileSync(runner,code.replace(gate,"store.ownsClaim(claim)"));
  }
  let file = join(import.meta.dirname,"ticket.gamma");
  if (mutation === "renew") {
    const code = readFileSync(file,"utf8");
    const retry = "\n      send BoxOffice.hold(seat, timeout: 3ms, safe_until: closes)";
    assert.equal(code.split(retry).length,2);
    file = join(folder,"ticket.gamma");
    writeFileSync(file,code.replace(retry,retry.replace("closes","now + 12ms")));
  }
  execFileSync(cli,["build",file,join(folder,"ticket.ts"),
    "--runtime-import",pathToFileURL(join(runtime,"index.ts")).href]);
  return folder;
}

test("a stale gate is refused even after another boot without the option",async t=>{
  for (const [ordered,mutant] of [[undefined,false],[true,false],[true,true]]) {
    const folder = example(t,mutant ? "gate" : undefined);
    const guarded = ordered && !mutant;
    let run = await open(folder,folder,"skew",0,false,ordered);
    try {
      for (const at of times) {
        run.clock.now = at;
        const pump = run.client.runner.pump(id);
        if (!guarded || at < 12) await pump;
        else {
          await assert.rejects(pump,regression("handoff",11,at));
          const obs = run.snapshot();
          assert.equal(obs.rows.at(-1).status,"Dispatched");
          assert.equal(obs.reads.at(-1),11);
          assert.equal(obs.transitions.at(-1).at,at);
          assert.equal(obs.handoffs.length,3);
          await run.close();
          run = await open(folder,folder,"skew",at,"boot-"+at);
          // No adapter ran for that claim, but the new owner cannot know that.
          assert.equal((await run.client.runner.pump(id)).abandonedRecovered,1);
        }
      }
      const {queues,handoffs,transitions} = run.snapshot();
      assert.deepEqual(queues,times);
      assert.deepEqual(handoffs.map(h=>h.at),guarded ? [0,4,8] : times);
      assert.deepEqual(handoffs.map(h=>h.attempt),guarded ? [1,2,3] : [1,2,3,4,5,6,7,8]);
      assert.equal(transitions.filter(s=>s.event.endsWith("::UncertainCrash")).length,guarded ? 5 : 0);
      assert.ok(transitions.every((x,i)=>!i || x.at>=transitions[i-1].at));
    } finally { await run.close(); }
  }
});

test("a stale reply permits a retry at time zero only without the decision check",async t=>{
  for (const ordered of [undefined,true]) {
    const folder = example(t);
    const run = await open(folder,folder,"rewindReply",0,false,ordered);
    try {
      if (!ordered) {
        for (let n=0;n<8;n++) { run.clock.now=0; await run.client.runner.pump(id); }
        assert.deepEqual(run.snapshot().handoffs.map(h=>h.at),Array(8).fill(0));
        assert.deepEqual(run.snapshot().queues,Array(8).fill(0));
      } else {
        await assert.rejects(run.client.runner.pump(id),regression("decision",-4,0));
        const {queues,handoffs,rows,transitions} = run.snapshot();
        assert.deepEqual(queues,[0]);
        assert.deepEqual(handoffs.map(h=>h.at),[0]);
        assert.deepEqual(transitions.map(s=>s.at),[0]);
        assert.equal(rows[0].status,"Dispatched");
        assert.equal(run.client.store.findDueTimers(id,100).length,0);
      }
    } finally { await run.close(); }
  }
});

test("a crash before or after sending does not reset the earliest valid decision time",async t=>{
  for (const crash of ["claimCrash","holdCrash"]) for (const ordered of [undefined,true]) {
    const folder = example(t);
    const child = spawnSync(process.execPath,[service,folder,folder,crash,...(ordered?["ordered"]:[])],
      {encoding:"utf8",timeout:20_000});
    assert.equal(child.status,71,child.error?.message || child.stderr);
    const run = await open(folder,folder,"busy",-4,true);
    try {
      const pump = () => run.client.runner.pump(id);
      if (ordered) {
        await assert.rejects(pump(),regression("decision",-4,0));
        assert.equal(run.snapshot().rows[0].status,"Dispatched");
        assert.equal(run.snapshot().transitions.length,1);
        run.clock.now=0;
      }
      assert.equal((await pump()).abandonedRecovered,1);
      for (const at of [0,4,8,12]) { run.clock.now=at; await pump(); }
      const {handoffs,queues,transitions} = run.snapshot();
      assert.deepEqual(queues,ordered?[0,4,8,12]:[0,0,4,8,12]);
      assert.deepEqual(handoffs.map(h=>h.at),[
        ...(crash==="holdCrash"?[0]:[]),...(ordered?[]:[0]),4,8]);
      assert.equal(transitions.at(-1).event,"BoxOffice.hold::Expired");
      assert.equal(transitions.at(-1).at,12);
    } finally { await run.close(); }
  }
});

test("a stale gate cannot undo an already late claim on an earlier queue",async t=>{
  const folder = example(t);
  const run = await open(folder,folder,"skew",0,false,true);
  try {
    run.clock.now = 12;
    await assert.rejects(run.client.runner.pump(id),regression("handoff",11,12));
    const {queues,handoffs,transitions,rows} = run.snapshot();
    assert.deepEqual(queues,[0]);
    assert.deepEqual(handoffs,[]);
    assert.deepEqual(transitions.map(s=>s.at),[0]);
    assert.equal(rows[0].status,"Dispatched");
  } finally { await run.close(); }
});

test("with ordered clocks, renewing the cutoff permits all eight handoffs",async t=>{
  const folder = example(t,"renew");
  const run = await open(folder,folder,"busy",0,false,true);
  try {
    for (const at of times) {
      run.clock.now = at;
      await run.client.runner.pump(id);
    }
    const {queues,handoffs} = run.snapshot();
    assert.deepEqual(queues,times);
    assert.deepEqual(handoffs.map(h=>h.at),times);
    assert.deepEqual(handoffs.map(h=>h.cutoff),times.map(at=>at+12));
  } finally { await run.close(); }
});
