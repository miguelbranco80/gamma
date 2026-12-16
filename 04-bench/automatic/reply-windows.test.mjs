import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { hash } from "../../compiler/bin/model/load.mjs";
import { replyWindows } from "../../compiler/bin/model/reply-windows.mjs";
import { gallery, lanes, gamma, check } from "./reply-window-cases.mjs";

const change = guard => gallery.replace("now < s.cutoff",guard);

function certificate(dir,alignment,result) {
  const file = join(dir,result.proof.file);
  assert.equal(hash(readFileSync(file)),result.proof.digest);
  assert.equal(result.proof.alignment,alignment.proof.digest);
  const run = spawnSync("z3",[file],{ encoding:"utf8",timeout:5000 });
  assert.equal(run.status,0,run.stderr);
  const actual = run.stdout.trim().split(/\r?\n/);
  assert.deepEqual(actual,result.proof.expected);
  for (const row of result.rows) for (const [i,name] of ["before","at","after"].entries()) {
    const n = row.check + 2*i;
    assert.deepEqual(actual.slice(n,n+2),row.labels.map(label => label === row.zones[name] ? "sat" : "unsat"));
  }
}

// A second clock, input and real adapter handoff. Do not use the
// proposer's inputs, decision model, scripted runner or replay helpers.
async function actual(machine,when,alarmFirst) {
  let now = 0, answer;
  const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"example",nowMs:()=>now });
  try {
    const runner = createRunner(machine,db,{ execSend:claim => {
      assert.equal(claim.payload.code,"solo");
      return new Promise(resolve => { answer = () => resolve({ tag:"Pass",value:"gold" }); });
    } });
    runner.create("job",{ entry:"solo" });
    const pending = runner.pump("job");
    assert.equal(db.db.prepare("SELECT status FROM outbox").get().status,"Dispatched");
    now = when;
    if (alarmFirst) assert.equal((await runner.pump("job")).timersFired,1);
    answer();
    await pending;
    if (!alarmFirst) {
      now = Math.max(100,now);
      assert.equal((await runner.pump("job")).timersFired,1);
    }
    const row = db.db.prepare("SELECT status FROM outbox").get();
    assert.equal(row.status,alarmFirst ? "Cancelled" : "Settled");
    return runner.getState("job").state.tag;
  } finally { db.close(); }
}

test("the same claimed answer can fill an empty slot just before, at or just after a live alarm", async t => {
  for (const [guard,accepts] of [
    ["now < s.cutoff",[true,false,false]],
    ["now <= s.cutoff",[true,true,false]],
    ["now == s.cutoff",[false,true,false]],
    ["now > s.cutoff",[false,false,true]],
  ]) {
    const { dir,bindings,alignment,result,row } = await check(t,change(guard));
    certificate(dir,alignment,result);
    assert.equal(row.status,"witnessed");
    const { start,event,points } = row.sample;
    assert.equal(event.attemptId,start.call.attemptId);
    assert.equal(event.claimGen,start.call.claimGen);
    assert.equal(start.alarm.dueAtMs,100);
    assert.deepEqual(start.state.value.prize,{ tag:"None" });
    assert.deepEqual(points.map(p=>p.atMs),[99,100,101]);
    assert.deepEqual(points.map(p=>p.outcome),accepts.map(v=>v ? "filled" : "empty"));
    for (const [i,point] of points.entries()) {
      assert.equal(point.replyFirst.to,accepts[i] ? "Award" : "Closed");
      assert.equal(point.replyFirst.to,await actual(bindings.galleryMachine,point.atMs,false));
      assert.equal(point.replyFirst.reply,"settled");
      if (i === 0) assert.equal(point.alarmFirst,undefined);
      else {
        assert.equal(point.alarmFirst.to,await actual(bindings.galleryMachine,point.atMs,true));
        assert.equal(point.alarmFirst.reply,"retired");
        assert.equal(point.alarmFirst.alarm,"Fired");
      }
    }
  }
});

test("each named lane runs against its own adapter call and storage slot", async t => {
  const { result } = await check(t,lanes);
  assert.deepEqual(result.rows.map(r => [r.event,r.field,r.zones.at]),[
    ["Hall.judge.a::Score","saved.first","empty"],["Hall.judge.b::Score","saved.second","filled"],
  ]);
  const [a,b] = result.rows.map(r=>r.sample);
  assert.equal(a.start.rowsDigest,b.start.rowsDigest);
  assert.equal(a.start.call.attemptId,1);
  assert.equal(b.start.call.attemptId,2);
  assert.deepEqual(a.points.map(p=>p.replyFirst.to),["First","NoneWon","NoneWon"]);
  assert.deepEqual(b.points.map(p=>p.replyFirst.to),["Second","Second","NoneWon"]);
  assert.equal(b.points[1].alarmFirst.to,"NoneWon");
});

