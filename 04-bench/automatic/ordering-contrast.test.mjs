import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {checkedOrderingContrasts,orderingContrast} from "../../compiler/bin/model/ordering-contrast.mjs";
import {orderingContrastLines,shortOrdering} from "../../compiler/bin/model/ordering-contrast-text.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const first=`module Tiebreak
version 1
event { Play { red: Bool } }
states v1 { Waiting First(Bool) terminal Red terminal Blue }
machine Tiebreak() {
  init() => enter Waiting
  state Waiting {
    on Play(p) => enter First(p.red)
  }
  state First(leader) {
    on Play(p) => if leader { enter Red } else { enter Blue }
  }
}
view v1 -> String {
  Waiting => "waiting"
  First => "started"
  Red => "red"
  Blue => "blue"
}`;
const chime=`module Chime
version 1
event { Tap { loud: Bool, channel: String } }
external Speaker {
  send ring(tone: String, timeout: Duration) -> Heard | TimedOut | UncertainCrash
}
states v1 { Idle Armed(Bool) Ringing terminal Done }
machine Chime(channel: String) uses Speaker {
  init() => enter Idle
  state Idle {
    on Tap(x) => if x.channel == channel { enter Armed(x.loud) } else { stay Idle }
  }
  state Armed(first) {
    on Tap(x) => if x.loud != first { stay Armed(first) } else {
      send Speaker.ring("C", timeout: 2s)
      enter Ringing
    }
  }
  state Ringing {
    ignore Tap
    on Speaker.ring::{Heard | TimedOut | UncertainCrash} => enter Done
  }
}`;

async function sample(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-ordering-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"sample.gamma");
  writeFileSync(file,source);
  const {digest,bindings}=await compile(gamma,file);
  const e={eventRules:await eventRules(gamma,file,digest)};
  const run=()=>orderingContrast(gamma,file,digest,e);
  const report=JSON.parse(JSON.stringify(await run()??null));
  const rows=checkedOrderingContrasts(report,digest);
  const lines=orderingContrastLines(report,digest);
  assert.equal(lines.length,rows.length);
  assert.equal(!!shortOrdering(report,digest),!!rows.length);
  assert.ok(!report || ["sampled","open"].includes(report.status),report?.error);
  return {file,digest,bindings,e,run,report,rows,lines};
}

test("intentional priority can change the answer in opposite orders",async t=>{
  const {rows,lines}=await sample(t,first);
  assert.equal(rows.length,1);
  const [{pair,runs}]=rows;
  assert.notEqual(pair[0].event.eventId,pair[1].event.eventId);
  assert.equal(pair[0].atMs,pair[1].atMs);
  assert.deepEqual(runs[0].ids,pair.map(x=>x.event.eventId));
  assert.deepEqual(runs[1].ids,runs[0].ids.toReversed());
  assert.deepEqual(runs.map(r=>r.views.v1),pair.map(x=>x.event.payload.red?"red":"blue"));
  assert.match(lines[0],/Play.*A then B.*B then A/);
  assert.doesNotMatch(lines[0],/wrong|bug|should|mistake/i);
});

test("the ordinary review carries both submission orders into all three views",async t=>{
  const {file}=await sample(t,first);
  const out=file+".report";
  const full=execFileSync(gamma,["review",file,"--out",out],{timeout:180000,encoding:"utf8"});
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(r.status,"analyzed");
  const text=orderingContrastLines(r.evidence.orderingContrast,r.evidence.currentInduction.digest);
  assert.equal(text.length,1);
  assert(full.includes(text[0]));
  const decisions=()=>decisionLines(r).join(" ").replace(/\s+/g," ");
  assert(decisions().includes(text[0]));
  assert.match(brief(r),/Play A\/B · red .*A then B → .*B then A →/);
  r.evidence.orderingContrast.rows[0].pair.reverse();
  assert.doesNotMatch(brief(r),/Play A\/B/);
  assert(!decisions().includes(text[0]));
});

test("a symmetric decision and a difference hidden by a public view stay open",async t=>{
  for (const source of [first.replace("if leader {","if leader || p.red {"),first.replace('"blue"','"red"'),
    chime.replace("x.loud != first {","x.loud != first || x.channel != channel {")]) {
    const {report,rows}=await sample(t,source);
    assert.equal(report.status,"open");
    assert.ok(report.explored.examples>0);
    assert.deepEqual(rows,[]);
  }
});

// Choose the two submissions independently. Run the public host and query
// SQLite directly, without the model's generated values or replay helpers.
test("a matching tap first hands off one write, the opposite order leaves the bell armed",async t=>{
  const {bindings,rows}=await sample(t,chime);
  const [{pair,runs,start}]=rows;
  assert.equal(pair[0].event.payload.channel,start.init.channel);
  assert.notEqual(pair[1].event.payload.channel,start.init.channel);
  assert.equal(pair[0].event.payload.loud,pair[1].event.payload.loud);
  const taps=["north","south"].map(channel=>({kind:"Tap",eventId:channel,payload:{channel,loud:true}}));
  for (const [i,order] of [taps,taps.toReversed()].entries()) {
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"host",nowMs:()=>0});
    const calls=[];
    const worker=createRunner(bindings.chimeMachine,db,{execSend(c){calls.push(c);return {tag:"Heard"};}});
    try {
      worker.create("bell",{channel:"north"});
      for (const tap of order) assert.ok(worker.dispatch("bell",tap).accepted);
      assert.equal(worker.getState("bell").state.tag,i?"Armed":"Ringing");
      assert.equal(runs[i].state.tag,worker.getState("bell").state.tag);
      await worker.pump("bell");
      const rows=db.db.prepare("SELECT status FROM outbox").all();
      assert.deepEqual(rows.map(r=>r.status),i?[]:["Settled"]);
      assert.deepEqual(calls.map(c=>c.payload),i?[]:[{tone:"C"}]);
      assert.deepEqual(runs[i].call?.payload,calls[0]?.payload);
      assert.deepEqual(runs[i].requests.map(r=>r.status),i?[]:["Dispatched"]);
    } finally { db.close(); }
  }
});

test("a refused write and a missing caller example cannot establish an order difference",async t=>{
  const guarded=chime+'\ncontract { enforce mute on Speaker.ring(tone) => tone != "C" }';
  assert.deepEqual((await sample(t,guarded)).rows,[]);
  const x=await sample(t,first);
  x.e.eventRules.rows[0].examples[0].inputs[1].event.eventId="changed";
  assert.equal(await x.run(),undefined);
});

test("two calls of one method can differ on a single argument",async t=>{
  const song=chime.replace("if x.channel == channel { enter Armed(x.loud) } else { stay Idle }","enter Armed(x.loud)")
    .replace("if x.loud != first { stay Armed(first) }",'if first { send Speaker.ring("F", timeout: 2s) enter Ringing }');
  const {rows,lines}=await sample(t,song);
  const [{pair,runs,change}]=rows;
  assert.equal(change.path,"write.payload.tone");
  assert.deepEqual(runs.map(r=>r.call.payload.tone),pair.map(x=>x.event.payload.loud?"F":"C"));
  assert.match(lines[0],/write.payload.tone/);
  assert.deepEqual((await sample(t,song.replace('"F"','"C"'))).rows,[]);
});

test("changed source, stale digests and edited observations cannot be displayed",async t=>{
  const {digest,report,run,file}=await sample(t,first);
  assert.deepEqual(checkedOrderingContrasts(report,"stale"),[]);
  report.rows[0].runs[0].views.v1="changed";
  assert.deepEqual(orderingContrastLines(report,digest),[]);
  assert.equal(shortOrdering(report,digest),undefined);
  writeFileSync(file,first.replace("if leader {","if p.red {"));
  assert.equal((await run()).status,"unverified");
});

test("a changed adapter claim or durable request invalidates the comparison",async t=>{
  const {run,digest}=await sample(t,chime);
  const store=SqliteGammaStore.prototype, claim=store.claimPendingOutbox;
  for (const side of ["adapter","database"]) {
    let changed=0;
    t.mock.method(store,"claimPendingOutbox",function(...args){
      const calls=claim.apply(this,args);
      for (const c of calls) {
        if (side==="adapter") c.timeoutMs++;
        else this.db.exec("UPDATE outbox SET timeout_ms=1 WHERE status='Dispatched'");
        changed++;
      }
      return calls;
    });
    const result=await run();
    t.mock.restoreAll();
    assert.ok(changed);
    assert.equal(result.status,"disagreement",result.error);
    assert.deepEqual(checkedOrderingContrasts(result,digest),[]);
  }
});

test("SQLite must record the caller IDs in the submitted order",async t=>{
  const {run}=await sample(t,first);
  const store=SqliteGammaStore.prototype, dispatch=store.dispatchEvent;
  t.mock.method(store,"dispatchEvent",function(...args){
    const result=dispatch.apply(this,args);
    this.db.exec("UPDATE consumed_events SET event_id='lost'");
    return result;
  });
  const report=await run();
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,/inputs/);
});
