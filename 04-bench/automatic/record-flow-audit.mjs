// Optional finite audit. From the checkout with Node 24 and Z3 on PATH,
// run npm run build:compiler, then node 04-bench/automatic/record-flow-audit.mjs.
// Read only public claims from the exchange report. The schedules, attempted
// replies, comparison classes and expected host fields below are independent
// of the solver, path generator, simulator and all generated test inputs.
//
// Each instance starts fresh at time zero. Claim all new rows immediately.
// A step can queue more than one buy. Every earlier handled occurrence still
// counts, including one followed by another reply of the very same kind.
// This tests what gets queued, without modeling delivery or a real issuer.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const orders = [
  { itemId:"x", amount:0, flag:false }, { itemId:"y", amount:1, flag:true },
  { itemId:"x", amount:1, flag:true }, { itemId:"y", amount:-3, flag:false },
];
const small = orders.slice(0,2);
const change = payload => ({ kind:"Change", payload });
const next = payload => ({ kind:"Next", payload });
const reply = (attemptId,payload,lane = "") =>
  ({ kind:"Desk.quote" + lane + "::Approved", attemptId, claimGen:1, payload });

const intro = `module Dispatch
version 1
type Order { item_id: String, amount: Int, flag: Bool }
external Desk {
  send readonly quote(item: Order, timeout: Duration) -> Approved(Order) | TimedOut
  send buy(item: Order, timeout: Duration) -> Booked | TimedOut | UncertainCrash
}
`;
const request = "send Desk.quote(base, timeout: 1s)";
const purchase = "send Desk.buy(old, timeout: 1s)";
const direct = `states v1 { Checking(Order) Buying terminal Done }
machine Dispatch(base: Order, alt: Order, choose: Bool) uses Desk {
  init() => { ${request} enter Checking(base) }
  state Checking(old) {
    on Desk.quote::Approved(answer) => { ${purchase} enter Buying }
    on Desk.quote::TimedOut => enter Done
  }
  state Buying { on Desk.buy::{Booked | TimedOut | UncertainCrash} => enter Done }
}`;

function first(run) {
  for (const base of orders) for (const alt of orders) for (const choose of [true,false])
    for (const answer of small) run({ base,alt,choose },[reply(1,answer)]);
}

const cases = new Map();
function add(name, code, schedules = first) {
  assert.ok(!cases.has(name));
  assert.ok(![...cases.values()].some(c => c.code === code), "Duplicate variant " + name);
  cases.set(name,{ code,schedules });
}

// The same local name can refer to a different object after a let. Record
// updates may replace a single projection with a computation we cannot model.
const buy = x => "send Desk.buy(" + x + ", timeout: 1s)";
const send = x => direct.replace(purchase,buy(x));
const setup = x => direct.replace(purchase,x + " " + purchase);
const quote = x => "send Desk.quote(" + x + ", timeout: 1s)";
const branch = (test,x,y) => direct.replace(purchase + " enter Buying",
  "if " + test + " { " + buy(x) + " enter Buying } else { " + buy(y) + " enter Buying }");
const start = x => direct.replace(request,"let base = " + x + " " + request);
const alternative = saved => direct.replace("{ " + request + " enter Checking(base) }",
  "if choose { " + request + " enter Checking(base) } else { " + quote("alt") + " enter Checking(" + saved + ") }");
