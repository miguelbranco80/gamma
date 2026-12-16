// Deliver real replies in either order, independently of the verifier's
// input generator, and compare the saved decision with the selected row.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { answerFields } from "../../compiler/bin/model/answer-replay.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
async function example(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-answers-"));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const file = join(dir, "tickets.gamma");
  writeFileSync(file, source);
  const { bindings, digest } = await compile(gamma, file);
  return { machine:bindings.ticketsMachine, analyze:()=>answerFields(gamma, file, digest) };
}

const twins = `module Tickets
version 1
external Desk { send readonly find(req: Int, timeout: Duration) -> Found(Int) | TimedOut }
states v1 { Waiting terminal Accept terminal Hold }
machine Tickets(primary: Int, secondary: Int) uses Desk {
  init() => {
    send Desk.find(primary, timeout: 5ms)
    send Desk.find(secondary, timeout: 5ms)
    enter Waiting
  }
  state Waiting {
    on Desk.find::Found(n) => if n == primary { enter Accept } else { enter Hold }
    on Desk.find::TimedOut => enter Hold
  }
}`;

test("the first request matches but the same reply can settle a different request", async t => {
  const { analyze } = await example(t, twins);
  const r = await analyze();
  assert.equal(r.status, "analyzed", r.error);
  const f = r.rows.find(x=>x.to==="Accept").fields[0];
  assert.equal(f.comparison, "open");
  const w = r.traces[f.examples.different];
  assert.equal(w.call.attemptId, 2);
  assert.equal(w.call.payload.req, w.trace[0].init.secondary);
  assert.equal(w.answer, w.trace[0].init.primary);
  assert.notEqual(w.call.payload.req, w.answer);
});

const ticket = `module Tickets
version 1
type Bit = Int where self == 0 || self == 1
type Side = Left | Right(Bit)
type Envelope { claim_id: Bit, side: Side, chain: List<Bit>, extra: Option<Bit> }
type Ticket = Envelope
external Desk { send readonly find(req: Ticket, timeout: Duration) -> Found(Ticket) | TimedOut }
event { Replace(Bit) }
states v1 { Waiting(Ticket) terminal Accept terminal Hold }
machine Tickets(ticket: Ticket) uses Desk {
  init() => { send Desk.find(ticket, timeout: 5ms) enter Waiting(ticket) }
  state Waiting(t) {
    on Replace(num) => {
      let next = t with { claim_id: num }
      send Desk.find(next, timeout: 5ms)
      enter Waiting(next)
    }
    on Desk.find::Found(n) => if n.claim_id == t.claim_id { enter Accept } else { enter Hold }
    on Desk.find::TimedOut => enter Hold
  }
}`;
const body = id => ({ claimId:id, side:{tag:"Right", value:id}, chain:[id], extra:{tag:"None"} });

async function run(machine, reenter, first, answer) {
  const store = new SqliteGammaStore({ dbPath:":memory:", bootId:"test", nowMs:()=>0 });
  const pending = new Map();
  const runner = createRunner(machine, store, {
    execSend:call=>new Promise(resolve=>pending.set(call.attemptId, { call, resolve })),
  });
  const args = { ticket:body(0) }, ctx = machine.extractContext(args), event = { kind:"Replace", payload:1 };
  let id = 0;
  const alloc = ()=>++id;
  const init = machine.init(args, alloc, 0, ctx);
  const next = machine.step(init.nextState, event, alloc, 0, ctx);
  const selected = reenter ? 2 : first;
  const reply = { kind:"Desk.find::Found", attemptId:selected, claimGen:1, payload:body(answer) };
  const decision = machine.step(next.nextState, reply, alloc, 0, ctx);
  try {
    runner.create("tickets", args);
    const p = runner.pump("tickets");
    await setImmediate();
    assert(runner.dispatch("tickets", event).accepted);
    const q = runner.pump("tickets");
    await setImmediate();
    for (const c of [...init.outboxCmds,...next.outboxCmds])
      assert.deepEqual(pending.get(c.attemptId).call.payload, c.payload);
    for (const i of [first,3-first]) {
      pending.get(i).resolve({ tag:"Found", value:body(i===selected ? answer : 1-answer) });
      await setImmediate();
      if (i===first && i!==selected) assert.deepEqual(runner.getState("tickets").state, next.nextState);
    }
    await Promise.all([p,q]);
    assert.deepEqual(runner.getState("tickets").state, decision.nextState);
    const rows = store.db.prepare("SELECT payload_json,status FROM outbox ORDER BY attempt_id").all();
    assert.deepEqual(rows.map(r=>r.status), selected===1 ? ["Settled","Cancelled"] : ["Cancelled","Settled"]);
    const { req } = JSON.parse(rows[selected-1].payload_json);
    return [decision.nextState.tag, req.claimId===answer ? "equal" : "different"];
  } finally { store.close(); }
}

