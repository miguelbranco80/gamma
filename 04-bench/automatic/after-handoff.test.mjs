// These inputs come from the compiler. Check the examples against
// the purchase rules without using the generated decision function.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { sourcePair } from "../../compiler/bin/model/source-pair.mjs";
import { handoffs } from "../../compiler/bin/model/after-handoff.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { issueCutoffs } from "../../compiler/bin/model/issue-cutoff.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const file = resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma");
const source = readFileSync(file,"utf8");

function versions(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-next-step-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let id = 0;
  const save = text=>{
    const path = join(dir,"edit-"+ ++id +".gamma");
    writeFileSync(path,text);
    return path;
  };
  const previousInduction=sourceFacts(bin,file);
  async function run(app,extra={}) {
    const path = save(app);
    const currentInduction = sourceFacts(bin,path);
    for (const side of [previousInduction,currentInduction]) assert.equal(side.status,"proved",side.error);
    return sourcePair(bin,[file,path],{compatibility:{status:"compatible"},proof:{status:"unverified"},
      previousInduction,currentInduction,...extra});
  }
  const cutoff = ()=>issueCutoffs(bin,file,previousInduction.digest);
  return {run,cutoff};
}

function observed(pair,pass,event) {
  assert.equal(pair.status,"changed",JSON.stringify(pair));
  assert.equal(pair[pass].status,"changed");
  const {explored:x,bounds:b} = pair[pass];
  assert(x.completed>0 && x.completed<=x.replays && x.replays<=b.replays && x.decisions<=b.decisions);
  const c = pair.change;
  assert.equal(c.inputs.length,c.sharedInputs);
  assert.equal(c.event,event);
  assert.equal(c.atMs,c.inputs.at(-1).atMs);
  return c;
}

function eligible(t,start) {
  const q = t.event.payload;
  assert(q.ticket && q.ready<=start.due && q.cents<=start.budget);
  assert(q.ready>10000 && q.expires>10000 && t.atMs<10000);
  assert.equal(q.press,t.event.attemptId===1 ? "Pier" : "Hill");
  assert.deepEqual(q.run,start.run);
}

test("a cheaper shop can have a later pickup, and the alarm books a different shop",async t=>{
  const {run} = versions(t);
  const price = "h.cents < p.cents || (h.cents == p.cents && h.ready < p.ready)";
  const time = "h.ready < p.ready || (h.ready == p.ready && h.cents < p.cents)";
  const c = observed(await run(source.replace(price,time)),"alarms","Select");
  const [{init},a,b,timer] = c.inputs;
  eligible(a,init);
  eligible(b,init);
  assert.deepEqual([a.event.attemptId,b.event.attemptId].sort(),[1,2]);
  assert.equal(timer.event.payload.at,10000);
  const [cheap,early] = [a.event.payload,b.event.payload].sort((p,q)=>p.cents-q.cents);
  assert(cheap.cents<early.cents && cheap.ready>early.ready);
  assert.deepEqual([c.before,c.after],["Booking "+cheap.press,"Booking "+early.press]);
});

test("a closing instant, a revised budget and an omitted field must reach real different views",async t=>{
  const {run} = versions(t);
  const field = "now < round.closes { stay Collecting(round with { hill:";
  const cap = "stay Collecting(round with { budget: change.cents })";
  const tie = observed(await run(source.replace(field,field.replace("<","<="))),"alarms","Select");
  assert.equal(tie.inputs[1].event.kind,"Press.quote.hill::Offered");
  assert.equal(tie.inputs[1].atMs,10000);
  assert.deepEqual(tie.publicChange,{path:"views.v1",before:"Unavailable",after:"Booking Hill"});
  const budget = observed(await run(source.replace(cap,"if change.cents < round.budget { "+cap+
    " } else { stay Collecting(round) }")),"alarms","Select");
  const delta = budget.inputs.find(t=>t.event?.kind==="SetBudget").event.payload.cents;
  const offered = budget.inputs.find(t=>t.event?.kind.endsWith("::Offered")).event.payload;
  assert(budget.inputs[0].init.budget<offered.cents && offered.cents<=delta);
  assert.equal(budget.publicChange.after,"Unavailable");
  const copies = observed(await run(source.replace("q.run == round.run","q.run.artwork == round.run.artwork")),"alarms","Select");
  const [start,bid] = copies.inputs;
  assert.equal(start.init.run.artwork,bid.event.payload.run.artwork);
  assert.notEqual(start.init.run.copies,bid.event.payload.run.copies);
  assert.equal(copies.publicChange.before,"Unavailable");
  const order = observed(await run(source.replace("book(order, winner,","book(winner.ticket, winner,")),"alarms","Select");
  assert.equal(order.path,"requests[0].payload.order");
  assert.equal(order.namedInputs,true);
  assert.equal(order.before,order.inputs[0].init.order);
  assert.equal(order.after,order.inputs[1].event.payload.ticket);
  assert.notEqual(order.before,order.after);
});

test("a new receipt, lapse and caller are each tried after the timer hands off work",async t=>{
  const {run,cutoff} = versions(t);
  const e = {previousCutoffs:await cutoff()};
  assert(handoffs(e).length);
  const take = async (app,kind)=>observed(await run(app,e),"follow",kind);
  const changed = source.replace("r.order == order && ","");
  const receipt = await take(changed,"Press.book::Reserved");
  const [{init},bid,clock,end] = receipt.inputs;
  eligible(bid,init);
  assert.equal(clock.atMs,10000);
  assert.equal(end.event.attemptId,3);
  const {press,ticket,order} = end.event.payload;
  assert.equal(press,bid.event.payload.press);
  assert.equal(ticket,bid.event.payload.ticket);
  assert.notEqual(order,init.order);
  assert.deepEqual([receipt.before,receipt.after],["Check "+press+" / "+ticket,"Reserved "+press+" / "+ticket]);
  const loss = "on Press.book::{TimedOut | UncertainCrash} => { enter CheckWithPress(winner) }";
  const twice = await take(source.replace(loss,"on Press.book::{TimedOut | UncertainCrash} => { "+
    "send Press.book(order, winner, timeout: 3s, safe_until: cutoff(winner)) enter Booking(winner) }"),"Press.book::TimedOut");
  assert.equal(twice.atMs,13000);
  assert.match(twice.publicChange.before,/^Check /);
  assert.match(twice.publicChange.after,/^Booking /);
  const award = source.replace("ignore Withdraw","on Withdraw => { enter Withdrawn }");
  const cancelled = await take(award,"Withdraw");
  const report = {files:["before","after"],status:"changed",evidence:{sourceReplay:{change:cancelled}}};
  assert.match(brief(report),/Booking .* to "Withdrawn"/);
  assert.equal((await run(source,e)).change,undefined);
  for (const breakIt of [t=>t[2].atMs--,t=>t[1].event.attemptId=19,t=>t[1].event.claimGen++]) {
    const copy = structuredClone(e);
    for (const trace of copy.previousCutoffs.traces) breakIt(trace);
    assert.equal((await run(changed,copy)).change,undefined);
  }
});
