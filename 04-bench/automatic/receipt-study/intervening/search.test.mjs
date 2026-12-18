import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {enforcedProgram} from "../../../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../../../compiler/bin/model/induction.mjs";
import {question} from "../../../../compiler/bin/model/receipt-equation.mjs";
import {guidedConditions} from "../../../../compiler/bin/model/receipt-intervention-conditions.mjs";
import {callerDuringRead,proveIntervention} from "../../../../compiler/bin/model/receipt-intervention-proof.mjs";
import {inserted,interventionProposal,interventionRuns,result} from "../../../../compiler/bin/model/receipt-intervention-run.mjs";
import {checkedAlternative,replayIntervention,seekIntervention} from "../../../../compiler/bin/model/receipt-intervention-search.mjs";
import {interventionLines} from "../../../../compiler/bin/model/receipt-intervention-text.mjs";
import {anchor,checkedInterventions,confirmIntervention} from "../../../../compiler/bin/model/receipt-interventions.mjs";
import {receiptPaths} from "../../../../compiler/bin/model/receipt-paths.mjs";
import {change} from "../../../../compiler/bin/model/receipt-run.mjs";
import {checkedViewFields} from "../../../../compiler/bin/model/receipt-view-proof.mjs";
import {fixture,gamma,rerunProof} from "../../choice-cases.mjs";
import {code,delayed,gallery} from "./sources.mjs";

const gate=test=>code.replace("if c.batch == batch {","if c.batch == batch && "+test+" {");
const missed=gate("packed > 1");
const check="if confirms(s, batch, total) { enter Stored(s) }\n      else { enter Inspect }";
const receipt=code.replace(check,'if s.rack == "night" { '+check+' } else { '+check.replace("batch, total","batch, packed")+' }');
const privateSeats=gallery.replace("on Withdraw => stay Waiting(false)",
  'on Withdraw => { if id == "private" { stay Waiting(false) } else { stay Waiting(active) } }');

async function setup(t,source,init={batch:"B",packed:1}) {
  const {file}=fixture(t,source);
  const p=await enforcedProgram(gamma,file),fresh=await enforcedProgram(gamma,file,p);
  const plan=inductionPlan(gamma,file,p.info.digest,{views:true});
  const fields=checkedViewFields(plan,p);
  const seeds={groups:new Map([["start",[[{init,atMs:0}]]]])};
  const report=await receiptPaths(gamma,file,p.info.digest,seeds);
  assert.equal(report.status,"sampled",report.error);
  const [s]=report.samples,q=question(s);
  const event=plan.handlers.find(x=>x.from===q.checking && plan.callers.includes(x.event)).event;
  const h=callerDuringRead(p,plan,q,event);
  const old=await interventionRuns(plan,p,fresh,h,s);
  for (const x of old.edits) assert.deepEqual(result(x),result(old.lookup));
  const candidate=seekIntervention(p,plan,q,h,fields,s,old);
  const replay=x=>replayIntervention(plan,p,fresh,h,q,s,x);
  async function explain() {
    const {sample,runs,preferred}=await replay(candidate);
    const initial=interventionProposal(h,sample,runs,preferred);
    const proposal=guidedConditions(p,plan,q,h,fields,s,sample,runs,initial);
    const d=change(result(runs.direct),result(runs.edits[proposal.witness]));
    if (proposal.tests.length) proposal.target={...d,path:d.path.join(".")};
    const answer=proveIntervention(p,plan,q,event,fields,proposal);
    confirmIntervention(s,{q,event,runs,proposal,answer,search:{status:"replayed",sample}},fields);
    return answer;
  }
  return {s,q,candidate,replay,explain};
}

