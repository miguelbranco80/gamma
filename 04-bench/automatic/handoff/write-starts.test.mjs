import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { hash, json, read } from "../../../compiler/bin/model/load.mjs";
import { shortDispatch, shortWorkerCalls, workerCallLines, workerCalls } from "../../../compiler/bin/model/worker-calls.mjs";
import { edits } from "../../litter/edits.mjs";
import { id, open } from "./cleanup-worker.mjs";

const root = resolve(import.meta.dirname,"../../..");
const gamma = join(root,"compiler/bin/gamma");
const source = file => read(join(root,"04-bench",file));
const cleanup = source("litter/cleanup.gamma");
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(),"worker-starts-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

function build(t, program, mutation) {
  const dir = temp(t), file = join(dir,"main.gamma"), module = join(dir,"client.ts");
  let runtime = join(root,"runtime/src");
  if (mutation) {
    const [name,from,to] = mutation;
    cpSync(runtime,join(dir,"runtime"),{recursive:true});
    runtime = join(dir,"runtime");
    const code = read(join(runtime,name));
    assert.equal(code.split(from).length,2);
    writeFileSync(join(runtime,name),code.replace(from,to));
  }
  writeFileSync(file,program);
  execFileSync(gamma,["build",file,module,"--runtime-import",pathToFileURL(join(runtime,"index.ts")).href]);
  function review() {
    assert.ok(!mutation,"Only review the shipped runtime");
    const out = join(dir,"review");
    const brief = execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8"});
    const report = json(join(out,"report.json"));
    const proof = report.evidence.workerCalls;
    assert.equal(proof.status,"conditional");
    const script = join(out,"current/induction.smt2");
    assert.equal(hash(read(script)),proof.requires);
    assert.deepEqual(execFileSync("z3",[script],{encoding:"utf8"}).trim().split(/\s+/),["sat","unsat"]);
    assert.deepEqual(workerCalls(report),proof);
    return {brief,report,proof};
  }
  return {module,review};
}

function restart(t,program,cut,options) {
  const dir = temp(t);
  const r = spawnSync(process.execPath,[join(import.meta.dirname,"cleanup-worker.mjs"),dir,program.module,cut],
    {timeout:20000,encoding:"utf8"});
  assert.ifError(r.error);
  assert.equal(r.status,71,r.stderr);
  return open(dir,program.module,options);
}

test("one text queue, four process exits, zero or one adapter call",async t=>{
  const program = build(t,cleanup);
  for (const [cut,status,started,saved,after] of [
    ["queued","Pending",false,false,"Text sent"],
    ["claimed","Dispatched",false,false,"Check phone"],
    ["started","Dispatched",true,false,"Check phone"],
    ["saved","Dispatched",true,true,"Check phone"],
  ]) {
    const w = await restart(t,program,cut);
    try {
      assert.deepEqual(w.result(),{board:{message:"Texting",teams:5},rows:[[2,Number(cut!=="queued"),status]],
        calls:started?[[2,1]]:[],messages:saved?[5]:[]});
      await w.pump();
      w.clock.now = 100_000;
      await w.pump();
      assert.deepEqual(w.result(),{board:{message:after,teams:5},rows:[[2,1,"Settled"]],
        calls:started || cut==="queued"?[[2,1]]:[],messages:saved || cut==="queued"?[5]:[]});
    } finally { await w.close(); }
  }
  const {brief,proof,report} = program.review();
  assert.deepEqual(proof.routes,[{operation:"Phone.text",upperBound:1}]);
  assert.deepEqual(proof.restart.undated,["Phone.text"]);
  assert.match(shortDispatch(report),/No dispatch cutoff/);
  assert.match(workerCallLines(report).join("\n"),/UncertainCrash without another call for that attempt/);
  assert.match(brief,/restarts .*Phone\.text ≤ 1 queued, ≤ 1 adapter call.*duplicates/);
  assert.ok(workerCallLines(report).some(l=>l.includes("No limit on recipient commits")));
  assert.doesNotMatch(brief,/Desk\.count ≤ .*adapter call/);
  for (const change of [
    r=>r.status="failed",
    r=>r.evidence.currentExecutions.status="disagreement",
    r=>r.evidence.currentExecutions.program.digest="other",
    r=>r.evidence.currentInduction.status="contradicted",
    r=>r.evidence.currentInduction.proof.expected=["unknown"],
    r=>r.evidence.currentInduction.requests[0].kind="write",
    r=>r.evidence.currentInduction.requests[1].upperBound=-1,
    r=>r.evidence.current.automatic.requests.pop(),
    r=>r.evidence.workerCalls.writes[0].upperBound=0,
    r=>r.evidence.workerCalls.restart.undated.pop(),
    r=>r.evidence.currentExecutions.writeDispatch.rows[0].replies.push("Expired"),
    r=>r.evidence.currentExecutions.writeDispatch.digest="other",
  ]) {
    const edited = structuredClone(report);
    change(edited);
    assert.equal(shortWorkerCalls(edited),undefined);
    assert.deepEqual(workerCallLines(edited),[]);
  }
});

