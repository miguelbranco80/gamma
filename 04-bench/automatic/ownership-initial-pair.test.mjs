// Distinguish a statement over all input values from the separate replay
// of a particular adapter schedule. Label the same programs independently.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { ownership } from "../../compiler/bin/model/ownership.mjs";
import { subjects } from "../auto-holdout/subjects.mjs";
import { gamma,inspect } from "./ownership-cases.mjs";

const app = subjects.find(s=>s.id==="returns/parallel").source;
const first = "send Desk.return_item(x.code, timeout: 3s)";
const second = first.replace("x.code","y.code");
const repeated = first.replace("x.code","s.b.code");
const carry = "enter Second { current: s.b }";
const proof = report=>report.requestSources.releases[0].initialPair;

// The original program cannot inspect these labels. Only an independent
// ordinary build emits them at its actual closes, without a release probe.
async function numbered(dir,text) {
  const file = join(dir,"numbered.gamma");
  writeFileSync(file,text.replace("code: String }","code: String, mark: String }")
    .replace(/let ([xy]) = Loan \{ code: (\w+) \}/g,'let $1 = Loan { code: $2, mark: "$1" }')
    .replace("external Desk {","external Desk { emit audit(mark: String)")
    .replace(/close ([\w.]+)/g,"emit Desk.audit($1.mark) close $1"));
  return (await compile(gamma,file)).bindings.returnsMachine;
}

function run(m,id) {
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"pair",nowMs:()=>100});
  try {
    const reply = c=>db.dispatchEvent(m,"desk",{kind:c.kind+"::Filed",attemptId:c.attemptId,claimGen:c.claimGen});
    const claims = ()=>db.claimPendingOutbox("desk",100,m.protocol.command);
    db.createInstance(m,"desk",{first:"left",second:"right"});
    const all = claims();
    assert.deepEqual(all.map(c=>c.attemptId),[1,2]);
    const a = reply(all[id-1]);
    assert.ok(a.accepted && !a.duplicate);
    const [next] = claims();
    assert.equal(next.attemptId,3);
    assert.ok(reply(all[2-id]).duplicate);
    const current = db.getState("desk").state.value.current;
    const b = reply(next);
    assert.ok(b.accepted && !b.duplicate);
    assert.equal(db.getState("desk").state.tag,"Clear");
    return {sent:[...all,next].map(c=>c.payload.code),current:current.mark,
      closed:[...a.emits,...b.emits].map(e=>e.payload.mark)};
  } finally { db.close(); }
}

test("both first replies under every allocation, slot, close and equal-code choice",async t=>{
  for (let i=0;i<16;i++) {
    const [a,b] = i&1 ? ["y","x"] : ["x","y"];
    const [c,d] = i&2 ? ["b","a"] : ["a","b"];
    const [x,y] = i&4 ? ["y","x"] : ["x","y"];
    const text = app.replace("a: x, b: y","a: "+a+", b: "+b)
      .replace("close s.a","close s."+c).replace("s.b.code","s."+d+".code")
      .replace("current: s.b","current: s."+d)
      .replace(first+"\n    "+second,[x,y].map(v=>first.replace("x.code",v+".code")).join(" "))
      .replace("code: second",i&8 ? "code: first" : "code: second");
    const {file,dir,report} = inspect(t,text);
    assert.equal(report.automatic.orderedWrites.allFairRunsTerminate,false);
    const p = proof(report);
    const slots = {a,b}, path = k=>"saved."+k;
    assert.deepEqual(p.issued.map(s=>s.slot),[x,y].map(v=>path(v===a?"a":"b")));
    assert.equal(p.issued[0].line,p.issued[1].line);
    assert.deepEqual([p.closed,p.retained,p.carried],[path(c),path(d),"saved.current"]);
    assert.deepEqual([p.state,p.next,p.terminal],["First","Second","Clear"]);
    const result = await ownership(gamma,file,report);
    assert.equal(result.fieldSource?.dispatch?.checkedInitialPair,true,result.error);
    const m = await numbered(dir,text);
    const sent = [x,y,slots[d]].map(v=>v==="x" || i&8 ? "left" : "right");
    for (const id of [1,2]) {
      assert.deepEqual(run(m,id),{sent,current:slots[d],closed:[slots[c],slots[d]]});
    }
  }
});

