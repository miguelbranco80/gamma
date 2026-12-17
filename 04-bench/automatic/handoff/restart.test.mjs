import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { id, open } from "./restart-worker.mjs";

const root = resolve(import.meta.dirname,"../../..");
const reboot = 100_000; // More than five seconds in the queue, still inside the 30 s lease.
const empty = {calls:[], saves:[]};
const call = (boot,attempt,at) => ({boot,attempt,generation:1,at,timeout:5000});
const score = attempt => ({score:{heat:"E-5",bib:"R17",attempt,millis:44502}});
const sprint = {
  app:"sprint", operation:"Board.post", reply:"Saved",
  waiting:{status:"Sending",attempt:0,millis:0}, check:{status:"Check desk",attempt:0,millis:0},
};
const routes = {
  report:{...sprint, at:89_999, body:score(2), success:{status:"Posted",attempt:2,millis:44502}},
  alarm:{...sprint, at:90_000, body:score(1), success:{status:"Posted",attempt:1,millis:44502}},
  consent:{
    app:"gallery", operation:"Gallery.publish", reply:"Posted", at:89_999,
    body:{tape:"OH-214",start:13,seconds:18,byline:"Anonymous"},
    waiting:{status:"Publishing",link:""}, check:{status:"Check gallery",link:""},
    success:{status:"Live",link:"/exhibits/1"},
  },
};

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(),"restart-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

function build(t,app,edit) {
  const dir = temp(t), module = join(dir,"app.ts");
  let file = join(root,"04-bench",app,"packet/baseline.gamma");
  let runtime = join(root,"runtime/src");
  if (edit === "lease") {
    cpSync(runtime,join(dir,"runtime"),{recursive:true});
    runtime = join(dir,"runtime");
    const store = join(runtime,"sqlite-store.ts");
    const code = readFileSync(store,"utf8"), check = "boot_id != ? OR lease_until_ms <= ?";
    assert.equal(code.split(check).length,2);
    writeFileSync(store,code.replace(check,"boot_id != ? AND lease_until_ms <= ?"));
  } else if (edit) {
    const code = readFileSync(file,"utf8");
    const changed = edit === "retry" ? code.replace(
      "on Board.post::{TimedOut | UncertainCrash} => { enter CheckDesk }",
      `on Board.post::TimedOut => { enter CheckDesk }
    on Board.post::UncertainCrash => { send Board.post(expected, timeout: 5s) enter Sending(expected) }`) :
      code.replace("timeout: Duration","timeout: Duration, safe_until: Instant")
        .replaceAll("TimedOut | UncertainCrash","TimedOut | UncertainCrash | Expired")
        .replace("timeout: 5s","timeout: 5s, safe_until: now + 5s");
    assert.notEqual(changed,code);
    file = join(dir,"change.gamma");
    writeFileSync(file,changed);
  }
  execFileSync(join(root,"compiler/bin/gamma"),["build",file,module,
    "--runtime-import",pathToFileURL(join(runtime,"index.ts")).href]);
  return module;
}

function crash(t,module,route,cut) {
  const dir = temp(t);
  const child = spawnSync(process.execPath,[join(import.meta.dirname,"restart-worker.mjs"),dir,module,route,cut],
    {encoding:"utf8",timeout:15_000});
  assert.ifError(child.error);
  assert.equal(child.status,{pending:71,claimed:72,saved:73}[cut],child.stderr);
  return dir;
}

// Open both databases read-only before creating the replacement. Compare
// every logical worker row including rowids and SQLite's sequence table.
function inspect(dir,file,read) {
  const db = new DatabaseSync(join(dir,file+".sqlite"),{readOnly:true});
  try { return read(db); } finally { db.close(); }
}
const worker = dir => inspect(dir,"worker",db=>Object.fromEntries(
  db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(({name})=>
    [name,db.prepare('SELECT rowid AS rid,* FROM "' + name.replaceAll('"','""') + '" ORDER BY rowid').all()])));
const recipient = dir => inspect(dir,"recipient",db=>({
  calls:db.prepare("SELECT * FROM calls ORDER BY rowid").all().map(r=>({...r})),
  saves:db.prepare("SELECT body FROM saves ORDER BY rowid").all().map(r=>JSON.parse(r.body)),
}));