const shared = "if choose { base } else { alt }";
const directVariants = {
  original: direct,
  inputWins: direct.replace("Approved(answer)","Approved(old)"),
  savedWins: send("alt").replace("Checking(old)","Checking(alt)"),
  letContext: setup("let old = alt"),
  letAnswer: setup("let old = answer"),
  doubleLet: setup("let old = old let alt = old let old = alt"),
  doubleLetIndependent: setup("let old = alt let alt = answer let old = old"),
  partialShadow: setup("let old = old with { item_id: alt.item_id, amount: answer.amount }"),
  opaqueField: send("old with { item_id: old.item_id + alt.item_id }"),
  opaqueLet: setup("let old = old with { item_id: old.item_id + alt.item_id }"),
  opaqueBoth: send('if old.item_id + alt.item_id == "xx" { old } else { alt }'),
  partialIf: send("if choose { old } else { old with { amount: alt.amount } }"),
  shared: send("if choose { old } else { alt }").replace(request,quote(shared)),
  separate: send("if !choose { old } else { alt }").replace(request,quote(shared)),
  shadowIf: send("if choose { let old = alt old } else { old }"),
  startupIf: alternative("alt"),
  startupIfBad: alternative("base"),
  startupLet: start("alt"),
  startupLetBad: start("alt").replace(purchase,buy("base")),
  startupOpaque: start("alt with { item_id: base.item_id + alt.item_id }"),
  hiddenCase: direct.replace("{ " + purchase + " enter Buying }",
    "match Some(alt) { Some(old) => { " + purchase + " enter Buying } None => enter Done }"),
  hiddenBorrow: direct.replace(purchase,"if let Some(old) = Some(alt) { " + purchase + " } else { " + buy("base") + " }"),
  hiddenBorrowLeak: setup("if let Some(old) = Some(alt) { " + purchase + " }"),
  duplicateSend: direct.replace(purchase,buy("base") + " " + buy("alt")),
  sharedBranch: branch("choose","old","base"),
  changedBranch: branch("choose","old","alt"),
  changedGuarded: branch("old.item_id == alt.item_id","alt","base"),
  changedOpaque: branch('old.item_id + alt.item_id == "xx"',"alt","base"),
};
for (const [name,body] of Object.entries(directVariants)) add(name,intro + body);
const update = "alt with { item_id: base.item_id }";
const helpers = {
  helper: "fn mut(base: Order, old: Order) -> Order { let base = old old with { item_id: base.item_id } }",
  helperLet: "fn mut(base: Order, old: Order) -> Order { let old = base old with { item_id: base.item_id } }",
  helperArg: "fn mut(base: Order, alt: Order) -> Order { alt }",
  helperAlias: "fn mut(base: Order, alt: Order) -> Order { " + update + " }",
  helperInner: "fn other(base: Order, alt: Order) -> Order { " + update + " }\n" +
    "fn mut(base: Order, alt: Order) -> Order { other(alt, base) }",
};
for (const [name,helper] of Object.entries(helpers))
  add(name,intro + helper + "\n" + send(name === "helperArg" ? "mut(alt,old)" : "mut(old,alt)"));

// A later send must satisfy the implication for every matching occurrence.
const loop = intro + `event { Change(Order) }
states v1 { Checking(Order) terminal Done }
machine Dispatch(base: Order, alt: Order, choose: Bool) uses Desk {
  init() => { send Desk.quote(base, timeout: 1s) enter Checking(base) }
  state Checking(old) {
    on Change(other) => stay Checking(old)
    on Desk.quote::Approved(answer) => {
      send Desk.buy(old, timeout: 1s)
      send Desk.quote(old, timeout: 1s)
      stay Checking(old)
    }
    on Desk.quote::TimedOut => enter Done
    ignore Desk.buy::Booked
    ignore Desk.buy::TimedOut
    ignore Desk.buy::UncertainCrash
  }
}`;
function repeat(run, parallel = false) {
  for (const base of orders) for (const alt of small) for (const choose of [true,false])
    for (const a of small) for (const b of small) {
      const init = { base,alt,choose }, x = reply(1,a), y = reply(3,b), z = reply(5,b);
      if (!parallel) {
        run(init,[x,y,z]);
        run(init,[change(alt),x,y,change(a),z]);
        run(init,[x,change(alt),y,z]);
        run(init,[x,y,change(alt),z]);
      } else {
        const sibling = reply(2,b);
        run(init,[change(alt),x,sibling,reply(4,b)]);
        run(init,[change(alt),sibling,x,reply(4,b)]);
        run(init,[change(alt),change(a),sibling,x,y,reply(5,a)]);
        run(init,[change(alt),change(a),y,x,sibling,reply(5,a)]);
      }
    }
}
const onChange = body => loop.replace("Change(other) => stay Checking(old)","Change(other) => " + body);
const afterReply = body => loop.replace("stay Checking(old)\n    }",body + "\n    }");
const loops = {
  loop,
  loopNew: loop.replace(quote("old"),quote("alt")),
  loopAnswer: loop.replace(purchase,buy("answer")),
  loopBase: loop.replace(purchase,buy("base")),
  loopReplaceOld: afterReply("stay Checking(answer)"),
  loopChange: onChange("stay Checking(other)"),
  loopChangePart: onChange("stay Checking(old with { amount: other.amount })"),
  loopUpdateOpaque: onChange('stay Checking(old with { item_id: other.item_id + "a" })'),
  loopChangeMatch: onChange("if other.amount == old.amount { stay Checking(old with { amount: other.amount }) } else { stay Checking(old) }"),
  loopReenter: afterReply("enter Checking(old)"),
  loopReenterReplace: afterReply("enter Checking(answer)").replace(quote("old"),quote("answer")),
  loopReenterMutate: afterReply("enter Checking(answer)"),
};
for (const [name,code] of Object.entries(loops)) add(name,code,repeat);
const issue = (item,step) => onChange("{ " + quote(item) + " " + step + " }");
const concurrent = {
  concurrent: issue("old","stay Checking(old)"),
  concurrentOther: issue("other","stay Checking(old)"),
  concurrentChange: issue("other","stay Checking(other)"),
  concurrentCancel: issue("other","enter Checking(other)"),
  concurrentCancelWrong: issue("other","enter Checking(old)"),
  concurrentCancelAnswer: issue("other","enter Checking(other)").replace(purchase,buy("answer")),
};
for (const [name,code] of Object.entries(concurrent)) add(name,code,run => repeat(run,true));

