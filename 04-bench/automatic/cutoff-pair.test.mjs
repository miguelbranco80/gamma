import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { after,test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { cutoffPair,cutoffSummary } from "../../compiler/bin/model/cutoff-pair.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { invoke } from "./bare.mjs";
import { fixture } from "./recovery-fixture.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const strict = `module Parcel
version 1
external Depot {
  send reserve(number: Nat,timeout: Duration,safe_until: Instant) -> Booked | TimedOut | UncertainCrash | Expired
}
states v1 { Calling(Instant) Waiting(Instant) terminal Done }
machine Parcel uses Depot {
  init() => {
    let end = now + 15ms
    send Depot.reserve(number: 42,timeout: 1ms,safe_until: end)
    enter Calling(end)
  }
  state Calling(end) {
    on Depot.reserve::{Booked | Expired} => enter Done
    on Depot.reserve::{TimedOut | UncertainCrash} => enter Waiting(end)
  }
  state Waiting(end) after 5ms => Again {
    on Again => if now >= end { enter Done } else {
      send Depot.reserve(number: 42,timeout: 1ms,safe_until: end)
      enter Calling(end)
    }
  }
}`;
const inclusive = s=>s.replace("now >= end","now > end");

const root = mkdtempSync(join(tmpdir(),"gamma-cutoff-"));
after(()=>rmSync(root,{recursive:true,force:true}));
let tie;
const shared = ()=>tie ??= review(strict,inclusive(strict));
function review(before,after) {
  const dir = mkdtempSync(join(root,"case-"));
  const files = [before,after].map((s,i)=>{
    const file = join(dir,i+".gamma");
    writeFileSync(file,s);
    return file;
  });
  const {stdout,status} = invoke(dir,gamma,["review",...files,"--brief","--out","result"]);
  const report = JSON.parse(readFileSync(join(dir,"result/report.json")));
  assert.equal(status,report.status==="preserved"?0:1,stdout);
  assert.equal(stdout,brief(report,"result")+"\n");
  assert.ok(stdout.trimEnd().split("\n").every(s=>s.length<=128));
  return {stdout,...report};
}

// Independent managed client. In one run the adapter returns a tag. In
// another it never answers and we advance the clock on the real abort.
async function managed(file,answer) {
  const {bindings:{createParcel}} = await compile(gamma,file);
  let now = 0, expired = 0;
  const calls = [], aborts = [], commits = [];
  const client = createParcel({
    db:":memory:",bootId:"desk",nowMs:()=>now,
    onTrace(s) {
      const row = client.store.db.prepare("SELECT attempt_id, status, claim_gen FROM outbox ORDER BY attempt_id DESC LIMIT 1").get();
      commits.push([s.nowMs,s.eventKind,row.attempt_id,row.status,row.claim_gen]);
    },
    externals:{Depot:{async reserve(args,{attemptId,claimGen,signal,timeoutMs,safeUntilMs}) {
      assert.deepEqual(args,{number:42});
      assert.deepEqual([claimGen,timeoutMs,safeUntilMs],[1,1,15]);
      calls.push([attemptId,now]);
      if (answer) return {tag:"TimedOut"};
      signal.addEventListener("abort",()=>aborts.push(++now),{once:true});
      return new Promise(()=>{});
    }}}
  });
  try {
    client.create("a",{});
    for (const t of answer?[0,5,10,15]:[0,6,12,18]) {
      now = t;
      expired += (await client.runner.pump("a")).intentsExpired;
    }
    assert.equal(client.get("a").state.tag,"Done");
    assert.deepEqual(calls,answer?[[1,0],[2,5],[3,10]]:[[1,0],[2,6],[3,12]]);
    assert.deepEqual(aborts,answer?[]:[1,7,13]);
    return {commits,expired};
  } finally { await client.close(); }
}

test("one more queue on a tie, three calls either way and no automatic timeout in the example",async ()=>{
  const {status,files,evidence:e,stdout} = shared();
  assert.equal(status,"changed",stdout);
  assert.match(stdout,/queued 3 → 4, eligible for handoff 3 → 3/);
  assert.match(stdout,/pumps at 0, 5, 10, 15 ms.*returned TimedOut immediately/);
  assert.match(stdout,/Queued 3 → 4. Adapter calls 3 → 3/);
  assert.match(stdout,/Candidate #4 expired at its 15ms cutoff before handoff/);
  assert.doesNotMatch(stdout,/pending\[0\]/);
  const result = e.cutoffPair;
  assert.equal(result.status,"changed");
  const [{before,after,pumps}] = result.trials;
  assert.deepEqual(pumps,[0,5,10,15]);
  assert.deepEqual(before.calls,after.calls);
  assert.deepEqual(after.calls.map(c=>[c.attemptId,c.atMs]),[[1,0],[2,5],[3,10]]);
  assert.deepEqual(after.requests.map(c=>[c.atMs,c.reply]),[[0,"adapter"],[5,"adapter"],[10,"adapter"],[15,"expiry"]]);
  assert.deepEqual(after.trace.at(-1),{atMs:15,event:{kind:"Depot.reserve::Expired",attemptId:4,claimGen:1,payload:{at:15}}});
  for (const [i,file] of files.entries()) {
    const {commits,expired} = await managed(file,true);
    assert.equal(expired,i);
    if (i) assert.deepEqual(commits.slice(-2),[[15,"Again",4,"Pending",0],[15,"Depot.reserve::Expired",4,"Settled",1]]);
    assert.equal((await managed(file,false)).expired,0);
  }
});

test("an earlier metadata change cannot hide a fourth handoff",()=>{
  const {evidence:e,stdout} = review(strict,strict.replace("15ms","16ms"));
  assert.equal(e.search.change.trace.length,1);
  assert.match(stdout,/safeUntilMs changed from 15 to 16/);
  assert.match(stdout,/queued 3 → 4, eligible for handoff 3 → 4/);
  assert.match(stdout,/Queued 3 → 4. Adapter calls 3 → 4/);
  assert.doesNotMatch(stdout,/expired/);
  assert.equal(e.cutoffPair.trials[0].after.calls[3].atMs,15);
});

test("a shorter timer uses a shared schedule including both sets of due dates",()=>{
  const {evidence:e,stdout} = review(strict,strict.replace("after 5ms","after 3ms"));
  assert.match(stdout,/queued 3 → 5, eligible for handoff 3 → 5/);
  const [{before,after,pumps}] = e.cutoffPair.trials;
  assert.deepEqual(pumps,[0,3,5,6,9,10,12,15]);
  assert.deepEqual(before.calls.map(c=>c.atMs),[0,5,10]);
  assert.deepEqual(after.calls.map(c=>c.atMs),[0,3,6,9,12]);
});

test("equal bounds can hide a changed count on a delayed pump",()=>{
  const old = strict.replace("15ms","13ms");
  const {status,evidence:e,stdout} = review(old,inclusive(old));
  assert.equal(status,"changed",stdout);
  assert.match(stdout,/queued 3 → 3, eligible for handoff 3 → 3/);
  assert.match(stdout,/Queued 1 → 2. Adapter calls 1 → 1/);
  assert.deepEqual(e.cutoffPair.trials.map(x=>x.pumps),[[0,5,10],[0,13]]);
  assert.match(stdout,/Candidate #2 expired at its 13ms cutoff/);
});

test("unchanged decisions and an unobserved upper bound give no witness",()=>{
  const same = review(strict,strict);
  assert.equal(same.status,"preserved",same.stdout);
  assert.equal(same.evidence.cutoffPair,undefined);
  const old = strict.replace("Booked | Expired","Booked | Expired | TimedOut")
    .replace("{TimedOut | UncertainCrash}","UncertainCrash");
  const {evidence:e,stdout} = review(old,inclusive(old));
  assert.equal(e.cutoffPair.status,"sampled");
  assert.match(stdout,/No difference in these counts confirmed in SQLite/);
  assert.doesNotMatch(stdout,/Candidate #4|Adapter calls/);
});

test("stale proofs, missing observations or inconsistent reports cannot support an expiry",async ()=>{
  const {files,evidence:e} = shared();
  const summary = x=>cutoffSummary(x,ms=>ms+"ms");
  assert.ok(summary(e));
  for (const edit of [
    x=>x.currentInduction.digest="other",x=>x.previousExecutions.program.digest="other",
    x=>x.previousCutoffs.elapsed.queueProof="other",x=>x.currentCutoffs.eligible.rows[0].upperBound++,
    x=>x.currentCutoffs.windows.rows[0].proof.expected[1]="sat",x=>delete x.currentCutoffs.eligible,
    x=>x.previousCutoffs.traces=[],x=>x.currentCutoffs.proof.expected[5]="unknown",
    x=>x.cutoffPair.trials[0].after.trace.splice(-2,1),
    x=>x.cutoffPair.trials[0].after.trace.push({atMs:15,event:{kind:"Unrelated"}}),
    x=>x.cutoffPair.trials[0].before.trace[2].event.timerId=2,
    x=>x.cutoffPair.trials[0].after.requests[0]=null,
    x=>{ const {after}=x.cutoffPair.trials[0]; after.requests.at(-1).attemptId=after.trace.at(-1).event.attemptId=1; },
    x=>x.cutoffPair.trials[0].after.requests.at(-1).readonly=true,
    x=>x.cutoffPair.trials[0].after.trace.pop(),x=>x.cutoffPair.trials[0].before.calls.pop(),
    x=>x.cutoffPair.trials[0].pumps.pop(),x=>x.cutoffPair.trials[0].after.requests.at(-1).status="Pending"
  ]) {
    const edited = structuredClone(e);
    edit(edited);
    assert.equal(summary(edited),undefined,edit.toString());
  }
  const altered = structuredClone(e);
  altered.currentCutoffs.elapsed.rows[0].timers[0].delayMs++;
  assert.equal((await cutoffPair(gamma,files,altered)).status,"unverified");
  assert.equal((await cutoffPair(gamma,files.toReversed(),e)).status,"unverified");
});

test("mutations to just the adapter copy and just the expired SQLite row both contradict the replay",async t=>{
  const {files,evidence:e} = shared();
  const clone = globalThis.structuredClone;
  const handoff = t.mock.method(globalThis,"structuredClone",function(value,...args){
    const copy = clone(value,...args);
    if (value?.instanceId==="sample" && value.kind==="Depot.reserve" && value.claimGen===1) copy.payload.number++;
    return copy;
  });
  const adapter = await cutoffPair(gamma,files,e);
  assert.equal(adapter.status,"disagreement",adapter.error);
  assert.match(adapter.error,/Adapter request differs/);
  handoff.mock.restore();
  const proto = SqliteGammaStore.prototype, dispatch = proto.dispatchEvent;
  t.mock.method(proto,"dispatchEvent",function(machine,id,event,...other) {
    const result = dispatch.call(this,machine,id,event,...other);
    if (event.kind==="Depot.reserve::Expired")
      this.db.prepare("UPDATE outbox SET timeout_ms=2 WHERE attempt_id=?").run(event.attemptId);
    return result;
  });
  const database = await cutoffPair(gamma,files,e);
  assert.equal(database.status,"disagreement",database.error);
  assert.match(database.error,/SQLite queue differs/);
});

test("a runner allowing dispatch at equality fails the review",t=>{
  const {dir,mutate} = fixture(t,strict);
  writeFileSync(join(dir,"other.gamma"),inclusive(strict));
  mutate("runtime/src/runner.ts","sendNow >= claim.safeUntilMs","sendNow > claim.safeUntilMs");
  const result = invoke(dir,process.execPath,["compiler/bin/review.mjs",gamma,"app.gamma","other.gamma","--json"]);
  const {status,error,evidence} = JSON.parse(result.stdout);
  assert.equal(status,"failed",error);
  assert.equal(evidence.cutoffPair.status,"disagreement");
  assert.match(error,/Different dispatch or expiry/);
});
