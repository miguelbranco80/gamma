import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {correctionLines} from "../../../compiler/bin/model/correction-text.mjs";
import {compile} from "../../../compiler/bin/model/load.mjs";
import {invoke} from "../bare.mjs";
import {fixture,gamma} from "../choice-cases.mjs";

const job=`module PrintJob
version 1
type Count = Nat where self > 0 && self <= 12
type Seed { initial: Count }
type Slip { latest: Count, start: Seed }
event { Start { initial: Count } }
external Die {
  send readonly estimate(quantity: Count, timeout: Duration) -> latest(Count) | TimedOut
  send cut(quantity: Count, timeout: Duration) -> Start(Slip) | TimedOut | UncertainCrash
}
states v1 { Pricing(Count) Cutting(Count) terminal Ready terminal Review }
machine Banner(initial: Count) uses Die {
  init() => { send Die.estimate(initial, timeout: 2m) enter Pricing(initial) }
  state Pricing(wanted) {
    on Start(a) => stay Pricing(a.initial)
    on Die.estimate::latest(n) => { send Die.cut(n, timeout: 1m) enter Cutting(wanted) }
    on Die.estimate::TimedOut => enter Review
  }
  state Cutting(wanted) {
    on Start(a) => stay Cutting(a.initial)
    on Die.cut::Start(r) => {
      if r.latest == wanted && r.start.initial == initial { enter Ready }
      else { enter Review }
    }
    on Die.cut::{TimedOut | UncertainCrash} => enter Review
  }
}`;

function review(t,source) {
  const {dir,file}=fixture(t,source),out=join(dir,"proof");
  const run=invoke(dir,gamma,["review","only.gamma","--brief","--out","proof"]);
  assert.equal(run.status,0,run.stderr+run.stdout);
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const full=correctionLines(e,out);
  assert.deepEqual(correctionLines(e),full);
  for (const line of correctionLines(e,out,true)) assert.ok(run.stdout.includes(line),line);
  assert.match(run.stdout,/last handled caller.Start.initial, or start.initial/);
  assert.match(run.stdout,/enter Ready exactly when reply.latest = latest and reply.start.initial = start.initial/);
  assert.match(run.stdout,/Change only Die.estimate::latest/);
  return {file,text:run.stdout};
}

test("the scalar reply called latest is distinct from the last handled revision",async t=>{
  const {file,text}=review(t,job);
  assert.match(text,/Queued Die.cut.quantity = Die.estimate::latest\./);
  const {bindings:{bannerMachine:m}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  try {
    for (const [latest,initial,end] of [[7,1,"Ready"],[3,1,"Review"],[7,2,"Review"]]) {
      const id=latest+"-"+initial;
      db.createInstance(m,id,{initial:1});
      const claim=()=>db.claimPendingOutbox(id,0,m.protocol.command)[0];
      const revise=initial=>db.dispatchEvent(m,id,{kind:"Start",payload:{initial}});
      const answer=(cmd,tag,payload)=>db.dispatchEvent(m,id,{kind:cmd.kind+"::"+tag,payload,
        attemptId:cmd.attemptId,claimGen:cmd.claimGen});
      const read=claim();
      assert.ok(revise(3).accepted);
      assert.ok(answer(read,"latest",4).accepted);
      const write=claim();
      assert.equal(write.payload.quantity,4);
      assert.ok(revise(7).accepted);
      assert.ok(answer(write,"Start",{latest,start:{initial}}).accepted);
      assert.equal(db.getState(id).state.tag,end);
    }
  } finally { db.close(); }
});

test("partial comparisons and follow-up readings keep the two operands distinct",t=>{
  const rule=job.replace("send Die.cut(n, timeout: 1m) enter Cutting(wanted)",
    "if n < wanted || wanted == 11 { send Die.cut(n, timeout: 1m) enter Cutting(wanted) } "+
    "else { send Die.cut(wanted, timeout: 1m) enter Cutting(wanted) }");
  const {text}=review(t,rule);
  assert.match(text,/either latest or Die.estimate::latest, ≤ Die.estimate::latest/);
});
