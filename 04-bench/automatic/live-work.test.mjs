import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { liveCertificate, liveWork, missingWork, printLiveWork } from "../../compiler/bin/model/live-work.mjs";
import { program } from "../../compiler/bin/model/compare.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-live-work-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"app.gamma");
  const write = (name,text) => writeFileSync(join(dir,name),text);
  async function run(source) {
    write("app.gamma",source);
    const p = await program(gamma,file);
    const plan = inductionPlan(gamma,file);
    const proof = liveWork(gamma,p);
    assert.equal(proof.status,"proved",proof.error);
    assert.equal(proof.proof.digest,hash(liveCertificate(p,plan,proof.rows)));
    let now = 0;
    const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"live",nowMs:() => now });
    t.after(() => db.close());
    return { p, plan, proof, db, m:p.machine, advance:n => { now += n; }, ranking:() => sourceFacts(gamma,file).ranking };
  }
  return { write, run };
}

const alarm = `module Bell
version 1
states v1 { Waiting terminal Closed }
machine Bell {
  init() => enter Waiting
  state Waiting after 1ms => Ring {
    on Ring => stay Waiting
  }
}`;

test("a finite handler count with one spent alarm leaves a real wait, while re-entry renews the alarm", async t => {
  const { run } = setup(t);
  for (const renew of [false,true]) {
    const { p, plan, proof, db, m, advance, ranking } =
      await run(renew ? alarm.replace("stay Waiting","enter Waiting") : alarm);
    const rank = ranking();
    assert.equal(rank.sufficient,renew ? null : "protocol");
    assert.equal(proof.coverage,renew ? "active" : "open");
    if (!renew) assert.throws(() => liveCertificate(p,plan,proof.rows.filter(r => r.live.length)), /not preserved/);
    db.createInstance(m,"job",{});
    advance(1);
    const [{ timerId }] = db.findDueTimers("job",1);
    db.dispatchEvent(m,"job",{ kind:"Ring",timerId });
    advance(1);
    assert.equal(db.findDueTimers("job",2).length,Number(renew));
  }
});

test("a stay preserves the other real claim. Same-state re-entry cancels it", async t => {
  const { run } = setup(t);
  const pair = stripped("04-bench/exp7-pi/driver/parallel.gamma");
  for (const enter of [false,true]) {
    const { proof,db,m,ranking } = await run(enter ? pair.replace("stay Waiting","enter Waiting") : pair);
    assert.equal(proof.coverage,enter ? "open" : "active");
    if (!enter) assert.deepEqual(proof.delivery.choices,[["Api.fast","Api.next"]]);
    assert.equal(ranking().sufficient,"protocol");
    db.createInstance(m,"pair",{});
    const pending = db.claimPendingOutbox("pair",0,m.protocol.command);
    const reply = op => {
      const { attemptId,claimGen } = pending.find(c => c.kind === op);
      return db.dispatchEvent(m,"pair",{ kind:op + "::Ready",attemptId,claimGen });
    };
    assert.equal(reply("Api.slow").state.tag,"Waiting");
    assert.equal(reply("Api.fast").accepted,!enter);
    assert.equal(db.claimPendingOutbox("pair",0,m.protocol.command).length,Number(!enter));
  }
});

const read = `module Scan
version 1
external Probe { send readonly scan(timeout: Duration) -> Read(Nat) | TimedOut }
states v1 { Searching terminal Done(Nat) }
machine Scan uses Probe {
  init() => { send Probe.scan(timeout: 1s) enter Searching }
  state Searching {
    on Probe.scan::Read(n) => enter Done(n + 1)
    on Probe.scan::TimedOut => enter Done(0)
  }
}`;

test("a valid answer can still fail to commit and one ignored answer removes the progress premise", async t => {
  const { run } = setup(t);
  const { m, db, proof, ranking } = await run(read);
  assert.equal(proof.coverage,"active");
  const lines = [];
  printLiveWork(proof,ranking(),s => lines.push(s));
  assert.match(lines.join("\n"),/Every request on Probe.scan eventually gets a reply whose handler commits.*terminal tag/s);
  db.createInstance(m,"scan",{});
  const [{ attemptId,claimGen }] = db.claimPendingOutbox("scan",0,m.protocol.command);
  const answer = payload => db.dispatchEvent(m,"scan",{ kind:"Probe.scan::Read",attemptId,claimGen,payload });
  assert.throws(() => answer(Number.MAX_SAFE_INTEGER),/arithmet|range|overflow|safe/i);
  assert.equal(answer(3).state.tag,"Done");
  const other = await run(read.replace("on Probe.scan::TimedOut => enter Done(0)","ignore Probe.scan::TimedOut"));
  assert.equal(other.proof.coverage,"open");
  other.db.createInstance(other.m,"ignore",{});
  const [cmd] = other.db.claimPendingOutbox("ignore",0,other.m.protocol.command);
  const ignored = other.db.dispatchEvent(other.m,"ignore",{ kind:"Probe.scan::TimedOut",
    attemptId:cmd.attemptId,claimGen:cmd.claimGen });
  assert.equal(ignored.state.tag,"Searching");
  assert.equal(other.db.claimPendingOutbox("ignore",0,other.m.protocol.command).length,0);
});

