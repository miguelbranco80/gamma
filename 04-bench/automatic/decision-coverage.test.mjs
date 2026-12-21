// Deliberately damage only the solver input. The generated machine and
// the second traversal of checked decisions are unchanged.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { checkDecisions, checkEffects, CoverageError } from "../../compiler/bin/model/decision-coverage.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=`module Desk
version 1
type Answer = Chosen(String) | Missing
external Rack { send put(id: String, timeout: Duration) -> Ok | TimedOut | UncertainCrash }
states v1 { Open terminal Done(Answer) }
machine Desk(id: String, spare: Option<String>) uses Rack {
  init() => {
    send Rack.put(id,timeout: 1s)
    if let Some(label) = spare { send Rack.put(label,timeout: 1s) }
    enter Open
  }
  state Open {
    on Rack.put::Ok => enter Done(if id == "" { Missing } else { Chosen(id) })
    on Rack.put::TimedOut => if id == "rare" {
      send Rack.put(id,timeout: 1s)
      stay Open
    } else { enter Done(Missing) }
    on Rack.put::UncertainCrash =>
      match spare { Some(label) => { send Rack.put(label,timeout: 1s) stay Open } None => stay Open }
  }
}`;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-decisions-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,source);
  return file;
}
const raw = (file,query="__induction-plan")=>JSON.parse(execFileSync(bin,[query,file],{encoding:"utf8"}));
const event = (p,name)=>p.handlers.find(h=>h.event==="Rack.put::"+name);
const initial = p=>p.handlers[0].routes[0];

test("each lowered branch, borrow arm, handler and send must still be represented",t=>{
  const file=fixture(t), original=raw(file);
  assert.equal(original.coverage.length,4);
  assert.equal(event(original,"TimedOut").routes.length,2);
  assert.equal(event(original,"UncertainCrash").routes.length,2);
  assert.equal(initial(original).sends.length,2);
  for (const alter of [
    p=>p.handlers.pop(),
    p=>event(p,"TimedOut").routes.shift(),
    p=>event(p,"UncertainCrash").routes.pop(),
    p=>event(p,"TimedOut").routes.reverse(),
    p=>event(p,"UncertainCrash").routes.fill(event(p,"UncertainCrash").routes[0]),
    p=>initial(p).to="Done",
    p=>initial(p).entered=false,
    p=>initial(p).sends.pop(),
    p=>initial(p).sends.reverse(),
    p=>initial(p).sends[0].operation="Rack.fetch",
    p=>initial(p).sends[0].kind="read",
    p=>initial(p).sends[1].when="true",
    p=>initial(p).localReplies.push("true"),
    p=>p.handlers[0].ambient.cancel=9,
    p=>p.handlers[0].ambient.bind=8,
    p=>delete p.coverage
  ]) {
    const x = structuredClone(original);
    alter(x);
    assert.throws(()=>checkDecisions(x),CoverageError,alter.toString());
  }
  checkDecisions(original);
  assert.equal(original.coverage,undefined);
  assert.equal(initial(original).commit,undefined);
  for (const mode of [{},{views:true},{checkViews:true}])
    assert.deepEqual(initial(inductionPlan(bin,file,undefined,mode)).sends.map(c=>c.operation),["Rack.put","Rack.put"]);
});

test("conditional receipts use one commit with guarded tags and fields",t=>{
  const file=fixture(t), original=raw(file);
  const parts=p=>event(p,"Ok").routes;
  assert.equal(parts(original).length,1);
  assert.deepEqual(Object.keys(parts(original)[0].updates).sort(),
    ["saved.#as_Chosen","saved.#is_Chosen","saved.#is_Missing"]);
  for (const edit of [r=>r.shift(),r=>r.push(r[0]),r=>r[0].partition=[0,1],r=>r[0].variant={tag:"Chosen"}]) {
    const changed=structuredClone(original);
    edit(parts(changed));
    assert.throws(()=>checkDecisions(changed),CoverageError);
  }
  checkDecisions(original);
  const plan=inductionPlan(bin,file);
  assert.deepEqual(parts(plan),parts(original));
  for (const key of Object.keys(parts(plan)[0].updates)) {
    const changed=structuredClone(plan);
    delete parts(changed)[0].updates[key];
    assert.throws(()=>checkEffects(changed),CoverageError);
  }
});

test("every entry must arm its declared timer, and a stay must leave it alone",t=>{
  const alarm = source.replace("state Open {","state Open after 7ms => Wake {\n    on Wake => enter Open");
  const dir = mkdtempSync(join(tmpdir(),"gamma-arms-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"app.gamma");
  writeFileSync(file,alarm);
  const plan = raw(file);
  const [init,again] = plan.coverage;
  assert.deepEqual(init[5][0][5],["Wake",7]);
  assert.deepEqual(again[5][0][5],["Wake",7]);
  for (const mutate of [
    p=>p.timers[0].delayMs++,
    p=>p.timers.pop(),
    p=>p.timers.push({...p.timers[0]}),
    p=>p.coverage[0][5][0][5]=null,
    p=>p.coverage[1][5][0][5][0]="Another",
    p=>p.coverage.find(h=>h[1]==="Rack.put::TimedOut")[5][0][5]=["Wake",7],
  ]) {
    const broken=structuredClone(plan);
    mutate(broken);
    assert.throws(()=>checkDecisions(broken),CoverageError,mutate.toString());
  }
  checkDecisions(plan);
  assert.deepEqual(plan.entryTimers,[{state:"Open",event:"Wake",delayMs:7}]);
});

test("a checked projection cannot silently lose a queued operation or change a field",t=>{
  const file=fixture(t);
  for (const options of [{},{checkViews:true},{views:true}]) {
    const plan=inductionPlan(bin,file,undefined,options);
    checkEffects(structuredClone(plan));
    for (const edit of [
      p=>initial(p).sends.pop(),
      p=>initial(p).sends[0].when="false",
      p=>initial(p).sends[0].fields["sent.id"]="17",
      p=>initial(p).sends[0].safeUntil="20",
      p=>initial(p).when="false",
      p=>p.digest="different source",
      p=>p.smt+="; different projection",
      p=>p.strings.push("not the same table"),
      p=>p.context["start.id"]="Nat",
      p=>p.constants.push(41),
      p=>p.exchangeTerms.all.push({name:"Rack.put.id",term:["arg","other"]}),
    ]) {
      const copy=structuredClone(plan);
      edit(copy);
      assert.throws(()=>checkEffects(copy),CoverageError);
    }
  }
});
