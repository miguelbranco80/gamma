// The store and the simulated mount/camera receive only our own small
// inputs. No solver assignments, recovery reports or generated schedules.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore, createRunner } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { proveLoss } from "../../compiler/bin/model/loss-proof.mjs";
import { gamma } from "./recovery-fixture.mjs";
import { repeated, compare } from "./lost-twice.mjs";
import { invoke, stripped } from "./bare.mjs";

const app = stripped("04-bench/automatic/observatory.gamma");
const id = "evening";
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(),"gamma-identity-"));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  return root;
}

async function subject(t,source) {
  const file = join(scratch(t),"observation.gamma");
  writeFileSync(file,source);
  const {bindings:{observatoryMachine:machine},digest} = await compile(gamma,file);
  const proof = proveLoss(inductionPlan(gamma,file,digest,{exchange:true}));
  assert.equal(proof.status,"analyzed");
  const read = proof.rows.find(r=>r.operation==="Camera.inspect" && !r.direct);
  const repeat = proof.rows.find(r=>r.operation==="Camera.expose" && !r.direct);
  assert.ok(read && repeat);
  return {machine,read,repeat};
}

const at = (body,path) => path.split(".").reduce((x,k)=>x[k],body);
function check(row,first,later) {
  let n = 0;
  for (const f of row.fields) for (const link of f.equal) {
    const before = at(first,link.from), after = at(later,f.name);
    assert.notEqual(before,undefined);
    assert.equal(after,before,row.operation+"."+f.name+" should equal earlier "+link.from);
    n++;
  }
  return n;
}

async function ordinary(machine,serial,hue,fallback) {
  let now = 0;
  const sent = [], asked = [];
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"sole",nowMs:()=>now});
  const runner = createRunner(machine,store,{execEmit:assert.fail, async execSend({kind,payload}) {
    if (kind === "Camera.expose") {
      sent.push(payload);
      return {tag:sent.length===1 ? "TimedOut" : "Recorded"};
    }
    if (kind === "Mount.align") return {tag:"Ready"};
    assert.equal(kind,"Camera.inspect");
    asked.push(payload);
    return {tag:"Empty"};
  }});
  try {
    runner.create(id,{hue,fallback});
    runner.dispatch(id,{kind:"Begin",eventId:"first",payload:{serial}});
    runner.dispatch(id,{kind:"Begin",eventId:"second",payload:{serial:fallback}});
    await runner.pumpUntilQuiescent(id);
    now = 3000;
    await runner.pumpUntilQuiescent(id);
    assert.equal(runner.getState(id).state.tag,"Finished");
    assert.equal(sent.length,2);
    assert.equal(asked.length,1);
    return {first:sent[0],next:sent[1],query:asked[0]};
  } finally {store.close();}
}

test("seven programs, all 27 input triples each, every claimed comparison checked in SQLite",async t=>{
  const ask = expr => app.replace("Camera.inspect(t.stamp,", "Camera.inspect("+expr+",");
  // Expected changes are against the actual original plate. In the swap,
  // a perfectly true comparison to the band misses the intended identity.
  const variants = [
    [app,0,0,"plate",true],
    [ask("if fallback == t.stamp { fallback } else { t.stamp }"),0,0,"plate",true],
    [ask("if fallback != t.stamp { fallback } else { t.stamp }"),18,0,null,true],
    [ask("t.hue"),18,0,"band",true],
    [app.replace("Camera.expose(t.stamp,","Camera.expose(fallback,"),0,18,null,false],
    [app.replace("    ignore Begin","    on Begin(b) => stay Exposing(t with { stamp: b.serial })"),18,18,null,false],
    [ask('if fallback == "hidden" { t.hue } else { t.stamp }'),6,0,null,true],
  ];
  let checks = 0, executions = 0;
  const values = ["first","second","hidden"];
  for (const [source,badRead,badWrite,origin,keepsPlate] of variants) {
    const {machine,read,repeat} = await subject(t,source);
    assert.deepEqual(read.fields[0].equal.map(l=>l.from),origin ? [origin] : []);
    assert.deepEqual(repeat.fields.filter(f=>f.equal.length).map(f=>f.name),
      keepsPlate ? ["band","plate"] : ["band"]);
    let wrongRead = 0, wrongWrite = 0;
    for (const serial of values) for (const hue of values) for (const fallback of values) {
      const {first,next,query} = await ordinary(machine,serial,hue,fallback);
      assert.deepEqual(first,{plate:serial,band:hue});
      checks += check(read,first,query) + check(repeat,first,next);
      if (query.ticket !== serial) wrongRead++;
      if (next.plate !== serial) wrongWrite++;
      executions++;
    }
    assert.deepEqual([wrongRead,wrongWrite],[badRead,badWrite]);
  }
  assert.deepEqual([executions,checks],[189,405]);
});

