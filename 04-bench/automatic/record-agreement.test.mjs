import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFileSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "@gamma/runtime";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {eventMultiple} from "../../compiler/bin/model/event-multiple.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {recordPairs} from "../../compiler/bin/model/record-agreement-proof.mjs";
import {checkedRecordAgreements,recordAgreement,recordAgreementLines} from "../../compiler/bin/model/record-agreement.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {sources,verify} from "../exp9-field-recalls/recipe.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const archive=x=>JSON.parse(JSON.stringify(x));
const app=path=>join(import.meta.dirname,"..",path+".gamma");
function rerun(dir,proof) {
  const file=join(dir,proof.file);
  assert.equal(hash(readFileSync(file)),proof.digest);
  const answers=execFileSync("z3",[file],{encoding:"utf8"}).trim().split("\n");
  assert.deepEqual(answers,proof.expected);
}

async function inspect(t,source,path) {
  const {dir,file:temporary}=fixture(t,source??"");
  const file=path??temporary,{digest}=inductionPlan(gamma,file);
  const e={eventRules:await eventRules(gamma,file,digest,dir,{direct:true}),
    eventMultiple:await eventMultiple(gamma,file,digest,dir),remoteRules:await remoteRules(gamma,file,digest,dir)};
  const run=out=>recordAgreement(gamma,file,digest,e,out);
  e.recordAgreement=await run(dir);
  const rows=checkedRecordAgreements(archive(e),digest);
  const originals=[...e.eventRules?.rows??[],...e.eventRules?.direct??[],...e.eventMultiple?.rows??[],...e.remoteRules?.rows??[]];
  for (const row of rows) {
    const rule=originals.find(r=>r.state===row.state && r.event===row.event);
    assert.equal(hash(JSON.stringify(rule)),row.rule);
    rerun(dir,rule.proof);
    if (row.proof) rerun(dir,row.proof);
  }
  return {dir,file,e,digest,run,rows,text:recordAgreementLines(archive(e),digest).join("\n")};
}

test("each field of the new order and its retry has a checked equation on both outputs",async t=>{
  verify();
  const {rows,text}=await inspect(t,sources.original);
  assert.deepEqual(rows.map(r=>r.event),["Notice","Crew.find::Missing"]);
  for (const row of rows) {
    assert.equal(row.status,"equal");
    assert.equal(row.proof,undefined);
    assert.deepEqual(row.fields.map(f=>f.path),["notice","yard"]);
    assert.ok(row.fields.every(f=>f.next===f.sent));
  }
  assert.equal(text,"");
});

// These fresh runs use hand-picked independent values and a normal
// worker. Check the exact state and outbox after closing and reopening.
async function recall(file,dir,retry) {
  const {bindings:{recallMachine}}=await compile(gamma,file);
  const dbPath=join(dir,"recall.sqlite");
  let now=0;
  const open=bootId=>new SqliteGammaStore({dbPath,bootId,nowMs:()=>now});
  const store=open("first");
  try {
    const runner=createRunner(recallMachine,store,{execEmit:assert.fail,execSend(c) {
      if (c.attemptId===1) {
        assert.deepEqual(c.payload.order,{notice:9,yard:"Port"});
        now+=c.timeoutMs;
        return {tag:"TimedOut"};
      }
      assert.equal(c.attemptId,2);
      assert.equal(c.kind,"Crew.find");
      return {tag:"Missing"};
    }});
    runner.create("pump",{firstYard:"Park",serial:"Unit"});
    runner.dispatch("pump",{kind:"Move",payload:{yard:"Port"}});
    runner.dispatch("pump",{kind:"Notice",payload:{number:9}});
    if (retry) {
      await runner.pump("pump");
      await runner.pump("pump");
    }
  } finally { store.close(); }
  const db=open("again");
  try {
    const env=db.db.prepare("SELECT state_json FROM envelopes").get();
    assert.deepEqual(JSON.parse(env.state_json),{tag:"Sending",value:{notice:9,yard:"Port"}});
    const rows=db.db.prepare("SELECT * FROM outbox ORDER BY attempt_id").all();
    assert.deepEqual(rows.map(x=>x.status),retry?["Settled","Settled","Pending"]:["Pending"]);
    assert.deepEqual(JSON.parse(rows.at(-1).payload_json),{serial:"Unit",order:{notice:9,yard:"Park"}});
  } finally { db.close(); }
}

