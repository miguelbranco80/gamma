import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { subjects } from "../auto-holdout/subjects.mjs";
import { graph, readArchive } from "../automatic/bounds/archive.mjs";
import { certificates } from "../automatic/bounds/certificates.mjs";
import { compareOrdered } from "../../compiler/bin/model/ordered-writes.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const returns = subjects.find(s=>s.id==="returns/parallel").source;
const crates = readFileSync(resolve(import.meta.dirname,"../automatic/crates.gamma"),"utf8");
const finite = `module Deliveries
version 1
external Dock { send load(box: String, timeout: Duration) -> Loaded | TimedOut | UncertainCrash }
states v1 { Pair Single terminal Done terminal Stopped }
machine Deliveries uses Dock {
  init() => {
    send Dock.load("amber", timeout: 1s)
    send Dock.load("blue", timeout: 2s)
    enter Pair
  }
  state Pair {
    on Dock.load::Loaded => { send Dock.load("next", timeout: 1s) enter Single }
    on Dock.load::{TimedOut | UncertainCrash} => enter Stopped
  }
  state Single {
    on Dock.load::Loaded => enter Done
    on Dock.load::{TimedOut | UncertainCrash} => enter Stopped
  }
}
view v1 -> String {
  Pair | Single => "Loading"
  Done => "Done"
  Stopped => "Stopped"
}`;

