import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ClockRegressionError, createManagedMachine, createRunner, SqliteGammaStore, type MachineDefinition,
} from "../src/index.ts";

const stay = {
  entered: false, nextState: { tag: "Waiting" }, outboxCmds: [], emits: [], timers: [], cancelledAttempts: [],
};
const machine: MachineDefinition<{tag: string}, number> = {
  name: "Clock", version: 1, terminalTags: new Set(),
  init(n, next, now) {
    return { ...stay, entered: true, timers: [{name: "Tick", delayMs: 5}],
      outboxCmds: Array.from({length:n}, () => ({
        kind: "Desk.book", attemptId:next(), timeoutMs:100, payload:{}, readonly:false, safeUntilMs:now+20,
      })) };
  },
  step(_, event) {
    if (event.kind === "Save") return {...stay, deferred:true};
    if (event.kind === "Restart") return {...stay, entered:true};
    if (event.kind === "Fail") throw new Error("decision failed");
    return stay;
  },
};
const last = (s: SqliteGammaStore, id = "a") =>
  s.db.prepare("SELECT last_decision_ms FROM envelopes WHERE id=?").get(id)!.last_decision_ms;

test("only committed decisions advance the per-instance clock, including deferred steps", t => {
  let now = -20;
  const times: number[] = [];
  const store = new SqliteGammaStore({ dbPath:":memory:", bootId:"a", nowMs:()=>now,
    enforceClockOrder:true, onTrace:s=>times.push(s.nowMs!) });
  t.after(()=>store.close());
  const event = (kind:string, eventId?:string) => store.dispatchEvent(machine,"a",{kind,eventId});
  store.createInstance(machine,"a",0);
  now = -10;
  assert.equal(event("Save","one").deferred,true);
  assert.equal(last(store),-10);
  now = -12;
  assert.equal(event("Save","one").duplicate,true);
  assert.throws(()=>event("Next","two"), ClockRegressionError);
  const [timer] = store.findDueTimers("a",0);
  // This timer is due by -12, but an intervening decision has already reached -10.
  const fire = () => store.dispatchEvent(machine,"a",{ kind:"Tick", timerId:timer!.timerId });
  assert.throws(fire, ClockRegressionError);
  assert.equal(store.findDueTimers("a",0).length,1);
  now = 120;
  assert.throws(()=>event("Fail"),/decision failed/);
  assert.throws(()=>store.withTransaction(()=>{
    event("Next","two");
    throw new Error("discard");
  }),/discard/);
  assert.equal(last(store),-10);
  now = -10;
  assert.equal(event("Next","two").accepted,true);
  assert.equal(fire().accepted,true);
  now = -100;
  store.createInstance(machine,"b",0);
  assert.equal(last(store,"b"),-100);
  assert.deepEqual(times,[-20,-10,-10,-10,-100]);
});

test("a stale preclaim preserves Pending and a malformed stored time blocks handoff",async t=>{
  let now = 15;
  const store = new SqliteGammaStore({ dbPath:":memory:", bootId:"a", nowMs:()=>now, enforceClockOrder:true });
  t.after(()=>store.close());
  const sent: number[] = [];
  const runner = createRunner(machine,store,{
    execEmit(){ assert.fail(); }, async execSend(c){ sent.push(c.attemptId); return {tag:"Done"}; },
  });
  runner.create("a",1);
  now = 14;
  await assert.rejects(runner.pump("a"),{ name:"ClockRegressionError",phase:"claim",observedMs:14,minimumMs:15 });
  const row = () => store.db.prepare("SELECT status,claim_gen FROM outbox").get()!;
  assert.equal(row().status,"Pending");
  assert.equal(row().claim_gen,0);
  store.db.exec("UPDATE envelopes SET last_decision_ms = 1.5");
  await assert.rejects(runner.pump("a"),/last_decision_ms/);
  assert.equal(row().status,"Pending");
  assert.deepEqual(sent,[]);
  store.db.exec("UPDATE envelopes SET last_decision_ms = 15");
  now = 15;
  assert.equal((await runner.pump("a")).intentsDispatched,1);
  assert.deepEqual(sent,[1]);
});

test("handoff checks a live sibling against a reentrant decision and skips a cancelled one",async t=>{
  for (const cancel of [false,true]) {
    let now = 10;
    let hook: (() => void) | undefined;
    const store = new SqliteGammaStore({ dbPath:":memory:", bootId:"a", enforceClockOrder:true, nowMs() {
      if (!hook) return now;
      const next = hook; hook = undefined;
      const before = now;
      now = 11;
      next();
      return before;
    } });
    t.after(()=>store.close());
    const calls: number[] = [];
    const runner = createRunner(machine,store,{
      execEmit(){ assert.fail(); }, async execSend(c){
        calls.push(c.attemptId);
        hook = () => runner.dispatch("a",{ kind:cancel?"Restart":"Next" });
        return {tag:"Done"};
      },
    });
    runner.create("a",2);
    const pump = runner.pump("a");
    if (cancel) await pump;
    else await assert.rejects(pump,{name:"ClockRegressionError",phase:"handoff",observedMs:10,minimumMs:11});
    assert.deepEqual(calls,[1]);
    assert.equal(last(store),11);
  }
});

test("a legacy database remains usable, but an untracked instance cannot acquire a synthetic history",async t=>{
  const dir = mkdtempSync(join(tmpdir(),"gamma-clock-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const dbPath = join(dir,"old.sqlite");
  const start = (bootId:string,enforceClockOrder?:boolean) =>
    new SqliteGammaStore({ dbPath, bootId, nowMs:()=>100, enforceClockOrder });
  const seed = start("old");
  seed.createInstance(machine,"a",1);
  seed.db.exec("ALTER TABLE envelopes DROP COLUMN last_decision_ms; ALTER TABLE envelopes DROP COLUMN ignored_json");
  seed.close();

  const strict = start("new",true);
  try {
    assert.equal(last(strict),null);
    assert.equal(strict.getState("a")?.version,1);
    assert.throws(()=>strict.upgrade({...machine,version:2,migrate:(_,s)=>s}),/without enforceClockOrder/);
    assert.throws(()=>strict.claimPendingOutbox("a",100),/without enforceClockOrder/);
    assert.throws(()=>strict.dispatchEvent(machine,"a",{kind:"Next"}),/without enforceClockOrder/);
    strict.createInstance(machine,"b",1);
    assert.equal(last(strict,"b"),100);
    assert.throws(()=>createManagedMachine(machine,{ db:strict,enforceClockOrder:true,externals:{} },
      {execEmit(){ assert.fail(); },async execSend(){return assert.fail();}}),/shared store/);
  } finally { strict.close(); }
  const ordinary = start("ordinary",false);
  try {
    assert.equal(ordinary.claimPendingOutbox("a",80).length,1);
    assert.equal(last(ordinary),null);
    assert.throws(()=>ordinary.claimPendingOutbox("b",80),ClockRegressionError);
    assert.equal(ordinary.claimPendingOutbox("b",100).length,1);
  } finally { ordinary.close(); }
});
