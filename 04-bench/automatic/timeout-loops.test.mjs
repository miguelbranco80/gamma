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

const rotating = `module Rotation
version 1
external Api {
  emit log(id: Nat)
  send readonly first(id: Nat, timeout: Duration) -> Ready | TimedOut
  send readonly second(id: Nat, timeout: Duration) -> Ready | TimedOut
}
states v1 { First(Nat) Second(Nat) terminal Done }
machine Rotation uses Api {
  init() => { send Api.first(4, timeout: 5ms) enter First(4) }
  state First(n) {
    on Api.first::TimedOut => {
      emit Api.log(n)
      send Api.second(n + 1, timeout: 8ms)
      enter Second(n + 1)
    }
    on Api.first::Ready => enter Done
  }
  state Second(n) {
    on Api.second::TimedOut => {
      send Api.first(n - 1, timeout: 5ms)
      enter First(n - 1)
    }
    on Api.second::Ready => enter Done
  }
}`;

test("a rotation restores every phase including unequal durations, payloads and emits",async t => {
  const { run,machine } = fixture(t);
  const r = await run(rotating);
  assert.equal(r.status,"analyzed",r.error ?? r.disagreement?.error);
  const row = r.rows.find(r=>r.from==="First");
  assert.equal(row.status,"proved",row.reason);
  const { sample,proof } = row;
  assert.equal(sample.period,2);
  assert.deepEqual(sample.trace.map(s=>s.atMs),[0,5,13,18,26]);
  assert.deepEqual(sample.boundaries.map(b=>b.attemptId),[1,3,5]);
  assert.deepEqual(sample.emits.map(e=>e.length),[1,0,1,0]);
  const [other] = proof.following;
  assert.deepEqual([other.state,other.command.kind,other.command.timeoutMs,other.command.payload],
    [{ tag:"Second",value:5 },"Api.second",8,{id:5}]);
  const p = await machine();
  assert.equal(checkTimeoutIteration(gamma,p,proof),row.line);
  const { digest,...data } = structuredClone(proof);
  const verify = () => checkTimeoutIteration(gamma,p,{ ...data,digest:hash(JSON.stringify(data)) });
  data.following[0].command.timeoutMs++;
  assert.throws(verify,/does not close/);
  data.following = [];
  assert.throws(verify,/does not close/);
});

test("a later phase can read time, even with matching endpoints and full intermediate agreement",async t => {
  const { run } = fixture(t);
  const r = await run(rotating.replace("send Api.first(n - 1","if now >= 39 { enter Done } else { send Api.first(n - 1")
    .replace("enter First(n - 1)","enter First(n - 1) }"));
  assert.equal(r.status,"analyzed",r.error ?? r.disagreement?.error);
  const row = r.rows.find(r=>r.from==="First");
  assert.equal(row.sample.period,2);
  assert.deepEqual(row.sample.boundaries.map(b=>b.atMs),[0,13,26]);
  assert.equal(row.status,"open");
  assert.match(row.reason,/clock/);
  assert.equal(row.proof,undefined);
});

const payments = name => resolve(import.meta.dirname,"../exp4-payments/" + name + ".gamma");

test("a Writer keeps the exact assigned caller and cannot rely on a fabricated queue",async t => {
  const file = payments("writer");
  const r = await timeoutLoops(gamma,file);
  const [row] = proved(r);
  const { proof,sample } = row;
  assert.equal(r.local.task.version,2);
  assert.equal(proof.queue.operation,"Ledger.record");
  assert.deepEqual(proof.queue.head,proof.command.payload.item);
  assert.deepEqual(sample.trace.map(t=>t.event),["Init","Approvals.check::Granted","Bank.post::Posted",
    "Init","Storage.write::Submitted","Storage.watch::TimedOut","Storage.watch::TimedOut"]);
  const fresh = async file => program(gamma,file,await program(gamma,file));
  const p = await fresh(file);
  const { digest,...data } = structuredClone(proof);
  const check = () => checkTimeoutIteration(gamma,p,{ ...data,digest:hash(JSON.stringify(data)) });
  assert.equal(check(),row.line);
  data.queue.head.payment.payee += "other";
  assert.throws(check,/Contract queued_item/);
  delete data.queue;
  assert.throws(check,/assigned queue/);

  // Start independently with different numbers, data and pump delays.
  const task = await fresh(payments("payout-v2"));
  let now = 230;
  const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"caller",nowMs:()=>now });
  t.after(()=>db.close());
  const queue = db.linkWriter(task.machine,p.machine,assert.fail);
  const runner = createRunner(task.machine,db,{ async execSend(c) {
    if (c.kind==="Approvals.check") return {tag:"Granted",value:"permit"};
    assert.equal(c.kind,"Bank.post");
    return {tag:"Posted",value:"entry"};
  } });
  runner.create("alice",{ operation:"transfer-27",payee:"Alice",currency:"CHF",gross:7200 });
  for (let i=0; i<2; i++) await runner.pump("alice");
  const batch = queue.flush();
  assert.ok(batch);
  const saved = () => db.db.prepare("SELECT * FROM local_calls WHERE caller='alice'").get();
  const before = saved();
  assert.equal(before.batch,batch);
  assert.equal(before.answer_json,null);
  const writer = createRunner(p.machine,db,{ async execSend(c) {
    if (c.kind==="Storage.write") return {tag:"Submitted"};
    assert.equal(c.kind,"Storage.watch");
    assert.deepEqual(c.payload.item,JSON.parse(before.subject_json));
    assert.equal(c.timeoutMs,5000);
    now += c.timeoutMs;
    return {tag:"TimedOut"};
  } });
  for (let i=0; i<=20; i++) {
    now += i;
    assert.equal((await writer.pump(batch)).intentsDispatched,1);
    assert.equal(writer.getState(batch).state.tag,"Watching");
    assert.equal(runner.getState("alice").state.tag,"Recording");
    assert.deepEqual(saved(),before);
  }
});

