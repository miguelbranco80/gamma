import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {auditRecords} from "../auto-holdout/audit-records.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {matchContrast} from "../../compiler/bin/model/match-contrast.mjs";
import {offeredOrders,checkedOfferedRecords,offeredRecordLines} from "../../compiler/bin/model/offered-record.mjs";
import {proveOfferedRecord} from "../../compiler/bin/model/offered-record-proof.mjs";
import {inspectOffer} from "../../compiler/bin/model/offered-record-runs.mjs";
import {quantities} from "../../compiler/bin/model/quantity.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {programs} from "../exp12-transfer/edits.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
const original=read("../exp12-transfer/original.gamma");
const depot=read("../auto-holdout/supply/app.gamma");
const alarm=original.replace('on WindowClosed => { enter Finished(display("Expired", 0)) }',
  'on WindowClosed => { send Fleet.hold(offer.order with { bikes: 0 }, timeout: 5s, safe_until: now + 1s) enter Reserving(offer.order) }');
const delayed=original.replace("stay Scanning(offer)",
  "stay Scanning(offer with { order: offer.order with { revision: 17 } })");
const guarded=(when,field)=>original.replace("send Fleet.hold(offer.order,",
  "let adjusted = if "+when+" { offer.order with { "+field+" } } else { offer.order } send Fleet.hold(adjusted,");
const fallback="let next = Order { job: job, dock: dock, van: van, bikes: 1, revision: 7 } "+
  "send Fleet.hold(next, timeout: 5s, safe_until: now + 90s) enter Reserving(next)";
const cancellation=original.replace(
  /on Cancel => \{ enter Finished\(display\("Cancelled", 0\)\) \}\n    on Scan/,
  "on Cancel => { send Fleet.hold(offer.order with { revision: 17 }, timeout: 5s, safe_until: offer.deadline) enter Reserving(offer.order) }\n    on Scan");

async function inspect(t,source=original) {
  const {file,dir}=fixture(t,source),plan=inductionPlan(gamma,file),{digest}=plan;
  const e={remoteRules:await remoteRules(gamma,file,digest),eventRules:await eventRules(gamma,file,digest,undefined,{direct:true})};
  e.matchContrast=await matchContrast(gamma,file,digest,e);
  e.quantities=await quantities(gamma,file,digest,e);
  assert.equal(e.quantities?.status,"proved",e.quantities?.error??e.quantities?.gaps?.join(" "));
  const run=out=>offeredOrders(gamma,file,digest,e,out);
  const r=e.offeredRecords=await run(dir);
  const archive=JSON.parse(JSON.stringify(e));
  const rows=checkedOfferedRecords(archive,digest);
  assert.deepEqual(rows,r?.rows,r?.error);
  return {e,archive,file,dir,plan,digest,run,r,row:rows[0],lines:offeredRecordLines(archive,digest)};
}

function checked(x,unknown=[]) {
  const {r,row,dir}=x;
  assert.equal(r.status,"analyzed",r.error??r.gaps.join(" "));
  assert.equal(r.rows.length,1);
  const c=row.claim;
  assert.deepEqual(c.fields.filter(k=>!c.kept.includes(k)),unknown);
  assert.equal(r.explored.stores,row.trials.length);
  assert.ok(row.trials.length);
  rerunProof(row,dir,["sat","unsat","sat","unsat",...c.fields.map(k=>unknown.includes(k)?"sat":"unsat")]);
  return row;
}

// Derive the intended order independently from the launch and inspection.
// Do not use the analyzer's quantity formula or its list of equal fields.
function orderFromInputs(inputs,id) {
  const {job,dock,van,target}=inputs[0].init;
  const {ready,floor,revision,spaces}=inputs.findLast(x=>x.event?.kind==="Fleet.inspect::Open").event.payload;
  const choices=Array.from({length:target},(_,i)=>i+1);
  const bikes=choices.filter(b=>ready>=b+floor+Number(id==="m15") &&
    (id==="m08" || b<=spaces) && (id!=="m09" || b===target)).at(-1);
  assert.ok(bikes);
  return {job,dock,van,bikes,revision};
}

for (const {id,source} of programs(original)) test(id+" keeps the offered order through dispatch",async t=>{
  const x=await inspect(t,source);
  const {claim:c,trials}=checked(x);
  await auditRecords(x.archive,await enforcedProgram(gamma,x.file));
  assert.deepEqual(c.kept,["job","dock","van","bikes","revision"]);
  assert.equal(c.sites.length,1);
  for (const trial of trials) {
    const {order,inputs,state,call}=trial;
    const expected=orderFromInputs(inputs,id);
    assert.deepEqual(state.value.order,expected);
    assert.deepEqual(call.payload,{order:expected});
    assert.equal(call.kind,"Fleet.hold");
    assert.equal(call.attemptId,2);
    assert.equal(call.claimGen,1);
    assert.equal(order.filter(o=>o.queued.includes(2)).length,1);
  }
  if (id==="original") {
    assert.ok(trials.some(x=>x.order.at(-1).phase==="Replay" && x.inputs.at(-1).event.kind==="Fleet.inspect::Open"));
    assert.ok(trials.some(x=>x.order.at(-1).phase==="Step" && x.inputs.at(-1).event.kind==="Scan"));
    assert.ok(trials.some(x=>x.inputs.filter(y=>y.event?.kind==="Scan").length===2));
    assert.match(x.lines[0],/copies every field/);
  }
});

