import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { readInfluence } from "../../compiler/bin/model/read-influence.mjs";
import { influenceLines } from "../../compiler/bin/model/read-influence-text.mjs";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { fixture,gamma } from "./choice-cases.mjs";

const warehouse = `module Warehouse
version 1

type Count { units: Nat }
external Stock {
  send readonly check(sku: String, timeout: Duration) -> Counted(Count) | TimedOut lanes(shop, depot)
}
event { Begin Refresh }
states v1 { Ready Checking(Nat) Confirming(Nat) terminal SoldOut terminal Available }

machine Warehouse uses Stock {
  init() => enter Ready
  state Ready {
    ignore Refresh
    on Begin => {
      send Stock.check.shop("Blue", timeout: 2s)
      send Stock.check.depot("Blue", timeout: 2s)
      enter Checking(0)
    }
  }
  state Checking(prior) {
    ignore Begin
    on Refresh => {
      send Stock.check.shop("Blue", timeout: 2s)
      enter Confirming(prior)
    }
    on Stock.check.shop::Counted(r) => stay Checking(r.units)
    on Stock.check.depot::Counted(r) => stay Checking(prior)
    on Stock.check.depot::TimedOut | Stock.check.shop::TimedOut => enter SoldOut
  }
  state Confirming(prior) {
    ignore Begin
    ignore Refresh
    on Stock.check.shop::Counted(r) => {
      if r.units > 0 { enter Available } else { enter SoldOut }
    }
    on Stock.check.shop::TimedOut => enter SoldOut
  }
}
`;

const rooms = `module Rooms
version 1

type Revision { slot: AttemptId, online: Bool }
type Answer { free: Bool }
event { Move }
external Calendar {
  send readonly lookup(place: String, timeout: Duration) -> Seen(Answer) | TimedOut lanes(room, host)
}
states v1 { Checking(Revision) terminal Booked terminal Refused }

machine Rooms uses Calendar {
  init() => {
    let a = send Calendar.lookup.room("East", timeout: 1s)
    send Calendar.lookup.host("Ana", timeout: 1s)
    enter Checking(Revision { slot: a, online: false })
  }
  state Checking(s) {
    on Move => {
      cancel s.slot
      let b = send Calendar.lookup.room("West", timeout: 1s)
      stay Checking(s with { slot: b })
    }
    on Calendar.lookup.host::Seen(r) => stay Checking(s with { online: r.free })
    on Calendar.lookup.room::Seen(r) => {
      if s.online && r.free { enter Booked } else { enter Refused }
    }
    on Calendar.lookup.room::TimedOut | Calendar.lookup.host::TimedOut => enter Refused
  }
}
`;

async function search(t,source) {
  const result = await readInfluence(gamma,fixture(t,source).file);
  assert.equal(result.status,"sampled",result.error);
  return result;
}

const endings = r=>r.samples.map(s=>s.output.result.tag);
const short = r=>influenceLines(r,x=>JSON.stringify(x),true).join("\n");

