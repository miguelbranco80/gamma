import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { recheck } from "../../compiler/bin/core/archive.mjs";
import { standaloneChecks } from "../../compiler/bin/core/restart-standalone.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const app = join(import.meta.dirname,"../exp2-payout");
const required = ["upgrade/schema","upgrade/decisions","upgrade/frames","upgrade/continuation","upgrade/recovery"];

// Create a test release. The implementation and declarations stay
// identical except for the schema number and one migration under test.
function payment(t,edit=x=>x,guards=true) {
  const text = readFileSync(join(app,"payout.gamma"),"utf8");
  const before = guards ? text : text.split("\ncontract {")[0];
  const schema = before.match(/^states v2 \{[^]*?^\}/m)[0];
  const migrate = `migrate v2 -> v3 {
  Checking(s) => Checking(s)
  Draining(s) => Draining(s)
  WaitingApproval(s) => WaitingApproval(s)
  Paying(s) => Paying(s)
  Reconciling(s) => Reconciling(s)
  RetryWait(s) => RetryWait(s)
  Paid(v) => Paid(v)
  Rejected(v) => Rejected(v)
  Cancelled => Cancelled
  NeedsReconciliation(v) => NeedsReconciliation(v)
}`;
  const next = before.replace("version 2","version 3").replace(/^states v1 \{[^]*?^migrate v1 -> v2 \{[^]*?^\}/m,
    [schema,schema.replace("v2","v3"),edit(migrate)].join("\n\n"));
  const {file,dir} = fixture(t,next);
  copyFileSync(join(app,"approval.gamma"),join(dir,"approval.gamma"));
  const upgradeFrom = join(dir,"old.gamma");
  writeFileSync(upgradeFrom,before);
  return {file,dir,upgradeFrom};
}

function inspect(result,out) {
  assert.equal(result.status,"met",JSON.stringify(result.failures));
  const {previous,restarts} = result.upgrade;
  const bytes = readFileSync(join(out,"upgrade","restarts.json"));
  assert.equal(hash(bytes),restarts.digest);
  const runs = JSON.parse(bytes);
  const earlier = previous.traces.filter(t=>t.kind === "runner" && t.reopened && t.result === "committed");
  assert.deepEqual(runs.map(r=>r.trace),earlier.map(t=>t.index));
  const checks = [];
  for (const {history,rows,points,observations} of runs) {
    assert.equal(points,history.length);
    for (const row of rows) {
      const seed = history[row.cut-1].image;
      assert.equal(row.before,hash(JSON.stringify(seed)));
      assert.equal(row.status,"matched");
      assert.ok(row.reopened);
      assert.equal(row.control.length,row.mode === "continue" ? row.suffix+1 : 2);
      assert.equal(row.control.length,row.candidate.length);
      for (const [i,k] of row.candidate.entries()) {
        assert.deepEqual(observations[k].view,observations[row.control[i]].view);
        assert.equal(hash(JSON.stringify(observations[k])),k);
      }
      checks.push({...row,seed,end:observations[row.candidate.at(-1)].view});
    }
  }
  return checks;
}

test("a v2 payment can resume on v3 before a deadline, with a lone sibling and across both kinds of claim",async t=>{
  const {dir,file,upgradeFrom} = payment(t);
  const out = join(dir,"archive");
  const result = await review(gamma,file,{out,upgradeFrom,required});
  const rows = inspect(result,out);
  const held = rows.find(r=>r.mode === "pump" && r.state === "Checking" && r.dispatched === 1);
  assert.deepEqual(held.seed.commands.map(c=>c.status).sort(),["Dispatched","Settled"]);
  assert.equal(held.seed.timers[0].due_at_ms,30000);
  const write = rows.find(r=>r.mode === "pump" && r.state === "Paying" && r.phase === "claimed");
  const sent = write.seed.commands.at(-1);
  assert.deepEqual(write.end.effects.steps.map(s=>s.event),["Bank.bank_payout::UncertainCrash"]);
  assert.deepEqual(write.end.effects.calls.map(c=>[c.kind,c.payload.key]),
    [["Bank.bank_lookup",JSON.parse(sent.payload_json).key]]);
  const read = rows.find(r=>r.mode === "pump" && r.state === "Reconciling" && r.phase === "claimed");
  const prior = read.seed.commands.at(-1);
  assert.equal(prior.claim_gen,1);
  assert.deepEqual(read.end.effects.calls.map(c=>[c.kind,c.attemptId,c.claimGen]),
    [["Bank.bank_lookup",prior.attempt_id,2]]);
  const late = rows.find(r=>r.state === "RetryWait" && r.mode === "delayed");
  assert.deepEqual(late.end.effects.steps.map(s=>s.event),["RetryNow"]);
  assert.deepEqual(late.end.effects.calls.map(c=>c.kind),["Bank.bank_payout"]);
  assert.equal(late.end.effects.calls[0].safeUntilMs,late.seed.commands.find(c=>c.kind === "Bank.bank_payout").safe_until_ms);
  const original = result.upgrade.restarts;
  for (const edit of [r=>r.samples.pop(),r=>r.samples[0].cuts.pop(),
    r=>r.samples[0].cuts[1]=r.samples[0].cuts[0],r=>r.samples[0].cuts[1].atMs++]) {
    const partial = structuredClone(original);
    edit(partial);
    assert.deepEqual(standaloneChecks(partial).map(q=>q.status),["open","open"]);
  }
  assert.deepEqual(standaloneChecks({samples:[]}).map(q=>q.status),["open","open"]);
});

async function changed(t,edit,guards) {
  const {file,upgradeFrom} = payment(t,edit,guards);
  const r = await review(gamma,file,{upgradeFrom,required});
  assert.ok(r.completed,JSON.stringify(r.failures));
  assert.deepEqual(r.failures.map(f=>f.id),["upgrade/frames","upgrade/continuation","upgrade/recovery"]);
  const checks = Object.fromEntries(r.upgrade.checks.map(q=>[q.id,q.status]));
  assert.deepEqual(required.map(k=>checks[k]),["proved","proved","refuted","changed","changed"]);
  return r.upgrade.restarts.samples.flatMap(s=>s.cuts);
}

test("a migration alone retargets a lookup, even when neither release has a contract",async t=>{
  for (const guards of [true,false]) {
    const rows = await changed(t,m=>m.replace("Paying(s) => Paying(s)",'Paying(s) => Paying(s with { key: "bad" })'),guards);
    for (const mode of ["continue","pump"]) {
      const first = rows.find(c=>c.state === "Paying" && c.mode === mode && c.status === "changed");
      assert.match(first.error.reason,guards ? /lookup_target/ : /Bank.bank_lookup attempt 4 · payload\.key/);
      assert.doesNotMatch(first.error.reason,/"bad"/);
    }
  }
});

test("a shifted cutoff agrees at idle and diverges on the first wake",async t=>{
  const rows = await changed(t,m=>m.replace("RetryWait(s) => RetryWait(s)",
    "RetryWait(s) => RetryWait(s with { safe_until: s.safe_until + 1ms })"));
  const wait = rows.filter(r=>r.state === "RetryWait");
  const pump = wait.find(c=>c.mode === "pump"), late = wait.find(c=>c.mode === "delayed");
  assert.equal(pump.status,"matched");
  assert.equal(late.atMs-pump.atMs,5000);
  assert.equal(late.status,"changed");
  assert.match(late.error.reason,/Bank.bank_payout attempt 5 · safe_until_ms/);
});

test("replay both lanes of a scale and detect an edited generation in the archive",async t=>{
  const upgradeFrom = join(import.meta.dirname,"scales.gamma");
  const before = readFileSync(upgradeFrom,"utf8"), schema = before.match(/^states v1 .+$/m)[0];
  const migrate = "migrate v1 -> v2 { Checking(s) => Checking(s) Moving => Moving Held => Held Done => Done }";
  const {dir,file} = fixture(t,before.replace("version 1","version 2")
    .replace(schema,[schema,schema.replace("v1","v2"),migrate].join("\n")));
  const out = join(dir,"archive"), options = {upgradeFrom,required};
  const rows = inspect(await review(gamma,file,{...options,out}),out);
  const pair = rows.find(r=>r.mode === "pump" && r.dispatched === 2);
  assert.deepEqual(pair.end.effects.calls.map(c=>[c.kind,c.claimGen]),[["Scale.weigh.entry",2],["Scale.weigh.exit",2]]);
  const repeat = ()=>recheck(gamma,file,{...options,recheck:out});
  assert.equal((await repeat()).recheck.status,"reproduced");
  const evidence = join(out,"upgrade","restarts.json");
  const runs = JSON.parse(readFileSync(evidence));
  runs[0].history[0].image.commands[0].claim_gen++;
  writeFileSync(evidence,JSON.stringify(runs,null,2)+"\n");
  const failed = await repeat();
  assert.equal(failed.recheck.status,"mismatch");
  assert.match(failed.failures[0].reason,/upgrade.*restarts.json/);
});

test("a counter reset on the penultimate wait schedules another call three inputs after migration",async t=>{
  const edit = m=>m.replace("RetryWait(s) => RetryWait(s)",
    "RetryWait(s) => RetryWait(s with { attempts: if s.attempts == 4 { 1 } else { s.attempts } })");
  const {dir,file,upgradeFrom} = payment(t,edit);
  const out = join(dir,"archive");
  const options = {upgradeFrom,required:["upgrade/schema","upgrade/decisions","upgrade/continuation","upgrade/recovery"]};
  const short = await review(gamma,file,options);
  assert.ok(short.completed,JSON.stringify(short.failures));
  assert.deepEqual(short.failures.map(f=>f.id),["upgrade/continuation"]);
  assert.match(short.failures[0].reason,/NeedsReconciliation → RetryWait.*Bank.bank_payout command 6/);
  const frame = short.upgrade.checks.find(q=>q.id === "upgrade/frames");
  assert.equal(frame.status,"refuted");
  const witness = short.upgrade.comparison.migration.obligations.find(q=>q.digest === frame.obligation);
  assert.deepEqual(witness.example.change,{path:"value.attempts",before:4,after:1});
  assert.equal(witness.example.reachability,"unknown");
  const wait = short.upgrade.commits.arms.find(a=>a.tag === "RetryWait");
  assert.equal(wait.status,"refuted");
  assert.equal(wait.search.trace,wait.execution.trace);
  assert.ok(wait.search.stats.replays);
  assert.deepEqual(wait.execution.change,witness.example.change);
  assert.ok(wait.search.continuation.stats.replays);
  const found = short.upgrade.restarts.samples.find(s=>s.trace === wait.search.trace);
  const step = found.cuts.find(c=>c.after === wait.execution.after && c.mode === "continue");
  assert.equal(step.status,"changed");
  assert.equal(step.error.at-step.after,3);
  assert.equal(short.upgrade.previous.traces[wait.execution.trace].counts["Bank.bank_payout"],5);
  assert.equal(step.followUp.issues[0].operation,"Bank.bank_payout");
  assert.equal(step.followUp.issues[0].number,6);
  assert.ok(Number.isSafeInteger(witness.example.input.state.value.token.epoch));
  const result = await review(gamma,file,{...options,out,temporal:true,monotone:true,fifo:2,
    required:[...options.required,"upgrade/deferred"]});
  assert.ok(result.completed,JSON.stringify(result.failures));
  assert.deepEqual(result.failures.map(f=>f.id),["upgrade/continuation"]);
  assert.match(result.failures[0].reason,/NeedsReconciliation → RetryWait.*Bank.bank_payout command 6/);
  const runs = JSON.parse(readFileSync(join(out,"upgrade","restarts.json")));
  assert.ok(runs.some(r=>r.rows.some(c=>c.queued === 2 && c.released === 2 && c.status === "matched")));
  const changed = runs.flatMap(run=>run.rows.filter(c=>c.status === "changed").map(row=>({run,row})));
  assert.ok(changed.length);
  for (const {run,row} of changed) {
    const {history,observations} = run;
    const before = history[row.cut-1].image;
    const commands = image=>image.commands.filter(c=>c.kind === "Bank.bank_payout");
    assert.equal(commands(before).length,4);
    assert.equal(before.owners[0].state.value.attempts,4);
    assert.equal(observations[row.candidate[0]].image.owners[0].state.value.attempts,1);
    const old = observations[row.control[row.candidate.length-1]].view;
    const current = observations[row.candidate.at(-1)].view;
    assert.equal(old.owners[0].tag,"NeedsReconciliation");
    assert.equal(current.owners[0].tag,"RetryWait");
    assert.equal(old.wake.kind,"Blocked");
    assert.equal(current.wake.timerName,"RetryNow");
    assert.equal(commands(current).length,5);
    const {followUp} = row;
    assert.equal(followUp.atMs,current.wake.dueAtMs);
    assert.deepEqual(followUp.events,["RetryNow"]);
    const next = observations[followUp.observation];
    assert.equal(hash(JSON.stringify(next)),followUp.observation);
    assert.equal(commands(next.image).length,6);
    assert.deepEqual(next.calls.map(c=>[c.kind,c.attemptId,c.payload.key]),
      [["Bank.bank_payout",commands(next.image)[5].attempt_id,JSON.parse(commands(before)[0].payload_json).key]]);
  }
});

test("Payout can save a fifth attempt in Paying but can never wait for a sixth",async t=>{
  const edit = m=>m.replace("RetryWait(s) => RetryWait(s)",
    "RetryWait(s) => RetryWait(s with { attempts: if s.attempts == 5 { 1 } else { s.attempts } })");
  const {file,upgradeFrom} = payment(t,edit);
  const r = await review(gamma,file,{upgradeFrom,required:["upgrade/decisions","upgrade/commits"]});
  assert.equal(r.status,"met",JSON.stringify(r.failures));
  const {checks,commits,comparison} = r.upgrade;
  assert.equal(checks.find(c=>c.id === "upgrade/frames").status,"refuted");
  assert.deepEqual(comparison.migration.obligations[0].example.change,{path:"value.attempts",before:5,after:1});
  const arm = commits.arms.find(a=>a.tag === "RetryWait");
  assert.equal(arm.basis,"induction");
  assert.equal(arm.symbolic.coverage.length,2);
  assert.deepEqual(arm.proof.expected,["sat","unsat"]);
});
