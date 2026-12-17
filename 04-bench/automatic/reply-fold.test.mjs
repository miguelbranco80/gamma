import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {coverageLines} from "../../compiler/bin/model/reply-coverage.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedAnswers} from "../../compiler/bin/model/read-answers.mjs";
import {readAnswer} from "../../compiler/bin/model/read-formula.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {RequestMismatch} from "../../compiler/bin/model/replay-commands.mjs";
import {foldAnswerLine,foldAnswers} from "../../compiler/bin/model/reply-fold.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const cue=readFileSync(new URL("../exp10-cue-meter/original.gamma",import.meta.url),"utf8");
const shelf=`module Shelf
version 1
type Counts { on_shelf: Nat, reserved: Nat }
event { Total { units: Nat } }
external Desk { send readonly count(timeout: Duration) -> Held(Nat) | TimedOut }
states v1 { Pending Active(Counts) terminal Closed }
machine Shelf uses Desk {
  init() => { send Desk.count(timeout: 1s) enter Pending }
  state Pending {
    defer Total
    on Desk.count::Held(n) => enter Active(Counts { on_shelf: 0, reserved: n })
    on Desk.count::TimedOut => enter Closed
  }
  state Active(c) after 1s => Close {
    on Total(t) => enter Active(c with { on_shelf: t.units })
    on Close => enter Closed
  }
}
view v1 -> Nat { Pending | Closed => 0 Active(c) => c.on_shelf }
view v2 -> Counts {
  Pending | Closed => Counts { on_shelf: 0, reserved: 0 }
  Active(c) => c
}`;

async function inspect(t,source=cue) {
  const {file}=fixture(t,source);
  const p=await enforcedProgram(gamma,file), d=p.info.digest;
  const remote=JSON.parse(JSON.stringify(await remoteRules(gamma,file,d)));
  const reads=JSON.parse(JSON.stringify(await readSafety(gamma,file,d)));
  assert.equal(remote.status,"analyzed",remote.error);
  assert.equal(reads.status,"analyzed",reads.error);
  const answers=(program=p,history=remote,formulas=reads)=>{
    const digest=program.info.digest, checked=checkedAnswers(formulas,digest);
    return checkedRemoteRules(history,digest).flatMap(r=>foldAnswers(program,r,checked));
  };
  return {p,remote,reads,answers};
}

// Run the real store with a different script. Check the public result on
// the persisted envelope with a handwritten expectation for the cursor.
function play(p,formula,moves,expected) {
  let now=71;
  const m=p.machine, id="independent";
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"reader",nowMs:()=>now});
  try {
    store.createInstance(m,id,{take:"encore"});
    const [read]=store.claimPendingOutbox(id,now,m.protocol.command);
    for (const [i,x] of moves.entries()) {
      now++;
      const input=x<0?{kind:"Jog",payload:{by:x}}:{kind:"Seek",payload:{frame:x}};
      assert.ok(store.dispatchEvent(m,id,{...input,eventId:"op"+i}).deferred);
      assert.deepEqual(p.views.v1(store.getState(id).state),{tag:"Loading"});
    }
    now+=100;
    store.dispatchEvent(m,id,{kind:"Audio.length::Known",attemptId:read.attemptId,claimGen:read.claimGen,payload:12000});
    const row=store.db.prepare("SELECT state_json FROM envelopes WHERE id=?").get(id);
    const state=JSON.parse(row.state_json);
    assert.deepEqual(store.getState(id).state,state);
    assert.deepEqual(p.views.v1(state),{tag:"Cue",value:expected});
    assert.deepEqual(readAnswer(formula,state),{tag:"Cue",value:expected});
    assert.equal(store.db.prepare("SELECT count(*) AS n FROM deferred_inbox").get().n,0);
  } finally {store.close();}
}