// In this family a caller can arrive early. SQLite replays Next on entry to
// Waiting. There can be a second outstanding request on a different lane.
const joinBody = intro.replace("type Order { item_id: String, amount: Int, flag: Bool }",
  "type Item = String\ntype Cost = Int\ntype Switch = Bool\ntype Order { item_id: Item, amount: Cost, flag: Switch }") + `
event { Next(Order) Change(Order) }
states v1 { Checking(Order) Waiting(Order) Buying terminal Done }
machine Dispatch(base: Order, alt: Order, choose: Bool) uses Desk {
  init(seed: Order) => { send Desk.quote(seed, timeout: 1s) enter Checking(seed) }
  state Checking(old) {
    on Change(other) => stay Checking(old)
    defer Next
    on Desk.quote::Approved(answer) => enter Waiting(old)
    on Desk.quote::TimedOut => enter Done
  }
  state Waiting(chosen) {
    on Next(other) => { send Desk.buy(chosen, timeout: 1s) enter Buying }
    on Change(other) => stay Waiting(chosen)
  }
  state Buying {
    ignore Next
    ignore Change
    on Desk.buy::{Booked | TimedOut | UncertainCrash} => enter Done
  }
}`;
function later(run, split = false) {
  for (const base of small) for (const alt of small) for (const seed of orders)
    for (const choose of [true,false]) for (const a of small) {
      const init = { base,alt,seed,choose }, approved = reply(1,a);
      if (!split) {
        run(init,[approved,next(base)]);
        run(init,[next(base),approved]);
        run(init,[next(alt),change(alt),approved]);
        run(init,[change(alt),approved,change(alt),next(seed)]);
        run(init,[change(base),change(alt),approved,next(a)]);
        run(init,[approved,change(a),change(alt),next(alt)]);
      } else {
        const left = reply(1,a,".left"), right = reply(2,a,".right");
        for (const order of [[left,right],[right,left]]) {
          run(init,[...order,next(base)]);
          run(init,[next(alt),...order]);
          run(init,[change(alt),...order,change(alt),next(base)]);
        }
      }
    }
}
const before = body => joinBody.replace("stay Checking(old)",body);
const after = body => joinBody.replace("stay Waiting(chosen)",body);
const onReply = body => joinBody.replace("enter Waiting(old)",body);
const joins = {
  forward: joinBody,
  back: onReply("enter Waiting(answer)"),
  alteredBefore: before("stay Checking(other)"),
  alteredAfter: after("stay Waiting(other)"),
  alteredAfterReentry: after("enter Waiting(other)"),
  alteredBeforePartial: before("stay Checking(old with { amount: other.amount })"),
  alteredAfterPartial: after("stay Waiting(chosen with { amount: other.amount })"),
  joinIdentical: onReply("if choose { enter Waiting(old) } else { enter Waiting(old) }"),
  joinPartial: onReply("if choose { enter Waiting(old) } else { enter Waiting(old with { amount: answer.amount }) }"),
  joinDifferent: onReply("if choose { enter Waiting(old) } else { enter Waiting(answer) }"),
  joinStart: onReply("if choose { enter Waiting(base) } else { enter Waiting(old) }"),
  joinOpaque: onReply('if answer.item_id + "a" == "xa" { enter Waiting(base) } else { enter Waiting(old) }'),
  loopBranches: after("if choose { stay Waiting(chosen) } else { stay Waiting(other) }"),
  loopReentry: after("if other.item_id == chosen.item_id { enter Waiting(chosen) } else { stay Waiting(other) }"),
  loopOpaque: after('if other.item_id + "a" == "xa" { enter Waiting(chosen) } else { stay Waiting(other) }'),
};
for (const [name,code] of Object.entries(joins)) add(name,code,later);
for (const [name,left,right] of [["lanes","old","alt"],["lanesWrong","old","old"],["lanesWrongBoth","alt","old"]]) {
  const lanes = joinBody.replace("Approved(Order) | TimedOut","Approved(Order) | TimedOut lanes(left,right)")
    .replace(quote("seed"),"send Desk.quote.left(seed, timeout: 1s) send Desk.quote.right(alt, timeout: 1s)")
    .replace("on Desk.quote::Approved(answer) => enter Waiting(old)",
      "on Desk.quote.left::Approved(answer) => enter Waiting(" + left + ")\n" +
      "    on Desk.quote.right::Approved(answer) => enter Waiting(" + right + ")")
    .replace("on Desk.quote::TimedOut => enter Done",
      "on Desk.quote.left::TimedOut => enter Done\n    on Desk.quote.right::TimedOut => enter Done");
  add(name,lanes,run => later(run,true));
}

