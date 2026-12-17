import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {fixture,gamma} from "./choice-cases.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {trace} from "../tint/bench.mjs";
import {cases} from "../tint/cases.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {addEventRules} from "../../compiler/bin/model/event-brief.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";

const read=file=>readFileSync(join(import.meta.dirname,"../wildlife",file),"utf8");
const base=read("crossing.gamma");
const poster=`module Posters
version 1
event { Order { copies: Nat, cover: Bool } }
external Studio {
  send print(name: String, n: Nat, timeout: Duration)
    -> Ready | TimedOut | UncertainCrash
}
states v1 { Desk Working terminal Done }
machine Posters(maximum: Nat) uses Studio {
  init() => enter Desk
  state Desk {
    on Order(r) => if r.copies <= maximum {
      let style = if r.cover { "cover" } else { "plain" }
      send Studio.print(style, r.copies, timeout: 5s)
      enter Working
    } else { stay Desk }
  }
  state Working {
    ignore Order
    on Studio.print::{Ready | TimedOut | UncertainCrash} => enter Done
  }
}`;

function inspect(t,source) {
  const {file,dir}=fixture(t,source);
  const out=join(dir,"review");
  const text=execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:90000});
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  const copy=structuredClone(r);
  assert.equal(text,brief(r,out)+"\n");
  assert.deepEqual(r,copy);
  assert.equal(r.status,"analyzed");
  const lines=text.trimEnd().split("\n");
  assert.ok(lines.length<=11 && lines.every(s=>s.length<=128));
  return {r,text};
}

test("the complete two-way choices, exact cutoffs, reply and order fit together",t=>{
  const {r,text}=inspect(t,base);
  // Swapping the two beam reports really does reverse travel.
  // Keep both complete rules even with that additional observation.
  const [comparison]=r.evidence.orderingContrast.rows;
  assert.deepEqual(comparison.runs.map(x=>x.call.payload.shot.direction).sort(),["east","west"]);
  assert.match(text,/Reversing Gap \/ Stop/);
  assert.match(text,/Saved "saved " \+ reply.*UncertainCrash "inspect"/);
  assert.match(text,/Waiting \+ Beam · station = start.station and strength ≥ 60 → Tracking, arm Gap in 4s\. Else stay\./);
  assert.match(text,/save strength, west from Beam, pair_by = now \+ 4s, shoot_by = now \+ 6s\./);
  assert.match(text,/Tracking \+ Beam · station = start.station and now < saved.pair_by and strength ≥ 60 and west ≠ saved.west → Queued/);
  assert.match(text,/shot.direction = "east" if saved.west, else "west", shot.frames = 3\. Cutoff saved.shoot_by/);
  assert.match(text,/Gap · now < saved.shoot_by and saved.strength ≥ 90 → Queued\. Else Missed\./);
  assert.match(text,/shot.direction = "unknown", shot.frames = 1\. Cutoff saved.shoot_by/);
  assert.match(text,/Event rules and reply tables assume commits and successful reads/);
  r.evidence.eventRules.rows[1].claim.cells[0].condition.all.pop();
  assert.doesNotMatch(brief(r),/Tracking \+ Beam/);
  assert.match(brief(r),/cutoff if queued/);
  r.status="unverified";
  assert.doesNotMatch(brief(r),/On match/);
});

test("an observed queue at expiry takes priority over a longer block",t=>{
  const [,from,to]=JSON.parse(read("edits.json")).r28308b21;
  const {text}=inspect(t,base.replace(from,to));
  assert.match(text,/6s on Beam, 4s on Gap/);
  assert.match(text,/Gap queued Camera.take at its cutoff.*Expired/);
});

test("keep both lines or neither on a different program",async t=>{
  async function show(s,budget=2,stale=false) {
    const {file}=fixture(t,s), {digest}=inductionPlan(gamma,file);
    const report=await eventRules(gamma,file,digest);
    assert.equal(report.rows[0].status,"proved");
    const lines=["Keep this finding."];
    const selected=addEventRules({eventRules:report},stale ? "old" : digest,lines,budget+1);
    assert.deepEqual(lines,["Keep this finding.",...selected]);
    return selected;
  }
  assert.deepEqual(await show(poster),[
    "Desk + Order · copies ≤ start.maximum → Working. Else stay.",
    'On match, queue Studio.print · n = input.copies, name = "cover" if input.cover, else "plain".'
  ]);
  assert.deepEqual(await show(poster,1),[]);
  assert.deepEqual(await show(poster,2,true),[]);
  assert.deepEqual(await show(poster.replace('"plain"','"two  spaces"')),[]);
  assert.deepEqual(await show(poster.replace('"plain"','"'+("a".repeat(150))+'"')),[]);
});

test("the scope line cannot consume an omitted highlight",()=>{
  const evidence={current:{}};
  for (const name of ["currentExecutions","previousExecutions","recoveryEquations","recoveryRequestLimits",
    "batchRecovery","receiptPaths","reopenedReceipts","afterRead","retryHandoffs"])
    evidence[name]={status:"unverified",error:"check "+name};
  const r={status:"unverified",files:["job.gamma"],evidence};
  assert.match(brief(r),/1 more highlight\. /);
  delete evidence.retryHandoffs;
  assert.doesNotMatch(brief(r),/more highlight/);
});

test("a release can leave every field intact and still accept a different code",async t=>{
  const paint=read("../tint/tint.gamma");
  const edits=JSON.parse(read("../tint/edits.json"));
  const change=id=>{
    const {from,to}=edits.find(e=>e.id===id);
    return paint.replace(from,to);
  };
  for (const [source,right,other] of [[paint,"saved.chip","stay"],
      [change("74233fb2e841"),"start.batch","stay"],[change("ecb98eb4d292"),"saved.chip","enter SignOff"]]) {
    const {r,text}=inspect(t,source), e=r.evidence;
    const line="SignOff + Release · input.chip = "+right+" → finish in Released. Else "+other+". Keep chip and worst in storage.";
    assert.ok(text.includes(line),text);
    const {file,dir}=fixture(t,source), {bindings}=await compile(gamma,file);
    const actual=await trace(bindings,join(dir,"board.db"),cases["wrong-release"]);
    assert.deepEqual(actual[3].board,[right==="start.batch"?"Released":"Sign off","Slate-A",12]);
    assert.deepEqual(actual.at(-1).board,["Released","Slate-A",12]);
    e.eventRules.rows[0].claim.cells[0].values[0].value.key="start.batch";
    assert(!brief(r).includes(line));
  }
  for (const source of [
    change("d256778cfa49"),
    paint.replace("enter Released(sample)","enter Released(Sample { chip: sample.chip, worst: 0 })"),
    paint.replace("stay SignOff(sample)","stay SignOff(Sample { chip: sample.chip, worst: 0 })"),
  ]) {
    const {file}=fixture(t,source), {digest}=inductionPlan(gamma,file);
    const eventRulesResult=await eventRules(gamma,file,digest);
    assert.ok(eventRulesResult.rows.some(r=>r.event==="Release"));
    const shown=addEventRules({eventRules:eventRulesResult},digest,[],8);
    assert(!shown.some(s=>s.includes("in storage.")));
  }
});