test("a reply publishes the cursor after the last earlier movement",async t=>{
  const {p,answers}=await inspect(t), [a]=answers();
  assert.deepEqual(a,{view:"v1",state:"Editing",formula:{tag:"Cue",payload:{from:"saved.frame"}},examples:9});
  assert.match(foldAnswerLine(a),/At commit.*v1 = Cue\(saved\.frame\).*final Editing/);
  play(p,a.formula,[],0);
  play(p,a.formula,[15000,-12],11988);
  play(p,a.formula,[-12,15000],12000);
  play(p,a.formula,[15000,...Array(59).fill(-3)],11823);
});

test("changing only the public result gives a different checked equation",async t=>{
  const {p,answers}=await inspect(t,cue.replace("Cue(cursor.frame)","Cue(cursor.length)"));
  const [a]=answers();
  assert.match(foldAnswerLine(a),/Cue\(saved\.length\)/);
  play(p,a.formula,[15000,-12],12000);
});

test("a single delayed event kind can determine two views including an entire record",async t=>{
  const {answers,remote}=await inspect(t,shelf), [a,b]=answers();
  assert.deepEqual(a,{view:"v1",state:"Active",formula:{from:"saved.onShelf"},examples:3});
  assert.deepEqual(b,{view:"v2",state:"Active",formula:{from:"saved"},examples:3});
  const row=remote.rows.find(r=>r.commit?.fold);
  const [example]=row.commit.extended;
  const units=example.batch.before.at(-1).payload.units;
  const reserved=row.examples[0].inputs.at(-1).event.payload;
  assert.deepEqual(example.views,{v1:units,v2:{onShelf:units,reserved}});
});

test("the proof of one component cannot stand in for the others",async t=>{
  const {answers,p,remote,reads}=await inspect(t);
  assert.equal(answers().length,1);
  assert.deepEqual(answers({...p,info:{digest:"other"}}),[]);
  assert.deepEqual(answers(p,null,reads),[]);
  assert.deepEqual(answers(p,remote,null),[]);
  const missing=structuredClone(remote);
  missing.rows[0].commit.extended.pop();
  assert.deepEqual(answers(p,missing),[]);
  const stale=structuredClone(reads);
  stale.versions[0].arms.find(a=>a.state==="Editing").evidence.formula.payload.from="saved.length";
  assert.deepEqual(answers(p,remote,stale),[]);
  const noProof=structuredClone(remote);
  noProof.rows[0].commit={status:"open"};
  const {evidence,...rest}=noProof;
  noProof.evidence=hash(JSON.stringify(rest));
  assert.ok(checkedRemoteRules(noProof,p.info.digest).length);
  assert.deepEqual(answers(p,noProof),[]);
});

test("the committed read must agree even when the transition and stored cursor agree",async t=>{
  const {answers,p,remote}=await inspect(t);
  for (const trace of [r=>r.examples[0],r=>r.buffered[2],r=>r.commit.extended[1]]) {
    const x=structuredClone(remote);
    trace(x.rows[0]).views.v1.value++;
    // Reseal the transition evidence so that the independent public
    // result comparison has to reject the differing view.
    const {evidence,...rest}=x;
    x.evidence=hash(JSON.stringify(rest));
    assert.throws(()=>answers(p,x),e=>e instanceof RequestMismatch && /committed FIFO result/.test(e.message));
  }
  assert.throws(()=>answers({...p,views:{v1:()=>({tag:"Cue",value:0})}}),RequestMismatch);
});

test("ordinary review counts the committed result once and shows it beside the queue rule",t=>{
  const {file,dir}=fixture(t,cue), out=join(dir,"review");
  const full=execFileSync(gamma,["review",file,"--out",out],{timeout:180000,encoding:"utf8"});
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(r.status,"analyzed");
  const e=r.evidence, c=e.replyCoverage;
  assert.deepEqual([c.totals.rows,c.totals.composed,c.totals.open,c.totals.complete],[6,1,0,2]);
  const line="At commit · v1 = Cue(saved.frame)";
  assert(full.includes(line));
  const text=()=>decisionLines(r).join(" ").replace(/\s+/g," ");
  assert(text().includes(line),text());
  e.readSafety.versions[0].arms.pop();
  assert(!text().includes(line));
  c.folds.values[0].formula.tag="stale";
  assert.deepEqual(coverageLines(c,c.digest),[]);
});