test("both sides of a shifted test and both sides of the original alarm are exercised", async t => {
  for (const [guard,offset,at] of [["now + 17ms < s.cutoff",-17,"empty"],["now <= s.cutoff + 17ms",17,"filled"]]) {
    const { row } = await check(t,change(guard));
    assert.equal(row.offset,offset);
    assert.equal(row.zones.at,at);
    const { points } = row.sample;
    assert.deepEqual(points.map(p=>p.atMs),[99,100,101,99+offset,100+offset,101+offset].sort((a,b)=>a-b));
    for (const p of points) {
      assert.equal(p.outcome,row.zones[p.when]);
      assert.equal(!!p.alarmFirst,p.atMs >= 100);
    }
  }
});

test("the fact can concern a Boolean or a next tag that cancels the alarm", async t => {
  const bool = gallery.replace("Option<String>","Bool").replace("prize: None","prize: false")
    .replace("prize: Some(value)","prize: true")
    .replace(/match s.prize \{[^]*?\n    \}/,"if s.prize { enter Award(entry) } else { enter Closed }");
  const tag = gallery.replace(/stay Open \{ cutoff: s.cutoff[^]*?else \{ stay Open\(s\) \}/,
    "enter Award(value) } else { enter Closed }");
  const a = (await check(t,bool)).row;
  assert.deepEqual(a.zones,{ before:"true",at:"false",after:"false" });
  assert.equal(a.sample.points[0].replyFirst.to,"Award");
  const b = (await check(t,tag)).row;
  assert.deepEqual(b.zones,{ before:"Award",at:"Closed",after:"Closed" });
  assert.equal(b.sample.points[1].replyFirst.alarm,"Cancelled");
});

test("a late pump can leave one call live across a narrow window, without extending a timeout", async t => {
  const { row } = await check(t,gallery.replace("250ms","4ms"));
  assert.equal(row.sample.start.call.atMs,98);
  for (const p of row.sample.points) assert.ok(p.atMs-98 < 4);
  const short = await check(t,gallery.replace("250ms","2ms"));
  assert.equal(short.row.sample,undefined);
});

test("unaligned dates and payload conditions do not give an exact split", async t => {
  for (const source of [gallery.replace("now + 100ms","now + 70ms"),
      change("now < s.cutoff && value == entry"),change("now < s.cutoff || now == s.cutoff + 11ms")]) {
    assert.equal((await check(t,source)).result,undefined);
  }
});

test("zero delay, a slot already filled and a rejecting contract cannot confirm a conditional proof", async t => {
  for (const source of [gallery.replaceAll("100ms","0ms"),gallery.replace("prize: None","prize: Some(entry)"),
      gallery+"\ncontract { enforce differs on Jury.inspect::Pass(item, answer) => item != entry }"]) {
    const { row } = await check(t,source);
    assert.equal(row.status,"conditional");
    assert.equal(row.sample,undefined);
  }
});

test("a stale source digest, changed adapter claim or different active generation cannot confirm the sample", async t => {
  const { file,alignment } = await check(t,gallery);
  const stale = structuredClone(alignment);
  stale.program.digest = "different";
  assert.equal((await replyWindows(gamma,file,stale)).status,"unverified");
  const proto = SqliteGammaStore.prototype, claim = proto.claimPendingOutbox, timers = proto.findDueTimers;
  const hook = t.mock.method(proto,"claimPendingOutbox",function(...args) {
    return claim.apply(this,args).map(c=>({ ...c,payload:{ code:"changed" } }));
  });
  const changed = await replyWindows(gamma,file,alignment);
  assert.ok(changed.gaps.includes("Different live SQLite request"));
  assert.equal(changed.rows[0].sample,undefined);
  hook.mock.restore();
  t.mock.method(proto,"findDueTimers",function(...args) {
    const rows = timers.apply(this,args);
    return args[1] === Number.MAX_SAFE_INTEGER ? rows.map(r=>({ ...r,timerId:r.timerId+17 })) : rows;
  });
  const mutated = await replyWindows(gamma,file,alignment);
  assert.ok(mutated.gaps.includes("Different stored alarm"));
  assert.equal(mutated.rows[0].sample,undefined);
});
