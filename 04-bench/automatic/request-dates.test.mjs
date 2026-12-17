import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore,createRunner } from "../../runtime/src/index.ts";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { scriptedRun } from "../../compiler/bin/model/scripted-run.mjs";
import { requestDates } from "../../compiler/bin/model/request-dates.mjs";
import { shortRequestDates } from "../../compiler/bin/model/request-date-text.mjs";
import { example,gamma,parcel,later,fixed } from "./request-date-cases.mjs";

async function check(t,source) {
  const { dir,file } = example(t,source);
  const { bindings,digest } = await compile(gamma,file);
  const result = await requestDates(gamma,file,digest,dir);
  assert.equal(result.status,"analyzed",result.error);
  assert.equal(result.program.digest,digest);
  const path = join(dir,result.proof.file);
  assert.equal(hash(readFileSync(path)),result.proof.digest);
  const z3 = spawnSync("z3",[path],{ encoding:"utf8",timeout:5000 });
  assert.equal(z3.status,0,z3.stderr);
  assert.deepEqual(z3.stdout.trim().split(/\r?\n/),result.proof.expected);
  return { result,row:result.rows[0],machine:bindings.parcelMachine,file };
}

// A different clock oracle. The runner sees the new time only after
// the write is marked Dispatched. No scripted runner or injected pause.
async function delayed(machine,a,b,dispatch) {
  let current = 60, db, observed;
  const calls = [];
  db = new SqliteGammaStore({ dbPath:":memory:",bootId:"ordinary",nowMs:() => {
    const claim = db?.db.prepare("SELECT status,lease_until_ms FROM outbox WHERE status='Dispatched'").get();
    if (claim) { observed = claim; current = dispatch; }
    return current;
  } });
  try {
    const runner = createRunner(machine,db,{ execSend(claim) {
      calls.push([current,claim.payload.card,claim.safeUntilMs]);
      return { tag:"Filed" };
    } });
    runner.create("box",{ a,b });
    current = 120;
    const stats = await runner.pump("box");
    assert.equal(stats.timersFired,1);
    assert.equal(observed.lease_until_ms,120+db.leaseDurationMs);
    assert.equal(stats.intentsDispatched,calls.length);
    assert.equal(stats.intentsExpired,1-calls.length);
    assert.equal(runner.getState("box").state.tag,calls.length ? "Success" : "Missed");
    return calls;
  } finally { db.close(); }
}

test("a claim can expire between queueing the write and invoking the adapter", async t => {
  const fields = ["sent.card.inspect_by","sent.card.use_by"];
  for (const [source,proof,cut] of [[parcel,"minimum",Math.min],[later,"maximum",Math.max],[fixed,fields[1],(_,b)=>b]]) {
    const { row,machine,result } = await check(t,source);
    assert.deepEqual(row.fields,fields);
    assert.deepEqual(row.proved,[proof]);
    assert.equal(row.status,"proved");
    assert.deepEqual(result.proof.expected,["sat",...["minimum","maximum",...fields].map(x=>x===proof?"unsat":"sat")]);
    assert.deepEqual(row.samples.map(s=>s.first),fields);
    for (const s of row.samples) {
      assert.equal(s.queued,60);
      const [a,b] = fields.map(k=>s.dates[k]);
      assert.equal(s.command.safeUntilMs,cut(a,b));
      if (cut(a,b)>Math.min(a,b)) {
        const inside = Math.min(a,b)+1;
        assert.ok(inside<cut(a,b));
        assert.equal(s.points.find(p=>p.atMs===inside).status,"adapter");
      }
      const times = s.points.map(p=>p.atMs);
      for (const edge of [a,b]) for (const d of [-1,0,1]) assert.ok(times.includes(edge+d));
      for (const point of s.points) {
        assert.equal(point.claimedAtMs,s.queued);
        assert.equal(point.claimGen,1);
        assert.equal(point.leaseUntilMs,s.points[0].leaseUntilMs);
        assert.equal(point.status,point.atMs < cut(a,b) ? "adapter" : "expired");
        assert.equal(point.state,point.status === "adapter" ? "Filing" : "Missed");
      }
    }
    for (const [a,b] of [[160,700],[700,160]]) for (const when of [120,159,160,161,699,700,701]) {
      const cutoff = cut(a,b);
      const expected = when < cutoff ? [[when,{inspectBy:a,useBy:b},cutoff]] : [];
      assert.deepEqual(await delayed(machine,a,b,when),expected);
    }
  }
});

