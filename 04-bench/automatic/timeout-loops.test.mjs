// A timeout spends a positive interval. An isolated retry can recur even
// if no ordinary reply can repeat. One normal answer can still end it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createManagedMachine, createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { checkTimeoutIteration } from "../../compiler/bin/model/iteration.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { printTimeoutLoops, timeoutLoops } from "../../compiler/bin/model/timeout-loops.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const retry = "send Api.read(n, timeout: 5ms) stay Waiting(n)";
const poll = `module Poll
version 1
external Api { send readonly read(id: Nat, timeout: Duration) -> Ready | TimedOut }
states v1 { Waiting(Nat) terminal Done }
machine Poll uses Api {
  init() => { send Api.read(0, timeout: 5ms) enter Waiting(0) }
  state Waiting(n) {
    on Api.read::TimedOut => { ${retry} }
    on Api.read::Ready => enter Done
  }
}`;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-timeout-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"app.gamma");
  const run = text => {
    writeFileSync(file,text);
    return timeoutLoops(gamma,file);
  };
  const machine = async () => program(gamma,file,await program(gamma,file));
  return { dir,file,run,machine };
}

function proved(report) {
  assert.equal(report.status,"analyzed",report.error ?? report.disagreement?.error);
  for (const row of report.rows) {
    assert.equal(row.status,"proved",row.reason);
    const { boundaries:b,emits } = row.sample;
    assert.equal(b.length,3);
    assert.deepEqual(emits,[row.proof.emits,row.proof.emits]);
    assert.equal(new Set(b.map(x=>x.digest)).size,1);
    for (const key of ["attemptId","version","next","settled","atMs"])
      assert.deepEqual(b.map(x=>x[key]-b[0][key]),[0,1,2].map(i=>i*(key==="atMs" ? row.proof.command.timeoutMs : 1)));
  }
  return report.rows;
}

test("stripped scheduler keeps draining across restarts, until a matching answer",async t => {
  const { dir,run,machine } = fixture(t);
  const report = await run(stripped("04-bench/exp1-scheduler/scheduler.gamma"));
  const [row] = proved(report);
  assert.deepEqual([row.from,row.operation],["Draining","ChildRuntime.cancel_child"]);
  assert.equal(row.proof.emits[0].payload.event,"drain_retry");
  const lines = [];
  printTimeoutLoops(report,s=>lines.push(s));
  assert.match(lines.join("\n"),/5000 ms timeout/);
  const p = await machine();
  // An independent launch with nonzero time, different data and no SMT inputs.
  let now = 120, issued = 0, logs = 0;
  for (let i=0; i<=32; i++) {
    const db = new SqliteGammaStore({ dbPath:join(dir,"job.db"),bootId:"boot-"+i,nowMs:()=>now });
    try {
      const runner = createRunner(p.machine,db,{
        execEmit(c) { if (c.payload.event==="drain_retry") logs++; },
        async execSend(c) {
          assert.deepEqual([c.kind,c.payload,c.attemptId,c.timeoutMs],
            ["ChildRuntime.cancel_child",{ taskId:"job",childId:"child" },2+issued++,5000]);
          if (i===32) return { tag:"Drained" };
          now += c.timeoutMs;
          return { tag:"TimedOut" };
        },
      });
      if (!i) {
        runner.create("job",{ taskId:"job",childId:"child",safeWindowMs:{tag:"Some",value:10} });
        runner.dispatch("job",{kind:"Cancel"});
      }
      now += i;
      assert.equal((await runner.pump("job")).intentsDispatched,1);
      assert.equal(runner.getState("job").state.tag,i===32 ? "Cancelled" : "Draining");
      assert.equal(logs,Math.min(i+1,32));
    } finally { db.close(); }
  }
  assert.equal(issued,33);
});

test("both sibling cancellations and both starter retries work without policies",async t => {
  const { run,dir } = fixture(t);
  writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  for (const [file,ops] of [
    ["04-bench/exp2-payout/payout.gamma",["Checks.cancel_budget","Checks.cancel_compliance"]],
    ["compiler/starter/main.gamma",["Desk.check","Desk.lookup"]],
  ]) {
    const rows = proved(await run(stripped(file)));
    assert.deepEqual(rows.map(r=>r.operation).sort(),ops);
  }
});

test("a real managed deadline aborts an uncooperative adapter four times, then Ready exits",async t => {
  const { run,machine } = fixture(t);
  const [row] = proved(await run(poll));
  assert.deepEqual(row.sample.boundaries.map(b=>b.atMs),[0,5,10]);
  const p = await machine(), signals = [];
  const client = createManagedMachine(p.machine,{ db:":memory:",externals:{} },{
    execEmit(){ assert.fail(); },
    async execSend(c,ctx) {
      signals.push(ctx.signal);
      assert.equal(c.attemptId,signals.length);
      return signals.length===5 ? { tag:"Ready" } : new Promise(()=>{});
    },
  });
  t.after(()=>client.close());
  client.create("a",{});
  for (let i=1; i<=5; i++) {
    await client.runner.pump("a");
    assert.equal(client.get("a").state.tag,i===5 ? "Done" : "Waiting");
    assert.equal(signals.at(-1).aborted,i<5);
  }
});

