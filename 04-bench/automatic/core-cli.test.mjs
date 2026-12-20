import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { symlinkSync } from "node:fs";
import { test } from "node:test";
import { fixture,gamma } from "./choice-cases.mjs";
import { counts,rack,sound } from "./core-cases.mjs";

const app = join(import.meta.dirname,"../exp4-payments");
const worker = join(app,"writer.gamma"),peer = join(app,"payout-v2.gamma");
function run(file,args=[],status=0,command=gamma,env=process.env) {
  const r = spawnSync(command,["verify",file,"--core","--json",...args],{
    // A joint review runs multiple TLC checks and a Lean audit, each
    // with its own 60 s limit. Allow time for the whole CLI invocation.
    env,encoding:"utf8",maxBuffer:4<<20,timeout:180000
  });
  if (r.error) throw r.error;
  assert.equal(r.status,status,r.stderr+" "+r.stdout?.slice(-600));
  return JSON.parse(r.stdout);
}

function checkRequests(r) {
  const {outbox,theorems} = r.kernel;
  const known = new Set(theorems.map(t=>t.name));
  assert.ok(outbox.laws.every(n=>known.has(n)));
  assert.ok(outbox.attempts > outbox.projections && outbox.projections > 0);
  let total = 0;
  for (const [subject,u] of r.subjects.entries()) {
    const records = outbox.histories.filter(h=>h.subject === subject);
    assert.equal(records.length,u.outbox.length);
    assert.deepEqual(u.wakes.map(w=>w.trace),u.outbox.map(w=>w.trace));
    for (const w of u.wakes) assert.equal(w.cuts,w.counts.RunnableNow+w.counts.DueAt+w.counts.Blocked);
    for (const [i,h] of records.entries()) {
      const stamp = u.outbox[i];
      assert.equal(h.digest,stamp.digest);
      assert.equal(h.trace,stamp.trace);
      assert.equal(new Set(h.records.map(c=>c.attemptId)).size,stamp.attempts);
      for (const c of h.records) {
        assert.equal(c.theorems.length,2);
        assert.ok(c.theorems.every(n=>known.has(n)));
        total++;
      }
    }
  }
  assert.equal(total,outbox.attempts);
  const wakes = r.kernel.wakes;
  assert.ok(wakes.laws.every(n=>known.has(n)) && wakes.projections > 0);
  assert.equal(wakes.cuts,wakes.histories.reduce((n,h)=>n+h.proofs.length,0));
  assert.deepEqual(wakes.histories.map(h=>[h.subject,h.trace,h.digest,h.proofs.length]),
    r.subjects.flatMap((u,i)=>u.wakes.map(h=>[i,h.trace,h.digest,h.cuts])));
  assert.ok(wakes.histories.every(h=>h.proofs.every(n=>known.has(n))));
  return outbox.histories;
}

test("the public profile proves the ceiling and independently reaches a fifth request",()=>{
  const dir = join(import.meta.dirname,"../exp2-payout");
  const r = run(join(dir,"payout.gamma"),["--policy",join(dir,"payout.policy"),"--require","Inv_payment_limit",
    "--require","Reach_fifth_payment_request","--fixed-window","Bank.bank_payout=6d","--temporal","--monotone-time",
    "--lean","--require","peak/Bank.bank_payout/5","--require","calls/Bank.bank_payout/5",
    "--require","settlements/Bank.bank_payout/5","--require","settlements/Bank.bank_lookup/5"]);
  assert.equal(r.status,"met");
  const [u] = r.subjects;
  assert.equal(u.questions.filter(q=>q.kind==="invariant" && q.status==="proved").length,12);
  assert.equal(u.questions.filter(q=>q.kind==="witness" && q.status==="reached").length,5);
  assert.equal(u.questions.filter(q=>q.kind==="enforce" && q.status==="proved").length,6);
  assert.ok(u.questions.some(q=>q.status==="conditional" && q.text));
  const fifth = u.questions.find(q=>q.label==="fifth_payment_request");
  const observed = u.traces[fifth.executions[0].trace];
  assert.equal(observed.counts["Bank.bank_payout"],5);
  assert.ok(observed.reopened);
  const logs = checkRequests(r);
  const same = logs.find(h=>h.trace === observed.index).records;
  assert.equal(same.filter(a=>a.operation === "Bank.bank_payout").length,5);
  const bound = r.kernel.bounds.find(b=>b.operation === "Bank.bank_payout");
  assert.equal(bound.limit,5);
  assert.equal(bound.table,u.temporal.projection.digest);
  assert.ok(r.kernel.theorems.some(t=>t.name === bound.theorem));
  const bank = r.kernel.workers.find(w=>w.operation === "Bank.bank_payout");
  assert.equal(bank.mode,"write");
  assert.equal(bank.limit,5);
  const lookup = r.kernel.workers.find(w=>w.operation === "Bank.bank_lookup");
  assert.equal(lookup.mode,"read");
  const lookupCounts = u.temporal.bounds.find(b=>b.operation === "Bank.bank_lookup");
  assert.equal(lookupCounts.worker.settlements.count,5);
  const settled = u.traces[lookupCounts.worker.settlements.trace];
  assert.equal(settled.events.filter(e=>e.startsWith("Bank.bank_lookup::")).length,5);
  assert.ok(!Object.hasOwn(lookup,"calls"));
  for (const name of [bank.calls,bank.settlements,lookup.settlements,"Worker.repeatRead","Worker.noCall"])
    assert.ok(r.kernel.theorems.some(t=>t.name === name));
  assert.ok(r.required.includes("issue/Bank.bank_payout/window"));
  const approvals = u.temporal.races.filter(r=>r.caller === "Approve");
  assert.deepEqual(approvals.map(r=>r.offsetMs),[0,1]);
  for (const r of approvals) {
    assert.equal(r.callerFirst.state,"Paying");
    assert.equal(r.alarmFirst.state,"Rejected");
  }
});

