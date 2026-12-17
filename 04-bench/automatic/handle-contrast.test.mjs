import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";

import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import {test} from "node:test";
import {setImmediate} from "node:timers/promises";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {checkedHandleContrasts,handleContrast,handleContrastLines,shortHandle} from "../../compiler/bin/model/handle-contrast.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {ownership} from "../../compiler/bin/model/ownership.mjs";
import {gamma,inspect} from "./ownership-cases.mjs";

// The header deliberately groups both calls. The position distinguishes
// them. Nothing about this routing requires a separate external key per part.
const source=`module Sweep
version 1
linear type Part { group_key: String }
external Rack {
  send tag(mark: String, position: Nat, timeout: Duration)
    -> Tagged closes Part | TimedOut | UncertainCrash
}
states v1 { Pair { header: Part, item: Part } Last(Part) terminal Done }
machine Sweep(top: String, other: String) uses Rack {
  init() => {
    let x = Part { group_key: top }
    let y = Part { group_key: other }
    send Rack.tag(x.group_key, 1, timeout: 1s)
    enter Pair { header: x, item: y }
  }
  state Pair(s) {
    on Rack.tag::Tagged => {
      close s.item
      send Rack.tag(s.header.group_key, 2, timeout: 1s)
      enter Last(s.header)
    }
    on Rack.tag::{TimedOut | UncertainCrash} => {
      send Rack.tag(s.header.group_key, 1, timeout: 1s)
      stay Pair(s)
    }
  }
  state Last(part) {
    on Rack.tag::Tagged => { close part enter Done }
    on Rack.tag::{TimedOut | UncertainCrash} => {
      send Rack.tag(part.group_key, 2, timeout: 1s)
      stay Last(part)
    }
  }
}
`;
const twins=source.replace("group_key: other","group_key: top");
const independent=twins.replace("tag(x.group_key","tag(y.group_key");

async function sample(t,text=source) {
  const {file,report:current}=inspect(t,text);
  const o=await ownership(gamma,file,current);
  assert.equal(o.status,"sampled",o.error);
  const {digest}=o, e={current,ownership:o};
  const run=()=>handleContrast(gamma,file,digest,e);
  const report=JSON.parse(JSON.stringify(await run()??null));
  if (report) assert.equal(report.status,"sampled",report.error);
  return {file,e,digest,run,report,rows:checkedHandleContrasts(report,digest)};
}