function run(t,source,cmd="verify",exit=0,flags=["--automatic"]) {
  const dir=mkdtempSync(join(tmpdir(),"ordered-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"app.gamma"), out=join(dir,"out");
  writeFileSync(file,source);
  const p=spawnSync(gamma,[cmd,file,...flags,"--out",out,"--json"],{encoding:"utf8",timeout:90000,maxBuffer:64<<20});
  assert.ifError(p.error);
  assert.equal(p.status,exit,p.stderr+p.stdout.slice(0,700));
  return {report:JSON.parse(p.stdout),out};
}

for (const [name,source,peak,limit,states,choices] of [
  ["returns",returns,2,null,16,72], ["crates",crates,3,null,31,201], ["terminating",finite,2,3,10,12],
]) test(name+" retains request accounting, fair progress and SQLite evidence",t=>{
  const {report:r,out}=run(t,source,"review",0,[]);
  const e=r.evidence, b=e.writeBatches, x=e.currentExecutions, a=e.current.automatic;
  assert.equal(r.status,"analyzed");
  assert.equal(x.ordered.status,"matched");
  assert.equal(x.ordered.states,states);
  assert.equal(x.ordered.choices,choices);
  assert.equal(x.explored.possibleEdges,choices);
  assert.equal(b.attempts.status,"checked");
  assert.equal(a.operations[0].maxPending,peak);
  assert.equal(a.operations[0].sameAttemptForever,null);
  assert.equal(a.orderedWrites.allFairRunsTerminate,limit!==null);
  assert.equal(a.fairActiveLoop===null,limit!==null);
  assert.equal(a.requests[0].maxSends,limit);
  assert.equal(a.requests[0].issueCounts.Init,peak);
  const archive=readArchive(join(out,"current")), g=graph(archive);
  assert.equal(certificates(g,archive.report)[0].maxSends,limit);
  assert.deepEqual(compareOrdered(g,b.control),x.ordered);
  const staleLog = archive.batchLog.replace("Semantic processing of module "+archive.module,
    "Semantic processing of module Other");
  assert.throws(()=>graph({...archive,batchLog:staleLog}),/wrong temporal module/);
  const truncated = archive.batchLog.split("Finished checking temporal properties")[0]
    + "Finished checking temporal properties";
  assert.throws(()=>graph({...archive,batchLog:truncated}),/incomplete temporal check/);
  for (const [from,to] of [
    ["0 states left on queue.","1 states left on queue."],
    ["Finished in ","Interrupted in "],
    [" total distinct states","7 total distinct states"],
    ["Finished checking temporal properties","Error: incomplete"]
  ]) {
    const batchLog = archive.batchLog.replaceAll(from,to);
    assert.notEqual(batchLog,archive.batchLog);
    assert.throws(()=>graph({...archive,batchLog}));
  }
  const other = structuredClone(archive);
  other.report.automatic.requests[0].maxSends = limit===null ? peak : null;
  assert.throws(()=>graph(other),/ordered request bound/);
  if (limit===null) {
    for (const [from,to] of [
      [/^Back to state \d+:/m,"Back to state 1:"],
      [/^(Back to state \d+: <)\w+/m,"$1UnknownAction"],
      [/^State 2:/m,"State 4:"],
      ['batchAction = "Init"','batchAction = "Other"'],
      ["Error: The following","Error: unrelated failure\nError: The following"]
    ]) {
      const batchLog = archive.batchLog.replace(from,to);
      assert.notEqual(batchLog,archive.batchLog);
      assert.throws(()=>graph({...archive,batchLog}));
    }
    const loop=a.fairActiveLoop;
    assert.ok(loop.trace.slice(loop.cycleStart+1).some(s=>s.batchPosition===1));
    assert.equal(a.requests[0].reissueAfterLoss.trace[1].batchPosition,1);
    assert.equal(a.operations[0].replaceBeforeReply.trace[1].batchPosition,1);
    assert.deepEqual(a.conditionalProgress.oneMinimalSetToEndActiveWork,[a.operations[0].operation]);
    assert.equal(b.pair.length,2);
  }
  if (name==="returns") {
    assert.deepEqual(b.pair.map(run=>run.answers.map(a=>a.event.attemptId)),[[1,3],[2,3]]);
    assert.deepEqual(b.pair[1].answers[0].cancelled,[1]);
    assert.equal(b.pair[1].answers[0].body.code,b.pair[1].answers[1].body.code);
    assert.notEqual(b.pair[1].answers[0].body.code,b.pair[1].answers[0].closes[0].handle.code);
    assert.equal(e.ownership.fieldSource.dispatch.status,"replayed");
    assert.equal(a.history.find(h=>h.name==="Clear").minimumHandled["Desk.return_item::Filed"],2);
    assert.ok(a.obligations.neverEmpty);
    for (const [from,to] of [["RemoveAt(outbox, 2)","RemoveAt(outbox, 1)"],
      ["Len(outbox) >= 2","Len(outbox) >= 1"],["WF_vars(","WF_vars(FALSE \\/ "]]) {
      assert.ok(archive.tla.includes(from));
      assert.throws(()=>graph({...archive,tla:archive.tla.replace(from,to)}));
    }
    const stale=structuredClone(b.control);
    stale.nodes[0].steps.find(s=>s.reply==="TimedOut").keep=[0];
    assert.throws(()=>compareOrdered(g,stale),/survivor/);
    const changed=structuredClone(archive.report);
    changed.automatic.requests[0].issueCounts.Init=1;
    assert.throws(()=>certificates(g,changed),/issue counts/);
    assert.throws(()=>graph({...archive,report:changed}),/ordered issue counts/);
    const helper = archive.tla.replace(/RemoveAt\(q, i\) == .+/, "RemoveAt(q, i) == Tail(q)");
    assert.throws(()=>graph({...archive,tla:helper}),/ordered removal definition/);
    const turn = archive.tla.replace(/retryTurns' = IF .+\n +THEN .+/, "UNCHANGED retryTurns");
    assert.throws(()=>graph({...archive,tla:turn}),/retry generation/);
  }
});

test("a missing retry drains the queue in TLC and SQLite",t=>{
  const broken=returns.replace("send Desk.return_item(s.a.code, timeout: 3s)","");
  const {report:{status,evidence:e}}=run(t,broken,"review",1,[]);
  assert.equal(status,"failed");
  assert.equal(e.current.status,"counterexample");
  assert.ok(e.current.diagnostics.some(d=>d.code==="E0807"));
  assert.deepEqual(e.current.trace.slice(1).map(p=>p.batchPosition),[1,1]);
  assert.equal(e.deadlock.status,"replayed");
  const x=e.writeBatches.attempts.execution;
  assert.equal(x.status,"replayed");
  assert.deepEqual(x.trace.slice(1).map(s=>[s.atMs,s.input.event.attemptId]),[[3000,1],[3000,2]]);
  assert.equal(x.final.state,"First");
  assert.equal(x.final.pending,0);
  assert.equal(x.final.wake,"Blocked");
});

test("an ordinary retry may still loop under the additional service assumption",t=>{
  const stuck=finite.replace('send Dock.load("next", timeout: 1s) enter Single',
                            'send Dock.load("next", timeout: 1s) stay Pair');
  const {report:r}=run(t,stuck);
  assert.ok(r.automatic.conditionalProgress.activeLoopWithBoth);
  assert.equal(r.automatic.orderedWrites.allFairRunsTerminate,false);
  assert.deepEqual(r.automatic.unreached,["Done","Single"]);
});

test("same-state entry cancels the head even when a younger attempt answers",t=>{
  const repeat=finite.replace('send Dock.load("next", timeout: 1s) enter Single',
    'send Dock.load("x", timeout: 1s) send Dock.load("y", timeout: 1s) enter Pair');
  const {report:r}=run(t,repeat);
  assert.ok(r.weakFairness.some(g=>g.includes("Step_Pair_Dock_load__Loaded__Slot2")));
  assert.equal(r.automatic.orderedWrites.allFairRunsTerminate,false);
  assert.equal(r.automatic.operations[0].sameAttemptForever,null);
  assert.equal(r.automatic.requests[0].issueCounts.Step_Pair_Dock_load__Loaded__Slot2,2);
});

test("unsupported or owner-governed forms preserve E0804",t=>{
  const cmd='send Dock.load("x", timeout: 1s) ';
  const forms=[
    finite+'\ncontract { enforce only on Dock.load::Loaded(box) => box == "amber" }',
    finite+'\ncontract { invariant bound: always (sent(Dock.load) <= 3) }',
    finite.replace("-> Loaded","-> Loaded(String)").replaceAll("::Loaded =>","::Loaded(x) =>"),
    finite.replace("state Pair {","state Pair after 1s => Bell { ignore Bell"),
    finite.replace("timeout: Duration","timeout: Duration, safe_until: Instant")
      .replaceAll(" | UncertainCrash"," | UncertainCrash | Expired")
      .replaceAll(/timeout: (\ds)\)/g,"timeout: $1, safe_until: now + 2s)"),
    finite.replace("external Dock {","external Dock { send readonly read(timeout: Duration) -> Read | TimedOut"),
    finite.replace("states v1","event { Wake }\nstates v1").replaceAll(/state (Pair|Single) \{/g,"state $1 { ignore Wake"),
    finite.replace('send Dock.load("next", timeout: 1s) enter Single',cmd+cmd+"stay Pair"),
    finite.replace("enter Pair",cmd.repeat(3)+"enter Pair"),
    finite.replace("enter Pair","let clock = now enter Pair"),
    finite.replace("enter Pair","let id = "+cmd+"enter Pair"),
    finite.replace("enter Pair","cancel 2 enter Pair"),
    finite.replace("enter Pair","if true { enter Pair } else { enter Single }"),
    returns.replace("closes Loan","closes Loan(code)").replace("code: second","code: first"),
  ];
  for (const source of forms) {
    const {report:r}=run(t,source,"verify",1);
    assert.ok(r.diagnostics.some(d=>d.code==="E0804"),JSON.stringify(r.diagnostics));
    assert.equal(r.status,"unverified");
    assert.equal(r.distinctStates,null);
  }
  const mismatch=run(t,returns.replace("closes Loan","closes Loan(code)"),"verify",1).report;
  assert.equal(mismatch.status,"invalid");
  assert.ok(mismatch.diagnostics.some(d=>d.code==="E0211"));
  const normal=run(t,forms[1],"verify",1,[]).report;
  assert.equal(normal.status,"unverified");
  assert.ok(normal.diagnostics.some(d=>d.code==="E0804"));
});

test("an earlier second deadline proves a stop on another path",t=>{
  const broken=returns.replace("send Desk.return_item(s.a.code, timeout: 3s)","")
    .replace("y.code, timeout: 3s","y.code, timeout: 1s")
    .replace("on Desk.return_item::{TimedOut | UncertainCrash}",
      "on Desk.return_item::UncertainCrash => { send Desk.return_item(s.a.code, timeout: 3s) stay First(s) }\n    on Desk.return_item::TimedOut");
  const {report:r}=run(t,broken,"review",1,[]);
  const x=r.evidence.writeBatches.attempts.execution;
  assert.equal(r.status,"failed");
  assert.equal(r.evidence.deadlock.status,"unreplayed");
  assert.equal(x.status,"replayed");
  assert.deepEqual(x.trace.slice(1).map(s=>[s.atMs,s.input.event.attemptId]),[[1000,2],[3000,1]]);
  assert.equal(x.samePath,false);
  assert.equal(r.blocked,undefined);
});

test("four live attempts, including three identical commands, use four different slots",t=>{
  const four=finite.replace("enter Pair",'send Dock.load("blue", timeout: 2s) send Dock.load("blue", timeout: 2s) enter Pair');
  const {report:r,out}=run(t,four);
  const g=graph(readArchive(out));
  assert.equal(r.automatic.requests[0].maxSends,5);
  assert.equal(r.automatic.operations[0].maxPending,4);
  assert.equal(g.outgoing[g.starts[0].at].size,12);
  assert.deepEqual(g.edges.filter(e=>e.src===g.starts[0].at && e.event==="Dock.load::Loaded").map(e=>e.slot).sort(),[0,1,2,3]);
});