test("closing a managed worker preserves its claim, restoring an earlier file loses it", {timeout:15000},async t=>{
  const program = build(t,cleanup);
  const dir = temp(t), db = join(dir,"worker.sqlite"), saved = join(dir,"before.sqlite");
  const w = await open(dir,program.module,{bootId:"queue"});
  try { await w.queue(); } finally { await w.close(); }
  cpSync(db,saved);
  const entered = Promise.withResolvers(), held = Promise.withResolvers();
  const a = await open(dir,program.module,{bootId:"claim",wait(){
    entered.resolve();
    return held.promise;
  }});
  try {
    a.client.start();
    await entered.promise;
  } finally { await a.close(); held.resolve(); }
  const after = await open(dir,program.module);
  try {
    await after.pump();
    assert.deepEqual(after.result(),{board:{message:"Check phone",teams:5},rows:[[2,1,"Settled"]],calls:[[2,1]],messages:[5]});
  } finally { await after.close(); }

  // Two histories. Same instance, attempt and generation, same recipient.
  cpSync(saved,db);
  const restored = await open(dir,program.module,{bootId:"restore"});
  try {
    await restored.pump();
    assert.deepEqual(restored.result(),{board:{message:"Text sent",teams:5},rows:[[2,1,"Settled"]],calls:[[2,1],[2,1]],messages:[5,5]});
  } finally { await restored.close(); }
});

test("a program retry is a new write, a transport copy is another message",async t=>{
  const [,from,to] = edits.find(([name])=>name==="Resend after restart");
  const retry = build(t,cleanup.replace(from,to));
  const w = await restart(t,retry,"saved");
  try {
    await w.pump();
    assert.deepEqual(w.result(),{board:{message:"Text sent",teams:5},rows:[[2,1,"Settled"],[3,1,"Settled"]],
      calls:[[2,1],[3,1]],messages:[5,5]});
  } finally { await w.close(); }
  const {proof,brief} = retry.review();
  assert.equal(proof.writes[0].upperBound,null);
  assert.doesNotMatch(brief,/Phone\.text ≤ .*adapter call/);
  const copy = await open(temp(t),build(t,cleanup).module,{duplicate:true});
  try {
    await copy.queue();
    await copy.pump();
    assert.deepEqual(copy.result(),{board:{message:"Text sent",teams:5},rows:[[2,1,"Settled"]],calls:[[2,1]],messages:[5,5]});
  } finally { await copy.close(); }
});

test("losing a reply, expiring a lease and recovering an active claim do not reopen a write",async t=>{
  const program = build(t,cleanup);
  const w = await open(temp(t),program.module,{wait(){ throw Error("lost reply"); }});
  try {
    await w.queue();
    await assert.rejects(w.pump(),/lost reply/);
    w.clock.now=2;
    assert.equal((await w.pump()).abandonedRecovered,0);
    assert.equal(w.client.store.resetAbandonedReadonlyToPending(id,2,1,3),false);
    w.clock.now=3;
    assert.equal((await w.pump()).abandonedRecovered,1);
    assert.deepEqual(w.result(),{board:{message:"Check phone",teams:5},rows:[[2,1,"Settled"]],calls:[[2,1]],messages:[5]});
  } finally { await w.close(); }

  // Opening a second recovery owner is deliberately outside supported use.
  // The second owner can retire a live write before its answer arrives.
  for (const [bootId,now] of [["replacement",0],["same",3]]) {
    const dir = temp(t), gate = Promise.withResolvers();
    const a = await open(dir,program.module,{bootId:"same",wait:()=>gate.promise});
    const b = await open(dir,program.module,{bootId});
    let live;
    try {
      await a.queue();
      live = a.pump();
      a.clock.now = b.clock.now = now;
      assert.equal((await a.pump()).abandonedRecovered,0);
      assert.equal((await b.pump()).abandonedRecovered,1);
      gate.resolve();
      await live;
      assert.deepEqual(b.result(),{board:{message:"Check phone",teams:5},rows:[[2,1,"Settled"]],calls:[[2,1]],messages:[5]});
    } finally { gate.resolve(); await live; await a.close(); await b.close(); }
  }
});

