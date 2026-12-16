// Two simultaneous calls receive the same answer. Only one commits.
// A later request uses the same route. Its claim must win on its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { validateSettlements } from "../../compiler/bin/model/recovery-settlements.mjs";
import { checkBodies } from "../../compiler/bin/model/recovery-bodies.mjs";
import { fixture } from "./recovery-fixture.mjs";

const source = `module Tickets
version 1
external Desk { send readonly find(req: Int, timeout: Duration) -> Found(Int) | TimedOut }
states v1 { Waiting Again terminal Accept terminal Hold }
machine Tickets(primary: Int, secondary: Int) uses Desk {
  init() => {
    send Desk.find(primary, timeout: 5ms)
    send Desk.find(secondary, timeout: 5ms)
    enter Waiting
  }
  state Waiting {
    on Desk.find::Found(n) => { send Desk.find(primary, timeout: 5ms) enter Again }
    on Desk.find::TimedOut => enter Hold
  }
  state Again {
    on Desk.find::Found(n) => if n == primary { enter Accept } else { enter Hold }
    on Desk.find::TimedOut => enter Hold
  }
}`;

test("the cancelled sibling has a real adapter reply but no new SQLite settlement", t => {
  const r = fixture(t,source).run(); // real kills, recoveries and JSON round trip
  validateSettlements(r);
  const start = r.cases.find(c=>c.cut==="created");
  const outcome = start.recovery.outcomes.find(o=>o.trace.at(-1)?.state==="Accept");
  const sibling = outcome.trace.find(t=>t.send && t.attemptId===2);
  const last = outcome.trace.at(-1);
  assert.equal(sibling.send+"::"+sibling.reply.tag,last.event);
  assert.equal(sibling.reply.value,last.answer);
  assert.equal(sibling.claimGen,last.replyTo.claimGen);
  assert.deepEqual(outcome.settled.map(s=>s.attemptId),[1,3]);
  last.replyTo.attemptId = 2;
  assert.deepEqual(checkBodies(r.cases),r.bodies);
  assert.throws(()=>validateSettlements(r),/SQLite settlement/);
  last.replyTo.attemptId = 3;
  validateSettlements(r);
  last.answer++;
  assert.throws(()=>validateSettlements(r),/adapter answer/);
  last.answer--;
  const read = r.cases.find(c=>c.cut==="read-in-flight" && !c.saved.settled.length);
  const leaf = read.recovery.outcomes.find(o=>o.trace.some(t=>t.replyTo?.claimGen===2));
  const retry = leaf.trace.find(t=>t.replyTo?.claimGen===2);
  retry.replyTo.claimGen = 1;
  assert.throws(()=>validateSettlements(r),/SQLite settlement/);
  retry.replyTo.claimGen = 2;
  validateSettlements(r);
  outcome.work.push(start.saved.work[0]);
  assert.throws(()=>validateSettlements(r),/active outbox/);
  outcome.work.pop();
  const committed = r.cases.find(c=>c.saved.settled.length===2);
  committed.prefix.pop();
  assert.throws(()=>validateSettlements(r),/Missing reply/);
});

test("attribution checks observe the generated input and the newly retired row separately", t => {
  const { mutate, run } = fixture(t,source);
  const file = "runtime/src/sqlite-store.ts";
  const call = "machine.step(curState, event, alloc, now, ctx)";
  mutate(file,"SET status = 'Settled'","SET status = 'Cancelled'");
  run(/new SQLite settlement/);
  mutate(file,call,"machine.step(curState, { ...event, attemptId: 2 }, alloc, now, ctx)");
  run(/new SQLite settlement/);
  // This handler takes the same transition with either value.
  mutate(file,call,"machine.step(curState, { ...event, payload: event.payload + 1 }, alloc, now, ctx)");
  run(/different adapter answer/);
});
