// Check the saved SMT queries, then run an independent adapter through
// the real clock boundary. No policy file or path generator for this oracle.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { issueCutoffs } from "../../compiler/bin/model/issue-cutoff.mjs";
import { cutoffChanges } from "../../compiler/bin/model/issue-text.mjs";
import { invoke,stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const lease = `module Lease
version 1
type Limit = Instant
type Window { closes_at: Limit }
fn edge(w: Window) -> Limit { w.closes_at }
external Press {
  send print(page: String, timeout: Duration, safe_until: Instant)
    -> Done | Expired | TimedOut | UncertainCrash
}
event { Print }
states v1 { Open(Window) Submitted terminal Sent terminal Closed }
machine Lease() uses Press {
  init() => enter Open(Window { closes_at: now + 2s })
  state Open(w) {
    on Print => {
      let end = edge(w)
      if now >= end { enter Closed }
      else {
        send Press.print("ticket",timeout: 1s,safe_until: end)
        enter Submitted
      }
    }
  }
  state Submitted {
    ignore Print
    on Press.print::Done => enter Sent
    on Press.print::{Expired | TimedOut | UncertainCrash} => enter Closed
  }
}`;
const reset = lease.replace("safe_until: end","safe_until: now + 2s");
const inclusive = lease.replace("now >= end","now > end");

function fixture(t,source) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-issue-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"main.gamma");
  writeFileSync(file,source);
  return { file,dir };
}

async function check(t,source,imports={}) {
  const { file,dir } = fixture(t,source);
  for (const [name,body] of Object.entries(imports)) writeFileSync(join(dir,name),body);
  const { bindings,digest } = await compile(gamma,file);
  const r = await issueCutoffs(gamma,file,digest,dir);
  assert.ok(["analyzed","no-replay"].includes(r.status),r.error ?? r.status);
  const proof = join(dir,r.proof.file);
  assert.equal(hash(readFileSync(proof)),r.proof.digest);
  const answers = spawnSync("z3",[proof],{ encoding:"utf8",timeout:5000 });
  assert.equal(answers.status,0,answers.stderr);
  assert.deepEqual(answers.stdout.trim().split(/\r?\n/),r.proof.expected);
  const machine = Object.values(bindings).find(v => v?.step && v?.protocol);
  return { machine,r,file,relations:r.sends[0].relations };
}

// Queue at a chosen time and independently delay the runner. The attempt
// may expire even when the request was still fresh when committed.
async function print(machine,queue,pump) {
  let clock = 100;
  const calls = [];
  const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"check",nowMs:() => clock });
  try {
    const runner = createRunner(machine,db,{ execSend(claim) {
      calls.push([clock,claim.safeUntilMs]);
      return { tag:"Done" };
    } });
    runner.create("page",{});
    assert.equal(runner.getState("page").state.value.closesAt,2100);
    clock = queue;
    runner.dispatch("page",{ kind:"Print" });
    const cutoff = db.db.prepare("SELECT safe_until_ms AS cutoff FROM outbox WHERE status='Pending'").get()?.cutoff;
    clock = pump;
    const { intentsExpired } = await runner.pump("page");
    return [cutoff,calls,intentsExpired,runner.getState("page").state.tag];
  } finally { db.close(); }
}

test("queue before the saved date, queue at the cutoff, and hand off after the saved date",async t => {
  const a = await check(t,lease), b = await check(t,reset), c = await check(t,inclusive);
  const h = inductionPlan(gamma,a.file).handlers.find(h => h.event === "Print");
  const [s] = h.routes.flatMap(r => r.sends);
  assert.equal(s.timeout,"1000");
  assert.equal(s.safeUntil,h.vars["saved.closes_at"]);
  assert.deepEqual(Object.keys(s.fields),["sent.page"]);
  assert.deepEqual(a.relations.map(f => [f.status,f.possible]),[
    ["proved",["before"]],["proved",["at"]],["proved",["before"]]]);
  assert.deepEqual(a.r.proof.expected,["sat","unsat","unsat","unsat","sat","unsat","sat","unsat","unsat"]);
  assert.deepEqual(await print(a.machine,101,2099),[2100,[[2099,2100]],0,"Sent"]);
  assert.deepEqual(await print(a.machine,101,2100),[2100,[],1,"Closed"]);
  assert.deepEqual(await print(a.machine,2100,2100),[undefined,[],0,"Closed"]);
  assert.equal(b.relations[1].status,"open");
  const later = b.relations[1].examples.after;
  assert.ok(later.leftMs > later.rightMs && later.atMs < later.rightMs);
  assert.deepEqual(later.pump,{ atMs:later.rightMs,field:"saved.closes_at",
    attemptId:later.attemptId,claimGen:1,status:"adapter" });
  assert.deepEqual(b.relations[2].possible,["before"]);
  assert.deepEqual(await print(b.machine,101,2100),[2101,[[2100,2101]],0,"Sent"]);
  assert.deepEqual(c.relations[0].possible,["before","at"]);
  const tie = c.relations[0].examples.at;
  assert.equal(tie.atMs,tie.safeUntilMs);
  assert.deepEqual(tie.pump,{ atMs:tie.atMs,attemptId:tie.attemptId,claimGen:1,status:"expired" });
  assert.deepEqual(await print(c.machine,2100,2100),[2100,[],1,"Closed"]);
  assert.deepEqual(cutoffChanges(a.r,a.r),[]);
  assert.deepEqual(cutoffChanges(a.r,b.r).map(x => [x.basis,x.left]),[["SQLite","safe_until"]]);
  assert.deepEqual(cutoffChanges(a.r,c.r).map(x => [x.basis,x.left]),[["SQLite","now"]]);
});