test("pure moves, argument aliases and renamed fields preserve the proof",t=>{
  const text = app.replace("external Desk","fn relay(t: Loan) -> Loan { t }\nexternal Desk")
    .replace("b: y","b: relay(y)").replace("current: s.b","current: relay(s.b)")
    .replace(first,"let origin = y.code let origin = x.code "+first.replace("x.code","origin"))
    .replace("return_item(code: String","return_item(parcel_id: String")
    .replaceAll("code","loan_id").replaceAll("First","Checking").replaceAll("Second","Waiting");
  const p = proof(inspect(t,text,"unverified").report);
  assert.deepEqual([p.argument,p.field,p.state,p.next],["parcel_id","loan_id","Checking","Waiting"]);
  // Timeout equality is a different question.
  const changed = app.replace(repeated,repeated.replace("3s","4s"));
  assert.equal(proof(inspect(t,changed).report).retained,"saved.b");
});

test("equal data, conditional effects and new handles cannot substitute for a move",t=>{
  const equal = app.replace("code: second","code: first");
  for (const text of [
    equal.replace("y.code","x.code"),equal.replace("y.code","first"),equal.replace("s.b.code","first"),
    equal.replace(first,"let v = x.code let v = y.code "+first.replace("x.code","v")),
    app.replace("x.code","if first == second { y.code } else { x.code }"),
    app.replace(carry,"let v = s.b.code enter Second { current: s.b with { code: v } }"),
    app.replace("close s.current","let v = s.current.code let h = s.current with { code: v } close h"),
    app.replace(carry,repeated+" "+carry),
    app.replace(carry,"if first == second { "+carry+" } else { "+carry+" }"),
    app.replace("second: String)","second: String, maybe: Option<String>)")
      .replace(first,"if let Some(q) = maybe { "+first+" }"),
  ]) {
    const guarded = text.includes("if ") || text.includes(" with {");
    const {report} = inspect(t,text,guarded ? "unverified" : "analyzed");
    if (guarded) assert.ok(report.diagnostics.some(d=>d.code==="E0804"));
    else assert.equal(report.projection.batchCapacity,2);
    assert.equal(proof(report),undefined);
  }
});

test("a contrary source projection loses the proof even with ordered writes",async t=>{
  const {file,report} = inspect(t,app);
  for (const alter of [p=>p.issued.reverse(),p=>p.retained=p.closed,p=>p.sendLine++,p=>p.carried="saved.other"]) {
    const r = structuredClone(report);
    alter(proof(r));
    const changed = await ownership(gamma,file,r);
    assert.equal(changed.status,"disagreement");
    assert.match(changed.error,/initial write proof/);
  }
  for (const flags of [[],["--brief"]]) {
    const r = spawnSync(gamma,["review",file,...flags],{encoding:"utf8",timeout:90000});
    assert.ifError(r.error);
    assert.equal(r.status,0);
    assert.doesNotMatch(r.stdout,/E0804/);
    assert.match(r.stdout,/Every fresh run reaching Clear received Filed for a request with code from start.second/);
    if (flags.length) assert.match(r.stdout,/Proved .*either initial Filed.*First\.a.*First\.b\.code/);
    else {
      assert.match(r.stdout,/Proved for all fresh inputs/);
      assert.match(r.stdout,/distinct even when their fields match/);
      assert.match(r.stdout,/closes the Loan carried from First\.b to Second\.current and enters Clear/);
    }
  }
});

test("a timeout can swap the loans before either Filed arrives",async t=>{
  const source = app.replace("stay First(s)","stay First { a: s.b, b: s.a }")
    .replace(second,second.replace("3s","4s"));
  const {dir,report} = inspect(t,source);
  const p = proof(report);
  assert.equal(p.closed,"saved.a");
  assert.match(p.scope,/No intervening decisions/);
  const m = await numbered(dir,source);
  assert.deepEqual(run(m,2).closed,["x","y"]);

  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"swapped",nowMs:()=>now});
  try {
    db.createInstance(m,"desk",{first:"same",second:"same"});
    const [first,second] = db.claimPendingOutbox("desk",now,m.protocol.command);
    const answer = (c,tag)=>db.dispatchEvent(m,"desk",{kind:c.kind+"::"+tag,
      attemptId:c.attemptId,claimGen:c.claimGen});
    now=first.timeoutMs;
    assert.ok(now<second.timeoutMs);
    assert.equal(answer(first,"TimedOut").accepted,true);
    assert.equal(db.getState("desk").state.value.a.mark,"y");
    const filed=answer(second,"Filed");
    assert.equal(filed.accepted,true);
    assert.equal(db.getState("desk").state.value.current.mark,"x");
    const [last]=db.claimPendingOutbox("desk",now,m.protocol.command);
    assert.equal(last.attemptId,4);
    const closed=answer(last,"Filed");
    assert.deepEqual([...filed.emits,...closed.emits].map(e=>e.payload.mark),["y","x"]);
  } finally { db.close(); }
});