// Even if all three projected coordinates agree, a fourth member can differ.
const omitted = {
  option: ["Option<String>",'Some("new")',() => ({ tag:"None" })],
  result: ["Result<String, Int>","Err(4)",() => ({ tag:"Ok", value:"x" })],
  list: ["List<String>","alt.note",o => [o.itemId]],
  nested: ["Note","alt.note",o => ({ more:{ text:o.itemId } })],
};
for (const [name,[kind,value,fill]] of Object.entries(omitted)) {
  const types = name === "nested" ? "type Detail { text: String }\ntype Note { more: Detail }\n" : "";
  const source = intro.replace("type Order",types + "type Order").replace("flag: Bool","flag: Bool, note: " + kind);
  const enrich = o => ({ ...o,note:fill(o) });
  add(name,source + send("old with { note: " + value + " }"),run => first(({ base,alt,choose },[answer]) =>
    run({ base:enrich(base),alt:enrich(alt),choose },[reply(1,enrich(answer.payload))])));
}

// Group by the *actual* issuing payload and input at each occurrence. The
// script knows the wire fields of its own Order type. It has no access to
// the proof terms, inferred aliases or the checker's proposed histories.
const keys = { "item.item_id":"itemId", "item.amount":"amount", "item.flag":"flag" };
const counts = { programs:0, starts:0, stale:0, deferred:0, writes:0, occurrences:0,
  fields:0, implications:0, comparisons:0, equalFields:0, equalChecks:0, differences:0 };
function observer(name, report, tally = counts) {
  const classes = new Map(), seen = new Set(), kept = new Set();
  let otherChanged = false;
  function observe(init, active, write) {
    assert.equal(write.kind,"Desk.buy");
    tally.writes++;
    const later = write.payload.item;
    for (const { event,state,request } of active) {
      const row = report.rows.find(r => r.event === event.kind && r.receivedIn === state && r.operation === write.kind);
      assert.ok(row, name + " missing " + state + " " + event.kind);
      tally.occurrences++;
      assert.deepEqual(row.fields.map(f => f.name).sort(),Object.keys(keys).sort());
      const earlier = request?.payload.item;
      const subject = [request?.payload,event.payload];
      for (const field of row.fields) {
        tally.fields++;
        const value = later[keys[field.name]];
        assert.notEqual(value,undefined);
        if (!field.determinedBy) continue;
        // No machine in this audit declares a service key.
        assert.ok(["exchange","sameStart"].includes(field.determinedBy));
        const label = [name,state,event.kind,field.name,field.determinedBy].join(" ");
        seen.add(label);
        const token = JSON.stringify([label,subject,field.determinedBy === "sameStart" ? init : null]);
        if (!classes.has(token)) classes.set(token,value);
        else {
          tally.comparisons++;
          assert.equal(value,classes.get(token),token);
        }
      }
      if (!earlier) continue;
      assert.equal(row.request,request.kind);
      assert.deepEqual(row.recordChecks.map(c => c.writePath).sort(),Object.keys(keys).sort());
      for (const check of row.recordChecks) {
        assert.equal(check.type,"Order");
        assert.equal(check.requestPath,check.writePath);
        const k = keys[check.writePath];
        if (earlier[k] !== later[k]) tally.differences++;
        if (check.status !== "equal") continue;
        const label = [name,state,event.kind,check.writePath].join(" ");
        kept.add(label);
        tally.equalChecks++;
        assert.equal(later[k],earlier[k],label);
      }
      if (Object.hasOwn(omitted,name)) {
        assert.ok(row.omitted.some(k => k.startsWith("item.note")));
        if (JSON.stringify(earlier.note) !== JSON.stringify(later.note)) otherChanged = true;
      }
    }
  }
  function finish() {
    tally.implications += seen.size;
    tally.equalFields += kept.size;
    if (Object.hasOwn(omitted,name)) assert.ok(otherChanged,name);
  }
  return { observe,finish };
}

