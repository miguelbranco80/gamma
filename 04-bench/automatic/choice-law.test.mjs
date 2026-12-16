// node --test 04-bench/automatic/choice-law.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { choiceLaws,choiceShort,choiceFull } from "../../compiler/bin/model/choice-law.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { fixture,gamma,prove,radioProgram } from "./choice-cases.mjs";

const dispatch = readFileSync(resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8");
const original = "h.cents < p.cents || (h.cents == p.cents && h.ready < p.ready)";
const inverted = "h.ready < p.ready || (h.ready == p.ready && h.cents < p.cents)";
const order = ["cents","ready"];

test("the whole request argument obeys the rule, including a disagreement and a tie",async t=>{
  const earlier = dispatch.replace(original,inverted);
  const reverse = dispatch.replace(original,"p.cents < h.cents || (p.cents == h.cents && p.ready <= h.ready)")
    .replace("        hill\n      } else { pier }","        pier\n      } else { hill }");
  for (const source of [dispatch,earlier,reverse]) {
    const {dir,run} = fixture(t,source);
    const result = await run();
    const row = prove(result,dir,["sat","sat","sat","sat","sat","unsat"]);
    const firstTime = source===earlier;
    assert.deepEqual(row.order.map(k=>k.path),firstTime ? order.toReversed() : order);
    assert.deepEqual(row.slots,["pier","hill"]);
    assert.equal(row.tie,"pier");
    assert.deepEqual(row.fields.map(f=>f.path),["cents","expires","press","ready","run.artwork","run.copies","ticket"]);
    assert.equal(row.operation,"Press.book");
    assert.equal(row.field,"quote");
    assert.equal(result.explored.replays,15);
    assert.deepEqual(row.examples.map(x=>x.kind),["tradeoff","tradeoff","priority","priority","tie"]);
    for (const {pair:[p,h],runs:[both,left,right],kind,selected} of row.examples) {
      // Independent oracle. The first two tuples must actually separate
      // the two proposed priorities. The last must distinguish the slots.
      const cheaper = p.cents===h.cents ? p.ready<=h.ready : p.cents<h.cents;
      const sooner = p.ready===h.ready ? p.cents<=h.cents : p.ready<h.ready;
      if (kind==="tradeoff") assert.notEqual(cheaper,sooner);
      if (kind==="tie") assert(p.ready===h.ready && p.cents===h.cents && p.press!==h.press);
      const pier = firstTime ? sooner : cheaper;
      assert.equal(selected,pier ? "pier" : "hill");
      for (const [sample,record] of [[both,pier?p:h],[left,p],[right,h]]) {
        assert.deepEqual(sample.trace.at(-1),both.trace.at(-1));
        assert.deepEqual(sample.context,both.context);
        assert.equal(sample.trace.at(-1).atMs,10000);
        assert.equal(sample.trace.at(-1).event.kind,"Select");
        assert.equal(sample.requests.length,1);
        assert.deepEqual(sample.requests[0].payload.quote,record);
        assert.deepEqual(sample.after,{tag:"Booking",value:record});
        for (const {event:e} of sample.trace.slice(1,-1)) {
          const c = sample.calls.find(c=>c.attemptId===e.attemptId);
          assert.equal(c.kind+"::Offered",e.kind);
          assert.equal(c.claimGen,e.claimGen);
          assert.deepEqual(c.payload.run,e.payload.run);
          assert.equal(c.payload.press,e.payload.press);
        }
      }
      for (const [one,slot] of [[left,"hill"],[right,"pier"]])
        assert.deepEqual(one.before.value,{...both.before.value,[slot]:{tag:"None"}});
    }
    assert.match(choiceShort(result)[0],firstTime ? /earlier ready, then lower cents, then pier/ :
      /lower cents, then earlier ready, then pier/);
    assert.match(choiceFull(result).join("\n"),/SQLite .* → hill/);
  }
});

test("requiring two present records is a separate fact, never a vacuous priority proof",async t=>{
  const source = dispatch.replace("None => hill","None => None").replace("None => pier","None => None");
  const {dir,run} = fixture(t,source);
  const result = await run();
  const row = prove(result,dir,["sat","unsat"]);
  assert.equal(row.requiresBoth,true);
  assert.equal(row.order,undefined);
  const [both,...one] = row.examples[0].runs;
  assert.equal(both.requests.length,1);
  assert(one.every(x=>!x.requests.length && x.after.tag==="NoOffer"));
  assert.match(choiceShort(result)[0],/only if pier and hill are both present/);
});

const radio = radioProgram();

test("different shape, reversed priorities, caller events, no requests and a right tie",async t=>{
  const {dir,file,run} = fixture(t,radio);
  const report = await run(), row = prove(report,dir,["sat","sat","sat","sat","sat","unsat"]);
  assert.equal(row.to,"Played");
  assert.equal(row.tie,"fm");
  assert.deepEqual(row.order,[{path:"peak_db",type:"Int",order:"descending"},
    {path:"lag",type:"Duration",order:"ascending"}]);
  assert.match(choiceShort(report)[0],/higher peak_db, then lower lag, then fm/);
  // Hand chosen values, independent runner, both input orders and the
  // safe-integer boundary. Never call the solver or the decision sampler.
  const {bindings:{radioMachine:m}} = await compile(gamma,file);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>5});
  t.after(()=>db.close());
  const runner = createRunner(m,db,{execEmit:assert.fail,execSend:assert.fail});
  let n=0;
  for (const [pa,pb,la,lb,band] of [
    [1,0,4,1,"AM"],[-2,-1,1,3,"FM"],[1,1,1,2,"AM"],[2,2,2,1,"FM"],
    [0,0,1,1,"FM"],[Number.MAX_SAFE_INTEGER,7,4,1,"AM"],
  ]) {
    const a={peakDb:pa,lag:la,band:"AM"}, b={peakDb:pb,lag:lb,band:"FM"};
    for (const sequence of [[a,b],[b,a]]) {
      const id = String(++n);
      runner.create(id,{});
      for (const sample of sequence) runner.dispatch(id,{kind:sample===a?"CaptureA":"CaptureB",payload:{sample}});
      runner.dispatch(id,{kind:"Mix"});
      assert.deepEqual(runner.getState(id).state,{tag:"Played",value:band==="AM" ? a : b});
    }
  }
});