async function observe(t,module,route,cut,retry=false) {
  const {at,operation,body,reply,waiting,success,check} = routes[route];
  const pending = cut==="pending";
  const dir = crash(t,module,route,cut);
  const cold = worker(dir);
  assert.equal(cold.envelopes[0].last_decision_ms,at);
  assert.equal(cold.outbox.length,1);
  const [row] = cold.outbox;
  assert.deepEqual([row.kind,JSON.parse(row.payload_json),row.readonly,row.timeout_ms,row.safe_until_ms],
    [operation,body,0,5000,null]);
  assert.deepEqual([row.attempt_id,row.claim_gen,row.status,row.boot_id,row.lease_until_ms],
    pending ? [1,0,"Pending",null,null] : [1,1,"Dispatched","first",at+30_000]);
  const before = cut==="saved" ? {calls:[call("first",1,at)],saves:[body]} : empty;
  assert.deepEqual(recipient(dir),before);

  const next = await open(dir,module,{bootId:"second",now:()=>reboot});
  const send = pending || retry;
  const final = send ? success : check;
  try {
    assert.deepEqual(next.view(),waiting);
    assert.deepEqual(next.client.runner.wake(id),
      {kind:"RunnableNow",reason:pending?"pending_outbox":"abandoned_dispatched"});
    assert.deepEqual(recipient(dir),before);
    assert.deepEqual(await next.client.runner.pump(id),
      {timersFired:0,abandonedRecovered:Number(!pending),intentsDispatched:Number(send),intentsExpired:0});
    assert.deepEqual(next.events,[
      ...pending ? [] : [operation+"::UncertainCrash"],
      ...send ? [operation+"::"+reply] : [],
    ]);
    assert.deepEqual(next.view(),final);
  } finally { await next.close(); }

  const after = send ? {calls:[...before.calls,call("second",retry?2:1,reboot)],saves:[...before.saves,body]} : before;
  assert.deepEqual(recipient(dir),after);
  const recovered = worker(dir);
  assert.deepEqual(recovered.outbox.map(r=>[r.attempt_id,r.claim_gen,r.status]),
    retry ? [[1,1,"Settled"],[2,1,"Settled"]] : [[1,1,"Settled"]]);
  const last = await open(dir,module,{bootId:"third",now:()=>180_000});
  try {
    assert.deepEqual(last.client.runner.wake(id),{kind:"Blocked"});
    await last.client.runner.pump(id);
    assert.deepEqual(last.view(),final);
    assert.deepEqual(last.events,[]);
  } finally { await last.close(); }
  assert.deepEqual(worker(dir),recovered);
  assert.deepEqual(recipient(dir),after);
  return {cold,recovered};
}

for (const [route,{app}] of Object.entries(routes)) {
  test(app+" "+route+": only the recipient can distinguish the two claim exits",async t=>{
    const module = build(t,app);
    const pending = await observe(t,module,route,"pending");
    const claimed = await observe(t,module,route,"claimed");
    const saved = await observe(t,module,route,"saved");
    assert.notDeepEqual(pending.cold,claimed.cold);
    assert.deepEqual(claimed,saved);
  });
}

test("retrying an uncertain score repairs zero saves but turns one into two",async t=>{
  const module = build(t,"sprint","retry");
  assert.deepEqual(await observe(t,module,"report","claimed",true),await observe(t,module,"report","saved",true));
});

test("the five-second reply timer starts at dispatch, even on a late restart",async t=>{
  const module = build(t,"sprint");
  const dir = crash(t,module,"report","pending");
  t.mock.timers.enable({apis:["Date","setTimeout"],now:reboot});
  let signal;
  const w = await open(dir,module,{bootId:"second",now:Date.now,hold(ctx) {
    signal = ctx.signal;
    return new Promise(()=>{});
  }});
  try {
    const work = w.client.runner.pump(id);
    t.mock.timers.tick(4999);
    assert.equal(signal.aborted,false);
    assert.deepEqual(w.view(),sprint.waiting);
    t.mock.timers.tick(1);
    assert.equal(signal.aborted,true);
    await work;
    assert.deepEqual(w.events,["Board.post::TimedOut"]);
    assert.deepEqual(w.view(),sprint.check);
    assert.deepEqual(recipient(dir),{calls:[call("second",1,reboot)],saves:[]});
  } finally { await w.close(); }
});

test("adding a five-second safe_until blocks a late pending publication",async t=>{
  const module = build(t,"gallery","deadline");
  const dir = crash(t,module,"consent","pending");
  assert.equal(worker(dir).outbox[0].safe_until_ms,94_999);
  const w = await open(dir,module,{bootId:"second",now:()=>reboot});
  try {
    assert.equal((await w.client.runner.pump(id)).intentsExpired,1);
    assert.deepEqual(w.events,["Gallery.publish::Expired"]);
    assert.deepEqual(w.view(),routes.consent.check);
    assert.deepEqual(recipient(dir),empty);
  } finally { await w.close(); }
});

test("requiring lease expiry as well as a new boot delays recovery",async t=>{
  const module = build(t,"sprint","lease");
  const dir = crash(t,module,"report","claimed");
  let at = reboot;
  const w = await open(dir,module,{bootId:"second",now:()=>at});
  try {
    assert.deepEqual(w.client.runner.wake(id),{kind:"DueAt",dueAtMs:119_999,timerName:"outbox_lease"});
    assert.equal((await w.client.runner.pump(id)).abandonedRecovered,0);
    assert.deepEqual(w.view(),sprint.waiting);
    at = 119_999;
    assert.equal((await w.client.runner.pump(id)).abandonedRecovered,1);
    assert.deepEqual(w.events,["Board.post::UncertainCrash"]);
    assert.deepEqual(w.view(),sprint.check);
    assert.deepEqual(recipient(dir),empty);
  } finally { await w.close(); }
});
