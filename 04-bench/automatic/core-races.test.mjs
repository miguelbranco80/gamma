import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { copyFileSync,readFileSync } from "node:fs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { bind } from "../../compiler/bin/core/evidence.mjs";
import { matchHistory } from "../../compiler/bin/core/history.mjs";
import { correspondenceFailures } from "../../compiler/bin/core/review.mjs";
import { finite } from "../../compiler/bin/core/finite.mjs";
import { schedule } from "../../compiler/bin/core/schedule.mjs";
import { agrees } from "../../compiler/bin/core/routes.mjs";
import { alarmFirst,races } from "../../compiler/bin/core/races.mjs";
import { gamma,fixture } from "./choice-cases.mjs";

const path = name=>join(import.meta.dirname,"..",name);
async function model(file) {
  const u = structural(gamma,file);
  prepare(u);
  certify(u);
  await bind(gamma,u);
  const {table} = await finite(u);
  return [u,schedule(table)];
}

test("Payout can approve at and after expiration before the same due alarm runs",async t=>{
  const {dir} = fixture(t,"");
  const [u,g] = await model(path("exp2-payout/payout.gamma"));
  const rows = await races(u,g,dir);
  assert.equal(rows.length,6);
  assert.ok(rows.every(r=>r.callerPath?.status === "matched" && r.alarmPath?.status === "matched"));
  assert.ok(rows.every(r=>r.status === "replayed" && r.differs));
  const cases = rows.filter(r=>r.caller === "Approve");
  assert.deepEqual(cases.map(c=>c.offsetMs),[0,1]);
  for (const c of cases) {
    const text = readFileSync(join(dir,c.file),"utf8");
    assert.equal(hash(text),c.digest);
    const {guide,callerFirst:a,alarmFirst:b} = JSON.parse(text);
    assert.equal(a.reopened && b.reopened,true);
    const alarm = a.prior.timers.find(t=>t.status === "Active");
    assert.equal(alarm.name,"ApprovalExpired");
    assert.equal(alarm.due-a.history.at(-2).input.atMs,24*60*60*1000);
    assert.equal(c.atMs,alarm.due+c.offsetMs);
    assert.deepEqual(b.caller,a.history.at(-1).input);
    assert.equal(b.alarm.atMs,b.caller.atMs);
    assert.equal(b.alarm.event.timerId,alarm.timerId);
    const prior = a.wakes.findLast(w=>w.phase === "before-input");
    const competing = b.run.wakes.findLast(w=>w.phase === "before-pump");
    assert.equal(prior.at,c.atMs);
    assert.deepEqual(prior.wake,{kind:"RunnableNow",reason:"due_timer:ApprovalExpired"});
    assert.deepEqual({...competing,phase:"before-input"},prior);
    assert.equal(a.state.tag,"Paying");
    assert.deepEqual(a.pending,["Bank.bank_payout"]);
    assert.equal(a.timers.at(-1).status,"Cancelled");
    assert.equal(b.end.current.state.tag,"Rejected");
    assert.deepEqual(b.end.pending,[]);
    assert.deepEqual(b.end.commands,a.prior.commands);
    assert.equal(b.end.timers.at(-1).status,"Fired");
    assert.ok(agrees(guide,a));
    guide.at(-1).issued[0] = "Other.op";
    assert.equal(agrees(guide,a),false);
    a.prior.outbox[0].claim_gen++;
    await assert.rejects(alarmFirst(u.p,a,alarm),/Different durable prefix/);
  }
  const reduced = await races(u,g,null,{limit:1});
  assert.equal(reduced.filter(r=>r.status === "skipped").length,5);
});

test("an explicit cutoff can rule out a projected boundary even when the caller is enabled",async t=>{
  const source = readFileSync(path("wildlife/crossing.gamma"),"utf8");
  for (const [sign,outcomes] of [["<",[]],["<=",[0]],[">",[1]]]) {
    const {file} = fixture(t,source.replace("now < first.pair_by","now "+sign+" first.pair_by"));
    const [u,g] = await model(file);
    const rows = (await races(u,g)).filter(r=>r.caller === "Beam");
    assert.deepEqual(rows.map(r=>r.offsetMs),[0,1]);
    assert.deepEqual(rows.filter(r=>r.status === "replayed").map(r=>r.offsetMs),outcomes);
    for (const r of rows) {
      if (outcomes.includes(r.offsetMs)) assert.deepEqual(r.callerFirst,{state:"Queued",issued:["Camera.take"]});
      else assert.equal(r.status,"unresolved");
    }
  }
});

test("an ignored input can advance the SQLite version without satisfying seen",async t=>{
  const source = readFileSync(path("exp2-payout/payout.gamma"),"utf8");
  const {file,dir} = fixture(t,source.replace("contract {",`contract {
  witness cancelled: seen(Cancel)
  witness elapsed: seen(CheckTimedOut)
  invariant never_expired: always !(seen(ApprovalExpired))`));
  copyFileSync(path("exp2-payout/approval.gamma"),join(dir,"approval.gamma"));
  const [u,g] = await model(file);
  const rows = await races(u,g,dir);
  assert.equal(rows.length,6);
  assert.deepEqual(correspondenceFailures({races:rows}),[]);
  const expected = (test,order)=>rows.flatMap((r,i)=>test(r) ? ["model/race-"+i+"/"+order] : []);
  const check = (label,status,paths)=>{
    const q = u.report.questions.find(q=>q.id === "program/"+label);
    assert.equal(q.status,status);
    assert.ok(paths.length);
    assert.deepEqual(q.executions.map(e=>e.trace),paths);
  };
  check("cancelled","reached",expected(r=>r.caller === "Cancel","caller"));
  check("elapsed","reached",expected(r=>r.timer === "CheckTimedOut","alarm"));
  check("never_expired","refuted",expected(r=>r.timer === "ApprovalExpired","alarm"));

  const i = rows.findIndex(r=>r.timer === "CheckTimedOut");
  const {alarmFirst:{run}} = JSON.parse(readFileSync(join(dir,rows[i].file)));
  const last = run.history.at(-1);
  assert.equal(last.ignored,true);
  assert.equal(last.input.event.kind,"Cancel");
  const [a,b] = run.checkpoints.slice(-2);
  assert.equal(b.current.version,a.current.version+1);
  assert.equal(matchHistory(u,g,run).status,"matched");
  last.ignored = false;
  assert.equal(matchHistory(u,g,run).status,"mismatch");
  last.ignored = true;
  b.pending.pop();
  rows[i].alarmPath = matchHistory(u,g,run);
  assert.equal(rows[i].alarmPath.reason,"changed ignored input");
  assert.equal(correspondenceFailures({races:rows})[0].id,"model/race-"+i+"/alarm");
});