// Keep the schedules and real writes. Change only the claims. An
// independent comparison which silently skipped these would look green.
function controls(name, report) {
  const sinks = [];
  if (name === "letContext") for (const between of [false, true]) {
    const wrong = structuredClone(report);
    const [row] = wrong.rows;
    if (between) row.fields.find(f => f.name === "item.amount").determinedBy = "exchange";
    else row.recordChecks.find(f => f.writePath === "item.amount").status = "equal";
    const { observe } = observer(name, wrong, { ...counts });
    sinks.push({ observe, caught:false, pattern:between ? /Checking Desk.quote::Approved item.amount exchange/ :
      /Checking Desk.quote::Approved item.amount/ });
  }
  return {
    observe(...args) {
      for (const sink of sinks) if (!sink.caught) {
        try { sink.observe(...args); }
        catch (error) {
          assert.ok(error instanceof assert.AssertionError);
          assert.match(error.message.split("\n")[0], sink.pattern);
          sink.caught = true;
        }
      }
    },
    finish() { for (const s of sinks) assert.ok(s.caught, "Missed a deliberately false equality"); },
  };
}

function execute(machine, db, observe, init, events) {
  const id = "run" + (++counts.starts), active = [], claims = new Map();
  let pending;
  function collect() {
    for (const cmd of db.claimPendingOutbox(id,0,machine.protocol.command)) {
      const row = db.db.prepare("SELECT kind,payload_json FROM outbox WHERE instance_id=? AND attempt_id=?")
        .get(id,cmd.attemptId);
      assert.equal(row.kind,cmd.kind);
      assert.deepEqual(JSON.parse(row.payload_json),cmd.payload);
      assert.ok(!claims.has(cmd.attemptId));
      claims.set(cmd.attemptId,cmd);
      if (!cmd.readonly) observe(init,active,cmd);
    }
  }
  db.createInstance(machine,id,init);
  collect();
  for (const event of events) {
    const state = db.getState(id).state.tag;
    const result = db.dispatchEvent(machine,id,event);
    if (!result.accepted) {
      assert.ok(event.attemptId && result.duplicate);
      counts.stale++;
      continue;
    }
    if (result.deferred) {
      assert.ok(!pending && state === "Checking" && event.kind === "Next");
      pending = event;
      counts.deferred++;
      continue;
    }
    const request = claims.get(event.attemptId);
    if (event.attemptId) {
      assert.equal(event.kind,request.kind + "::Approved");
      assert.equal(event.claimGen,request.claimGen);
    }
    active.push({ event,state,request });
    // In these fixtures only Next can be deferred. The successful reply
    // enters Waiting and replays it before the dispatch returns.
    if (pending && request) {
      assert.equal(result.state.tag,"Buying");
      active.push({ event:pending,state:"Waiting" });
      pending = undefined;
    }
    collect();
  }
  assert.ok(!pending);
}

const dir = mkdtempSync(join(tmpdir(),"gamma-record-flow-"));
try {
  for (const [name,{ code,schedules }] of cases) {
    const file = join(dir,name + ".gamma");
    writeFileSync(file,code);
    const { bindings:{ dispatchMachine:m },digest } = await compile(gamma,file);
    const report = await exchanges(gamma,file,digest);
    assert.equal(report?.status,"analyzed",name + " " + (report?.error ?? ""));
    const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"one",nowMs:() => 0 });
    const { observe,finish } = observer(name,report);
    const negative = controls(name, report);
    const both = (...args) => { observe(...args); negative.observe(...args); };
    try { schedules((init,events) => execute(m,db,both,init,events)); }
    finally { db.close(); }
    finish();
    negative.finish();
    counts.programs++;
  }
} finally { rmSync(dir,{ recursive:true,force:true }); }

assert.equal(counts.programs,73);
assert.equal(counts.starts,13888);
assert.equal(counts.writes,22848);
assert.equal(counts.stale,2304);
assert.equal(counts.deferred,2304);
assert.equal(counts.occurrences,62592);
assert.equal(counts.fields,187776);
assert.equal(counts.differences,22232);
// A weaker checker could avoid a failure by declining every comparison.
// Allow improvements, but keep the observed coverage as a floor.
assert.ok(counts.implications >= 144 && counts.comparisons >= 41152);
assert.ok(counts.equalFields >= 88 && counts.equalChecks >= 34240);
console.log("Record and exchange audit",counts);
