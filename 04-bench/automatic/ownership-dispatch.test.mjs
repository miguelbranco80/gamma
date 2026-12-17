import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { ownership } from "../../compiler/bin/model/ownership.mjs";
import { subjects } from "../auto-holdout/subjects.mjs";
import { gamma,inspect } from "./ownership-cases.mjs";

const app = subjects.find(s=>s.id==="returns/parallel").source;
const twins = app.replace("code: second","code: first");
const field = async (t,text,status="unverified")=>{
  const {file,report} = inspect(t,text,status);
  const result = await ownership(gamma,file,report);
  assert.equal(result.status,"sampled",result.error);
  return result.fieldSource;
};

test("the ordered model preserves close evidence even when two distinct loans have equal fields",t=>{
  for (const text of [app,twins]) {
    const {dir,file} = inspect(t,text);
    const cli = (...args)=>{
      const r = spawnSync(gamma,["review",file,...args],{encoding:"utf8",cwd:dir,timeout:90000});
      assert.ifError(r.error);
      assert.equal(r.status,0,r.stderr+r.stdout);
      return r.stdout;
    };
    const brief = cli("--brief","--out","audit");
    const {evidence:e,status} = JSON.parse(readFileSync(join(dir,"audit/report.json")));
    assert.equal(status,"analyzed");
    assert.equal(e.current.distinctStates,16);
    assert.equal(e.current.automatic.orderedWrites.allFairRunsTerminate,false);
    assert.equal(e.currentExecutions.ordered.choices,72);
    assert.deepEqual(e.writeBatches.control.handles.matched,[1]);
    assert.doesNotMatch(brief,/E0804/);
    assert.match(brief,/#1 used First\.a\.code\. #2 used First\.b\.code\. Filed #2 closed First\.a and cancelled #1/);
    assert.match(brief,/#3 used First\.b\.code again, with the same arguments as #2.*Filed #3 closed that Loan in Second\.current/);
    assert.match(brief,/cancelled write may already have taken effect/);
    if (text===twins) {
      assert.equal(e.writeBatches.pair,undefined);
      assert.doesNotMatch(brief,/no ordinary reply committed/);
      assert.match(brief,/two Loan handles had identical fields/);
    } else {
      assert.match(brief,/no ordinary reply committed for .*first-1/);
      assert.match(cli(),/late reply for #1 changed nothing/);
    }
    const {dispatch:d} = e.ownership.fieldSource;
    assert.equal(d.status,"replayed",d.reason);
    assert.deepEqual(d.calls.map(c=>[c.attemptId,c.claimGen]),[[1,1],[2,1],[3,1]]);
    assert.deepEqual(d.calls[1].payload,d.calls[2].payload);
    assert.equal(d.lateBeforeLast.event.attemptId,1);
    assert.deepEqual(d.trace.slice(1).map(i=>i.event.attemptId),[2,3]);
    assert.equal(d.terminal,"Clear");
    assert.deepEqual(d.carried,{state:"Second",slot:["value","current"],closeLine:38,ordinal:1});
  }
});

test("read exact active slots under renaming, reordered allocation, helper copies and named lanes",async t=>{
  const reverse = twins.replace("return_item(x","return_item(z").replace("return_item(y","return_item(x")
    .replace("return_item(z","return_item(y");
  const named = reverse.replaceAll("First","Busy").replaceAll("code","label").replaceAll("Loan","Parcel")
    .replaceAll("a: ","origin: ").replaceAll("s.a","s.origin");
  const reordered = await field(t,named,"analyzed");
  assert.deepEqual([reordered.witness.command.attemptId,reordered.dispatch.cancelled],[1,2]);
  assert.equal(reordered.witness.state,"Busy");
  assert.deepEqual(reordered.dispatch.closed,["value","origin"]);
  assert.equal(reordered.dispatch.field,"label");
  const optional = twins.replace("b: Loan","b: Option<Loan>").replace("b: y","b: Some(y)")
    .replace(/send Desk\.return_item\(s\.b\.code,.*\s+enter Second .*?\}/,
      "match s.b { Some(h) => { send Desk.return_item(h.code, timeout: 3s) enter Second { current: h } } None => enter Clear }");
  assert.deepEqual((await field(t,optional)).dispatch.slot,["value","b","value"]);
  const helper = twins.replace("external Desk","fn relay(h: Loan) -> Loan { h }\nexternal Desk")
    .replace("b: y","b: relay(y)").replace("current: s.b","current: relay(s.b)");
  assert.deepEqual((await field(t,helper)).dispatch.slot,["value","b"]);
  const lanes = app.replace("UncertainCrash\n","UncertainCrash lanes(left, right)\n")
    .replace("Desk.return_item(x","Desk.return_item.left(x")
    .replace("Desk.return_item(s.a","Desk.return_item.left(s.a")
    .replaceAll("Desk.return_item(","Desk.return_item.right(")
    .replace("on Desk.return_item::Filed","on Desk.return_item.left::Filed | Desk.return_item.right::Filed")
    .replace("on Desk.return_item::{TimedOut | UncertainCrash}",
      "on Desk.return_item.right::{TimedOut | UncertainCrash} => { send Desk.return_item.right(s.b.code, timeout: 3s) stay First(s) }\n"+
      "    on Desk.return_item.left::{TimedOut | UncertainCrash}")
    .replace("state Second(s) {","state Second(s) {\n    ignore Desk.return_item.left::Filed, Desk.return_item.left::TimedOut, Desk.return_item.left::UncertainCrash")
    .replaceAll("Desk.return_item::","Desk.return_item.right::");
  // The first sample of the final close follows the left lane. Give
  // the right lane its own send line and challenge just that proof.
  const split = lanes.replace(/on Desk.return_item.left::Filed \| Desk.return_item.right::Filed => (\{[^]*?\n    \})/,
    "on Desk.return_item.left::Filed => $1\n    on Desk.return_item.right::Filed => $1");
  const {file,report,sites} = inspect(t,split);
  const result = await ownership(gamma,file,report);
  const d = result.fieldSource.dispatch;
  assert.deepEqual(d.calls.map(c=>c.kind.split(".").at(-1)),["left","right","right"]);
  assert.notEqual(d.sendLine,result.sites.find(s=>s.state==="Second").sample.sendLine);
  const proof = sites.find(s=>s.state==="Second").continuity;
  proof.sends = proof.sends.filter(s=>s.line!==d.sendLine);
  const wrong = await ownership(gamma,file,report);
  assert.equal(wrong.status,"disagreement");
  assert.match(wrong.error,/repeated write contradicts/);
});

test("matching arguments alone do not establish an original handle or a repeated request",async t=>{
  const rhs = "send Desk.return_item(s.b.code, timeout: 3s)";
  for (const source of [
    twins.replace("x.code","first"),
    twins.replace("y.code","first"),
    twins.replace("s.b.code","first"),
    twins.replace(rhs,rhs.replace("3s","5s")),
    twins.replace("enter Second { current: s.b }","let v = s.b.code enter Second { current: s.b with { code: v } }"),
  ]) {
    const r = await field(t,source,source.includes(" with {") ? "unverified" : "analyzed");
    assert.equal(r.dispatch,undefined);
  }
});

test("a different third claim or an accepted late answer invalidates the extra history",async t=>{
  const {file,report} = inspect(t,twins);
  const proto = SqliteGammaStore.prototype;
  const check = async hook=>{
    try {
      const result = await ownership(gamma,file,report);
      assert.equal(result.status,"disagreement",result.error);
      assert.match(result.error,/Claim differs|cancelled reply changed/);
      const r = result.fieldSource;
      assert.equal(r.status,"replayed");
      assert.equal(r.dispatch.status,"disagreement");
      assert.equal(r.dispatch.calls,undefined);
    } finally { hook.mock.restore(); }
  };
  const claim = proto.claimPendingOutbox, deliver = proto.dispatchEvent;
  await check(t.mock.method(proto,"claimPendingOutbox",function(id,...args) {
    const batch = claim.call(this,id,...args);
    if (id==="sample" && batch[0]?.attemptId===3) batch[0].payload.code="wrong";
    return batch;
  }));
  await check(t.mock.method(proto,"dispatchEvent",function(m,id,event) {
    const r = deliver.call(this,m,id,event);
    if (id==="sample" && event.attemptId===1 && r.duplicate)
      this.db.exec("UPDATE outbox SET status='Settled' WHERE status='Cancelled'");
    return r;
  }));
});

// A separate ordinary build labels the equal-code loans and emits the
// label at each close. Exercise real pending promises in the adapter.
test("a different generation and the cancelled sibling cannot consume either loan",async t=>{
  const marked = twins.replace("code: String }","code: String, mark: String }")
    .replace("external Desk {","external Desk { emit note(mark: String)")
    .replace("code: first }",'code: first, mark: "A" }').replace("code: first }",'code: first, mark: "B" }')
    .replace("close s.a","emit Desk.note(s.a.mark) close s.a")
    .replace("close s.current","emit Desk.note(s.current.mark) close s.current");
  const {file} = inspect(t,marked,"unverified");
  const {bindings:{returnsMachine:m}} = await compile(gamma,file);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"real",nowMs:()=>100});
  t.after(()=>db.close());
  const calls = [], marks = [], pending = new Map();
  const r = createRunner(m,db,{
    execEmit(c) { marks.push(c.payload.mark); },
    execSend(c) {
      calls.push(c);
      const p = Promise.withResolvers();
      pending.set(c.attemptId,p.resolve);
      return p.promise;
    }
  });
  r.create("desk",{first:"shared",second:"other"});
  const batch = r.pump("desk");
  await setImmediate();
  assert.deepEqual(calls.map(c=>c.attemptId),[1,2]);
  assert.ok(r.dispatch("desk",{kind:"Desk.return_item::Filed",attemptId:2,claimGen:2}).duplicate);
  assert.deepEqual(marks,[]);
  pending.get(2)({tag:"Filed"});
  await setImmediate();
  assert.deepEqual(marks,["A"]);
  const third = r.pump("desk");
  await setImmediate();
  pending.get(1)({tag:"Filed"});
  await batch;
  assert.deepEqual(marks,["A"]);
  assert.deepEqual(calls.map(c=>c.payload.code),["shared","shared","shared"]);
  assert.equal(r.getState("desk").state.value.current.mark,"B");
  pending.get(3)({tag:"Filed"});
  await third;
  assert.deepEqual(marks,["A","B"]);
  assert.deepEqual(db.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all().map(r=>r.status),
    ["Cancelled","Settled","Settled"]);
});