test("a blocked path, an opaque date and a stale source cannot supply a proof",async t => {
  const blocked = await check(t,lease.replace("now >= end","now >= now"));
  assert.equal(blocked.r.status,"no-replay");
  assert.equal(blocked.relations[0].status,"open");
  const opaque = await check(t,lease.replace("safe_until: end",'safe_until: if "a" + "b" == "ab" { end } else { now }'));
  assert.ok(opaque.relations[1].examples.at);
  assert.equal(opaque.relations[1].status,"open");
  assert.equal((await issueCutoffs(gamma,opaque.file,blocked.r.program.digest)).status,"unverified");
});

test("a changed persisted cutoff contradicts the real queue comparison",async t => {
  const { file } = fixture(t,lease);
  const { dispatchEvent } = SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(...args) {
    const result = dispatchEvent.apply(this,args);
    this.db.exec("UPDATE outbox SET safe_until_ms=safe_until_ms+1");
    return result;
  });
  const r = await issueCutoffs(gamma,file);
  assert.equal(r.status,"disagreement");
  assert.equal(r.disagreement.stored.safe_until_ms,r.disagreement.safeUntilMs+1);
});

test("late concurrent replies can queue an expired request despite a shorter adapter timeout",async t => {
  const concurrent = inclusive.replace("closes_at: Limit","closes_at: Limit, ready: Bool")
    .replace("external Press {",`external Press {
  send readonly inspect(timeout: Duration) -> Dry | TimedOut lanes(front,back)`)
    .replace("init() => enter Open(Window { closes_at: now + 2s })",`init() => {
    send Press.inspect.front(timeout: 1s)
    send Press.inspect.back(timeout: 1s)
    enter Open(Window { closes_at: now + 2s, ready: false })
  }`)
    .replace("state Open(w) {\n    on Print => {",`state Open(w) after 2s => Alarm {
    ignore Print
    on Alarm => enter Closed
    on Press.inspect.front::TimedOut => enter Closed
    on Press.inspect.back::TimedOut => enter Closed
    on Press.inspect.front::Dry => stay Open(w with { ready: true })
    on Press.inspect.back::Dry => {`)
    .replace("if now > end","if !w.ready || now > end");
  const { r,relations } = await check(t,concurrent);
  const at = relations[0].examples.at;
  const [start,front,back] = r.traces[at.trace];
  assert.equal(front.event.kind,"Press.inspect.front::Dry");
  assert.equal(back.event.kind,"Press.inspect.back::Dry");
  assert.equal(front.atMs,front.claimAtMs);
  assert.ok(front.claimAtMs > start.atMs && front.atMs <= back.atMs && back.atMs-front.claimAtMs < 1000);
  assert.equal(back.atMs-start.atMs,2000);
  assert.equal(at.safeUntilMs,back.atMs);
  assert.deepEqual(at.pump,{ atMs:back.atMs,attemptId:3,claimGen:1,status:"expired" });
  const fixed = await check(t,concurrent.replace("now > end","now >= end"));
  assert.deepEqual(fixed.relations[0].possible,["before"]);
});

test("timer retries keep the original payout date, a zero duration expires on scheduler init",async t => {
  const payout = await check(t,stripped("04-bench/exp2-payout/payout.gamma"),{
    "approval.gamma":stripped("04-bench/exp2-payout/approval.gamma"),
  });
  const retry = payout.r.sends.find(r => r.event === "RetryNow").relations;
  assert.deepEqual(retry.map(x => x.possible),[["before"],["at"],["before"]]);
  const e = retry[1].examples.at;
  assert.equal(e.claimedAtMs,e.atMs);
  const approve = payout.r.traces[e.trace].find(x => x.event?.kind === "Approve");
  assert.equal(e.safeUntilMs,approve.atMs+6*86400000);
  const scheduler = await check(t,stripped("04-bench/exp1-scheduler/scheduler.gamma"));
  const init = scheduler.r.sends.find(r => !r.event).relations[0].examples.at;
  assert.deepEqual(scheduler.r.traces[init.trace][0].init.safeWindowMs,{ tag:"Some",value:0 });
  assert.equal(init.atMs,init.safeUntilMs);
});