test("peer reports cover the worker and caller under different IDs",()=>{
  const args = ["--peer",peer,"--require","batch/cursor","--require","caller/Ledger.record/own_receipt",
    "--require","batch/reply","--require","peer/copy/Ledger.record/return"];
  const r = run(worker,args);
  assert.equal(r.status,"met");
  const [w,c] = r.subjects;
  assert.equal(w.peer,c.program);
  assert.equal(c.peer,w.program);
  assert.equal(w.traces[0].published,2);
  assert.equal(w.traces[0].waiting,0);
  assert.deepEqual(w.publications.map(c=>[c.trace,c.cut]),[[0,5],[0,6]]);
  assert.equal(new Set(w.publications.map(c=>c.route)).size,2);
  for (const u of w.publications) {
    assert.equal(u.refused,u.before);
    assert.equal(u.interrupted,u.before);
    assert.notEqual(u.accepted,u.before);
  }
  assert.equal(w.questions.find(q=>q.id === "exit/Watching").status,"reached");
  assert.equal(c.questions.find(q=>q.id === "exit/Recording").status,"reached");
  assert.equal(run(worker,["--require","batch/reply"],1).status,"unverified");
  assert.equal(run(worker,[...args,"--require","Live_find_receipt"],1).status,"unverified");
});

test("a missing solver retains every site, without promoting old results",t=>{
  const {dir} = fixture(t,"");
  symlinkSync(process.execPath,join(dir,"node"));
  const binary = join(import.meta.dirname,"../../compiler/target/release/gamma");
  const r = run(worker,["--peer",peer],1,binary,{...process.env,PATH:dir});
  assert.equal(r.status,"unverified");
  assert.match(r.failures[0].reason,/z3/);
  assert.equal(r.subjects.length,2);
  const [w] = r.subjects;
  assert.equal(w.sites,52);
  assert.equal(w.questions.filter(q=>q.kind==="evaluation").length,52);
  for (const u of r.subjects) assert.ok(u.questions.every(q=>q.status==="open" && q.reason));
});

test("reject incompatible profile options, unsupported claims and bad windows",t=>{
  const {file} = fixture(t,rack(counts[1],...sound[0]));
  for (const flag of ["--automatic","--outcomes","--core","--require"])
    assert.equal(run(file,[flag],2).status,"unverified");
  assert.match(run(file,["--lean"],2).error,/--peer or --temporal/);
  assert.match(run(file,["--require","peak/A.run/2"],1).failures[0].reason,/Requires --temporal/);
  assert.equal(run(file,["--require","Outcome_Foo"],1).status,"unverified");
  assert.equal(run(file,["--fixed-window","nonsense"],1).status,"unverified");
  assert.equal(run(file,["--fixed-window","Other.send=3s"],1).status,"unverified");
});

