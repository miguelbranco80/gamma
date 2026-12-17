// By default, exceed the supported single recovery owner. With --exclusive
// only setup requests a lock. Every contender tries a default open.
// The exact interleaving varies. The test never needs a particular winner.
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { edits } from "../../litter/edits.mjs";

const root = resolve(import.meta.dirname,"../../..");
const ids = Array.from({length:96},(_,i)=>"request-"+i);

async function open(dir,slot,variant) {
  const {createCleanup,cleanupViews} = await import(pathToFileURL(join(dir,"worker.ts")).href);
  const phone = new DatabaseSync(join(dir,"observer.sqlite"));
  phone.exec(`PRAGMA busy_timeout=10000;
    CREATE TABLE IF NOT EXISTS calls(id TEXT, attempt INTEGER, generation INTEGER, worker INTEGER);
    CREATE TABLE IF NOT EXISTS replies(id TEXT, event TEXT, worker INTEGER);
    CREATE TABLE IF NOT EXISTS returns(id TEXT, worker INTEGER);
    CREATE TABLE IF NOT EXISTS messages(id TEXT, recipient TEXT, site TEXT, day TEXT, teams INTEGER);`);
  const commit = phone.prepare("INSERT INTO replies VALUES(?,?,?)");
  const finish = phone.prepare("INSERT INTO returns VALUES(?,?)");
  const save = phone.prepare("INSERT INTO messages VALUES(?,?,?,?,?)");
  const entry = phone.prepare("INSERT INTO calls VALUES(?,?,?,?)");
  const start = () => createCleanup({
    db:join(dir,"worker.sqlite"),
    exclusiveRecovery:slot<0 && variant==="exclusive" ? true : undefined,
    bootId:slot<0 ? "setup" : ["distinct","exclusive"].includes(variant) ? String(slot) : "shared",
    leaseDurationMs:variant==="expiry" ? 1 : 90000,
    onTrace(step) {
      if (step.eventKind.startsWith("Phone.text::")) commit.run(step.instanceId,step.eventKind,slot);
    },
    externals:{
      Desk:{count:async()=>({tag:"SignedUp",value:9})},
      Phone:{async text(request,ctx) {
        assert.equal(request.teams,5);
        entry.run(ctx.instanceId,ctx.attemptId,ctx.claimGen,slot);
        save.run(ctx.instanceId,request.to,request.site,request.date,request.teams);
        await delay(3);
        finish.run(ctx.instanceId,slot);
        return {tag:"Accepted"};
      }},
    },
  });
  let client;
  try { client = start(); } catch (error) { phone.close(); throw error; }
  return {
    client,phone,
    board:id=>cleanupViews.v1(client.get(id).state),
    async close() { try { await client.close(); } finally { phone.close(); } },
  };
}

async function seed(dir,variant,retry) {
  let file = join(root,"04-bench/litter/cleanup.gamma");
  if (retry) {
    const [,from,to] = edits.find(([label])=>label==="Resend after restart");
    const original = readFileSync(file,"utf8");
    assert.equal(original.split(from).length,2);
    file = join(dir,"retry.gamma");
    writeFileSync(file,original.replace(from,to));
  }
  execFileSync(join(root,"compiler/bin/gamma"),["build",file,join(dir,"worker.ts"),
    "--runtime-import",pathToFileURL(join(root,"runtime/src/index.ts")).href]);
  const app = await open(dir,-1,variant);
  try {
    for (const [i,id] of ids.entries()) {
      app.client.create(id,{site:"Hill",date:"2027-01-09",captain:"Lee"});
      await app.client.runner.pump(id);
      app.client.choose(id,{narrow:true});
      // Leave every eighth claim committed without starting its adapter.
      if (i%8===0) assert.equal(app.client.store.claimPendingOutbox(id,Date.now()).length,1);
    }
  } finally { await app.close(); }
}

async function compete(dir,variant,workers) {
  const peers = [];
  try {
    for (let i=0;i<workers;i++) {
      const proc = fork(import.meta.filename,[dir,String(i),variant],{timeout:30000});
      const exited = once(proc,"exit");
      peers.push({proc,exited});
      const [ready] = await Promise.race([once(proc,"message"),exited]);
      assert.equal(ready,"ready");
    }
    if (variant==="exclusive") {
      const opens = peers.map(({proc,exited})=>Promise.race([once(proc,"message"),exited]));
      for (const {proc} of peers) proc.send("open");
      const results = (await Promise.all(opens)).map(([status])=>status);
      assert.deepEqual([...results].sort(),["active","busy","busy","busy"]);
      console.log(JSON.stringify({results}));
    }
    for (const {proc} of peers) proc.send("go");
    for (const {exited} of peers) assert.deepEqual(await exited,[0,null]);
  } finally {
    for (const {proc} of peers) if (proc.connected) proc.disconnect();
    await Promise.allSettled(peers.map(p=>p.exited));
  }
}