test("retiring a live write lets a retry send a second text while the first answer is in flight",async t=>{
  const [,from,to] = edits.find(([name])=>name==="Resend after restart");
  const program = build(t,cleanup.replace(from,to));
  for (const [bootId,now,repeat] of [["same",2,false],["same",3,true],["replacement",0,true]]) {
    const dir = temp(t), gate = Promise.withResolvers();
    const a = await open(dir,program.module,{bootId:"same",wait:()=>gate.promise});
    const b = await open(dir,program.module,{bootId});
    let live;
    try {
      await a.queue();
      live = a.pump();
      assert.deepEqual(b.result().messages,[5]);
      a.clock.now = b.clock.now = now;
      assert.equal((await b.pump()).abandonedRecovered,Number(repeat));
      // The original phone call has saved its message and still cannot answer.
      assert.deepEqual(b.result().messages,repeat?[5,5]:[5]);
      assert.equal(b.result().board.message,repeat?"Text sent":"Texting");
      gate.resolve();
      await live;
      const calls = repeat ? [[2,1],[3,1]] : [[2,1]];
      assert.deepEqual(b.result(),{board:{message:"Text sent",teams:5},
        rows:calls.map(row=>[...row,"Settled"]),calls,messages:calls.map(()=>5)});
    } finally { gate.resolve(); await live; await a.close(); await b.close(); }
  }
});

test("two real worker mutations break one entry per queued write",async t=>{
  const call = "const response = await effects.execSend(structuredClone(claim));";
  const duplicate = build(t,cleanup,["runner.ts",call,
    "if (!claim.readonly) await effects.execSend(structuredClone(claim)); "+call]);
  const a = await open(temp(t),duplicate.module);
  try {
    await a.queue();
    await a.pump();
    assert.deepEqual(a.result().calls,[[2,1],[2,1]]);
    assert.equal(a.result().rows.length,1);
  } finally { await a.close(); }

  const reclaim = build(t,cleanup,["sqlite-store.ts",`const pendingRow = "status = 'Pending'";`,
    `const pendingRow = "status IN ('Pending','Dispatched')";`]);
  const gate = Promise.withResolvers();
  let live, first=true;
  const b = await open(temp(t),reclaim.module,{wait() { if (first) { first=false; return gate.promise; } }});
  try {
    await b.queue();
    live = b.pump();
    await b.pump();
    assert.deepEqual(b.result().calls,[[2,1],[2,2]]);
    assert.equal(b.result().rows.length,1);
  } finally { gate.resolve(); await live; await b.close(); }
});

test("a read can start repeatedly but only one retirement authorizes a write",async t=>{
  const program = source("exp7-pi/driver/parallel.gamma")
    .replace("send readonly next(timeout: Duration) -> Ready | TimedOut",
      "send next(timeout: Duration) -> Ready | TimedOut | UncertainCrash")
    .replace("on Api.next::TimedOut =>","on Api.next::{TimedOut | UncertainCrash} =>");
  const real = build(t,program);
  const {proof,report,brief} = real.review();
  assert.equal(report.evidence.currentInduction.requests.find(r=>r.operation==="Api.next").upperBound,null);
  assert.deepEqual(proof.routes,[{operation:"Api.next",upperBound:1,trigger:"Api.fast"}]);
  assert.match(brief,/Api\.next ≤ 1 queued, ≤ 1 adapter call/);
  const bad = structuredClone(report);
  bad.evidence.currentInduction.requests.find(r=>r.operation==="Api.fast").upperBound=null;
  assert.equal(workerCalls(bad),undefined);

  async function run({module}) {
    const {createParallel} = await import(pathToFileURL(module).href);
    const db = join(temp(t),"worker.sqlite"), reads=[], writes=[];
    for (let boot=1;boot<=6;boot++) {
      const c = createParallel({db,bootId:String(boot),nowMs:()=>0,
        externals:{Api:{
          slow:async()=>({tag:"Ready"}),
          async fast(_,ctx) {
            reads.push([ctx.attemptId,ctx.claimGen]);
            if (boot<6) throw Error("replace worker");
            return {tag:"Ready"};
          },
          async next(_,ctx) { writes.push([ctx.attemptId,ctx.claimGen]); return {tag:"Ready"}; },
        }}});
      try {
        if (boot===1) c.create(id,{});
        if (boot<6) await assert.rejects(c.runner.pump(id),/replace worker/);
        else {
          await c.runner.pump(id);
          const reply = claimGen=>c.runner.dispatch(id,{kind:"Api.fast::Ready",attemptId:2,claimGen});
          assert.equal(reply(5).duplicate,true);
          const duplicate = reply(6).duplicate;
          await c.runner.pump(id);
          assert.deepEqual(reads,[[2,1],[2,2],[2,3],[2,4],[2,5],[2,6]]);
          return {duplicate,writes};
        }
      } finally { await c.close(); }
    }
  }
  assert.deepEqual(await run(real),{duplicate:true,writes:[[3,1]]});
  const stale = build(t,program,["sqlite-store.ts","UPDATE outbox SET status = 'Settled'",
    "UPDATE outbox SET status = 'Dispatched'"]);
  assert.deepEqual(await run(stale),{duplicate:false,writes:[[3,1],[4,1]]});
});