test("a lost handoff strictly between dates contradicts the separate trial", async t => {
  const { file } = example(t,fixed);
  const proto = SqliteGammaStore.prototype, check = proto.checkHandoff;
  t.mock.method(proto,"checkHandoff",function(cmd,start,at) {
    if (cmd.payload.card.inspectBy<at && at<cmd.safeUntilMs) return false;
    return check.call(this,cmd,start,at);
  });
  const report = await requestDates(gamma,file);
  assert.equal(report.status,"disagreement");
  const { command,atMs } = report.disagreement;
  assert.ok(command.payload.card.inspectBy<atMs && atMs<command.safeUntilMs);
  assert.deepEqual(shortRequestDates(report),[]);
});

test("a one-tick gap still tests equality without suggesting a later handoff", async t => {
  const { row,result } = await check(t,fixed.replace("use_by: b","use_by: a + 1ms"));
  assert.equal(row.samples.length,1);
  const [s] = row.samples, at = s.dates[s.first];
  assert.equal(s.command.safeUntilMs,at+1);
  assert.equal(s.points.find(p=>p.atMs===at).status,"adapter");
  assert.equal(s.points.find(p=>p.atMs===at+1).status,"expired");
  assert.match(shortRequestDates(result).join(" "),/test adapter called at sent.card.inspect_by/);
  assert.doesNotMatch(shortRequestDates(result).join(" "),/separate runs/);
});

test("an initial write and a helper choosing among three outgoing dates", async t => {
  const prompt = parcel.replace("init() => enter Waiting\n  state Waiting after 60ms => Start {\n    on Start => {","init() => {")
    .replace("    }\n  }\n  state Filing","  }\n  state Filing").replace("{ Waiting Filing","{ Filing");
  const { row } = await check(t,prompt);
  assert.deepEqual(row.proved,["minimum"]);
  assert.ok(row.samples.every(s => s.queued === 0));
  const three = parcel.replace("use_by: Instant","use_by: Instant, seal_by: Instant")
    .replace("use_by: b","use_by: b, seal_by: third").replace("b: Instant) uses","b: Instant,third: Instant) uses")
    .replace("  if c.inspect_by","  let end = if c.inspect_by")
    .replace("else { c.use_by }","else { c.use_by }\n  if end < c.seal_by { end } else { c.seal_by }");
  const all = await check(t,three);
  assert.deepEqual(all.row.proved,["minimum"]);
  assert.deepEqual(all.row.samples.map(s=>s.first),all.row.fields);
  assert.equal(all.row.samples.length,3);
});

test("a tie, a blocked command and dates outside the clock budget cannot confirm a rule", async t => {
  for (const source of [parcel.replace("use_by: b","use_by: a"),
      parcel+"\ncontract { enforce refuse on Desk.file(x) => x.inspect_by != x.inspect_by }",
      parcel.replace("use_by: b","use_by: now + 3000000000ms")]) {
    const { row } = await check(t,source);
    assert.ok(row.conditional.includes("minimum"));
    assert.deepEqual(row.samples,[]);
    assert.deepEqual(row.proved,[]);
  }
  const { file } = example(t,parcel);
  assert.equal((await requestDates(gamma,file,"stale")).status,"unverified");
});

