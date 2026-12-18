import assert from "node:assert/strict";
import test from "node:test";
import {enforcedProgram} from "../../../compiler/bin/model/compare-rules.mjs";
import {corrections,track} from "../../../compiler/bin/model/correction-history.mjs";
import {checkCorrection,proveCorrection} from "../../../compiler/bin/model/correction-proof.mjs";
import {inductionPlan} from "../../../compiler/bin/model/induction.mjs";
import {hash} from "../../../compiler/bin/model/load.mjs";
import {solve} from "../../../compiler/bin/model/source-prefix.mjs";
import {fixture,gamma} from "../choice-cases.mjs";
import {versions} from "./edits.mjs";

async function load(t,source) {
  const {file}=fixture(t,source),p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest);
  const [topic,...others]=corrections(plan,p);
  assert.ok(topic && !others.length);
  return {plan,p,topic};
}

function prove({plan,p,topic},option=0) {
  const row=proveCorrection(plan,p,topic,topic.choices[option]);
  assert.equal(hash(row.script),row.proof.digest);
  assert.deepEqual(solve(row.script,{bytes:8<<20}).split("\n"),row.proof.expected);
  assert.equal(checkCorrection(row),true);
  return row;
}

for (const [name,source] of Object.entries(versions)) test("exact counts through corrections · "+name,async t=>{
  const row=prove(await load(t,source));
  const {operation,sent,choice,rows}=row.claim;
  assert.deepEqual({operation,sent},{operation:"Depot.book",sent:"sent.passengers"});
  assert.deepEqual(choice,{start:"start.initial",event:"Correct",input:"input.passengers",key:null});
  assert.ok(rows.every(r=>r.possible && r.alternative && r.unique && r.exact));
  const [send,ready,check]=rows;
  assert.equal(ready.terminal,"Ready");
  assert.equal(check.terminal,"Check");
  const sourceName=name==="capacity"?"reply":name==="original"?"start":"latest";
  const direct=send.sources.filter(t=>!["min","max"].includes(t.source));
  // A required echo may equal the outgoing value too. The equations
  // do not claim which of two equal operands the code copied.
  const echo=name==="original" || name==="newEcho";
  assert.deepEqual(direct,[{source:sourceName,...name==="capacity" && {field:"input.seats"}},
    ...echo?[{source:"reply",field:"input.asked"}]:[]]);
  assert.deepEqual(send.conditions,[
    {field:"input.asked",op:"=",source:name==="newEcho"?"latest":"start"},
    {field:"input.seats",op:">=",source:name==="oldFit"?"start":"latest"}
  ]);
  const compare=sourceName==="latest"?["sent","latest"]:["latest"];
  for (const r of [ready,check]) {
    const op=r===ready?(name==="partial"?"<=":"="):(name==="partial"?">":"distinct");
    assert.deepEqual(r.conditions,compare.map(source=>({field:"input.passengers",op,source})));
  }
  row.claim.rows[0].conditions.pop();
  assert.equal(checkCorrection(row),false);
  row.proof.expected.pop();
  assert.throws(()=>checkCorrection(row),/Truncated/);
});

test("a mismatched caller key leaves the last matching correction in force",async t=>{
  const s=versions.base.replace("Correct { passengers","Correct { tour: String, passengers")
    .replace("stay Finding(c.passengers)","{ if c.tour == trip { stay Finding(c.passengers) } else { stay Finding(party) } }");
  const x=await load(t,s);
  assert.equal(x.topic.choices.length,2);
  const all=prove(x).claim.rows[0],filtered=prove(x,1).claim;
  assert.equal(all.sources.some(x=>x.source==="latest"),false);
  assert.deepEqual(filtered.choice.key,{id:"input.tour",start:"start.trip"});
  assert.equal(filtered.rows[0].sources[0].source,"latest");
  assert.equal(filtered.rows[0].exact,true);
});

test("a second condition outside the numeric comparison keeps sufficiency open",async t=>{
  const s=versions.base.replace("o.seats < party",'o.seats < party || o.bus == "unavailable"');
  const [booking,ready]=prove(await load(t,s)).claim.rows;
  assert.equal(booking.conditions.length,2);
  assert.equal(booking.exact,false);
  assert.equal(ready.exact,true);
});

test("a rare ignored value defeats latest and a mismatched plan stops the induction",async t=>{
  const s=versions.base.replace("stay Finding(c.passengers)",
    "{ if c.passengers == 47 { stay Finding(party) } else { stay Finding(c.passengers) } }");
  const x=await load(t,s),[booking]=prove(x).claim.rows;
  assert.ok(!booking.sources.some(x=>x.source==="latest") && !booking.exact);
  const {plan,topic}=x;
  plan.handlers.find(h=>h.event==="Correct").routes.pop();
  assert.throws(()=>track(plan,topic,topic.choices[0]),/coverage mismatch/i);
});

test("a one-sided history that cannot queue proves no source or exact gate",async t=>{
  const s=versions.base.replace("o.seats < party","o.seats <= 48");
  const [booking]=prove(await load(t,s)).claim.rows;
  assert.equal(booking.possible,false);
  assert.equal(booking.exact,false);
  assert.deepEqual(booking.sources,[]);
  assert.deepEqual(booking.relations,[]);
  assert.deepEqual(booking.conditions,[]);
});