test("the six-field depot load is also preserved after two reads",async t=>{
  const x=await inspect(t,depot);
  const {claim:c,trials}=checked(x);
  await auditRecords(x.archive,await enforcedProgram(gamma,x.file));
  assert.equal(c.sites.length,1);
  assert.equal(c.kept.length,6);
  for (const {state,call,inputs} of trials) {
    assert.equal(call.kind,"Pool.move");
    assert.equal(call.attemptId,3);
    assert.equal(inputs[2].event.kind,"Pool.space::Measured");
    assert.deepEqual(call.payload.load,state.value.move);
    assert.equal(call.payload.load.units%6,0);
  }
});

for (const [caseName,source,field,trigger,expected,detail] of [
  ["expired window",alarm,"bikes","WindowClosed",0,t=>assert.equal(t.call.atMs,90000)],
  ["cancellation",cancellation,"revision","Cancel",17],
  ["special job",guarded('job == "manual"',"bikes: 0"),"bikes","Scan",0,t=>assert.equal(t.inputs[0].init.job,"manual")],
  ["interior quantity",guarded("offer.order.bikes == 3","revision: 17"),"revision","Scan",17,
    t=>assert.equal(t.state.value.order.bikes,3)],
  ["failed first scan",delayed,"revision","Scan",17,
    t=>assert.equal(t.inputs.filter(x=>x.event?.kind==="Scan").length,2)],
]) test("find an actual changed field after "+caseName,async t=>{
  const x=await inspect(t,source), {claim:c,trials}=checked(x,[field]);
  await auditRecords(x.archive,await enforcedProgram(gamma,x.file));
  assert.ok(x.r.explored.searches[0].satisfiable>0);
  const different=trials.find(y=>y.state.value.order[field]!==y.call.payload.order[field]);
  assert.ok(different);
  const expectedOrder=orderFromInputs(different.inputs);
  assert.deepEqual(different.state.value.order,expectedOrder);
  assert.deepEqual(different.call.payload.order,{...expectedOrder,[field]:expected});
  assert.equal(different.order.find(o=>o.queued.includes(different.call.attemptId)).input.kind,trigger);
  assert.ok(x.lines.some(line=>line.includes("unproved for "+field)));
  assert.ok(x.lines.some(line=>line.includes("sent Fleet.hold.order."+field+" = "+expected)));
  assert.equal(c.sites.length,["Cancel","WindowClosed"].includes(trigger)?2:1);
  detail?.(different);
  if (caseName==="failed first scan") {
    const inReplay=trials.find(y=>y.order.at(-1).phase==="Replay" && y.call.payload.order.revision===17);
    assert.ok(inReplay);
    assert.notEqual(inReplay.state.value.order.revision,17);
  }
});

test("a write on a different read reply prevents the claim, even if the sampled path is intact",async t=>{
  const x=await inspect(t,original.replace('enter Finished(display("Closed", 0))',fallback));
  assert.equal(x.r.status,"open");
  assert.match(x.r.gaps.join(" "),/No verified offer/);
  assert.deepEqual(x.lines,[]);
});

test("one different send after the original coverage check invalidates the whole theorem",async t=>{
  const x=await inspect(t,alarm), p=await enforcedProgram(gamma,x.file);
  const c=checked(x,["bikes"]).claim;
  for (const change of [r=>r.sends.pop(),r=>r.sends[0].fields["sent.order.bikes"]="1",r=>r.when="false"]) {
    const plan=structuredClone(x.plan);
    change(plan.handlers.find(h=>h.event==="WindowClosed").routes[0]);
    assert.throws(()=>proveOfferedRecord(plan,p,c),/coverage mismatch/);
  }
});

test("a stale offer, quantity, reply, proof or handoff cannot supply a positive answer",async t=>{
  const x=await inspect(t);
  const {claim:c,trials}=checked(x);
  const trial=structuredClone(trials[0]);
  trial.call.payload.order.bikes++;
  assert.throws(()=>inspectOffer(c,x.e.quantities.rows[0],trial),/contradicts/);
  assert.deepEqual(checkedOfferedRecords(x.e,"other"),[]);
  for (const change of [
    (r,e)=>delete e.remoteRules,(r,e)=>delete e.quantities,r=>r.claim.requires="x",r=>r.claim.kept=[],
    r=>r.proof.expected.pop(),r=>r.proof.digest+="!",r=>r.trials.length=0,r=>r.label="",
    r=>r.trials[0].call.payload.order.dock+="!",r=>r.trials[0].order.pop(),
    r=>r.trials[0].state.value.order.bikes++,r=>r.trials[0].origin=0,
  ]) {
    const e=structuredClone(x.archive),report=e.offeredRecords;
    delete report.evidence;
    change(report.rows[0],e);
    report.evidence=hash(JSON.stringify(report));
    assert.deepEqual(offeredRecordLines(e,x.digest),[]);
  }
});