test("review shows a later cutoff without assigning a policy or changing a single-file verdict",t => {
  const { dir,file } = fixture(t,lease);
  writeFileSync(join(dir,"changed.gamma"),reset);
  const one = invoke(dir,gamma,["review","changed.gamma"]);
  assert.equal(one.status,0,one.stdout);
  assert.match(one.stdout,/test adapter called at saved.closes_at/);
  assert.match(one.stdout,/SQLite safe_until \d+ ms after saved.closes_at/);
  const both = invoke(dir,gamma,["review",file,"changed.gamma","--out","proof"]);
  const report = JSON.parse(readFileSync(join(dir,"proof/report.json")));
  assert.ok(report.changes.some(c => c.kind === "issue-cutoff" && c.basis === "SQLite"));
  for (const name of ["current","previous"]) {
    const c = report.evidence[name + "Cutoffs"];
    assert.equal(c.program.digest,report.evidence[name+"Induction"].digest);
    assert.equal(hash(readFileSync(join(dir,"proof",name,c.proof.file))),c.proof.digest);
  }
});

test("the second issue of the same operation can already be past its cutoff",async t => {
  const two = lease.replace('enter Submitted',`send Press.print("copy",timeout: 1s,safe_until: end - 2ms)
        enter Submitted`);
  const { relations,r,machine } = await check(t,two);
  assert.equal(r.sends.length,1);
  assert.equal(r.sends[0].lines.length,2);
  assert.deepEqual(relations[0].possible,["before","at","after"]);
  const past = relations[0].examples.after;
  assert.equal(past.attemptId,2);
  assert.equal(past.pump,undefined);
  assert.equal(past.atMs,past.safeUntilMs+1);
  assert.equal(relations[1].examples.before.attemptId,2);
  assert.equal(relations[1].examples.at.attemptId,1);
  let now = 100;
  const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"both",nowMs:() => now });
  try {
    const runner = createRunner(machine,db,{});
    runner.create("job",{});
    now = 2099;
    runner.dispatch("job",{ kind:"Print" });
    assert.deepEqual(db.db.prepare("SELECT safe_until_ms FROM outbox ORDER BY attempt_id").all().map(x => x.safe_until_ms),
      [2100,2098]);
  } finally { db.close(); }
});

test("a later handoff needs the original payload, attempt and persisted lease",async t => {
  const { file } = fixture(t,reset);
  const { claimPendingOutbox } = SqliteGammaStore.prototype;
  for (const mutation of ["payload","lease"]) {
    const mock = t.mock.method(SqliteGammaStore.prototype,"claimPendingOutbox",function(...args) {
      const claims = claimPendingOutbox.apply(this,args);
      if (mutation === "payload") claims[0].payload.page = "changed";
      else this.db.exec("UPDATE outbox SET lease_until_ms=lease_until_ms+1");
      return claims;
    });
    const r = await issueCutoffs(gamma,file);
    mock.mock.restore();
    assert.equal(r.status,"disagreement");
    const { actual,before,after } = r.disagreement;
    assert.equal(before.attempt_id,actual[0].attemptId);
    assert.equal(after.claim_gen,actual[0].claimGen);
    if (mutation === "payload") assert.notDeepEqual(JSON.parse(before.payload_json),actual[0].payload);
    else assert.equal(after.lease_until_ms,actual[0].atMs+30001);
  }
});

test("a fresh dispatch window can hide an eligibility change at the saved instant",async t => {
  const a = await check(t,reset), b = await check(t,reset.replace("now >= end","now > end"));
  assert.deepEqual(a.relations[0].possible,["before"]);
  assert.deepEqual(b.relations[0].possible,["before"]);
  const changes = cutoffChanges(a.r,b.r);
  assert.deepEqual(changes.map(c => [c.left,c.right,c.basis]),[["now","saved.closes_at","SQLite"]]);
  assert.match(changes[0].text,/queued at saved.closes_at/);
  assert.deepEqual(await print(a.machine,2100,2100),[undefined,[],0,"Closed"]);
  assert.deepEqual(await print(b.machine,2100,2100),[4100,[[2100,4100]],0,"Sent"]);
});