test("equal replies mask three different stock decisions after a later caller",async t=>{
  for (const [condition,earlier,fresh,expected] of [
    ["r.units > 0",false,true,["Available","SoldOut","Available","SoldOut"]],
    ["prior > 0",true,false,["Available","Available","SoldOut","SoldOut"]],
    ["prior > 0 && r.units > 0",true,true,["Available","SoldOut","SoldOut","SoldOut"]]
  ]) {
    const result = await search(t,warehouse.replace("r.units > 0",condition));
    const r = result.rows.find(r=>r.role==="settled");
    assert.deepEqual(r.changed,{earlier,fresh});
    assert.deepEqual(r.earlier.values,[1,0]);
    assert.deepEqual(r.fresh.values,[1,0]);
    assert.deepEqual(endings(r),expected);
    assert.deepEqual(r.reads.map(c=>c.attemptId),[1,2,3]);
    assert.deepEqual(r.cancelled,[2]);
    for (const s of r.samples) {
      assert.deepEqual(s.inputs.map(x=>x.event?.attemptId ?? x.event?.kind ?? "start"),["start","Begin",1,"Refresh",2,3]);
      assert.deepEqual(s.ignored,[2]);
      assert(s.inputs.filter(x=>x.event?.attemptId).every(x=>x.event.claimGen===1));
    }
    if (earlier) assert.match(short(result),/earlier Stock.check.shop #1 units 1 → 0 with #3 units=1 gave Available → SoldOut/);
    else assert.equal(short(result),"");
  }
});

test("private state differences and changes to a downstream request cannot establish the same finding",async t=>{
  const stale = warehouse.replace("r.units > 0","prior > 0");
  const hidden = await search(t,stale+`
view v1 -> String {
  Ready => "ready"
  Checking => "waiting"
  Confirming => "waiting"
  SoldOut => "done"
  Available => "done"
}`);
  assert(hidden.rows.every(r=>!r.changed.earlier && !r.changed.fresh));
  assert.equal(short(hidden),"");
  const linked = stale.replace("sku: String","sku: String, n: Nat")
    .replaceAll('"Blue", timeout','"Blue", 0, timeout')
    .replace('on Refresh => {\n      send Stock.check.shop("Blue", 0','on Refresh => {\n      send Stock.check.shop("Blue", prior');
  const result = await search(t,linked);
  assert(result.gaps.includes("different read schedules"));
  assert(!result.rows.some(r=>r.role==="settled"));
});

test("a kept sibling can still veto a new booking while the cancelled room cannot",async t=>{
  const result = await search(t,rooms);
  const r = result.rows.find(r=>r.role==="retained");
  assert.deepEqual([r.cancelled,r.kept,r.reissued],[[1],[2],3]);
  assert.deepEqual(r.reads.map(c=>c.payload.place),["East","Ana","West"]);
  assert.deepEqual(r.changed,{earlier:true,fresh:true});
  assert.deepEqual(endings(r),["Booked","Refused","Refused","Refused"]);
  assert(r.samples.every(s=>s.ignored.length===1 && s.ignored[0]===1));
  assert.match(short(result),/kept Calendar.lookup.host #2 free true → false with #3 free=true gave Booked → Refused/);

  // Independent adapter, nonzero elapsed times, different delivery order.
  const {bindings:{roomsMachine:m}} = await compile(gamma,fixture(t,rooms).file);
  let now = 100;
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"calendar",nowMs:()=>now});
  try {
    const held = new Map();
    const runner = createRunner(m,db,{
      execEmit() {},
      execSend(c) { return new Promise(resolve=>held.set(c.attemptId,free=>resolve({tag:"Seen",value:{free}}))); }
    });
    runner.create("x",{});
    const a = runner.pump("x");
    now = 200;
    runner.dispatch("x",{kind:"Move",eventId:"desk"});
    const b = runner.pump("x");
    assert.deepEqual([...held.keys()],[1,2,3]);
    now = 300;
    held.get(2)(true);
    held.get(1)(false);
    await a;
    assert.equal(runner.getState("x").state.tag,"Checking");
    now = 400;
    held.get(3)(true);
    await b;
    assert.equal(runner.getState("x").state.tag,"Booked");
  } finally { db.close(); }
});

test("changing a saved quote can change who wins while its replacement is outstanding",async t=>{
  const source = readFileSync(resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8");
  const carry = source.replace("new_round(change.run, round.budget, now)","round with { run: change.run }");
  for (const app of [source,carry]) {
    const {file,run} = fixture(t,app);
    const choices = await run();
    const traces = choices.rows.flatMap(r=>r.examples.map(e=>e.runs[0].trace));
    const result = await readInfluence(gamma,file,choices.digest,traces);
    assert.equal(result.status,"sampled",result.error);
    const r = result.rows.find(r=>r.earlier.attemptId===1 && r.fresh.attemptId===4);
    assert.equal(r.reissued,3);
    assert.deepEqual(r.changed,{earlier:app===carry,fresh:true});
    assert.deepEqual([r.earlier.path,r.fresh.path],[["cents"],["cents"]]);
    for (const {inputs,ignored,output} of r.samples) {
      const [start,old,revise,late,fresh,alarm] = inputs;
      assert.deepEqual([old.event.attemptId,revise.event.kind,late.event.attemptId,fresh.event.attemptId],[1,"Revise",2,4]);
      assert.deepEqual(ignored,[2]);
      assert.deepEqual([alarm.event.timerId,alarm.atMs],[2,10000]);
      const [pier,hill] = [old.event.payload,fresh.event.payload];
      assert.deepEqual([pier.press,hill.press],["Pier","Hill"]);
      for (const q of [pier,hill]) {
        assert.deepEqual(q.run,revise.event.payload.run);
        assert(q.ticket && q.cents<=start.init.budget && q.ready<=start.init.due && q.ready>alarm.atMs && q.expires>alarm.atMs);
      }
      const wins = pier.cents<hill.cents || (pier.cents===hill.cents && pier.ready<=hill.ready);
      const quote = app===carry && wins ? pier : hill;
      assert.deepEqual(output.views,{v1:"Booking "+quote.press});
      assert.deepEqual(output.writes,[{kind:"Press.book",payload:{order:start.init.order,quote}}]);
    }
    if (app===carry) assert.match(short(result),/Booking Pier.*Booking Hill/);
    else assert.equal(short(result),"");
  }
});

test("a silent SQLite change on a retired answer blocks the sample",async t=>{
  const proto = SqliteGammaStore.prototype, original = proto.dispatchEvent;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const r = original.apply(this,args);
    if (args.some(e=>e?.kind==="Calendar.lookup.room::Seen" && e.attemptId===1))
      this.db.prepare("UPDATE envelopes SET ver=ver+1").run();
    return r;
  });
  const r = await readInfluence(gamma,fixture(t,rooms).file);
  assert.equal(r.status,"disagreement");
  assert.match(r.error,/retired answer changed SQLite/);
});