test("both lanes can reach one adapter, even when one reply cancels the other",async t=>{
  const program = source("automatic/lanes/race.gamma")
    .replace("send readonly read","send post").replaceAll("Api.read.","Api.post.")
    .replace("TimedOut lanes","TimedOut | UncertainCrash lanes")
    .replace("on Api.post.left::TimedOut",
      "on Api.post.left::UncertainCrash | Api.post.right::UncertainCrash => stay Waiting\n    on Api.post.left::TimedOut");
  const pair = build(t,program);
  const {createRace} = await import(pathToFileURL(pair.module).href);
  const calls = [];
  const c = createRace({db:":memory:",externals:{Api:{async post({key}) {
    calls.push(key);
    return {tag:"Ready"};
  }}}});
  try {
    c.create(id,{});
    await c.runner.pump(id);
    assert.deepEqual(calls,["first","second"]);
    const states = c.store.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all();
    assert.deepEqual(states.map(r=>r.status),["Settled","Cancelled"]);
  } finally { await c.close(); }
  const {brief,proof} = pair.review();
  assert.deepEqual(proof.writes,[{operation:"Api.post",upperBound:2,routes:["Api.post.left","Api.post.right"]}]);
  assert.deepEqual(proof.restart.undated,["Api.post.left","Api.post.right"]);
  assert.match(brief,/Api\.post ≤ 2 queued, ≤ 2 adapter calls/);
  const again = build(t,program.replace("on Api.post.left::TimedOut | Api.post.right::TimedOut => stay Waiting",
    'on Api.post.left::TimedOut => stay Waiting\n    on Api.post.right::TimedOut => { send Api.post.right("second", timeout: 10s) enter Waiting }'));
  const retry = again.review();
  assert.deepEqual(retry.proof.routes.map(r=>r.upperBound),[1,null]);
  assert.equal(retry.proof.writes[0].upperBound,null);
  assert.doesNotMatch(retry.brief,/Api\.post ≤ .*adapter call/);
});

test("mislabeling a text as a read allows a second call for the same queued request",async t=>{
  const readOnly = cleanup.replace("send text(","send readonly text(")
    .replace(" | UncertainCrash","")
    .replace("    on Phone.text::UncertainCrash => { enter Unsure(teams) }\n","");
  const wrong = build(t,readOnly);
  const w = await restart(t,wrong,"saved");
  try {
    await w.pump();
    assert.deepEqual(w.result(),{board:{message:"Text sent",teams:5},rows:[[2,2,"Settled"]],calls:[[2,1],[2,2]],messages:[5,5]});
  } finally { await w.close(); }
  const {brief,proof,report} = wrong.review();
  assert.equal(report.evidence.currentInduction.requests.find(r=>r.operation==="Phone.text").upperBound,1);
  assert.deepEqual(proof.reads,["Desk.count","Phone.text"]);
  assert.deepEqual(proof.writes,[]);
  assert.match(brief,/repeat an unanswered read.*Phone.text/);
  assert.doesNotMatch(brief,/Phone\.text ≤ .*adapter call/);
});

test("an operation with Expired cannot inherit a pending write's unlimited wait", t=>{
  const {report,proof} = build(t,source("auto-holdout/supply/app.gamma")).review();
  assert.deepEqual(proof.restart.cutoff,["Pool.move"]);
  assert.deepEqual(proof.restart.undated,[]);
  assert.equal(shortDispatch(report),"Writes expire at safe_until.");
  const lines=workerCallLines(report).join("\n");
  assert.match(lines,/Pool\.move .*starts only before safe_until/);
  assert.doesNotMatch(lines,/no dispatch cutoff/);
});