test("a new start and matching receipt give two replayed changes while the usual starts agree",async t=>{
  const {dir,file}=fixture(t,missed),out=join(dir,"review"),current=join(out,"current");
  const brief=execFileSync(gamma,["review",file,"--out",out,"--brief"],{timeout:180000,encoding:"utf8"});
  assert.match(brief,/One Recount .* changed v1.status/);
  assert.match(brief,/start.packed > 1/);
  const {evidence:e}=JSON.parse(readFileSync(join(out,"report.json")));
  const saved=JSON.parse(JSON.stringify(e)),rows=checkedInterventions(saved,current);
  assert.equal(rows.length,2);
  for (const row of rows) {
    const prior=anchor(saved,row.q),{sample:s}=row.search;
    assert.equal(prior.start.inputs[0].init.packed,1);
    const n=s.start.inputs[0].init.packed;
    assert.ok(n>1);
    assert.equal(s.write.payload.pieces,n);
    assert.equal(s.direct.history.inputs[0].event.payload.pieces,n);
    const trial=row.runs.edits[row.proposal.witness];
    assert.notEqual(inserted(trial).input.event.payload.pieces,n);
    assert.equal(result(row.runs.lookup).v1.status,"Filed");
    assert.equal(result(trial).v1.status,"Check");
    assert.ok(row.answer.needed.some(x=>x.field==="start.packed" && x.op===">" && x.value===1));
    assert.equal(row.answer.forced.after,"Check");
    rerunProof(row,current,row.proof.expected);
    const wrong=JSON.parse(JSON.stringify(s));
    wrong.recovered.history.read.payload.batch="another";
    assert.throws(()=>checkedAlternative(prior,row.q,wrong));
  }
  assert.match(interventionLines(saved,out).join("\n"),/Replayed with start .* and receipt/);
  saved.receiptInterventions.rows[0].search.sample.start.inputs[0].init.packed=1;
  assert.deepEqual(checkedInterventions(saved,current),[]);
});

test("a proposed witness has to change the board with that caller and pass every validator",async t=>{
  const {candidate,replay}=await setup(t,missed);
  assert.ok(candidate.init.packed>1);
  for (const alter of [
    x=>x.init.packed=0,x=>x.receipt.pieces=0,x=>x.caller.pieces=0,
    x=>x.caller.pieces=x.init.packed,x=>x.caller.batch="elsewhere",x=>x.receipt.rack=""
  ]) {
    const x=structuredClone(candidate);
    alter(x);
    assert.equal(await replay(x),undefined);
  }
  assert.ok(await replay(candidate));
});

test("a different lookup key invalidates a solver proposal before it can be reported",async t=>{
  const lookup="send Studio.find(batch, timeout: 1s)\n      enter Checking(packed)";
  const other=lookup.replace("find(batch,",'find(batch + "-different",');
  const source=missed.replace(lookup,"if packed > 1 { "+other+" } else { "+lookup+" }");
  const {candidate,replay}=await setup(t,source);
  assert.ok(candidate.init.packed>1);
  assert.equal(await replay(candidate),undefined);
});

test("the selected write must actually be issued and the caller must fit the replay interval",async t=>{
  const write="send Studio.register(batch, packed, timeout: 1s)\n    enter Filing";
  const skipped=missed.replace(write,"if packed > 1 { enter Inspect } else { "+write+" }");
  const late=delayed.replace("now > total.since","now > total.since + 1ms");
  for (const source of [skipped,late]) assert.equal((await setup(t,source)).candidate,undefined);
});

test("the missing data can come from the read, the one caller or another application's arguments",async t=>{
  for (const [source,init,field,value] of [
    [receipt,undefined,"receipt.rack","night"],
    [gate("c.pieces == 37"),undefined,"input.pieces",37],
    [gate("packed == 37"),undefined,"start.packed",37],
    [privateSeats,{id:"general"},"start.id","private"]
  ]) {
    const {explain}=await setup(t,source,init);
    const answer=await explain();
    const facts=answer.needed.filter(x=>x.field);
    assert.deepEqual(facts.map(x=>[x.field,x.op,x.value]),[[field,"=",value]]);
    assert.ok(answer.forced);
  }
});
test("one receipt label or caller count can be incidental even when it changed in every replay",async t=>{
  const labels=receipt.replace('s.rack == "night"','s.rack == "night" || s.rack == "day"');
  for (const source of [labels,gate("(packed > 1 || c.pieces == 37)")]) {
    const {explain}=await setup(t,source);
    const answer=await explain();
    assert.equal(answer.needed.filter(x=>x.field).length,0);
    assert.equal(answer.forced,undefined);
  }
});

test("a necessary lower bound cannot hide an exception",async t=>{
  const {explain}=await setup(t,gate("packed > 1 && packed != 19"));
  const answer=await explain();
  assert.ok(answer.needed.some(x=>x.field==="start.packed"));
  assert.equal(answer.forced,undefined);
});