// Keep the durable counter outside the wire request. Each fixture varies
// one place at which the nested plate can be replaced.
function nested({read="t.request", retry="t.request", align="t", initial="b.serial", helper=""}={}) {
  return app.replace("type Frame { stamp: String, hue: String }",`type Plate { serial_number: String, instrument: String }
type Capture { plate: Plate, band: String }
type Frame { request: Capture, retries: Nat }
` + helper)
    .replace("plate: String, band: String, timeout:", "job: Capture, timeout:")
    .replace("ticket: String, timeout:", "ticket: Capture, timeout:")
    .replace(`      send Camera.expose(b.serial, hue, timeout: 2s)
      enter Exposing(Frame { stamp: b.serial, hue: hue })`,
      `      let plate = Plate { serial_number: ` + initial + `, instrument: "scope" }
      let request = Capture { plate: plate, band: hue }
      send Camera.expose(request, timeout: 2s)
      enter Exposing(Frame { request: request, retries: 0 })`)
    .replace("enter Aligning(t)", "enter Aligning("+align+")")
    .replace("send Camera.inspect(t.stamp,", "send Camera.inspect("+read+",")
    .replace(`      send Camera.expose(t.stamp, t.hue, timeout: 2s)
      enter Exposing(t)`, `      let next = ` + retry + `
      send Camera.expose(next, timeout: 2s)
      enter Exposing(t with { request: next, retries: t.retries + 1 })`);
}

// Three interrupted deliveries on four separately opened SQLite owners.
// The read must be reclaimed with the same ID and a fresh generation.
// The writes generate two separate UncertainCrash decisions.
async function interrupted(t,machine) {
  let now = 0;
  const dbPath = join(scratch(t),"observatory.sqlite");
  const claims = [], losses = [];
  async function boot(bootId,run) {
    const store = new SqliteGammaStore({dbPath,bootId,nowMs:()=>now,onTrace(step) {
      if (step.eventKind.endsWith("::UncertainCrash")) losses.push(bootId);
    }});
    const runner = createRunner(machine,store,{execEmit:assert.fail,async execSend(claim) {
      claims.push(claim);
      if (claim.kind === "Mount.align") return {tag:"Ready"};
      if (bootId !== "fourth" && (claim.kind === "Camera.expose" || bootId === "second"))
        throw Error("lost "+claim.kind);
      return {tag:claim.kind === "Camera.inspect" ? "Empty" : "Recorded"};
    }});
    try { await run(runner,store); } finally { store.close(); }
  }
  await boot("first",async r=>{
    r.create(id,{hue:"blue",fallback:"F"});
    r.dispatch(id,{kind:"Begin",eventId:"first",payload:{serial:"A"}});
    await assert.rejects(r.pumpUntilQuiescent(id),/lost Camera.expose/);
  });
  await boot("second",async r=>{
    await r.pumpUntilQuiescent(id);
    assert.equal(r.wake(id).dueAtMs,3000);
    now = 3000;
    await assert.rejects(r.pumpUntilQuiescent(id),/lost Camera.inspect/);
  });
  await boot("third",async r=>{
    await assert.rejects(r.pumpUntilQuiescent(id),/lost Camera.expose/);
  });
  await boot("fourth",async (r,s)=>{
    await r.pumpUntilQuiescent(id);
    assert.equal(r.wake(id).dueAtMs,6000);
    now = 6000;
    await r.pumpUntilQuiescent(id);
    assert.equal(r.getState(id).state.tag,"Finished");
    const rows = s.db.prepare("SELECT * FROM outbox ORDER BY attempt_id").all();
    assert.equal(rows.length,7);
    assert.ok(rows.every(x=>x.status==="Settled"));
    for (const claim of claims) {
      const row = rows[claim.attemptId-1];
      assert.equal(row.kind,claim.kind);
      assert.deepEqual(JSON.parse(row.payload_json),claim.payload);
    }
  });
  assert.deepEqual(losses,["second","fourth"]);
  assert.deepEqual(claims.map(c=>[c.attemptId,c.claimGen]),[[1,1],[2,1],[3,1],[3,2],[4,1],[5,1],[6,1],[7,1]]);
  return claims.filter(c=>c.kind !== "Mount.align");
}

