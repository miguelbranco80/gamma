import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { answerFields } from "../../compiler/bin/model/answer-replay.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { answerExamples } from "../../compiler/bin/model/answer-text.mjs";
import { scriptedRun } from "../../compiler/bin/model/scripted-run.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const app = readFileSync(resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8");
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(),"gamma-late-answer-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}

test("a second operation beyond the alarm gets a fair turn and both endings run",async t=>{
  const dir = scratch(t), file = join(dir,"app.gamma");
  writeFileSync(file,app);
  const result = invoke(dir,gamma,["review","app.gamma","--out","proof"]);
  assert.equal(result.status,0,result.stdout);
  const {evidence:e} = JSON.parse(readFileSync(join(dir,"proof/report.json")));
  const {currentAnswers:a,currentExecutions:x} = e;
  assert.equal(x.status,"sampled",x.error);
  assert.equal(a.status,"analyzed",a.error);
  assert(a.explored.additional.confirmed>=2);
  const rows = a.rows.filter(r=>r.event==="Press.book::Reserved");
  assert.deepEqual(rows.map(r=>r.to).sort(),["CheckWithPress","Reserved"]);
  for (const row of rows) {
    const w = a.traces[row.witness];
    assert(w.additional);
    const [start,bid,alarm,end] = w.trace;
    assert.equal(w.trace.length,4);
    assert.equal(alarm.event.kind,"Select");
    assert.equal(alarm.atMs,start.atMs+10000);
    assert.equal(alarm.event.payload.at,alarm.atMs);
    assert(bid.atMs<alarm.atMs);
    const q = bid.event.payload, run = start.init.run;
    assert.deepEqual(q.run,run);
    assert(q.ticket && q.ready<=start.init.due && q.cents<=start.init.budget);
    assert.equal(w.call.safeUntilMs,Math.min(q.ready,q.expires));
    assert(w.call.atMs<w.call.safeUntilMs);
    assert.deepEqual(w.call.payload,{order:start.init.order,quote:q});
    assert.equal(end.event.attemptId,w.call.attemptId);
    assert.equal(end.event.claimGen,w.call.claimGen);
    assert.deepEqual(end.event.payload,w.answer);
    const correct = w.answer.order===start.init.order && w.answer.press===q.press && w.answer.ticket===q.ticket;
    assert.equal(correct,row.to==="Reserved");
  }
  assert.deepEqual(x.terminalCoverage.reached,["CheckWithPress","NoOffer","Reserved","Withdrawn"]);
  assert.deepEqual(x.terminalCoverage.modeledOnly,[]);
  assert.equal(e.writeOutcomes.program.digest,a.digest);
  // A graph from a different implementation forgets the matching result.
  // No test data, expected state or visible label is imported into replay.
  const missing = app.replace("enter Reserved(r)","enter CheckWithPress(winner)");
  writeFileSync(join(dir,"other.gamma"),missing);
  assert.equal(invoke(dir,gamma,["verify","other.gamma","--automatic","--out","other"]).status,0);
  const bad = await crosscheck(gamma,file,join(dir,"other"),undefined,undefined,undefined,undefined,a);
  assert.equal(bad.status,"disagreement",bad.error);
  assert(bad.disagreement.replayed);
  assert.equal(bad.disagreement.trace.at(-1).event.kind,"Press.book::Reserved");
});

const two = `module Tape
version 1
external Desk {
  send readonly read(key: String, timeout: Duration) -> Found(String) | TimedOut
}
states v1 { Started Ready Checking terminal Done(String) terminal Gone }
machine Tape(ticket: String) uses Desk {
  init() => enter Started
  state Started after 2s => Wake {
    on Wake => enter Ready
  }
  state Ready after 1s => Ask {
    on Ask => {
      send Desk.read(ticket, timeout: 1s)
      enter Checking
    }
  }
  state Checking {
    on Desk.read::Found(receipt) => enter Done(receipt)
    on Desk.read::TimedOut => enter Gone
  }
}`;