test("the same handle can supply a field to two intentionally different writes",async t=>{
  const {report,rows,digest}=await sample(t);
  assert.equal(rows.length,1);
  const [r]=rows;
  assert.deepEqual(r.from,["value","header"]);
  assert.deepEqual(r.first.closed,["value","item"]);
  assert.deepEqual(r.second.closed,["value"]);
  const key=r.trace[0].init.top;
  assert.notEqual(r.trace[0].init.other,key);
  assert.deepEqual(r.calls.map(c=>c.payload),[{mark:key,position:1},{mark:key,position:2}]);
  assert.deepEqual(r.calls.map(c=>[c.attemptId,c.claimGen]),[[1,1],[2,1]]);
  assert.equal(r.states[1].value.groupKey,key);
  assert.equal(r.states[2].tag,"Done");
  assert.match(shortHandle(report,digest),/Rack.tag.*mark.*Pair.header.groupKey.*#1 closed Pair.item.*#2 closed.*Pair.header.*Last/);
  assert.doesNotMatch(handleContrastLines(report,digest)[0],/bug|wrong|mistake|should|duplicate|same arguments/i);
});

test("follow tracked helper copies through identical fields",async t=>{
  const text=twins.replace("external Rack","fn carry(x: Part) -> Part { x }\nexternal Rack")
    .replace("header: x","header: carry(x)").replace("enter Last(s.header)","enter Last(carry(s.header))");
  const {report,digest,rows}=await sample(t,text);
  assert.equal(rows[0].equalFields,true);
  assert.match(shortHandle(report,digest),/identical fields/);
});

test("equal data from separate handles, rebuilt records or launch scalars cannot link the calls",async t=>{
  for (const text of [independent,twins.replace("enter Last(s.header)","enter Last(s.header with { group_key: top })"),
      twins.replace("tag(s.header.group_key, 2","tag(top, 2"),twins.replace("tag(x.group_key","tag(top")]) {
    const {rows,report,digest}=await sample(t,text);
    assert.deepEqual(rows,[]);
    assert.equal(shortHandle(report,digest),undefined);
  }
});

test("an independent labelled build emits the actual closes and labels both field sources",async t=>{
  // Neither guard nor scheduling depends on the extra labels.
  const labelled=twins.replace("group_key: String }","group_key: String, label: String }")
    .replace("external Rack {","external Rack { emit record(label: String)")
    .replace("group_key: top }",'group_key: top, label: "header" }')
    .replace("group_key: top }",'group_key: top, label: "item" }')
    .replace("close s.item","emit Rack.record(s.item.label) close s.item")
    .replace("close part","emit Rack.record(part.label) close part")
    .replace("tag(mark: String","tag(source: String, mark: String")
    .replaceAll("tag(x.group_key","tag(x.label, x.group_key")
    .replaceAll("tag(s.header.group_key","tag(s.header.label, s.header.group_key")
    .replaceAll("tag(part.group_key","tag(part.label, part.group_key");
  const {file}=inspect(t,labelled);
  const {bindings:{sweepMachine:m}}=await compile(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"real",nowMs:()=>300});
  t.after(()=>store.close());
  const calls=[], marks=[], pending=[];
  const runner=createRunner(m,store,{
    execEmit(c){marks.push(c.payload.label);},
    execSend(c){
      calls.push(c.payload);
      const promise=Promise.withResolvers();
      pending.push(promise);
      return promise.promise;
    },
  });
  runner.create("pair",{top:"common",other:"unused"});
  for (const index of [0,1]) {
    const pump=runner.pump("pair");
    try {
      await setImmediate();
      assert.equal(calls.length,index+1);
      assert.deepEqual(calls[index],{mark:"common",position:index+1,source:"header"});
      assert.equal(runner.dispatch("pair",{kind:"Rack.tag::Tagged",attemptId:index+1,claimGen:2}).duplicate,true);
      assert.equal(marks.length,index);
    } finally { pending[index]?.resolve({tag:"Tagged"}); await pump; }
  }
  assert.deepEqual(marks,["item","header"]);
  assert.equal(runner.getState("pair").state.tag,"Done");
  assert.deepEqual(store.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all().map(r=>r.status),
    ["Settled","Settled"]);
});

test("an edited launch, claim, source, field or close cannot sustain a contrast",async t=>{
  const {run,report,digest,e,file}=await sample(t);
  assert.equal(shortHandle(report,"stale"),undefined);
  for (const change of [r=>r.trace[0].init.top="changed",r=>r.calls[1].claimGen++,
      r=>r.first.closed.reverse(),r=>r.field="other"]) {
    const copy=structuredClone(report);
    change(copy.rows[0]);
    assert.deepEqual(handleContrastLines(copy,digest),[]);
  }
  const w=e.ownership.fieldSource.witness;
  w.handoff.claim.claimGen++;
  assert.equal((await run()).status,"unverified");
  w.handoff.claim.claimGen--;
  const next=e.ownership.sites.find(s=>s.state==="Last").sample;
  next.trace[0].atMs++;
  assert.equal(await run(),undefined);
  next.trace[0].atMs--;
  writeFileSync(file,independent);
  assert.equal((await run()).status,"unverified");
});

test("a changed second adapter claim fails the comparison",async t=>{
  const {run,digest}=await sample(t);
  const {claimPendingOutbox}=SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"claimPendingOutbox",function(...args){
    const batch=claimPendingOutbox.apply(this,args);
    if (batch[0]?.attemptId===2) batch[0].payload.mark="edited";
    return batch;
  });
  const report=await run();
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,/Claim differs/);
  assert.deepEqual(handleContrastLines(report,digest),[]);
});

test("the ordinary review uses only the checked handle example in all three views",async t=>{
  const {file}=await sample(t), out=file+".report";
  const full=execFileSync(gamma,["review",file,"--out",out],{timeout:180000,encoding:"utf8"});
  const r=JSON.parse(readFileSync(out+"/report.json"));
  assert.equal(r.status,"analyzed");
  const {handleContrast:report,currentInduction:{digest}}=r.evidence;
  const [line]=handleContrastLines(report,digest), short=shortHandle(report,digest);
  const decisions=()=>decisionLines(r).join(" ").replace(/\s+/g," ");
  assert(line && short);
  assert(full.includes(line));
  assert(decisions().includes(line));
  assert(brief(r).includes(short),brief(r));
  report.rows[0].calls[1].claimGen++;
  assert(!decisions().includes(line));
  assert(!brief(r).includes(short));
});