const update = "t.request with { plate: t.request.plate with { serial_number: fallback } }";
const late = "if t.retries >= 1 { "+update+" } else { t.request }";
const byHelper = `fn choose(job: Capture, replacement: String, late: Bool) -> Capture {
  if late { job with { plate: job.plate with { serial_number: replacement } } } else { job }
}`;

test("two lost write replies and an intervening read reclaim preserve both comparisons",async t=>{
  const echo = "if t.request.plate.serial_number == fallback { "+update+" } else { t.request }";
  const opaque = 'if "v:" + fallback == "v:F" { '+late+" } else { t.request }";
  const saved = "t with { request: choose(t.request, fallback, t.retries >= 1) }";
  const part = "if t.retries >= 1 { fallback } else { t.request.plate.serial_number }";
  const prefix = '"plate:" + b.serial';
  const same = ["A","A"], kept = ["A","A","A"];
  const prefixed = ["plate:A","plate:A","plate:A"];
  // [source edits, two queries, three writes, proved read equality, proved retry equality].
  const cases = [
    [{},same,kept,true,true],
    [{read:echo},same,kept,true,true],
    [{read:late},["A","F"],kept,false,true],
    [{read:opaque},["A","F"],kept,false,true],
    [{read:update.replace("fallback",part)},["A","F"],kept,false,true],
    [{retry:update},["A","F"],["A","F","F"],false,false],
    [{retry:late},same,["A","A","F"],false,false],
    [{retry:opaque},same,["A","A","F"],false,false],
    [{helper:byHelper,align:saved},["A","F"],["A","A","F"],false,false],
    [{initial:prefix},prefixed.slice(0,2),prefixed,true,true],
    [{initial:prefix,read:late},["plate:A","F"],prefixed,false,true],
    [{initial:prefix,read:late.replace("fallback",'"plate:" + fallback')},
      ["plate:A","plate:F"],prefixed,false,true],
    [{initial:prefix,helper:byHelper,align:saved.replace("fallback",'"plate:" + fallback')},
      ["plate:A","plate:F"],["plate:A","plate:A","plate:F"],false,false],
  ];
  let comparisons = 0, checks = 0;
  for (const [edits,queried,sent,hasRead,hasWrite] of cases) {
    const {machine,read,repeat} = await subject(t,nested(edits));
    const claims = await interrupted(t,machine);
    const serial = c => (c.payload.ticket??c.payload.job).plate.serialNumber;
    assert.deepEqual(claims.filter(c=>!c.readonly).map(serial),sent);
    const [first,again,second] = claims.filter(c=>c.readonly);
    assert.deepEqual([first,second].map(serial),queried);
    assert.deepEqual(first.payload,again.payload);
    const hasSerial = row => row.fields.some(f=>f.name.endsWith(".serialNumber") && f.equal.length);
    assert.deepEqual([hasSerial(read),hasSerial(repeat)],[hasRead,hasWrite],JSON.stringify(edits));
    // For each selected original, compare *every* subsequent request,
    // including requests made after the next exposure lost its own reply.
    for (const [i,w] of claims.entries()) if (w.attemptId === 1 || w.attemptId === 4) {
      for (const current of claims.slice(i+1)) {
        const row = current.readonly ? read : repeat;
        const n = check(row,w.payload,current.payload);
        assert.ok(n >= 2);
        comparisons++;
        checks += n;
      }
    }
  }
  assert.deepEqual([comparisons,checks],[91,218]);
});