test("guarded sends in real parallel payout cover each remaining handle", async t => {
  const { run, write } = setup(t);
  write("approval.gamma",stripped("04-bench/exp2-payout/approval.gamma"));
  const { p, plan, proof } = await run(stripped("04-bench/exp2-payout/payout.gamma"));
  assert.equal(proof.coverage,"active");
  assert.equal(proof.delivery.choices.length,2);
  assert.ok(proof.delivery.choices.some(a => a.includes("after CheckTimedOut") && !a.includes("Checks.run_budget")));
  assert.ok(proof.delivery.choices.some(a => a.includes("Checks.run_budget") && !a.includes("after CheckTimedOut")));
  const drains = proof.rows.filter(r => r.tag === "Draining");
  assert.equal(drains.length,3);
  for (const r of drains) {
    for (const op of ["budget","compliance"]) {
      assert.equal(r.live.includes("Checks.cancel_" + op),r.flags["saved." + op + ".#isSome"]);
    }
  }
  const live = drains.find(x => x.live.length === 2);
  assert.throws(() => liveCertificate(p,plan,proof.rows.filter(r => r !== live)), /not preserved/);
  const frame = { state:{ tag:"Draining", value:{ budget:{tag:"Some"}, compliance:{tag:"Some"} } },
    pending:live.live.map(kind => ({ kind })), timers:[] };
  const step = { frame, observation:{ done:false } };
  assert.equal(missingWork(proof,step,{}),undefined);
  frame.pending.pop();
  assert.equal(missingWork(proof,step,{}).check,"live work");
});

test("either a live timer or a remote reply suffices for the deadline driver", async t => {
  const { run } = setup(t);
  const { proof } = await run(stripped("04-bench/exp7-pi/driver/deadline.gamma"));
  assert.deepEqual(proof.delivery,{ choices:[["after Alarm"],["Api.fetch"]], complete:true });
});

test("a named wait says which caller has a handler and includes no promise that it arrives", async t => {
  const { run } = setup(t);
  const { proof } = await run(stripped("04-bench/exp2-payout/intro/review.gamma"));
  assert.equal(proof.coverage,"caller");
  assert.deepEqual(proof.gaps,[{ tag:"NeedsReview",callers:["Recheck"] }]);
});

test("ordinary review archives the nonterminal closure check with both delivery choices",t=>{
  const dir = mkdtempSync(join(tmpdir(),"gamma-closure-"));
  t.after(()=>rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"wait.gamma"), out = join(dir,"review");
  writeFileSync(file,stripped("04-bench/exp7-pi/driver/deadline.gamma"));
  const {stdout} = invoke(dir,gamma,["review",file,"--out",out]);
  assert.match(stdout,/either condition/);
  assert.match(stdout,/Each timer named Alarm eventually fires/);
  const r = JSON.parse(readFileSync(join(out,"report.json"))).evidence.currentExecutions;
  assert.equal(r.status,"sampled");
  const work = r.liveWork;
  assert.equal(work.status,"proved",work.error);
  assert.equal(work.digest,r.program.digest);
  assert.ok(r.explored.liveWork);
  const input = readFileSync(join(out,"current",work.proof.file));
  assert.equal(hash(input),work.proof.digest);
  const z3 = spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8"});
  assert.equal(z3.status,0,z3.stderr);
  assert.equal(z3.stdout.trim(),"unsat");
});

test("two alternative services cannot be printed as one joint obligation",()=>{
  const lines = [];
  printLiveWork({status:"proved",rows:[{}],gaps:[],delivery:{choices:[["R.one"],["R.two"]]}},null,
    s=>lines.push(s));
  assert.match(lines.join("\n"),/request on R.one eventually.*Alternative sets/s);
  assert.doesNotMatch(lines.join("\n"),/R.one, R.two/);
});

test("a changed firing guard cannot certify the original set of live requests",async t=>{
  const {p,plan,proof}=await setup(t).run(alarm);
  const other=structuredClone(plan);
  other.handlers.find(h=>h.event==="Ring").domain="false";
  assert.throws(()=>liveCertificate(p,other,proof.rows),/Decision coverage mismatch/);
  assert.equal(hash(liveCertificate(p,plan,proof.rows)),proof.proof.digest);
});
