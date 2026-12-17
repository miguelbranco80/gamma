// Hold a real Phone.text open while a second process tries to recover it.
// The phone saves messages in a separate file before replying.
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { edits } from "../../litter/edits.mjs";

const root = resolve(import.meta.dirname,"../../..");
const id = "Saturday";
const busy = {name:"RecoveryOwnerError"};

function build(t,retry,mutation) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-owner-"));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  function edit(file,from,to,out=file) {
    const text = readFileSync(file,"utf8");
    assert.equal(text.split(from).length,2);
    writeFileSync(out,text.replace(from,to));
  }
  let runtime = join(root,"runtime/src");
  if (mutation) {
    cpSync(runtime,join(dir,"runtime"),{recursive:true});
    runtime = join(dir,"runtime");
    edit(join(runtime,"sqlite-store.ts"),...mutation);
  }
  let file = join(root,"04-bench/litter/cleanup.gamma");
  if (retry) {
    const [,from,to] = edits.find(([label])=>label==="Resend after restart");
    edit(file,from,to,join(dir,"retry.gamma"));
    file = join(dir,"retry.gamma");
  }
  execFileSync(join(root,"compiler/bin/gamma"),["build",file,join(dir,"client.ts"),
    "--runtime-import",pathToFileURL(join(runtime,"index.ts")).href]);
  return dir;
}

async function open(dir) {
  const {createCleanup,cleanupViews} = await import(pathToFileURL(join(dir,"client.ts")).href);
  const phone = new DatabaseSync(join(dir,"phone.sqlite"));
  phone.exec("CREATE TABLE IF NOT EXISTS messages(attempt INTEGER, teams INTEGER)");
  const insert = phone.prepare("INSERT INTO messages VALUES (?,?)");
  return {
    client(bootId,options={},beforeSave,afterSave) {
      return createCleanup({
        db:join(dir,"worker.sqlite"),bootId,nowMs:()=>0,...options,
        externals:{
          Desk:{count:async()=>({tag:"SignedUp",value:9})},
          Phone:{async text({teams},ctx) {
            if (beforeSave) await beforeSave(ctx);
            insert.run(ctx.attemptId,teams);
            if (afterSave) await afterSave();
            return {tag:"Accepted"};
          }},
        },
      });
    },
    board:client=>cleanupViews.v1(client.get(id).state).message,
    saved:()=>phone.prepare("SELECT * FROM messages ORDER BY rowid").all().map(r=>[r.attempt,r.teams]),
    close:()=>phone.close(),
  };
}

async function queue(client) {
  client.create(id,{site:"Hill",date:"2027-01-09",captain:"Lee"});
  await client.runner.pump(id);
  client.choose(id,{narrow:true});
}

async function hold(dir) {
  const app = await open(dir);
  const client = app.client("before",{exclusiveRecovery:true},null,async()=>{
    const reply = Promise.race([once(process,"message"),once(process,"disconnect")]);
    process.send("saved");
    if ((await reply)[0]!=="reply") process.exit(71);
  });
  try {
    await queue(client);
    await client.runner.pump(id);
  } finally {
    await client.close();
    app.close();
    if (process.connected) process.disconnect();
  }
}

async function race(t,{retry=false,crash=false,mutation}={}) {
  const dir = build(t,retry,mutation);
  const app = await open(dir);
  const child = fork(import.meta.filename,["holder",dir],{timeout:15000});
  const exited = once(child,"exit");
  try {
    const [status] = await Promise.race([once(child,"message"),exited]);
    assert.equal(status,"saved");
    assert.deepEqual(app.saved(),[[2,5]]);
    if (mutation) {
      const rival = app.client("rival");
      try { await rival.runner.pump(id); } finally { await rival.close(); }
    } else {
      assert.throws(()=>app.client("rival"),busy);
      assert.throws(()=>app.client("rival",{exclusiveRecovery:true}),busy);
    }
    child.send(crash ? "exit" : "reply");
    assert.deepEqual(await exited,[crash ? 71 : 0,null]);

    // No manual cleanup of the sidecar. An omitted flag still reserves it.
    const next = app.client("next");
    try {
      if (!mutation) assert.throws(()=>app.client("late"),busy);
      await next.runner.pump(id);
      assert.equal(app.board(next),crash && !retry ? "Check phone" : "Text sent");
      return app.saved();
    } finally { await next.close(); }
  } finally {
    if (child.connected) child.disconnect();
    await exited;
    app.close();
  }
}

if (process.argv[2]==="holder") {
  await hold(process.argv[3]);
} else {
  test("a rival cannot open until close, then sees the original reply",async t=>{
    assert.deepEqual(await race(t,{retry:true}),[[2,5]]);
  });

  test("abrupt worker exit releases the lock but leaves the phone's answer unknown",async t=>{
    assert.deepEqual(await race(t,{crash:true}),[[2,5]]);
    assert.deepEqual(await race(t,{crash:true,retry:true}),[[2,5],[3,5]]);
  });

  test("losing either the OS lock or its durable requirement lets a live rival cause a resend",async t=>{
    for (const mutation of [
      ["PRAGMA busy_timeout = 0; BEGIN IMMEDIATE","PRAGMA busy_timeout = 0;"],
      [`this.db.exec("INSERT INTO runtime_requirements (feature) VALUES ('exclusiveRecovery')");`,""],
    ]) {
      assert.deepEqual(await race(t,{retry:true,mutation}),[[2,5],[3,5]]);
    }
  });

  test("a previously opened client checks ownership again between claim and adapter",async t=>{
    const skipCheck = ["this.#checkOwner();\n    return this.#currentClaim.get(","return this.#currentClaim.get("];
    for (const mutation of [null,skipCheck]) {
      const app = await open(build(t,false,mutation));
      let owner, armed = false;
      const old = app.client("old",{nowMs() {
        if (armed && !owner && old.store.db.prepare(
          "SELECT 1 FROM outbox WHERE kind='Phone.text' AND status='Dispatched'"
        ).get()) owner = app.client("new",{exclusiveRecovery:true});
        return 0;
      }});
      try {
        await queue(old);
        armed = true;
        await assert.rejects(old.runner.pump(id),busy);
        assert.ok(owner);
        assert.deepEqual(app.saved(),mutation ? [[2,5]] : []);
      } finally {
        await old.close();
        await owner?.close();
        app.close();
      }
    }
  });

  test("closing a managed client cannot recall a callback that ignores shutdown",{timeout:10000},async t=>{
    const app = await open(build(t,true));
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const retired = Promise.withResolvers();
    const old = app.client("old",{exclusiveRecovery:true},ctx=>{
      entered.resolve(ctx.signal);
      return release.promise;
    },()=>retired.resolve());
    let next;
    try {
      await queue(old);
      old.start();
      const signal = await entered.promise;
      await old.close();
      assert.ok(signal.aborted);
      next = app.client("new");
      await next.runner.pump(id);
      assert.equal(app.board(next),"Text sent");
      assert.deepEqual(app.saved(),[[3,5]]);
      release.resolve();
      await retired.promise;
      assert.deepEqual(app.saved(),[[3,5],[2,5]]);
      assert.equal(app.board(next),"Text sent");
    } finally {
      release.resolve();
      await next?.close();
      app.close();
    }
  });
}