test("a mutated lease or a claim with an altered date contradicts the requested delay experiment", async t => {
  const { file } = example(t,parcel);
  const proto = SqliteGammaStore.prototype, claim = proto.claimPendingOutbox;
  for (const change of ["lease","payload"]) {
    const mock = t.mock.method(proto,"claimPendingOutbox",function(...args) {
      const rows = claim.apply(this,args);
      if (rows.length) {
        if (change === "lease") this.db.exec("UPDATE outbox SET lease_until_ms = lease_until_ms + 1");
        else rows[0].payload.card.inspectBy++;
      }
      return rows;
    });
    const report = await requestDates(gamma,file);
    assert.equal(report.status,"disagreement");
    assert.equal(report.disagreement.queued,60);
    assert.equal(report.rows[0].samples.length,0);
    mock.mock.restore();
  }
});

test("the simulated pause applies only to its selected claim and never rewinds the clock", async t => {
  const { machine } = await check(t,parcel);
  const attempt = pause => scriptedRun({ machine },async run => {
    await run.step({ atMs:0,init:{ a:70,b:80 } });
    await run.step({ atMs:60,event:{ kind:"Start",timerId:1,payload:{ at:60 } } });
    return { calls:run.calls.map(c=>c.atMs),state:run.state().tag };
  },{ pause });
  assert.deepEqual(await attempt(),{calls:[60],state:"Filing"});
  assert.deepEqual(await attempt({attemptId:2,untilMs:81}),await attempt());
  assert.deepEqual(await attempt({attemptId:1,untilMs:69}),{calls:[69],state:"Filing"});
  assert.deepEqual(await attempt({attemptId:1,untilMs:70}),{calls:[],state:"Missed"});
  await assert.rejects(attempt({attemptId:1,untilMs:59}),/Invalid pause/);
});

test("two independent replies can determine one timer-issued cutoff", async t => {
  const source = `module Parcel
version 1
type Card { inspect_by: Instant, use_by: Instant }
external Desk {
  send readonly query(timeout: Duration) -> Answer(Instant) | TimedOut lanes(left,right)
  send file(card: Card, timeout: Duration, safe_until: Instant) -> Filed | Expired | TimedOut | UncertainCrash
}
event { First, Second, Third, Fourth }
states v1 {
  Waiting { a: Option<Instant>, b: Option<Instant> }
  Filing
  terminal Success
  terminal Missed
}
machine Parcel() uses Desk {
  init() => {
    send Desk.query.left(timeout: 1s)
    send Desk.query.right(timeout: 1s)
    enter Waiting { a: None,b: None }
  }
  state Waiting(s) after 60ms => Start {
    on First => stay Waiting(s)
    on Second => stay Waiting(s)
    on Third => stay Waiting(s)
    on Fourth => stay Waiting(s)
    on Desk.query.left::Answer(a) => stay Waiting(s with { a: Some(a) })
    on Desk.query.right::Answer(b) => stay Waiting(s with { b: Some(b) })
    on Desk.query.left::TimedOut => stay Waiting(s)
    on Desk.query.right::TimedOut => stay Waiting(s)
    on Start => match s.a {
      None => enter Missed
      Some(a) => match s.b {
        None => enter Missed
        Some(b) => {
          let card = Card { inspect_by: a, use_by: b }
          let earlier = if a < b { a } else { b }
          send Desk.file(card, timeout: 20ms, safe_until: earlier)
          enter Filing
        }
      }
    }
  }
  state Filing {
    ignore First, Second, Third, Fourth
    on Desk.file::Filed => enter Success
    on Desk.file::{Expired | TimedOut | UncertainCrash} => enter Missed
  }
}`;
  const { row } = await check(t,source);
  assert.deepEqual(row.proved,["minimum"]);
  assert.equal(row.samples.length,2);
  for (const s of row.samples) {
    const replies = s.trace.slice(1,-1).map(t=>t.event);
    assert.deepEqual(replies.map(e=>e.attemptId).sort(),[1,2]);
    assert.equal(s.trace.at(-1).event.kind,"Start");
    assert.equal(s.command.attemptId,3);
    assert.equal(s.command.payload.card.inspectBy,replies.find(e=>e.attemptId===1).payload);
    assert.equal(s.command.payload.card.useBy,replies.find(e=>e.attemptId===2).payload);
    assert.equal(s.points.find(p=>p.atMs===s.dates[s.first]).status,"expired");
  }
});