for (const drop of [false,true]) test((drop?"missing":"altered")+" worker handoff invalidates the order proof",async t=>{
  const {run}=await inspect(t);
  const proto=SqliteGammaStore.prototype,invoke=proto.checkHandoff;
  let reached=false;
  t.mock.method(proto,"checkHandoff",function(claim,...args) {
    const active=invoke.call(this,claim,...args);
    if (claim.kind==="Fleet.hold") {
      reached=true;
      if (drop) return false;
      claim.payload.order.revision++;
    }
    return active;
  });
  const report=await run();
  assert.ok(reached);
  assert.equal(report.status,"disagreement",report.error);
});

test("the single-file command reports a real alarm handoff, separate from the unproved field",t=>{
  const {file,dir}=fixture(t,alarm);
  const text=execFileSync(gamma,["review",file,"--out",join(dir,"out")],{encoding:"utf8",maxBuffer:16<<20});
  const report=JSON.parse(readFileSync(join(dir,"out/report.json")));
  assert.equal(report.status,"analyzed");
  assert.match(brief(report),/handed 0 to the adapter on WindowClosed/);
  for (const body of [text,decisionLines(report).join(" ")]) {
    const line=body.replace(/\s+/g," ");
    assert.match(line,/Equality of Fleet.hold.order is unproved for bikes/);
    assert.match(line,/WindowClosed sent Fleet.hold.order.bikes = 0 to the adapter/);
  }
});

const retry=original.replace(/on Cancel => \{ enter Finished\(display\("Cancelled", 0\)\) \}\n    on Scan/,
  "on Cancel => { send Fleet.inspect(dock, van, timeout: 5s) enter Checking }\n    on Scan");

test("a second positive inspection supersedes the first",async t=>{
  const x=await inspect(t,retry);
  const {trials}=checked(x);
  const e=structuredClone(x.archive),p=await enforcedProgram(gamma,x.file);
  const twice=structuredClone(trials.find(t=>t.origin===1 && t.inputs.length===3 && t.state.value.order.bikes===4));
  const again=structuredClone(twice.inputs[1]);
  again.event.attemptId=2;
  twice.inputs[1].event.payload.revision=29;
  twice.inputs[1].event.payload.spaces=1;
  twice.inputs.splice(2,0,{atMs:0,event:{kind:"Cancel",eventId:"retry"}},again);
  twice.origin=3;
  twice.call.attemptId=3;
  twice.order[0].queued=[3];
  e.offeredRecords.rows[0].trials=[twice];
  const totals={};
  await auditRecords(e,p,e.offeredRecords,totals);
  assert.equal(totals.origins,2);
  assert.equal(twice.call.payload.order.bikes,4);
  assert.equal(twice.call.payload.order.revision,4);
  twice.origin=1;
  await assert.rejects(()=>auditRecords(e,p));
});

test("a refusal must invalidate the earlier offer",async t=>{
  const x=await inspect(t,retry.replace('enter Finished(display("No capacity", 0))',fallback));
  assert.equal(x.r.status,"open");
  assert.match(x.r.gaps.join(" "),/No verified offer/);
  assert.deepEqual(x.lines,[]);
});

test("an independently driven runner rejects a substituted history or claim",async t=>{
  const x=await inspect(t),p=await enforcedProgram(gamma,x.file);
  for (const edit of [
    r=>r.trials.push(structuredClone(r.trials[0])),
    r=>r.trials[0].inputs[0].init.dock+="!",
    r=>r.trials[0].call.payload.order.revision++,
    r=>r.trials.find(v=>v.order.at(-1).phase==="Replay").order.pop(),
    r=>r.trials[0].call.claimGen++,
    r=>r.trials[0].origin=0,
    r=>r.claim.sites=[],
    r=>{r.claim.fields.pop();r.claim.kept.pop();r.proof.expected.pop();},
  ]) {
    const changed=structuredClone(x.archive);
    edit(changed.offeredRecords.rows[0]);
    const totals={runs:7};
    await assert.rejects(()=>auditRecords(changed,p,changed.offeredRecords,totals));
    assert.deepEqual(totals,{runs:7});
  }
});

for (const stored of [true,false]) test("the independent runner observes a changed "+(stored?"database":"adapter")+" claim",async t=>{
  const x=await inspect(t),p=await enforcedProgram(gamma,x.file);
  const proto=SqliteGammaStore.prototype,issue=proto.claimPendingOutbox;
  let hit=false;
  t.mock.method(proto,"claimPendingOutbox",function(...args){
    const group=issue.apply(this,args);
    for (const c of group) if (!c.readonly) {
      if (stored) this.db.prepare("UPDATE outbox SET timeout_ms=timeout_ms+1 WHERE attempt_id=?").run(c.attemptId);
      else c.timeoutMs++;
      hit=true;
    }
    return group;
  });
  await assert.rejects(()=>auditRecords(x.archive,p));
  assert.ok(hit);
});