function onlyCrashes(edits) {
  return nested(edits)
    .replace("on Camera.expose::{TimedOut | UncertainCrash} => {",`on Camera.expose::TimedOut => enter NeedsReview
    on Camera.expose::UncertainCrash => {`);
}

test("one crash cannot exercise an overwrite that needs two crash handlers",async t=>{
  const source = onlyCrashes({read:late});
  const dir = scratch(t), file = join(dir,"night.gamma");
  writeFileSync(file,source);
  const cli = invoke(dir,gamma,["review",file,"--recover","--json"]);
  assert.equal(cli.status,0,cli.stderr + cli.stdout.slice(-350));
  const {afterLoss:proof,recovery} = JSON.parse(cli.stdout).evidence;
  assert.equal(proof.status,"analyzed");
  const read = proof.rows.find(r=>r.operation==="Camera.inspect");
  assert.deepEqual(read.fields.find(f=>f.name==="ticket.plate.serialNumber").equal,[]);
  assert.deepEqual(read.sample.unmatched,[]);
  let sampled = 0;
  for (const c of recovery.cases) if (c.cut==="after-write") {
    for (const branch of c.recovery.outcomes) for (const s of branch.trace) if (s.send==="Camera.inspect") {
      assert.deepEqual(c.interrupted.payload.job,s.payload.ticket);
      sampled++;
    }
  }
  assert.ok(sampled);
  const {bindings:{observatoryMachine:machine},digest} = await compile(gamma,file);
  assert.equal(digest,proof.digest);
  const claims = await interrupted(t,machine);
  assert.equal(claims[0].payload.job.plate.serialNumber,"A");
  assert.equal(claims.find(c=>c.attemptId===6).payload.ticket.plate.serialNumber,"F");
});

async function experiment(t,source) {
  const file = join(scratch(t),"night.gamma");
  writeFileSync(file,source);
  return repeated(file);
}

test("replay a second recipient commit and catch a query that changes only on the second restart",async t=>{
  const r = await experiment(t,onlyCrashes({read:late}));
  assert.equal(r.kills,2);
  const [trial] = r.trials;
  const {first,second,baseline,continuation,original,latest} = trial;
  assert.deepEqual([first,second].map(c=>[c.claim.attemptId,c.now]),[[1,0],[4,3000]]);
  assert.deepEqual(second.saved.writes.map(w=>[w.ordinary,w.idempotent]),[[2,1]]);
  assert.deepEqual(second.trace.map(s=>s.event??s.send).filter(Boolean),[
    "Camera.expose::UncertainCrash","Mount.align","Mount.align::Ready","Wake",
    "Camera.inspect","Camera.inspect::Empty","Camera.expose",
  ]);
  assert.ok(trial.matched > 0);
  assert.equal(trial.matched,continuation.outcomes.length);
  const inspect = c=>c.rows.find(r=>r.operation==="Camera.inspect").sample;
  assert.deepEqual(inspect(baseline).unmatched,[]);
  for (const s of [original,latest]) {
    const {unmatched} = inspect(s);
    assert.equal(unmatched.length,1);
    assert.equal(unmatched[0].field,"ticket.plate.serialNumber");
    assert.equal(unmatched[0].value,trial.args.fallback);
  }
  const {stepIndex,outcomeIndex} = inspect(latest);
  const trace = continuation.outcomes[outcomeIndex].trace;
  assert.equal(trace[stepIndex].attemptId,6);
  assert.equal(trace[stepIndex].atMs,6000);
  assert.equal(trace[0].replyTo.attemptId,4);

  const suspect = structuredClone(second);
  suspect.trace[0].replyTo.claimGen++;
  assert.throws(()=>compare(r,first,suspect,continuation),/Different or ambiguous/);
  const stale = structuredClone(continuation);
  for (const o of stale.outcomes) o.trace[0].replyTo.claimGen++;
  const missing = compare(r,first,second,stale);
  assert.equal(missing.matched,0);
  assert.equal(missing.latest.observations,0);
  assert.ok(missing.latest.unmatchedLoss);
  const changed = structuredClone(continuation);
  changed.outcomes[outcomeIndex].writes[0].ordinary++;
  assert.throws(()=>compare(r,first,second,changed),/service record changed/);
  const swapped = structuredClone(continuation);
  const branch = swapped.outcomes[outcomeIndex].trace;
  // Adapter and issuance agree, yet one proved projection changed.
  const replacement = "violet";
  branch[stepIndex].payload.ticket.band = replacement;
  branch.find(t=>t.issued?.some(cmd=>cmd.attemptId===6)).issued[0].payload.ticket.band = replacement;
  assert.throws(()=>compare(r,first,second,swapped),/equality disagrees/);
});