test("only explicit model requirements accept a finite response",()=>{
  const base = ["--peer",peer,"--temporal"];
  const name = "model/Live_find_receipt";
  const ok = run(worker,[...base,"--require",name,"--lean","--require","peak/Storage.write/1",
    "--require","peer/peak/Bank.post/1","--require","peer/peak/Ledger.record/1",
    "--require","calls/Storage.write/1","--require","peer/calls/Bank.post/1",
    "--require","settlements/Storage.write/1","--require","peer/settlements/Bank.post/1",
    "--require","ticket/Storage.watch/repeat","--require","ticket/Storage.watch/sent.item.payment.operation"]);
  const logs = checkRequests(ok);
  assert.ok(logs.some(h=>h.subject === 0 && h.records.some(a=>a.operation === "Storage.write")));
  assert.ok(logs.some(h=>h.subject === 1 && h.records.some(a=>a.operation === "Bank.post")));
  assert.deepEqual(ok.kernel.requests.admissions,[{subject:1,event:"Ledger.record::Recorded",width:1}]);
  assert.equal(ok.kernel.requests.laws.length,4);
  for (const name of ok.kernel.requests.laws) assert.ok(ok.kernel.theorems.some(t=>t.name === name));
  assert.deepEqual(ok.kernel.bounds.map(b=>[b.subject,b.operation,b.limit]),[
    [0,"Storage.write",1],[1,"Bank.post",1],[1,"Ledger.record",1]
  ]);
  assert.deepEqual(ok.kernel.workers.map(w=>[w.subject,w.operation,w.limit,!!w.calls]),[
    [0,"Storage.write",1,true],[1,"Bank.post",1,true]
  ]);
  assert.ok(ok.subjects[0].temporal.bounds.some(b=>b.operation==="Storage.watch" && b.status==="cycle"));
  assert.equal(ok.status,"met");
  const [u] = ok.subjects;
  assert.equal(u.temporal.results.find(c=>c.key === "Live_find_receipt").status,"holds");
  assert.equal(u.temporal.results.find(c=>c.key === "termination").status,"counterexample");
  assert.equal(u.questions.find(q=>q.kind === "liveness").status,"open");
  const missing = run(worker,["--peer",peer,"--require",name],1);
  assert.ok(missing.failures.some(f=>f.reason === "Requires --temporal"));
  const fail = run(worker,[...base,"--require","Live_find_receipt","--require","model/termination"],1);
  assert.deepEqual(fail.failures.map(r=>r.reason),["open","counterexample"]);
  assert.equal(run(worker,["--monotone-time"],2).status,"unverified");
});

test("the temporal gate cannot pass without TLC or through an empty trigger",t=>{
  const {file,dir} = fixture(t,`module Quiet
version 1
event { Go }
states v1 { Waiting Never terminal Done }
machine Quiet() {
  init() => enter Waiting
  state Waiting { on Go => enter Done }
  state Never { on Go => enter Done }
}
contract {
  liveness finish: always (in Waiting ~> in Done)
  liveness unreachable: always (in Never ~> in Done)
}`);
  const args = ["--temporal","--monotone-time","--require","model/Live_unreachable"];
  const empty = run(file,args,1);
  assert.equal(empty.failures[0].reason,"vacuous");
  const broken = run(file,args,1,gamma,{...process.env,TLC_JAR:join(dir,"missing.jar")});
  assert.equal(broken.failures[0].id,"temporal");
  assert.match(broken.failures[0].reason,/Missing TLC/);
  assert.equal(broken.subjects[0].questions.find(q=>q.id === "start").status,"reached");
});

test("the same program has separate decision and committed response requirements",t=>{
  const {file} = fixture(t,`module Oven
version 1
event { Pack }
external Mixer { send readonly stir(timeout: Duration) -> Done | TimedOut }
states v1 { Mixing Cooling terminal Packed }
machine Oven() uses Mixer {
  init() => { send Mixer.stir(timeout: 3s) enter Mixing }
  state Mixing {
    defer Pack
    on Mixer.stir::{Done | TimedOut} => enter Cooling
  }
  state Cooling { on Pack => enter Packed }
}
contract { liveness cool: always (in Mixing ~> in Cooling) }`);
  const flags = ["--temporal","--fifo","2","--require","model/Live_cool"];
  const report = run(file,[...flags,"--require","model/committed/Live_cool"],1);
  assert.deepEqual(report.failures,[{id:"model/committed/Live_cool",reason:"counterexample"}]);
  const m = report.subjects[0].temporal;
  assert.equal(m.fifo,2);
  assert.ok(m.transactions.some(g=>g.terminal && g.differences[0]?.key === "Live_cool"));
  assert.ok(m.cycles.some(c=>c.deferred > 0 && c.remaining === c.deferred-1 && c.terminal && c.correspondence.status === "matched"));
  assert.match(run(file,["--fifo","0"],2).error,/integer/);
  assert.match(run(file,["--fifo","2"],2).error,/needs --temporal/);
});