test("re-entry retires the old ticket while stay preserves both, even with the same state tag", async t => {
  for (const reenter of [true,false]) {
    const { machine, analyze } = await example(t, reenter ? ticket : ticket.replace("enter Waiting(next)", "stay Waiting(next)"));
    const r = await analyze();
    assert.equal(r.status, "analyzed", r.error);
    const seen = { Accept:new Set(), Hold:new Set() };
    for (const first of [1,2]) for (const answer of [0,1]) {
      const [to,relation] = await run(machine, reenter, first, answer);
      seen[to].add(relation);
    }
    for (const [to,relations] of Object.entries(seen)) {
      const row = r.rows.find(x=>x.to===to);
      assert(!row.excluded);
      assert.deepEqual(row.fields.map(f=>[f.request,f.answer]), [["req.claimId","claimId"]]);
      assert.equal(relations.size, reenter ? 1 : 2);
      assert.equal(row.fields[0].comparison, relations.size===1 ? [...relations][0] : "open");
    }
  }
});

test("an earlier changed adapter handoff invalidates evidence about the next request", async t => {
  const source = `module Tickets
version 1
external Desk {
  send readonly open(req: Int, timeout: Duration) -> Ready | TimedOut
  send readonly find(req: Int, timeout: Duration) -> Found(Int) | TimedOut
}
states v1 { Waiting Retrying terminal Accept terminal Hold }
machine Tickets(primary: Int) uses Desk {
  init() => { send Desk.open(primary, timeout: 5ms) enter Waiting }
  state Waiting {
    on Desk.open::Ready => {
      send Desk.find(primary, timeout: 5ms)
      enter Retrying
    }
    on Desk.open::TimedOut => enter Hold
  }
  state Retrying {
    on Desk.find::Found(n) => if n == primary { enter Accept } else { enter Hold }
    on Desk.find::TimedOut => enter Hold
  }
}`;
  const { analyze } = await example(t, source);
  const clean = await analyze();
  assert.equal(clean.status, "analyzed", clean.error);
  assert(clean.traces.every(w=>w.call.attemptId===2));
  const store = SqliteGammaStore.prototype, claim = store.claimPendingOutbox;
  t.mock.method(store, "claimPendingOutbox", function(...args) {
    const calls = claim.apply(this, args);
    for (const call of calls) if (call.attemptId===1) call.payload.req++;
    return calls;
  });
  const r = await analyze();
  assert.equal(r.status, "disagreement", r.error);
  assert.equal(r.disagreement.error, "Claim differs from issued command");
  assert.equal(r.traces.length, 0);
  assert(!r.gaps.includes("execution budget"));
});

test("request and reply can use different integer types", async t => {
  for (const edited of [twins.replace("Found(Int)","Found(Nat)"),twins.replaceAll(": Int",": Nat")]) {
    const { analyze } = await example(t,edited);
    const r = await analyze();
    assert.equal(r.status,"analyzed",r.error);
    const row = r.rows.find(x=>x.to==="Accept");
    const field = row.fields[0], trace = r.traces[field.examples.different];
    assert.notEqual(field.type,field.answerType);
    assert.equal(trace.call.attemptId,2);
    assert.notEqual(trace.call.payload.req,trace.answer);
  }
});

test("a signed zero reply matches a zero request under Gamma integer equality", async t => {
  const { observeAnswer } = await import("../../compiler/bin/model/answer-replay.mjs");
  const source = twins.replace("send Desk.find(secondary, timeout: 5ms)", "").replace("Found(Int)", "Found(Nat)");
  const { machine, analyze } = await example(t, source);
  const r = await analyze();
  const row = r.rows.find(x=>x.to==="Accept");
  assert.equal(row.fields[0].comparison, "equal");
  const store = new SqliteGammaStore({ dbPath:":memory:", bootId:"zero", nowMs:()=>0 });
  try {
    let call;
    const answer = -0;
    const runner = createRunner(machine, store, {
      async execSend(request) { call = request; return { tag:"Found", value:answer }; },
    });
    runner.create("zero", { primary:0, secondary:1 });
    await runner.pump("zero");
    assert.equal(runner.getState("zero").state.tag, row.to);
    assert.equal(store.db.prepare("SELECT status FROM outbox").get().status, "Settled");
    assert.equal(call.payload.req, 0);
    observeAnswer(r, row, { call, answer });
    assert.equal(r.disagreement, undefined);
  } finally { store.close(); }
});