test("all sixteen two-Boolean decisions, including both kinds of interaction",async t=>{
  const source = warehouse.replace("units: Nat","units: Bool").replace("Checking(Nat) Confirming(Nat)","Checking(Bool) Confirming(Bool)")
    .replace("enter Checking(0)","enter Checking(false)");
  for (let mask=0;mask<16;mask++) {
    const bit = n=>!!(mask & (1<<n));
    const choice = "if prior { if r.units { "+bit(3)+" } else { "+bit(2)+" } } "+
      "else { if r.units { "+bit(1)+" } else { "+bit(0)+" } }";
    const result = await search(t,source.replace("r.units > 0","("+choice+")"));
    const r = result.rows.find(r=>r.role==="settled");
    assert.deepEqual(endings(r),[3,2,1,0].map(i=>bit(i)?"Available":"SoldOut"));
    assert.deepEqual(r.changed,{earlier:bit(0)!==bit(2) || bit(1)!==bit(3),fresh:bit(0)!==bit(1) || bit(2)!==bit(3)});
  }
});

test("the same corrupted adapter body across all combinations cannot validate a finding",async t=>{
  const proto = SqliteGammaStore.prototype, original = proto.claimPendingOutbox;
  t.mock.method(proto,"claimPendingOutbox",function(...args) {
    return original.apply(this,args).map(c=>c.attemptId===3 ? {...c,payload:{place:"East"}} : c);
  });
  const r = await readInfluence(gamma,fixture(t,rooms).file);
  assert.equal(r.status,"disagreement");
  assert.match(r.error,/Claim differs from issued command/);
});

test("a lane name or a duplicate operation alone cannot identify an earlier read",async t=>{
  const shop = 'send Stock.check.shop("Blue", timeout: 2s)';
  const other = warehouse.replace(shop,"");
  const duplicate = warehouse.replace(shop,shop+" "+shop);
  for (const source of [other,duplicate]) {
    const r = await readInfluence(gamma,fixture(t,source).file);
    assert.equal(r,undefined);
  }
});

test("a different claim generation after a live reply is a disagreement",async t=>{
  const proto = SqliteGammaStore.prototype, original = proto.dispatchEvent;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const r = original.apply(this,args);
    if (args.some(e=>e?.kind==="Calendar.lookup.room::Seen" && e.attemptId===3))
      this.db.prepare("UPDATE outbox SET claim_gen=claim_gen+1 WHERE attempt_id=3 AND status='Settled'").run();
    return r;
  });
  const r = await readInfluence(gamma,fixture(t,rooms).file);
  assert.equal(r.status,"disagreement");
  assert.match(r.error,/SQLite did not settle the matching claim/);
});

test("the short report can show a real booking while leaving the model open",t=>{
  const {file,dir} = fixture(t,rooms);
  const out = resolve(dir,"evidence");
  const r = spawnSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8"});
  assert.equal(r.status,2,r.stderr+r.stdout);
  assert.match(r.stdout,/^UNVERIFIED /);
  assert.match(r.stdout,/E0813/);
  assert.match(r.stdout,/SQLite .*Move .*kept Calendar\.lookup\.host #2 free .*Booked → Refused/);
  const {evidence} = JSON.parse(readFileSync(resolve(out,"report.json")));
  assert.equal(evidence.readInfluence.status,"sampled");
  assert.equal(evidence.readInfluence.digest,evidence.currentInduction.digest);
  assert.equal(evidence.readInfluence.rows[0].samples.length,4);
});