test("recheck keeps requirements outside the saved report and requires a fresh solver",t=>{
  const {file,dir} = fixture(t,rack(counts[0],...sound[0]));
  const out = join(dir,"archive");
  const args = ["--require","calculations"];
  const first = run(file,[...args,"--out",out]);
  const second = run(file,["--recheck",out,...args]);
  assert.equal(second.recheck.status,"reproduced");
  assert.equal(second.status,"met");
  assert.deepEqual(second.subjects,first.subjects);
  const mismatch = run(file,["--recheck",out],1);
  assert.equal(mismatch.failures[0].id,"recheck");
  assert.equal(mismatch.recheck.status,"mismatch");
  const blocked = run(file,["--recheck",out,"--out",out],2);
  assert.match(blocked.error,/Choose one/);
  symlinkSync(process.execPath,join(dir,"node"));
  const binary = join(import.meta.dirname,"../../compiler/target/release/gamma");
  const incomplete = run(file,[...args,"--recheck",out],1,binary,{...process.env,PATH:dir});
  assert.equal(incomplete.recheck.status,"incomplete");
  assert.equal(incomplete.failures[0].id,"certification");
  assert.match(incomplete.failures[0].reason,/z3/);
});

test("joint claims require a shared schedule and distinguish conditional service",()=>{
  assert.match(run(worker,["--joint","--peer",peer],2).error,/needs --peer and --temporal/);
  assert.match(run(peer,["--temporal","--joint"],2).error,/needs --peer and --temporal/);
  const missing = run(worker,["--peer",peer,"--require","joint/flush"],1);
  assert.match(missing.failures[0].reason,/Requires --joint/);
  const r = run(peer,["--peer",worker,"--temporal","--joint","--lean","--require","joint/flush",
    "--require","joint/drain","--require","joint/service/drain","--require","joint/Live_resolve_post"],1);
  assert.ok(r.completed);
  assert.equal(r.profile.schedule.joint,true);
  assert.equal(r.joint.operation,"Ledger.record");
  assert.deepEqual(r.joint.histories.map(h=>[h.status,h.decisions,h.commits.length]),[["matched",12,10],["matched",9,9]]);
  assert.deepEqual(r.failures,[{id:"joint/drain",reason:"counterexample"}]);
  assert.equal(r.joint.inputs.task,r.subjects[0].temporal.projection.digest);
  assert.equal(r.joint.inputs.worker,r.subjects[1].temporal.projection.digest);
  assert.equal(r.joint.results.find(q=>q.key === "service/drain").service,true);
  const paths = r.kernel.queues.map(q=>q.trace);
  const loops = (prefix,report)=>report.cycles.filter(c=>c.correspondence).map(c=>prefix+"/cycle-"+c.index);
  assert.deepEqual(paths,[0,1,...loops("model",r.subjects[1].temporal),...loops("joint",r.joint)]);
  for (const q of r.kernel.queues) {
    assert.equal(r.subjects[1].publications.filter(c=>c.trace === q.trace).length,q.published);
    assert.equal(q.theorems.length,3);
    assert.ok(q.theorems.every(name=>r.kernel.theorems.some(t=>t.name === name)));
  }
});

test("a bounded read with one real handoff proves only the settlement maximum",t=>{
  const {file} = fixture(t,`module Lookup
version 1
external Archive {
  send readonly read(id: String, timeout: Duration) -> Found | TimedOut
}
states v1 { Waiting terminal Finished }
machine Lookup(id: String) uses Archive {
  init() => {
    send Archive.read(id, timeout: 5s)
    enter Waiting
  }
  state Waiting {
    on Archive.read::{Found | TimedOut} => enter Finished
  }
}`);
  const args = ["--temporal","--require","calls/Archive.read/1","--require","settlements/Archive.read/1"];
  const plain = run(file,args,1);
  assert.deepEqual(plain.failures.map(f=>f.id),["calls/Archive.read/1","settlements/Archive.read/1"]);
  assert.ok(plain.failures.every(f=>f.reason.includes("--lean")));
  const checked = run(file,[...args,"--lean"],1);
  assert.equal(checked.subjects[0].temporal.bounds[0].worker.calls.count,1);
  assert.deepEqual(checked.failures,[{id:"calls/Archive.read/1",reason:"Recovery can hand off a read again"}]);
});

test("a timer with no outbox still has a deadline to verify",t=>{
  const {file} = fixture(t,`module Bell
version 1
states v1 { Sleeping terminal Awake }
machine Bell() {
  init() => { enter Sleeping }
  state Sleeping after 7ms => Ring {
    on Ring => enter Awake
  }
}`);
  const r = run(file,["--temporal","--lean","--require","start"]);
  assert.equal(r.status,"met");
  assert.deepEqual(r.kernel.bounds,[]);
  assert.equal(r.kernel.outbox,undefined);
  assert.equal(r.kernel.wakes.projections,3);
  const rows = r.subjects[0].wakes;
  assert.ok(rows.some(w=>w.counts.DueAt));
  assert.ok(rows.some(w=>w.timers && w.counts.RunnableNow && w.counts.Blocked));
  assert.equal(r.kernel.wakes.cuts,rows.reduce((n,w)=>n+w.cuts,0));
});