for (const id of ["7b01","78f4"]) test("a move before the notice separates the two orders on "+id,async t=>{
  const retry=id==="78f4";
  const {file,dir,rows,e,text}=await inspect(t,sources[id]);
  assert.equal(rows.length,2);
  const row=rows.find(r=>r.status==="different"), sample=row.example;
  const trace=["Move","Notice",...retry?["Crew.dispatch::TimedOut","Crew.find::Missing"]:[]];
  assert.deepEqual(sample.inputs.slice(1).map(x=>x.event.kind),trace);
  assert.equal(row.event,trace.at(-1));
  assert.equal(sample.request.attemptId,retry?3:1);
  assert.equal(sample.request.status,"Pending");
  if (retry) assert.equal(sample.source.status,"Settled");
  const yard=sample.inputs[1].event.payload.yard, home=sample.inputs[0].init.firstYard;
  assert.notEqual(yard,home);
  assert.deepEqual(sample.changes,[{path:"yard",next:yard,sent:home}]);
  assert.equal(sample.next.value.notice,sample.request.payload.order.notice);
  assert.deepEqual(row.proof.expected,["sat","sat"]);
  assert.match(text,/next\.yard = .*Crew\.dispatch\.order\.yard =/);
  // Ordinary rule examples here lack the move. They cannot certify
  // universal equality, or stand in for the differing history.
  const owner=(retry?e.remoteRules:e.eventRules).rows.find(r=>r.event===row.event);
  const ordinary=owner.examples.find(x=>x.request);
  assert.deepEqual(ordinary.request.payload.order,ordinary.state.value);
  await recall(file,dir,retry);
});