async function observe(dir,variant,workers,retry) {
  const app = await open(dir,workers,variant);
  try {
    const rows = sql => Map.groupBy(app.phone.prepare(sql).all(),r=>r.id);
    const calls = rows("SELECT * FROM calls");
    const returns = rows("SELECT * FROM returns");
    const messages = rows("SELECT * FROM messages");
    const replies = rows("SELECT * FROM replies");
    const attempts = app.client.store.db.prepare("SELECT * FROM outbox WHERE instance_id=? AND kind='Phone.text' ORDER BY attempt_id");
    const result = {variant,workers,retry,instances:ids.length,queued:0,started:0,preclaimed:0,
      sent:0,late:0,missing:0,saved:0,repeated:0,maximum:0};
    for (const [i,id] of ids.entries()) {
      const answers = replies.get(id);
      const requests = attempts.all(id);
      const sent = calls.get(id) ?? [], saved = messages.get(id) ?? [];
      const {message,teams} = app.board(id);
      assert.equal(teams,5);
      assert.ok(["Check phone","Text sent"].includes(message));
      assert.equal(answers.length,requests.length);
      assert.equal(answers.filter(r=>r.event==="Phone.text::Accepted").length,Number(message==="Text sent"));
      assert.ok(answers.every(r=>["Phone.text::Accepted","Phone.text::UncertainCrash"].includes(r.event)));
      assert.ok(requests.every(r=>r.status==="Settled" && r.claim_gen===1));
      assert.equal(sent.length,new Set(sent.map(c=>c.attempt)).size);
      assert.ok(sent.every(c=>c.generation===1 && requests.some(r=>r.attempt_id===c.attempt)));
      assert.deepEqual(sent.map(c=>c.worker).sort(),(returns.get(id) ?? []).map(r=>r.worker).sort());
      assert.equal(sent.length,saved.length);
      assert.ok(saved.every(r=>r.recipient==="Lee" && r.site==="Hill" && r.day==="2027-01-09" && r.teams===5));
      result.queued += requests.length;
      result.started += sent.length;
      result.sent += Number(message==="Text sent");
      result.saved += saved.length;
      result.repeated += Number(saved.length>1);
      result.maximum = Math.max(result.maximum,saved.length);
      if (i%8===0) {
        assert.ok(!sent.some(r=>r.attempt===2));
        result.preclaimed++;
      }
      if (retry) {
        assert.ok(sent.length);
        assert.equal(message,"Text sent");
      } else {
        assert.equal(requests.length,1);
        if (sent.length) {
          assert.equal(sent[0].worker===answers[0].worker,message==="Text sent");
          if (message!=="Text sent") result.late++;
        } else {
          assert.equal(message,"Check phone");
          if (i%8!==0) result.missing++;
        }
      }
    }
    if (workers===1 || variant==="exclusive") {
      assert.equal(result.sent,ids.length-(retry ? 0 : result.preclaimed));
      assert.equal(result.repeated,0);
    }
    // Only the original program has exactly one text reply per instance.
    if (retry) {
      delete result.late;
      delete result.missing;
    }
    console.log(JSON.stringify(result));
  } finally { await app.close(); }
}

if (process.send) {
  const [dir,slot,variant] = process.argv.slice(2);
  async function barrier(status) {
    const next = Promise.race([once(process,"message"),once(process,"disconnect")]);
    process.send(status);
    return (await next)[0];
  }
  let app;
  try {
    const exclusive = variant==="exclusive";
    if (exclusive) assert.equal(await barrier("ready"),"open");
    for (let i=0;;i++) {
      try { app = await open(dir,Number(slot),variant); break; }
      catch (error) {
        if (!exclusive) throw error;
        if (error.name==="RecoveryOwnerError") break;
        // Concurrent WAL startup can report SQLITE_BUSY (including 261)
        // before a default open sees the marker. Retry only that open.
        if (error.code!=="ERR_SQLITE_ERROR" || (error.errcode&255)!==5 || i===3) throw error;
        await delay(20);
      }
    }
    const status = exclusive ? app ? "active" : "busy" : "ready";
    if (await barrier(status)==="go" && app) for (const id of ids) await app.client.runner.pump(id);
  } finally {
    await app?.close();
    if (process.connected) process.disconnect();
  }
} else {
  const flags = process.argv.slice(2);
  assert.ok(flags.every(flag=>["--retry","--exclusive"].includes(flag)));
  const retry = flags.includes("--retry");
  const cases = flags.includes("--exclusive") ? [["exclusive",4]] : [["single",1],["shared",4],["expiry",4],["distinct",4]];
  for (const [variant,workers] of cases) {
    const dir = mkdtempSync(join(tmpdir(),"gamma-independent-"));
    try {
      await seed(dir,variant,retry);
      await compete(dir,variant,workers);
      await observe(dir,variant,workers,retry);
    } finally { rmSync(dir,{force:true,recursive:true}); }
  }
}
