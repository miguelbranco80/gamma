import assert from "node:assert/strict";
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { replyInventory } from "../../compiler/bin/model/reply-inventory.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
async function read(file) {
  return [inductionPlan(gamma,file),await enforcedProgram(gamma,file)];
}
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-inventory-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,"ticket.gamma"),`module Ticket
version 1
type DisplayName = String where self != ""
type Details { order_id: DisplayName, paid: Option<Nat> }
type Alias = Details
type DetailsOption = Option<Alias>
type Panel { primary: Alias, backup: Details, previous: DetailsOption }
type Page = Panel`);
  const file=join(dir,"desk.gamma");
  writeFileSync(file,`module Desk
version 1
use "./ticket.gamma"
type Screen = Page
type Progress = WaitingNow | Finished(String)
external Shelf {
  send readonly find(key: String, timeout: Duration) -> Found | TimedOut
  send readonly unused(key: String, timeout: Duration) -> Other | TimedOut
}
states v1 { Waiting(Panel) Spare(Panel) terminal Done(Panel) }
machine Desk(page: Panel) uses Shelf {
  init() => { send Shelf.find("id", timeout: 1s) enter Waiting(page) }
  state Waiting(p) {
    on Shelf.find::Found => enter Done(p)
    ignore Shelf.find::TimedOut
  }
  state Spare(s) { on Shelf.find::Found => enter Done(s) }
}
view v1 -> Screen { Waiting(x) => x Spare(x) => x Done(x) => x }
view v2 -> DisplayName {
  Waiting(x) => x.primary.order_id
  Spare(x) => x.primary.order_id
  Done(x) => x.primary.order_id
}
view v3 -> Progress { Waiting | Spare => WaitingNow Done(x) => Finished(x.primary.order_id) }`);
  return read(file);
}

test("all declared paths and tags survive missing projections, ignored inputs and unreachable handlers",async t=>{
  const [plan,p]=await fixture(t);
  const r=replyInventory(plan,p);
  assert.deepEqual(r.fields.map(f=>[f.view,...f.to,f.type]),[
    ["v1","primary","order_id","String"],["v1","primary","paid","Option"],
    ["v1","backup","order_id","String"],["v1","backup","paid","Option"],
    ["v1","previous","Option"],["v2","String"],["v3","Progress"],
  ]);
  assert.equal(r.fields.at(-1).unsupported,"named variant");
  assert.deepEqual(r.inputs.map(i=>[i.state,i.event,i.handling]),[
    ["Waiting","Shelf.find::Found","on"],["Waiting","Shelf.find::TimedOut","ignore"],
    ["Spare","Shelf.find::Found","on"],["Spare","Shelf.find::TimedOut","missing"],
  ]);
  assert.equal(r.rows.length,28);
  for (const i of r.inputs) assert.deepEqual(r.rows.filter(x=>x.state===i.state && x.event===i.event)
    .map(x=>x.field),r.fields);
  assert.equal(r.gaps.length,2);
  for (const name of ["viewCopies","viewConstants","viewOptions","viewText"]) delete plan[name];
  assert.deepEqual(replyInventory(plan,p),r);
});

test("lost field, tag, build identity or handler fails the inventory",async t=>{
  const [plan,p]=await fixture(t);
  for (const mutate of [
    x=>x.digest="other", x=>x.handlers.pop(), x=>x.replySchema.views.shift(),
    x=>x.handlers[0].routes[0].entered=false, x=>delete x.replySchema.pending,
    x=>x.replySchema.types.find(([name])=>name==="Details")[1].pop(),
    x=>x.replySchema.operations[0].tags.pop(), x=>x.replySchema.ignored.pop(),
    x=>x.replySchema.pending.pop(), x=>x.replySchema.task=true,
  ]) {
    const bad=structuredClone(plan);
    mutate(bad);
    assert.throws(()=>replyInventory(bad,p),/Reply inventory mismatch/);
  }
  const m=p.machine, changed=patch=>replyInventory(plan,{...p,machine:{...m,...patch}});
  const replies=new Set(m.inputs.replies);
  replies.delete("Shelf.unused::Other");
  assert.throws(()=>changed({inputs:{...m.inputs,replies}}),/remote reply tags/);
  const source=structuredClone(m.source);
  source.states.Waiting.ignoreReplies=[];
  assert.throws(()=>changed({source}),/reply handlers/);
  delete p.layout.operations["Shelf.find"].replies.TimedOut;
  assert.throws(()=>replyInventory(plan,p),/Shelf.find/);
});

test("distinct lanes keep their full reply alphabets after a grouped stay",async()=>{
  const [plan,p]=await read(join(import.meta.dirname,"lanes/race.gamma"));
  const r=replyInventory(plan,p);
  assert.deepEqual(r.rows.map(i=>i.event),[
    "Api.read.left::Ready","Api.read.left::TimedOut","Api.read.right::Ready","Api.read.right::TimedOut",
  ]);
  assert.deepEqual(r.gaps,[]);
  p.machine.source.states.Waiting.on["Api.read.right::TimedOut"]++;
  assert.throws(()=>replyInventory(plan,p),/Waiting on Api.read.right::TimedOut/);
});

test("local answers are inputs only for the task and programs without a view have no rows",async()=>{
  const load=name=>read(resolve(import.meta.dirname,"../exp4-payments",name+".gamma"));
  const [plan,p]=await load("payout-v2");
  const task=replyInventory(plan,p);
  assert.equal(task.rows.length,50);
  assert.deepEqual(task.inputs.filter(i=>i.mode==="local").map(i=>i.event),["Ledger.record::Recorded"]);
  assert.equal(task.rows.filter(i=>i.mode==="local").length,5);
  p.machine.inputs.replies.add("Ledger.record::Recorded");
  assert.throws(()=>replyInventory(plan,p),/remote reply tags/);
  const writer=replyInventory(...await load("writer"));
  assert.equal(writer.inputs.length,5);
  assert(!writer.inputs.some(i=>i.mode==="local"));
  assert.deepEqual(writer.rows,[]);
  const none=replyInventory(...await read(resolve(import.meta.dirname,"../../compiler/starter/machine/main.gamma")));
  assert.equal(none.fields.length,1);
  assert.deepEqual(none.inputs,[]);
  assert.deepEqual(none.rows,[]);
});