test("review shows the values and exact intervening inputs without judging the business rule",t=>{
  const {file,dir}=fixture(t,sources["7b01"]);
  const full=execFileSync(gamma,["review",file,"--out","audit"],{cwd:dir,encoding:"utf8",timeout:180000});
  const report=JSON.parse(readFileSync(join(dir,"audit","report.json")));
  assert.equal(report.status,"analyzed");
  const compact=()=>[brief(report),decisionLines(report).join("\n")];
  for (const text of [full,...compact()]) {
    assert.match(text,/Ready \+ Notice · Order values differed in one SQLite history/);
    assert.match(text,/Start → Move → Notice → Sending · request #1/);
    assert.match(text,/next\.yard = "yard-1" · Crew\.dispatch\.order\.yard = "firstYard-1"/);
  }
  report.evidence.recordAgreement.rows.find(r=>r.status==="different").example.changes[0].sent="changed";
  for (const text of compact()) assert.doesNotMatch(text,/Order values differed/);
});

test("a branch condition can force different source terms to be equal",async t=>{
  const guarded=sources["7b01"].replace("n.number > log.latest","n.number > log.latest && log.yard == firstYard");
  const {rows,text}=await inspect(t,guarded);
  assert.equal(rows[0].status,"equal");
  assert.deepEqual(rows[0].proof.expected,["sat","unsat"]);
  assert.ok(rows[0].fields.some(f=>f.next!==f.sent));
  assert.equal(text,"");
});

test("two returns to the same state with the same operation still select different exits",async t=>{
  const split=sources.original.replace("stay Ready(log)",
    "let order = Order { notice: n.number, yard: log.yard } "+
    "send Crew.dispatch(serial, order with { yard: firstYard }, timeout: 5s) enter Sending(order)");
  const {rows}=await inspect(t,split);
  const [normal,repeated]=rows.filter(x=>x.event==="Notice");
  assert.equal(normal.to,repeated.to);
  assert.equal(normal.operation,repeated.operation);
  assert.notEqual(normal.index,repeated.index);
  assert.equal(normal.status,"equal");
  assert.equal(repeated.status,"different");
  const {inputs,prior}=repeated.example;
  assert.ok(inputs.at(-1).event.payload.number<=prior.value.latest);
});

test("either output missing one projected leaf blocks the entire record",async t=>{
  const {file,digest,e}=await inspect(t,sources.original);
  const p=await enforcedProgram(gamma,file), plan=inductionPlan(gamma,file,digest,{events:true});
  const rule=e.eventRules.rows.find(r=>r.event==="Notice");
  for (const side of ["saved","sent"]) {
    const h=archive(plan.handlers.find(h=>h.event==="Notice")), r=h.routes[0], gaps=new Set();
    if (side==="saved") delete r.updates["saved.yard"];
    else delete r.sends[0].shape["sent.order.yard"];
    assert.deepEqual([...recordPairs(plan,p,h,rule,gaps)],[]);
    assert.equal(gaps.size,1);
  }
});

test("a model without a reachable prefix or an admitted transaction stays open",async t=>{
  const unreachable=sources["7b01"].replace("yard: m.yard","yard: firstYard");
  const refused=sources.original.replace("enter Sending(order)","enter Sending(order with { yard: firstYard })")+
    "\ncontract { enforce registration on Crew.dispatch(id, q) => q.yard == firstYard }\n";
  for (const source of [unreachable,refused]) {
    const {e,rows,text,dir}=await inspect(t,source);
    const first=e.recordAgreement.rows[0];
    assert.equal(first.status,"open");
    assert.deepEqual(first.proof.expected,["sat","sat"]);
    rerun(dir,first.proof);
    if (source===refused) assert.ok(e.recordAgreement.gaps.includes("ContractError"));
    assert.deepEqual(rows.map(r=>r.event),["Crew.find::Missing"]);
    assert.equal(text,"");
  }
});

const price=`module Prices
version 1
type Money { minor_units: Nat, currency: String }
type Quote { sku: String, total: Money }
type Ledger { held: Quote }
event { Reprice }
external Archive { send save(old_quote: Quote, timeout: Duration) -> Stored | TimedOut | UncertainCrash }
states v1 { Listed(Ledger) Writing(Ledger) terminal Done }
machine Catalog uses Archive {
  init() => enter Listed(Ledger { held: Quote { sku: "X", total: Money { minor_units: 1200, currency: "EUR" } } })
  state Listed(l) {
    on Reprice => {
      send Archive.save(l.held, timeout: 1s)
      enter Writing(l with { held: l.held with { total: Money { minor_units: 1400, currency: "CHF" } } })
    }
  }
  state Writing(l) {
    ignore Reprice
    on Archive.save::{Stored | TimedOut | UncertainCrash} => enter Done
  }
}`;

test("intentionally archiving the previous price produces one observation with both changes",async t=>{
  const {e,rows,text}=await inspect(t,price);
  assert.equal(e.recordAgreement.status,"analyzed");
  assert.equal(rows.length,1);
  assert.deepEqual([rows[0].record,rows[0].next,rows[0].sent],["Quote","next.held","sent.oldQuote"]);
  assert.deepEqual(rows[0].example.changes,[{path:"total.minorUnits",next:1400,sent:1200},
    {path:"total.currency",next:"CHF",sent:"EUR"}]);
  assert.match(text,/Archive\.save\.oldQuote\.total\.minorUnits = 1200/);
  assert.doesNotMatch(text,/bug|wrong|must|error/i);
});

test("an optional sibling leaves only a fully reconstructed nested pair",async t=>{
  const source=price.replace("sku: String","sku: String, rest: Option<Nat>")
    .replace('sku: "X",','sku: "X", rest: Some(3),');
  const {e,rows}=await inspect(t,source);
  assert.deepEqual(rows.map(r=>r.record),["Money"]);
  assert.deepEqual(rows[0].example.changes.map(x=>x.path),["minorUnits","currency"]);
  assert.ok(e.recordAgreement.gaps.includes("Incomplete record at rest"));
});

test("similar types and ambiguous sibling assignments supply no pairing",async t=>{
  const ambiguous=price.replace("type Ledger { held: Quote }","type Ledger { held: Quote, other: Quote }")
    .replace("enter Listed(Ledger { held:",'enter Listed(Ledger { other: Quote { sku: "Y", total: Money { minor_units: 2100, currency: "EUR" } }, held:');
  const other=price.replace("type Money", "type Prior { minor_units: Nat, currency: String }\ntype Money")
    .replace("old_quote: Quote","old_quote: Prior").replace("Archive.save(l.held,","Archive.save(Prior { minor_units: l.held.total.minor_units, currency: l.held.total.currency },");
  for (const input of [other,ambiguous]) {
    const {e,rows}=await inspect(t,input);
    assert.equal(e.eventRules.direct[0].status,"proved");
    assert.equal(e.recordAgreement,undefined);
    assert.deepEqual(rows,[]);
  }
});

test("only the second of two newly issued requests carries the earlier run",async t=>{
  const script=readFileSync(app("auto-holdout/dispatch/dispatch"),"utf8")
    .replace('send Press.quote.hill("Hill", change.run','send Press.quote.hill("Hill", round.run');
  const {rows}=await inspect(t,script);
  assert.deepEqual(rows.map(r=>[r.ordinal,r.operation,r.status]),
    [[0,"Press.quote.pier","equal"],[1,"Press.quote.hill","different"]]);
  const x=rows[1].example;
  assert.equal(x.request.attemptId,4);
  assert.deepEqual(x.request.payload.run,x.prior.value.run);
  assert.deepEqual(x.next.value.run,x.inputs.at(-1).event.payload.run);
  assert.notDeepEqual(x.next.value.run,x.request.payload.run);
});

test("a writer's equations retain the checked peer and actual assignment",async t=>{
  const {e,digest,rows}=await inspect(t,undefined,app("exp4-payments/writer"));
  assert.equal(rows.length,6);
  assert.ok(rows.every(x=>x.record==="Entry" && x.next==="next.head" && x.fields.length===7 && x.status==="equal"));
  e.remoteRules.rows.find(r=>r.event===rows[0].event).examples[0].assigned=null;
  assert.deepEqual(checkedRecordAgreements(e,digest),[]);
});

test("a writer can keep a different reference while queuing the assigned value",async t=>{
  const source=readFileSync(app("exp4-payments/writer"),"utf8").replace("enter Watching { head: s.head",
    'enter Watching { head: s.head with { posting: "separate" }');
  const {dir,file}=fixture(t,source), peer=join(dir,"peer.gamma");
  copyFileSync(app("exp4-payments/protocol"),join(dir,"protocol.gamma"));
  copyFileSync(app("exp4-payments/payout-v2"),peer);
  const {digest}=inductionPlan(gamma,file);
  const e={remoteRules:await remoteRules(gamma,file,digest,dir,{},peer)};
  e.recordAgreement=await recordAgreement(gamma,file,digest,e,dir);
  const rows=checkedRecordAgreements(archive(e),digest);
  assert.equal(rows.length,3);
  assert.match(recordAgreementLines(e,digest).join("\n"),/Assigned batch/);
  for (const r of rows) {
    const rule=e.remoteRules.rows.find(x=>x.event===r.event);
    rerun(dir,rule.proof);
    rerun(dir,r.proof);
    const sample=rule.examples[r.example.ownerSample];
    assert.equal(r.status,"different");
    assert.deepEqual(sample.assigned[0].subject,r.example.request.payload.item);
    assert.deepEqual(r.example.changes,[{path:"posting",next:"separate",sent:sample.assigned[0].subject.posting}]);
    if (r.event.endsWith("::UncertainCrash")) {
      assert.equal(sample.reboots.length,1);
      assert.equal(r.example.request.status,"Dispatched");
    }
  }
  e.remoteRules.rows.find(x=>x.event===rows[0].event).examples[0].assigned.pop();
  assert.deepEqual(checkedRecordAgreements(e,digest),[]);
});

test("missing decisions, changed field evidence and stale builds cannot release a comparison",async t=>{
  const {e,digest,file,run}=await inspect(t,sources["7b01"]);
  for (const edit of [x=>delete x.eventRules,x=>delete x.remoteRules,x=>x.eventRules.rows[0].examples.pop(),
    x=>x.recordAgreement.rows[0].fields.pop(),x=>delete x.recordAgreement.rows[0].proof,
    x=>x.recordAgreement.rows[0].example.changes.pop(),x=>x.recordAgreement.rows[0].example.request.payload.order.yard="other"]) {
    const changed=archive(e);
    edit(changed);
    assert.deepEqual(checkedRecordAgreements(changed,digest),[]);
    assert.deepEqual(recordAgreementLines(changed,digest),[]);
  }
  assert.deepEqual(checkedRecordAgreements(e,"other"),[]);
  writeFileSync(file,sources.original);
  assert.equal((await run()).status,"unverified");
});

for (const fault of ["body","owner","handoff"]) test("a changed SQLite "+fault+" invalidates the replay",async t=>{
  const {run}=await inspect(t,sources["78f4"]);
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent, claim=proto.claimPendingOutbox;
  let changed=0;
  if (fault==="handoff") t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const batch=claim.apply(this,args);
    for (const c of batch) if (c.kind==="Crew.find") { c.payload.notice++; changed++; }
    return batch;
  });
  else t.mock.method(proto,"dispatchEvent",function(machine,id,event,...args) {
    const result=dispatch.call(this,machine,id,event,...args);
    if (event.kind==="Crew.find::Missing") changed+=this.db.prepare(fault==="body" ?
      "UPDATE outbox SET payload_json=json_set(payload_json,'$.order.notice',-1) WHERE attempt_id=3" :
      "UPDATE machine_owners SET machine_name='another'").run().changes;
    return result;
  });
  const result=await run();
  assert.ok(changed);
  assert.equal(result.status,"disagreement",result.error);
  assert.equal(result.rows,undefined);
});
