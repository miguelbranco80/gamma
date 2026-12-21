import assert from "node:assert/strict";
import { execFileSync,spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { checkedInductionPlan,inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { proveLoss } from "../../compiler/bin/model/loss-proof.mjs";
import { checkBodies } from "../../compiler/bin/model/recovery-bodies.mjs";
import { observeLoss } from "../../compiler/bin/model/loss-samples.mjs";
import { printAfterLoss } from "../../compiler/bin/model/loss-review.mjs";
import { invoke, stripped } from "./bare.mjs";
import { gamma } from "./recovery-fixture.mjs";

const app = stripped("04-bench/automatic/observatory.gamma");
const inspect = "Camera.inspect(t.stamp,";
const retry = "Camera.expose(t.stamp,";
const otherRead = app.replace(inspect,"Camera.inspect(fallback,");
const otherWrite = app.replace(retry,"Camera.expose(fallback,");

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-loss-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
}

function trial(t,source) {
  const dir = scratch(t), file = join(dir,"subject.gamma");
  writeFileSync(file,source);
  const prove = () => proveLoss(inductionPlan(gamma,file));
  function run(args) {
    const call = invoke(dir,gamma,args);
    assert.equal(call.status,0,call.stderr + call.stdout.slice(-350));
    return JSON.parse(call.stdout);
  }
  function sample() {
    const proof = prove(), recovery = run(["recover",file,"--json"]);
    observeLoss(proof,recovery);
    assert.equal(proof.status,"analyzed");
    return {proof,recovery};
  }
  return {dir,file,prove,run,sample};
}

const field = (row,name) => row.fields.find(f => f.name === name);
const select = (proof,op,direct=false) => proof.rows.find(r => r.operation === op && r.direct === direct);
const links = (proof,op,key,direct) => field(select(proof,op,direct),key).equal.map(x=>x.from);

test("one remembered exposure across another service, a timer and any number of loops", t => {
  const {file,dir,run} = trial(t,app);
  const result = run(["review",file,"--recover","--json","--out","review"]);
  const {afterLoss:p,recovery} = result.evidence;
  assert.equal(p.status,"analyzed");
  assert.deepEqual(links(p,"Camera.inspect","ticket"),["plate"]);
  assert.deepEqual(links(p,"Camera.expose","plate"),["plate"]);
  assert.deepEqual(links(p,"Camera.expose","band"),["band"]);
  const script = join(dir,"review/current/after-loss.smt2");
  assert.equal(hash(readFileSync(script)),p.proof.digest);
  const cert = spawnSync("z3",[script],{encoding:"utf8",timeout:10000});
  assert.equal(cert.status,0,cert.stderr);
  assert.deepEqual(cert.stdout.trim().split(/\r?\n/),["sat","unsat"]);

  const {caseIndex,outcomeIndex,stepIndex,lossIndex,issueIndex} = select(p,"Camera.expose").sample;
  const c = recovery.cases[caseIndex], o = c.recovery.outcomes[outcomeIndex];
  assert.equal(c.cut,"after-write");
  assert.deepEqual(c.interrupted.payload,{plate:"serial-1",band:"hue-1"});
  assert.deepEqual(o.trace[lossIndex].replyTo,{attemptId:1,claimGen:1});
  assert.equal(o.trace[issueIndex].issued[0].attemptId,4);
  assert.equal(o.trace[stepIndex].atMs,3000);
  assert.deepEqual(o.trace.slice(0,stepIndex+1).map(s=>s.event??s.send),[
    "Camera.expose::UncertainCrash","Mount.align","Mount.align::Ready","Wake",
    "Camera.inspect","Camera.inspect::Empty","Camera.expose",
  ]);
  assert.deepEqual(o.trace[stepIndex].payload,c.interrupted.payload);
  assert.deepEqual(o.writes.map(r=>[r.ordinary,r.idempotent]),[[2,1]]);

  // Change the recorded generated argument and the matching handoff.
  // The body audit alone cannot see this. The source certificate can.
  const edited = structuredClone(recovery), steps = edited.cases[caseIndex].recovery.outcomes[outcomeIndex].trace;
  steps[3].issued[0].payload.ticket = "another";
  steps[4].payload.ticket = "another";
  const fresh = () => ({...p,rows:p.rows.map(({sample,...r})=>r)});
  const conflict = fresh();
  observeLoss(conflict,edited);
  assert.equal(conflict.status,"disagreement");
  assert.equal(conflict.samples.contradiction.field,"ticket");
  assert.equal(conflict.samples.contradiction.value,"another");
  for (const mutate of [m => m.claimGen++, m => m.attemptId++]) {
    const wrong = structuredClone(recovery), test = fresh();
    for (const branch of wrong.cases[caseIndex].recovery.outcomes) mutate(branch.trace[lossIndex].replyTo);
    observeLoss(test,wrong);
    assert.equal(test.samples.observations,0);
    assert.ok(test.samples.unmatchedLoss);
  }
  assert.throws(()=>observeLoss(fresh(),{...recovery,compiled:"other"}),/different builds/);
});

test("neither changed lookup nor changed write requires guessing a key", t => {
  for (const [source,op,name] of [[otherRead,"Camera.inspect","ticket"],[otherWrite,"Camera.expose","plate"]]) {
    const {proof,recovery} = trial(t,source).sample();
    assert.deepEqual(links(proof,op,name),[]);
    const {sample} = select(proof,op);
    assert.equal(sample.bodyChanged,op === "Camera.expose" ? true : undefined);
    assert.equal(sample.unmatched[0].field,name);
    assert.equal(sample.unmatched[0].value,"fallback-1");
    const text = [];
    printAfterLoss(proof,recovery,false,(...parts)=>text.push(parts.join(" ")));
    assert.match(text.join("\n"),/fallback-1/);
    assert.match(text.join("\n"),/serial-1/);
    assert.match(text.join("\n"),/Mount\.align::Ready → Wake/);
    assert.match(text.join("\n"),op === "Camera.expose" ? /Changed on restart/ : /Is that intended\?/);
  }
  // Borrowing another field can yield a provable equality. Only the
  // owner knows whether this is the right field for this operation.
  const swap = trial(t,app.replace(inspect,"Camera.inspect(t.hue,")).prove();
  assert.deepEqual(links(swap,"Camera.inspect","ticket"),["band"]);
});

test("one matching example is insufficient, including changes while a write is in flight", t => {
  const constant = trial(t,app.replace(inspect,'Camera.inspect("serial-1",')).sample();
  assert.deepEqual(links(constant.proof,"Camera.inspect","ticket"),[]);
  assert.deepEqual(select(constant.proof,"Camera.inspect").sample.unmatched,[]);
  const changed = app.replace("    ignore Begin","    on Begin(b) => stay Exposing(t with { stamp: b.serial })");
  const p = trial(t,changed).prove();
  assert.deepEqual(links(p,"Camera.inspect","ticket"),[]);
  assert.deepEqual(links(p,"Camera.expose","plate"),[]);
  assert.deepEqual(links(p,"Camera.expose","band"),["band"]);
});

test("keep the waiting outcome, then accept one new caller in independent restart trials",t=>{
  const source = stripped("04-bench/exp2-payout/intro/review.gamma")
    .replace("on Recheck => {\n      send Bank.lookup(id,", 'on Recheck => {\n      send Bank.lookup("outside",');
  const {proof,recovery} = trial(t,source).sample();
  assert.deepEqual(links(proof,"Bank.lookup","id",true),["id"]);
  assert.deepEqual(links(proof,"Bank.lookup","id"),[]);
  const {caseIndex,outcomeIndex,stepIndex,unmatched} = select(proof,"Bank.lookup").sample;
  const {outcomes,resumedPrefixes} = recovery.cases[caseIndex].recovery;
  assert.ok(resumedPrefixes > 0 && resumedPrefixes <= recovery.bounds.resumePrefixes);
  assert.ok(outcomes.some(o => o.reason === "waiting" && !o.resumed));
  const o = outcomes[outcomeIndex];
  assert.equal(o.resumed,true);
  assert.equal(o.trace[stepIndex-2].input.eventId,"input-resume");
  assert.equal(o.trace[stepIndex-1].event,"Recheck");
  assert.equal(unmatched[0].value,"outside");
});

// An independent camera. Its lookup really reads its durable log under
// an explicit key. It never consumes a generated replay or sample reply.
async function expose(t, source, adapter = {}) {
  const {dir,file} = trial(t,source);
  const {bindings:{observatoryMachine:m}} = await compile(gamma,file);
  let now = 0;
  const sent = [], read = [];
  function boot(bootId) {
    const store = new SqliteGammaStore({dbPath:join(dir,"process.sqlite"),bootId,nowMs:()=>now});
    const camera = new DatabaseSync(join(dir,"camera.sqlite"));
    camera.exec("CREATE TABLE IF NOT EXISTS images(plate TEXT NOT NULL, band TEXT NOT NULL)");
    const runner = createRunner(m,store,{
      execEmit:assert.fail,
      async execSend({kind,payload}) {
        if (kind === "Mount.align") return {tag:"Ready"};
        if (kind === "Camera.inspect") {
          read.push(payload.ticket);
          const key = adapter.read?.(payload) ?? payload.ticket;
          const match = camera.prepare("SELECT 1 FROM images WHERE plate=?").get(key);
          return {tag:match ? "Present" : "Empty"};
        }
        assert.equal(kind,"Camera.expose");
        sent.push(payload.plate);
        const plate = adapter.store?.(payload) ?? payload.plate;
        camera.prepare("INSERT INTO images VALUES (?,?)").run(plate,payload.band);
        if (bootId === "first") throw Error("reply lost");
        return {tag:"Recorded"};
      },
    });
    return {runner,camera,close() {store.close();camera.close();}};
  }
  const first = boot("first");
  try {
    first.runner.create("observation",{hue:"infrared",fallback:"F"});
    first.runner.dispatch("observation",{kind:"Begin",eventId:"start",payload:{serial:"X"}});
    await assert.rejects(first.runner.pump("observation"),/reply lost/);
    assert.equal(first.runner.getState("observation").state.tag,"Exposing");
  } finally {first.close();}
  const second = boot("second");
  try {
    await second.runner.pumpUntilQuiescent("observation");
    assert.equal(second.runner.getState("observation").state.tag,"Cooling");
    assert.deepEqual(read,[]);
    now = 3000;
    await second.runner.pumpUntilQuiescent("observation");
    assert.equal(second.runner.getState("observation").state.tag,"Finished");
    const images = second.camera.prepare("SELECT plate FROM images ORDER BY rowid").all().map(r=>r.plate);
    return {read,sent,images};
  } finally {second.close();}
}

test("a real lookup distinguishes a wrong question, wrong retry and dishonest adapter", async t => {
  assert.deepEqual(await expose(t,app),{read:["X"],sent:["X"],images:["X"]});
  assert.deepEqual(await expose(t,otherRead),{read:["F"],sent:["X","X"],images:["X","X"]});
  const both = otherRead.replace(retry,"Camera.expose(fallback,");
  assert.deepEqual(await expose(t,both),{read:["F"],sent:["X","F"],images:["X","F"]});
  // The very same proved program can get the wrong outcome. The checker
  // has no access to the provider's table or actual query.
  assert.deepEqual(await expose(t,app,{read:()=>"Y"}),{read:["X"],sent:["X","X"],images:["X","X"]});
  assert.deepEqual(await expose(t,app,{store:p=>p.band}),
    {read:["X"],sent:["X","X"],images:["infrared","infrared"]});
});

test("two in-flight writes do not identify which exposure a read is about",t=>{
  const line = "send Camera.expose(b.serial, hue, timeout: 2s)";
  const work = trial(t,app.replace(line,line + "\n      send Camera.expose(fallback, hue, timeout: 2s)"));
  const {proof,recovery} = work.sample();
  assert.deepEqual(links(proof,"Camera.inspect","ticket"),[]);
  assert.deepEqual(links(proof,"Camera.expose","plate"),[]);
  assert.deepEqual(links(proof,"Camera.expose","band"),["band"]);
  assert.ok(proof.samples.skippedConcurrent.length);
  assert.equal(proof.samples.observations,0);

  const {matchedCases,cancelled,observations} = proof.samples.concurrent;
  assert.ok(observations > 0);
  const ids = cases => cases.map(i=>recovery.cases[i].interrupted.attemptId);
  assert.deepEqual(ids(matchedCases),[1]);
  assert.deepEqual(ids(cancelled),[2]);
  const text = [];
  printAfterLoss(proof,recovery,false,(...args)=>text.push(args.join(" ")));
  assert.ok(text.some(s=>s.includes("Other work was outstanding")));
  assert.ok(text.some(s=>s.includes("matching crash histories 1")));
  assert.ok(text.some(s=>s.includes("cancellations without reply 1")));
  assert.equal(text.some(s=>s.includes("Restart after #2")),false);
  const read = select(proof,"Camera.inspect");
  assert.equal(read.sample,undefined);
  const {caseIndex,outcomeIndex,stepIndex,lossIndex} = read.concurrentSample;
  const c = recovery.cases[caseIndex], trace = c.recovery.outcomes[outcomeIndex].trace;
  assert.equal(c.interrupted.attemptId,1);
  assert.deepEqual(trace[lossIndex].replyTo,{attemptId:1,claimGen:1});
  assert.equal(trace[stepIndex].payload.ticket,c.interrupted.payload.plate);
  // Moving the reply to a different outstanding exposure cannot keep
  // the evidence, even when it has the right operation and generation.
  for (const mutate of [
    o=>o.trace[lossIndex].replyTo.attemptId++,
    o=>o.interruptedRow.claimGen++,
    o=>o.interruptedRow.status="Cancelled",
  ]) {
    const bad = structuredClone(recovery);
    mutate(bad.cases[caseIndex].recovery.outcomes[outcomeIndex]);
    assert.throws(()=>observeLoss(work.prove(),bad),/overlapping/);
  }
  // Agreeing generated arguments and adapter traffic still have to
  // agree with the proof, including in the presence of a second job.
  const later = select(proof,"Camera.expose").concurrentSample;
  const mixed = structuredClone(recovery);
  const branch = mixed.cases[later.caseIndex].recovery.outcomes[later.outcomeIndex];
  const old = branch.trace[later.stepIndex].payload;
  const record = branch.writes.find(r=>r.payload.plate===old.plate);
  assert.equal(record.ordinary,2);
  record.ordinary--;
  const changed = {...old,band:"changed"};
  branch.trace[later.stepIndex].payload = changed;
  branch.trace[later.stepIndex].repeat = false;
  branch.trace[later.issueIndex].issued[0].payload = changed;
  branch.writes.push({...record,payload:changed});
  // A different body also changes the number of distinct receipts.
  mixed.bodies = checkBodies(mixed.cases);
  assert.equal(mixed.bodies.status,"sampled");
  const disagreement = work.prove();
  observeLoss(disagreement,mixed);
  assert.equal(disagreement.status,"disagreement");
  assert.equal(disagreement.samples.contradiction.field,"band");
});

test("Payout retains the approval, amount and joined key across the lookup and retry alarm", t => {
  const file = "04-bench/exp2-payout/payout.gamma";
  const repo = trial(t,stripped(file));
  writeFileSync(join(repo.dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  const {proof,recovery} = repo.sample();
  const r = select(proof,"Bank.bank_payout");
  assert.deepEqual(r.fields.map(f=>[f.name,f.equal[0]?.from,f.equal[0]?.via]),[
    ["amount","amount","induction"], ["key","key","induction"],
    ["token.approver","token.approver","induction"], ["token.epoch","token.epoch","induction"],
    ["token.req","token.req","induction"],
  ]);
  // Remove the separate same-expression shortcut. The key must now
  // survive the loss, both lookups and the retry as a saved value.
  const stale=inductionPlan(gamma,repo.file);
  stale.exchangeTerms.all=[];
  assert.throws(()=>proveLoss(stale,repo.dir),/Decision coverage mismatch/);
  const raw=JSON.parse(execFileSync(gamma,["__induction-plan",repo.file],{encoding:"utf8"}));
  raw.exchangeTerms.all=[];
  const carried=proveLoss(checkedInductionPlan(raw,stale.digest),repo.dir);
  const bank=carried.rows.filter(item=>item.write==="Bank.bank_payout");
  assert.deepEqual(bank.map(item=>[item.operation,item.direct]),[
    ["Bank.bank_lookup",true],["Bank.bank_payout",false],["Bank.bank_lookup",false],
  ]);
  for (const item of bank) assert.deepEqual(field(item,"key").equal,[{from:"key",via:"induction"}]);
  const replay=invoke(repo.dir,"z3",[carried.proof.file]);
  assert.equal(replay.status,0);
  assert.deepEqual(replay.stdout.trim().split(/\s+/),["sat","unsat"]);
  const {caseIndex,outcomeIndex,stepIndex} = r.sample;
  const c = recovery.cases[caseIndex], o = c.recovery.outcomes[outcomeIndex];
  assert.equal(c.interrupted.attemptId,3);
  assert.deepEqual(proof.samples.concurrent.matchedCases.map(i=>recovery.cases[i].interrupted.kind).sort(),
    ["Checks.cancel_budget","Checks.cancel_compliance"]);
  const concurrent = proof.rows.filter(r=>r.concurrentSample);
  assert.deepEqual(concurrent.map(r=>[r.operation,r.direct]).sort(),[
    ["Checks.cancel_budget",false],["Checks.cancel_budget",true],
    ["Checks.cancel_compliance",false],["Checks.cancel_compliance",true],
  ]);
  for (const row of concurrent) {
    const {caseIndex,lossIndex,outcomeIndex,stepIndex} = row.concurrentSample;
    const branch = recovery.cases[caseIndex], steps = branch.recovery.outcomes[outcomeIndex].trace;
    const ids = [branch.interrupted.attemptId,steps[lossIndex].replyTo.attemptId,steps[stepIndex].attemptId];
    const budget = row.operation === "Checks.cancel_budget";
    if (row.direct) assert.deepEqual(ids,budget ? [3,3,5] : [4,4,6]);
    else {
      assert.deepEqual(ids,budget ? [3,3,7] : [4,4,7]);
      assert.ok(steps.slice(0,stepIndex).some(s=>s.event===row.operation+"::TimedOut" &&
        s.replyTo.attemptId===(budget ? 5 : 6)));
    }
  }
  assert.deepEqual(o.trace.slice(0,stepIndex).flatMap(s=>s.event??[]),
    ["Bank.bank_payout::UncertainCrash","Bank.bank_lookup::NotFound","RetryNow"]);
  assert.equal(o.trace[stepIndex].atMs,5000);
  assert.deepEqual(o.trace[stepIndex].payload,c.interrupted.payload);
  const altered = stripped(file).replace("p.token, amount, p.key,", "p.token, amount, req,");
  writeFileSync(repo.file,altered);
  assert.deepEqual(links(repo.prove(),"Bank.bank_payout","key"),[]);
});

// Two real callers and one Writer. A local answer and the next lookup
// occur in the very same decision. The remembered edit cannot survive it.
test("Indexer keeps the edit only up to its next local reply",async t=>{
  const source = name => stripped("04-bench/exp5-publish/"+name+".gamma");
  const {dir,file,prove} = trial(t,source("indexer"));
  const caller = join(dir,"publish.gamma");
  writeFileSync(caller,source("publish"));
  writeFileSync(join(dir,"protocol.gamma"),source("protocol"));
  const p = prove();
  for (const op of ["Repository.find","Repository.current","Repository.apply"]) {
    const row = select(p,op);
    for (const k of ["edit.operation","edit.channel","edit.base","edit.blob"]) {
      assert.deepEqual(field(row,k).equal,[]);
      assert.deepEqual(field(row,k).beforeReply,[{from:k,via:"induction"}]);
    }
  }
  assert.equal(field(select(p,"Repository.apply"),"observed").beforeReply,undefined);
  const {bindings:{publishMachine:task}} = await compile(gamma,caller);
  const {bindings:{indexerMachine:writer}} = await compile(gamma,file);
  const log = [], saved = new Map();
  function boot(id) {
    const store = new SqliteGammaStore({dbPath:join(dir,"batch.sqlite"),bootId:id,nowMs:()=>0});
    const pair = store.linkWriter(task,writer,(subject,result)=>{
      assert.deepEqual(subject,result.change);
      assert.deepEqual(result,saved.get(subject.operation));
      log.push("reply "+subject.operation);
      return true;
    });
    const effects = {execEmit:assert.fail, async execSend({kind,payload}) {
      if (kind === "Objects.inspect") return {tag:"Present",value:payload.blob};
      const {edit:change} = payload;
      log.push(kind+" "+change.operation);
      if (kind === "Repository.current") return {tag:"Head",value:change.base};
      if (kind === "Repository.find") return {tag:"Known",value:saved.get(change.operation)};
      assert.equal(kind,"Repository.apply");
      saved.set(change.operation,{change,previous:change.base,accepted:true,revision:change.blob});
      if (id === "first") throw Error("reply lost");
      return {tag:"Stored"};
    }};
    return {store,pair,start:createRunner(task,store,effects),work:createRunner(writer,store,effects)};
  }
  const a = boot("first");
  let batch;
  try {
    for (const operation of ["A","B"]) {
      a.start.create(operation,{operation,channel:"docs",base:"old",blob:"new-"+operation});
      await a.start.pumpUntilQuiescent(operation);
    }
    batch = a.pair.flush();
    await assert.rejects(a.work.pumpUntilQuiescent(batch),/reply lost/);
  } finally {a.store.close();}
  const b = boot("second");
  try {
    await b.work.pumpUntilQuiescent(batch);
    assert.deepEqual(log,["Repository.current A","Repository.apply A","Repository.find A","reply A",
      "Repository.current B","Repository.apply B","Repository.find B","reply B"]);
    assert.equal(b.work.getState(batch).state.tag,"Complete");
  } finally {b.store.close();}
});

test("one proposal pair fixes the receipt text, a second occurrence with the same label does not", t=>{
  const pi = stripped("04-bench/exp7-pi/proposal.gamma");
  const single = select(trial(t,pi).prove(),"Tools.receipt",true);
  assert.equal(field(single,"text").equal[0].via,"stable-expression");
  const again = pi.replace("  Looking(Pair)","  Looking(Pair)\n  Rereading")
    .replace("send Tools.receipt(id, message(items), timeout: 5s)",`send Tools.review(id, timeout: 5s)
      enter Rereading
    }
  }
  state Rereading {
    ignore Approve
    on Tools.review::{TimedOut | UncertainCrash} => enter NeedsReview
    on Tools.review::Checked(items) => {
      send Tools.receipt(id, message(items), timeout: 5s)`);
  const {file,prove} = trial(t,again);
  const inputs = inductionPlan(gamma,file).exchangeTerms.all.filter(f=>f.name.endsWith(".text"));
  assert.equal(inputs.length,2);
  assert.deepEqual(inputs[0].term,inputs[1].term);
  assert.deepEqual(links(prove(),"Tools.receipt","text"),[]);
});

test("a changed revision really can flip both unproved fields in a new Indexer write",t=>{
  const dir = resolve(import.meta.dirname,"../exp5-publish");
  const call = invoke(dir,gamma,["recover","indexer.gamma","--json"]);
  assert.equal(call.status,0,call.stderr+call.stdout.slice(-310));
  const recovery = JSON.parse(call.stdout);
  const proof = proveLoss(inductionPlan(gamma,join(dir,"indexer.gamma"),recovery.local.writer.compiled));
  observeLoss(proof,recovery);
  const row = select(proof,"Repository.apply");
  const {caseIndex,outcomeIndex,stepIndex,unmatched,beforeReply} = row.sample;
  assert.equal(beforeReply,true);
  assert.equal(proof.status,"analyzed");
  assert.deepEqual(unmatched.map(u=>u.field),["accept","observed"]);
  const c = recovery.cases[caseIndex], o = c.recovery.outcomes[outcomeIndex];
  assert.equal(o.echo,"Repository.current::Head");
  const read = o.trace.find(t=>t.nestedEcho);
  assert.equal(read.reply.value,read.payload.edit.base);
  assert.deepEqual(o.trace[stepIndex].payload.edit,c.interrupted.payload.edit);
  assert.equal(c.interrupted.payload.accept,false);
  assert.equal(o.trace[stepIndex].payload.accept,true);
});

test("the next pump can reveal a changed job after an exact repeat times out", t=>{
  const drain = stripped("04-bench/exp2-payout/tests/fixtures/drain.gamma");
  const fault = drain.replace("on Compliance.cancel::{TimedOut | UncertainCrash} => {",
    'on Compliance.cancel::TimedOut => { send Compliance.cancel("wrong-job", timeout: 5s) stay Draining(d) }\n' +
    '    on Compliance.cancel::UncertainCrash => {');
  assert.notEqual(fault,drain);
  for (const source of [drain,fault]) {
    const {proof,recovery} = trial(t,source).sample();
    const row = select(proof,"Compliance.cancel");
    const {caseIndex,outcomeIndex,stepIndex,lossIndex,bodyChanged} = row.sample;
    const crash = recovery.cases[caseIndex], {outcomes,followPrefixes} = crash.recovery;
    const run = outcomes[outcomeIndex];
    assert.ok(followPrefixes > 0 && followPrefixes <= 8);
    assert.ok(run.followedRepeat);
    const fields = run.trace.slice(lossIndex,stepIndex+1);
    assert.deepEqual(fields.map(x=>x.event ?? x.send),[
      "Compliance.cancel::UncertainCrash","Compliance.cancel",
      "Compliance.cancel::TimedOut","Compliance.cancel"
    ]);
    assert.deepEqual(fields.map(x=>x.attemptId ?? x.replyTo.attemptId),[1,2,2,3]);
    assert.deepEqual(fields[1].payload,crash.interrupted.payload);
    assert.equal(fields[1].repeat,true);
    assert.equal(bodyChanged,source===fault);
    assert.deepEqual(fields[3].payload,source===fault ? {id:"wrong-job"} : crash.interrupted.payload);
    assert.equal(run.writes.length,source===fault ? 2 : 1);
    // Keep the first stop and each actual prefix on separate cold copies.
    const stopped = outcomes.find(o=>o.reason==="repeat" && !o.followedRepeat && o.work.some(w=>w.attemptId===3));
    assert.ok(stopped);
    assert.deepEqual(run.trace.slice(0,stopped.trace.length),stopped.trace);
    assert.equal(stopped.writes.length,1);
    assert.equal(stopped.writes[0].ordinary,2);
  }
});
