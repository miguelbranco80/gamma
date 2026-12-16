import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { SqliteGammaStore, createRunner } from "../../runtime/src/index.ts";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { scriptedRun } from "../../compiler/bin/model/scripted-run.mjs";
import { sourcePair } from "../../compiler/bin/model/source-pair.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const parcel = `module Parcel
version 1
type Check { deadline: Instant, weighed: Bool }
external Scale {
  send readonly weigh(timeout: Duration) -> Weight(Int) | TimedOut lanes(entry, exit)
}
external Belt {
  send divert(safe_until: Instant, timeout: Duration) -> Moved | Expired | UncertainCrash | TimedOut
}
states v1 { Checking(Check) Moving terminal Held terminal Done }
machine Parcel uses Scale, Belt {
  init() => {
    send Scale.weigh.entry(timeout: 2ms)
    send Scale.weigh.exit(timeout: 5ms)
    enter Checking(Check { deadline: now + 11ms, weighed: false })
  }
  state Checking(w) after 11ms => Close {
    on Close => enter Held
    on Scale.weigh.entry::TimedOut => enter Held
    on Scale.weigh.exit::TimedOut => enter Held
    on Scale.weigh.entry::Weight(n) => {
      if n == 3127 && now <= w.deadline - 4ms { stay Checking(w with { weighed: true }) } else { enter Held }
    }
    on Scale.weigh.exit::Weight(n) => {
      if !w.weighed || n != 3127 || now >= w.deadline { enter Held }
      else {
        send Belt.divert(safe_until: w.deadline, timeout: 3ms)
        enter Moving
      }
    }
  }
  state Moving {
    on Belt.divert::Moved => enter Done
    on Belt.divert::{Expired | UncertainCrash | TimedOut} => enter Held
  }
}`;

function files(t,...sources) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-parcel-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  return sources.map((s,i) => {
    const f = join(dir,i + ".gamma");
    writeFileSync(f,s);
    return f;
  });
}

const entry = { kind:"Scale.weigh.entry::Weight", attemptId:1, claimGen:1, payload:3127 };
const exit = { ...entry, kind:"Scale.weigh.exit::Weight",attemptId:2 };

test("one delayed pump starts both clocks and cannot restart a sibling, skip a due timer or invent an attempt", async t => {
  const p = await program(gamma,files(t,parcel)[0]);
  const first = { event:entry, atMs:7, claimAtMs:7 };
  const second = { event:exit, atMs:11 };
  const run = (...steps) => scriptedRun(p, async r => {
    await r.step({ init:{}, atMs:0 });
    for (const step of steps) await r.step(step);
    return r.calls.map(c => [c.attemptId,c.atMs,c.timeoutMs]);
  });
  assert.deepEqual(await run(first,second),[[1,7,2],[2,7,5]]);
  await assert.rejects(run({ ...first,claimAtMs:6 },second),/simulated timeout/);
  await assert.rejects(run(first,{ ...second,claimAtMs:9 }),/Invalid scheduled claim/);
  await assert.rejects(run({ ...first,claimAtMs:8 }),/Invalid scheduled claim/);
  await assert.rejects(run({ ...first,claimAtMs:11,atMs:11 }),/due timer/);
  await assert.rejects(run({ ...first,event:{ ...entry,attemptId:2 } }),/Different SQLite request/);
});

const tie = parcel.replace("now >= w.deadline","now > w.deadline");
function search(t,previous,current) {
  const pair = files(t,previous,current);
  const proofs = pair.map(f => sourceFacts(gamma,f));
  for (const p of proofs) assert.equal(p.status,"proved",p.error);
  return sourcePair(gamma,pair,{ compatibility:{ status:"compatible" }, proof:{ status:"unverified" },
    previousInduction:proofs[0], currentInduction:proofs[1] });
}

// Independent runner, no source search or scripted replay. Both reads
// start on one pump. The exit scale answers four milliseconds later.
async function weigh(machine,arrival) {
  let now = 0;
  const store = new SqliteGammaStore({ dbPath:":memory:",bootId:"scales",nowMs:() => now });
  const calls = [];
  const runner = createRunner(machine,store,{
    async execSend(claim) {
      calls.push(claim.kind);
      if (claim.kind === "Scale.weigh.exit") { await setImmediate(); now = arrival; }
      return { tag:"Weight",value:3127 };
    },
  });
  try {
    runner.create("a",{});
    now = arrival - 4;
    await runner.pump("a");
    const { tag } = runner.getState("a").state;
    if (tag === "Moving" && arrival === 11) {
      assert.equal((await runner.pump("a")).intentsExpired,1);
      assert.equal(runner.getState("a").state.tag,"Held");
    }
    assert.deepEqual(calls,["Scale.weigh.entry","Scale.weigh.exit"]);
    return tag;
  } finally { store.close(); }
}

test("the changed tie needs both answers and a delayed group, and queues a write that cannot start", async t => {
  const pair = files(t,parcel,tie);
  const review = (...args) => invoke(dirname(pair[0]),gamma,["review",...pair,...args]);
  const report = JSON.parse(review("--json").stdout);
  assert.equal(report.status,"changed");
  const { path,before,after,inputs } = report.evidence.sourceReplay.change;
  assert.deepEqual([path,before,after],["done",true,false]);
  assert.deepEqual(inputs,[{ init:{},atMs:0 },{ event:entry,atMs:7,claimAtMs:7 },{ event:exit,atMs:11 }]);
  assert.match(review().stdout,/7ms start pending requests\n.*7ms Scale.weigh.entry.*\n.*11ms Scale.weigh.exit/);
  for (const [i,file] of pair.entries()) {
    const { bindings:{ parcelMachine:m } } = await compile(gamma,file);
    assert.deepEqual(await Promise.all([10,11,12].map(at => weigh(m,at))),
      ["Moving",i ? "Moving" : "Held","Held"]);
  }
});

test("both releases must actually accept the adjusted first answer", async t => {
  const early = text => text.replace("deadline - 4ms","deadline - 5ms");
  const r = await search(t,early(parcel),early(tie));
  assert.ok(r.explored.satisfiable > 0,JSON.stringify(r));
  assert.equal(r.status,"no-replay");
  assert.equal(r.change,undefined);
});

test("deadline and timeout can change independently of the body, or remain equivalent", async t => {
  const reset = parcel.replace("safe_until: w.deadline","safe_until: now + 11ms");
  const a = await search(t,parcel,reset);
  assert.equal(a.status,"changed",JSON.stringify(a));
  assert.ok(a.change.atMs > 0 && a.change.atMs < 11);
  assert.deepEqual([a.change.path,a.change.before,a.change.after],["requests[0].safeUntilMs",11,11 + a.change.atMs]);
  const b = await search(t,parcel,parcel.replace("timeout: 3ms","timeout: 4ms"));
  assert.equal(b.status,"changed",JSON.stringify(b));
  assert.deepEqual([b.change.path,b.change.before,b.change.after],["requests[0].timeoutMs",3,4]);
  const same = await search(t,parcel,parcel.replace("safe_until: w.deadline","safe_until: w.deadline + 0ms"));
  assert.equal(same.explored.satisfiable,0,JSON.stringify(same));
  assert.equal(same.change,undefined);
});

test("an adapter-only timeout change cannot supply evidence even if SQLite kept the original", async t => {
  const claim = SqliteGammaStore.prototype.claimPendingOutbox;
  t.mock.method(SqliteGammaStore.prototype,"claimPendingOutbox",function(...args) {
    return claim.apply(this,args).map(c => ({ ...c, timeoutMs:c.timeoutMs + 1 }));
  });
  const r = await search(t,parcel,tie);
  assert.equal(r.status,"no-replay");
  assert.match(r.firstRejection,/Adapter request/);
  assert.equal(r.change,undefined);
});