test("a changed unranked field, a rare exception or a failed calculation defeats the rule",async t=>{
  for (const source of [
    radio.replace("enter Played(a)\n            } else","enter Played(a with {band: b.band})\n            } else"),
    radio.replace("a.peak_db > b.peak_db","a.peak_db != 234567 && a.peak_db > b.peak_db"),
    radio.replace("a.peak_db > b.peak_db","a.peak_db + 1 > b.peak_db"),
    radio.replace("band: String","band: Option<String>"),
  ]) {
    assert.notEqual(source,radio);
    const result = await fixture(t,source).run();
    assert.equal(result.status,"analyzed",result.error);
    assert.equal(result.rows[0].status,"open");
    assert.equal(result.rows[0].proof,undefined);
    assert.deepEqual(choiceShort(result),[]);
  }
});

test("no real triple, rejected inputs, and stale digests cannot become claims",async t=>{
  const crossed = dispatch.replace("hill: Some(q)","pier: Some(q)");
  const hidden = await fixture(t,crossed).run();
  assert.equal(hidden.rows[0].status,"conditional");
  assert.deepEqual(hidden.rows[0].examples,[]);
  assert.deepEqual(choiceShort(hidden),[]);
  const guarded = dispatch+'\ncontract { enforce small on Press.book(id, q) => q.cents <= 1 }\n';
  const {file,run} = fixture(t,guarded);
  const result = await run();
  assert.equal(result.status,"analyzed",result.error);
  assert.equal(result.rows[0].status,"conditional");
  assert.match(result.rows[0].reason,/guards/);
  assert.deepEqual(choiceShort(result),[]);
  const stale = await choiceLaws(gamma,file,"another build");
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/changed/);
});

test("the guard sees exactly the successful solo request, including other arguments",async t=>{
  const guard = '\ncontract { enforce check_order on Press.book(id, q) => id == order }\n';
  const {dir,run} = fixture(t,dispatch+guard);
  const result = await run();
  const row = prove(result,dir,["sat","sat","sat","sat","sat","unsat"]);
  assert.deepEqual(row.guards,["check_order"]);
  assert.match(choiceFull(result).join("\n"),/entire request.*check_order/);
  for (const example of row.examples) {
    const [joint,...solo] = example.runs;
    const selected = solo[row.slots.indexOf(example.selected)];
    assert.deepEqual(joint.requests[0].payload,selected.requests[0].payload);
    assert.equal(joint.requests[0].safeUntilMs,selected.requests[0].safeUntilMs);
  }
  // Same selected quote. Changing just the other argument when both
  // are present can make a successful solo admission fail.
  const changed = dispatch.replace("machine Dispatch",`fn both(a: Option<Quote>, b: Option<Quote>) -> Bool {
    match a { None => false Some(x) => match b { None => false Some(y) => true } }
  }
  machine Dispatch`).replace("Press.book(order, winner",
    'Press.book(if both(round.pier, round.hill) { "" } else { order }, winner');
  assert.equal((await fixture(t,changed).run()).rows[0].status,"proved");
  const guarded = await fixture(t,changed+guard).run();
  assert.equal(guarded.rows[0].status,"open");
  assert.match(guarded.rows[0].reason,/same guarded request/);
  assert.deepEqual(choiceShort(guarded),[]);
});

test("adapter claim body cannot disagree with the queued body",async t=>{
  const proto = SqliteGammaStore.prototype, claim = proto.claimPendingOutbox;
  let changed = false;
  t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const group = claim.apply(this,args);
    for (const c of group) if (c.kind==="Press.quote.pier") {
      c.payload.press="Different";
      changed=true;
    }
    return group;
  });
  const result = await fixture(t,dispatch).run();
  assert(changed);
  assert.equal(result.status,"disagreement",result.error);
  assert.equal(result.rows[0].status,"open");
  assert.match(choiceShort(result)[0],/disagree/);
});