test("without a peer there is no Writer proof and changed waiting data fails replay",async t => {
  const { run,dir } = fixture(t);
  const read = name => stripped("04-bench/exp4-payments/" + name + ".gamma");
  writeFileSync(join(dir,"protocol.gamma"),read("protocol"));
  const unavailable = await run(read("writer"));
  assert.equal(unavailable.status,"unsupported",unavailable.error);
  assert.match(unavailable.reason,/matching local peer/);
  assert.equal(unavailable.rows[0].proof,undefined);

  writeFileSync(join(dir,"task.gamma"),read("payout"));
  let changes = 0;
  const proto = SqliteGammaStore.prototype;
  const original = proto.persistTransitionInTx;
  t.mock.method(proto,"persistTransitionInTx",function(...args) {
    original.apply(this,args);
    if (args[4].outboxCmds.some(c=>c.kind==="Storage.watch" && c.attemptId===3)) {
      changes += this.db.prepare("UPDATE local_calls SET subject_json=json_set(subject_json,'$.posting','changed')").run().changes;
    }
  });
  const drift = await run(read("writer"));
  assert.ok(changes);
  assert.equal(drift.status,"disagreement",drift.error);
  assert.match(drift.disagreement.error,/Local subject|Assigned work/);
  assert.equal(drift.rows[0].proof,undefined);
});

test("the timer pump dispatched the first badge before a pending retry boundary existed", async t=>{
  const {subjects} = await import("../auto-holdout/subjects.mjs");
  const source = subjects.find(s=>s.id==="badge/retry-after-loss").source;
  const {run,machine} = fixture(t);
  const [{sample}] = proved(await run(source));
  assert.equal(sample.initialTimeoutSteps,1);
  assert.deepEqual(sample.trace.map(t=>t.atMs),[0,0,7000,11000,15000,19000]);
  assert.deepEqual(sample.boundaries.map(b=>b.attemptId),[3,4,5]);
  assert.deepEqual(sample.boundaries.map(b=>b.atMs),[11000,15000,19000]);

  // Independent execution. The timer's pump claims and sends, while
  // its replacement remains Pending until another pump takes it.
  const p = await machine();
  let now = 0;
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"timer",nowMs:()=>now});
  try {
    const calls = [];
    const runner = createRunner(p.machine,db,{execSend(c) {
      calls.push([c.kind,c.attemptId,now]);
      if (c.kind==="Press.proof") return {tag:"Ready",value:"speaker"};
      now += c.timeoutMs;
      return {tag:"TimedOut"};
    }});
    runner.create("job",{order:"301",person:"speaker"});
    await runner.pump("job");
    now = 7000;
    await runner.pump("job");
    assert.deepEqual(calls,[["Press.proof",1,0],["Press.print",2,7000]]);
    const active = ()=>db.db.prepare("SELECT attempt_id,status FROM outbox WHERE status!='Settled'")
      .all().map(r=>[r.attempt_id,r.status]);
    assert.deepEqual(active(),[[3,"Pending"]]);
    await runner.pump("job");
    assert.deepEqual(active(),[[4,"Pending"]]);
  } finally { db.close(); }

  const changed = source.replace(/send Press\.print\(order, text, timeout: 4s\)\s+stay Printing\(text\)/,
    "if now >= 19000 { enter Desk } else { $& }");
  assert.notEqual(changed,source);
  const report = await run(changed);
  assert.equal(report.status,"analyzed",report.error);
  assert.equal(report.rows[0].sample,undefined);
  assert.equal(report.rows[0].proof,undefined);
});
