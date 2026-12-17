import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { fixture, gamma } from "./choice-cases.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { issueCutoffs } from "../../compiler/bin/model/issue-cutoff.mjs";

const reminder = `module Reminder
version 1
external Audio {
  send play(timeout: Duration, safe_until: Instant)
    -> Played | Expired | TimedOut | UncertainCrash
}
states v1 { Hold(Instant) Playing terminal Finished terminal Closed }
machine Reminder() uses Audio {
  init() => enter Hold(now + 11ms)
  state Hold(deadline) after 11ms => Start {
    on Start => {
      send Audio.play(timeout: 20ms, safe_until: deadline)
      enter Playing
    }
  }
  state Playing {
    on Audio.play::Played => enter Finished
    on Audio.play::{Expired | TimedOut | UncertainCrash} => enter Closed
  }
}`;

test("one pump fires the timer and can expire the new request at or after its cutoff",async t=>{
  for (const [delay,zone] of [[10,"before"],[11,"at"],[12,"after"]]) {
    const {file} = fixture(t,reminder.replace("after 11ms","after "+delay+"ms"));
    const {bindings,digest} = await compile(gamma,file);
    const machine = Object.values(bindings).find(m=>m?.step && m?.protocol);
    let now = 480;
    const events = [], calls = [];
    const db = new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>now,
      onTrace:t=>events.push(t.eventKind)});
    try {
      const runner = createRunner(machine,db,{execSend(c) {
        calls.push(c.safeUntilMs);
        return {tag:"Played"};
      }});
      runner.create("alarm",{});
      now += delay;
      const {timersFired,intentsExpired} = await runner.pump("alarm");
      assert.deepEqual([timersFired,intentsExpired],[1,Number(delay>=11)]);
      assert.deepEqual(events,["Init","Start",delay<11 ? "Audio.play::Played" : "Audio.play::Expired"]);
      assert.deepEqual(calls,delay<11 ? [491] : []);
      const row = db.db.prepare("SELECT * FROM outbox").get();
      assert.deepEqual([row.status,row.claim_gen,row.safe_until_ms],["Settled",1,491]);
    } finally { db.close(); }
    const report = await issueCutoffs(gamma,file,digest);
    assert.equal(report.status,"analyzed",report.error ?? JSON.stringify(report.disagreement ?? report.gaps));
    const example = report.sends[0].relations[0].examples[zone];
    assert.equal(report.traces[example.trace].at(-1).event.kind,"Start");
    assert.equal(example.claimedAtMs,example.atMs);
    if (delay>=11) assert.deepEqual(example.pump,{atMs:example.atMs,attemptId:1,claimGen:1,status:"expired"});
    else assert.equal(example.pump,undefined);
  }
});

test("the right reply cannot hide a different stored cutoff after claim",async t=>{
  const {file} = fixture(t,reminder);
  const {claimPendingOutbox} = SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"claimPendingOutbox",function(...args) {
    const claims = claimPendingOutbox.apply(this,args);
    this.db.exec("UPDATE outbox SET safe_until_ms=safe_until_ms+1 WHERE status='Dispatched'");
    return claims;
  });
  const r = await issueCutoffs(gamma,file);
  assert.equal(r.status,"disagreement");
  assert.equal(r.disagreement.row.safe_until_ms,r.disagreement.command.safeUntilMs+1);
});