test("the nearest write can agree while the first original no longer does",async t=>{
  const r = await experiment(t,onlyCrashes({retry:update}));
  const [{original,latest,first,second}] = r.trials;
  assert.notDeepEqual(first.claim.payload,second.claim.payload);
  const inspect = c=>c.rows.find(r=>r.operation==="Camera.inspect").sample.unmatched;
  assert.equal(inspect(original)[0].field,"ticket.plate.serialNumber");
  assert.deepEqual(inspect(latest),[]);
  const starting = "send Camera.expose(b.serial, hue, timeout: 2s)";
  const double = app.replace(starting,starting+"\n      send Camera.expose(fallback, hue, timeout: 2s)");
  const skipped = await experiment(t,double);
  assert.ok(skipped.skipped.includes("Camera.expose concurrent"));
  assert.deepEqual(skipped.trials,[]);
});

test("two real Payout worker deaths through the lookup and retry timer",async t=>{
  const dir = scratch(t), file = join(dir,"payout.gamma");
  for (const f of ["payout.gamma","approval.gamma"])
    writeFileSync(join(dir,f),stripped("04-bench/exp2-payout/"+f));
  const r = await repeated(file);
  const trial = r.trials.find(t=>t.first.kind==="Bank.bank_payout");
  const {first,second,continuation,original,latest} = trial;
  assert.deepEqual([first.claim.attemptId,second.claim.attemptId],[3,5]);
  assert.deepEqual(first.claim.payload,second.claim.payload);
  assert.deepEqual(second.trace.map(s=>s.event??s.send).filter(Boolean),[
    "Bank.bank_payout::UncertainCrash","Bank.bank_lookup","Bank.bank_lookup::NotFound","RetryNow","Bank.bank_payout",
  ]);
  assert.ok(trial.matched > 0);
  assert.equal(trial.matched,continuation.outcomes.length);
  assert.ok(continuation.outcomes.some(o=>o.trace.some(s=>s.send==="Bank.bank_payout" && s.attemptId===7)));
  for (const side of [original,latest]) {
    const row = side.rows.find(r=>r.operation==="Bank.bank_payout");
    assert.equal(row.sample.bodyChanged,false);
    assert.ok(row.fields.every(f=>f.equal.length > 0));
  }
});

test("two interrupted writes in one local Writer batch retain the edit",async t=>{
  const dir = scratch(t);
  for (const f of ["indexer.gamma","publish.gamma","protocol.gamma"])
    writeFileSync(join(dir,f),stripped("04-bench/exp5-publish/"+f));
  const r = await repeated(join(dir,"indexer.gamma"));
  const [{first,second,matched,original,latest}] = r.trials;
  assert.equal(r.program,r.local.writer.program);
  assert.equal(first.claim.instanceId,second.claim.instanceId);
  assert.deepEqual([first.claim.attemptId,second.claim.attemptId],[2,5]);
  assert.deepEqual(first.claim.payload.edit,second.claim.payload.edit);
  assert.ok(matched > 0);
  for (const s of [original,latest]) {
    const row = s.rows.find(r=>r.operation==="Repository.apply");
    assert.equal(row.sample.beforeReply,true);
    assert.deepEqual(row.sample.unmatched.map(u=>u.field),["accept","observed"]);
  }
});