test("active timer position and durable timer number are separate",async t=>{
  const dir = scratch(t), file = join(dir,"app.gamma");
  writeFileSync(file,two);
  const v = invoke(dir,gamma,["verify","app.gamma","--automatic","--out","proof"]);
  assert.equal(v.status,0,v.stdout);
  const a = await answerFields(gamma,file);
  assert.equal(a.status,"analyzed",a.error);
  const [s] = a.traces;
  assert.deepEqual(s.alarms,[{step:1,active:1,stored:1},{step:2,active:1,stored:2}]);
  const run = x=>crosscheck(gamma,file,join(dir,"proof"),undefined,undefined,undefined,undefined,x);
  const ok = await run(a);
  assert.equal(ok.status,"sampled",ok.error);
  assert.equal(ok.explored.replyPaths.completed,a.traces.length);
  for (const change of [s=>s.alarms[1].active++,s=>s.alarms[1].stored++,s=>s.trace[2].event.payload.at++,
    s=>s.trace[2].atMs--,s=>s.trace[2].event.kind="Wake",s=>s.alarms.push(s.alarms[1])]) {
    const copy = structuredClone(a);
    change(copy.traces[0]);
    const bad = await run(copy);
    assert.equal(bad.status,"unverified");
    assert.match(bad.error,/active alarm/);
  }
});

test("a booking can require both sibling answers before the same alarm",async t=>{
  const dir = scratch(t), file = join(dir,"desk.gamma");
  const both = app.replace("None => hill","None => None").replace("None => pier","None => None");
  writeFileSync(file,both);
  const answers = await answerFields(gamma,file);
  assert.equal(answers.status,"analyzed",answers.error);
  const rows = answers.rows.filter(r=>r.event==="Press.book::Reserved");
  assert.equal(rows.length,2);
  for (const row of rows) {
    const { trace,call } = answers.traces[row.witness];
    assert.equal(trace.length,5);
    const [start,a,b,clock,receipt] = trace;
    assert.deepEqual([a.event.kind,b.event.kind].sort(),["Press.quote.hill::Offered","Press.quote.pier::Offered"]);
    assert.deepEqual([a.event.attemptId,b.event.attemptId].sort(),[1,2]);
    assert.equal(clock.event.kind,"Select");
    assert.equal(clock.atMs,start.atMs+10000);
    for (const x of [a,b]) {
      const q = x.event.payload;
      assert.deepEqual(q.run,start.init.run);
      assert.equal(q.press,x.event.attemptId===1?"Pier":"Hill");
      assert(q.ticket && q.cents<=start.init.budget && x.atMs<clock.atMs);
      assert(q.ready>clock.atMs && q.expires>clock.atMs && q.ready<=start.init.due);
    }
    assert.equal(receipt.event.attemptId,call.attemptId);
    const ordered = [a,b].map(t=>t.event.payload)
      .sort((a,b)=>a.cents-b.cents || a.ready-b.ready || (a.press==="Pier" ? -1 : 1));
    assert.deepEqual(call.payload.quote,ordered[0]);
  }
});

test("a receipt for another order can reach the same ending after a wide initial reply",async t=>{
  const dir = scratch(t), file = join(dir,"desk.gamma");
  const changed = app.replace("r.order == order && ","");
  assert.notEqual(changed,app);
  writeFileSync(file,changed);
  const a = await answerFields(gamma,file);
  assert.equal(a.status,"analyzed",a.error);
  const [{row,field,witness:w}] = answerExamples(a);
  assert.deepEqual([row.event,row.to,field.request,field.answer],
    ["Press.book::Reserved","Reserved","order","order"]);
  const {order,quote} = w.call.payload;
  assert.equal(w.answer.press,quote.press);
  assert.equal(w.answer.ticket,quote.ticket);
  assert.notEqual(w.answer.order,order);
  assert.equal(w.trace.at(-1).event.attemptId,w.call.attemptId);
  assert.equal(w.trace.at(-1).event.claimGen,w.call.claimGen);

  // Hold the clock and the actual request fixed. On both releases run
  // both the generated reply and that reply with the order corrected.
  for (const source of [app,changed]) {
    writeFileSync(file,source);
    for (const correct of [false,true]) {
      const path = structuredClone(w.trace);
      if (correct) path.at(-1).event.payload.order = order;
      await scriptedRun(await program(gamma,file),async run=>{
        for (const input of path) assert.deepEqual((await run.step(input)).delivered,input.event ?
          {event:input.event} : {init:input.init});
        assert.deepEqual(run.calls.at(-1),w.call);
        assert.equal(run.state().tag,correct || source===changed ? "Reserved" : "CheckWithPress");
      },{startMs:path[0].atMs});
    }
  }
});