test("clock and fresh ID can diverge after the two equal samples",async t => {
  const { run,machine } = fixture(t);
  for (const [change,reason,attempts] of [
    [`if now >= 15 { enter Done } else { ${retry} }`,/clock/,3],
    [`if n == 1 { enter Done } else {
      let a = send Api.read(n, timeout: 5ms)
      if a >= 4 { stay Waiting(1) } else { stay Waiting(n) }
    }`,/attempt ID/,4],
  ]) {
    const r = await run(poll.replace(retry,change));
    assert.equal(r.status,"analyzed",r.error);
    const [row] = r.rows;
    assert.deepEqual(row.sample.boundaries.map(b=>b.atMs),[0,5,10]);
    assert.equal(row.status,"open");
    assert.match(row.reason,reason);
    assert.equal(row.proof,undefined);
    const p = await machine();
    let clock = 0;
    const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"later",nowMs:()=>clock });
    try {
      const runner = createRunner(p.machine,db,{async execSend(c){ clock += c.timeoutMs; return {tag:"TimedOut"}; }});
      runner.create("job",{});
      for (let i=1; i<=attempts; i++) {
        await runner.pump("job");
        assert.equal(runner.getState("job").state.tag,i===attempts ? "Done" : "Waiting");
      }
    } finally { db.close(); }
  }
});

test("a log that depends on time leaves repetition open even with identical commands",async t => {
  const { run } = fixture(t);
  const r = await run(poll.replace("external Api {","external Api { emit tick(at: Instant)")
    .replace(retry,"emit Api.tick(now) " + retry));
  assert.equal(r.status,"analyzed",r.error ?? r.disagreement?.error);
  const [row] = r.rows;
  assert.deepEqual(row.sample.emits.map(e=>e[0].payload.at),[5,10]);
  assert.equal(row.status,"open");
  assert.match(row.reason,/clock/);
});

test("changes in state, other work, alarms, dispatch cutoffs and blocked sends stay unproved",async t => {
  const { run } = fixture(t);
  for (const code of [
    poll.replace(retry,"if n < 4 { send Api.read(n, timeout: 5ms) stay Waiting(n + 1) } else { enter Done }"),
    poll.replace("enter Waiting(0)","send Api.read(1, timeout: 5ms) enter Waiting(0)"),
    poll.replace("state Waiting(n) {","state Waiting(n) after 1s => Alarm { on Alarm => enter Done"),
    poll.replace("timeout: Duration","timeout: Duration, safe_until: Instant")
      .replaceAll("timeout: 5ms","timeout: 5ms, safe_until: 100").replace("Ready | TimedOut","Expired | Ready | TimedOut")
      .replace("::Ready","::{Ready | Expired}"),
    poll + "\ncontract { enforce only_one on Api.read(sent) => sent == 1 }",
    poll.replace(retry,`if n == 1 { ${retry} } else { enter Done }`),
  ]) {
    const r = await run(code);
    assert.equal(r.status,"analyzed",r.error ?? code);
    assert.equal(r.rows[0].status,"open",code);
    assert.equal(r.rows[0].sample,undefined);
  }
  assert.equal(await run(poll.replace(retry,"enter Done")),undefined);
});

test("a rehashed timeout file cannot alter the request, omit a log or inspect metadata",async t => {
  const { run,machine } = fixture(t);
  const [row] = proved(await run(stripped("04-bench/exp1-scheduler/scheduler.gamma")));
  const p = await machine();
  const proof = JSON.parse(JSON.stringify(row.proof));
  const verify = (c,m=p.machine) => checkTimeoutIteration(gamma,{...p,machine:m},c);
  const edit = f => {
    const { digest,...data } = structuredClone(proof);
    f(data);
    return { ...data,digest:hash(JSON.stringify(data)) };
  };
  assert.equal(verify(proof),row.line);
  assert.throws(()=>verify({...proof,digest:"stale"}),/Changed program/);
  assert.throws(()=>verify(edit(c=>c.command.timeoutMs++)),/does not close/);
  assert.throws(()=>verify(edit(c=>c.command.payload.childId+="changed")),/does not close/);
  assert.throws(()=>verify(edit(c=>c.emits=[])),/Another effect/);
  assert.throws(()=>verify(proof,{ ...p.machine,step(s,e,...args){
    void e.attemptId;
    return p.machine.step(s,e,...args);
  } }),/delivery ID/);
});

test("a store that changes only the next duration contradicts the generated command",async t => {
  const { run } = fixture(t);
  const proto = SqliteGammaStore.prototype;
  const original = proto.persistTransitionInTx;
  t.mock.method(proto,"persistTransitionInTx",function(...args) {
    original.apply(this,args);
    this.db.exec("UPDATE outbox SET timeout_ms = 6 WHERE status='Pending' AND attempt_id > 1");
  });
  const r = await run(poll);
  assert.equal(r.status,"disagreement",r.error);
  assert.match(r.disagreement.error,/SQLite queue/);
  assert.equal(r.rows[0].proof,undefined);
});
