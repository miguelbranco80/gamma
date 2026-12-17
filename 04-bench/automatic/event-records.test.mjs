import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedRecords,recordLines,recordMatches} from "../../compiler/bin/model/event-records.mjs";
import {recordGroups,recordProof} from "../../compiler/bin/model/event-records-proof.mjs";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

// All four request arguments and both item fields are strings. None of
// their names match. Some samples have an accidentally matching batch.
const base=`module Inventory
version 1
type Item { part_code: String, depot_id: String }
type Rack { first: Item, spare: Option<Item> }
event { Add(Item) Get { wanted: String, note: String } }
external Desk {
  send issue(batch: String, vendor: String, sku: String, memo: String, timeout: Duration)
    -> Ok | TimedOut | UncertainCrash
}
fn find(r: Rack, part: String) -> Option<Item> {
  if r.first.part_code == part { Some(r.first) }
  else {
    match r.spare {
      None => None
      Some(x) => if x.part_code == part { Some(x) } else { None }
    }
  }
}
states v1 { Ready(Rack) Sending terminal Done }
machine Inventory(batch: String) uses Desk {
  init(item: Item) => enter Ready(Rack { first: item, spare: None })
  state Ready(r) {
    on Add(x) => stay Ready(r with { spare: Some(x) })
    on Get(x) => match find(r,x.wanted) {
      None => stay Ready(r)
      Some(item) => {
        send Desk.issue(batch, item.depot_id, x.wanted, x.note, timeout: 5s)
        enter Sending
      }
    }
  }
  state Sending {
    ignore Add, Get
    on Desk.issue::{Ok | TimedOut | UncertainCrash} => enter Done
  }
}`;
const mixed=base.replace("item.depot_id","r.first.depot_id");

async function prepare(t,code) {
  const {dir,file}=fixture(t,code),plan=inductionPlan(gamma,file,undefined,{events:true});
  const {digest}=plan;
  const e={eventRules:await eventRules(gamma,file,digest,dir,{direct:true})};
  assert.equal(e.eventRules.status,"analyzed",e.eventRules.error);
  const analyze=()=>recordMatches(gamma,file,digest,e,dir);
  return {file,plan,dir,digest,e,analyze};
}

async function inspect(t,code) {
  const prepared=await prepare(t,code),{dir,digest}=prepared;
  const report=JSON.parse(JSON.stringify(await prepared.analyze()));
  assert.equal(report.status,"analyzed",report.error);
  const [row]=report.rows,proof=join(dir,row.proof.file);
  assert.equal(hash(readFileSync(proof)),row.proof.digest);
  const answers=execFileSync("z3",[proof],{encoding:"utf8"}).trim().split("\n");
  assert.deepEqual(answers,row.proof.expected);
  // One live exit, all eight candidate field matches, one tuple, and
  // two exclusive choices. Only two individual equations must hold.
  assert.equal(answers.length,12);
  assert.equal(answers[0],"sat");
  assert.equal(answers.slice(1,9).filter(x=>x==="unsat").length,2);
  assert.deepEqual(row.columns,[
    {source:"depot_id",type:"String",sent:"sent.vendor"},
    {source:"part_code",type:"String",sent:"sent.sku"}
  ]);
  return {...prepared,report,row,answers,text:recordLines(report,digest).join("\n")};
}

async function actual(file) {
  const {machine}=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"inventory",nowMs:()=>20});
  try {
    store.createInstance(machine,"x",{batch:"batch-3",item:{depotId:"East",partCode:"inlet"}});
    store.dispatchEvent(machine,"x",{kind:"Add",eventId:"a",payload:{depotId:"West",partCode:"hose"}});
    store.dispatchEvent(machine,"x",{kind:"Get",eventId:"g",payload:{wanted:"hose",note:"fragile"}});
    const [q]=store.db.prepare("SELECT kind,payload_json FROM outbox WHERE status='Pending'").all();
    assert.equal(q.kind,"Desk.issue");
    return JSON.parse(q.payload_json);
  } finally { store.close(); }
}

test("two individually determined columns share a whole present record",async t=>{
  const {file,report,digest,answers,text}=await inspect(t,base);
  const [row]=checkedRecords(report,digest);
  assert.equal(row.status,"proved");
  assert.deepEqual(recordLines(report,digest,true),[]);
  assert.deepEqual(answers.slice(9),["unsat","sat","sat"]);
  assert.deepEqual(row.examples.flatMap(x=>x.hits).sort(),[0,1]);
  for (const x of row.examples) {
    assert.deepEqual(x.queued,x.records[x.hits[0]]);
    assert.deepEqual(x.queued,[x.request.payload.vendor,x.request.payload.sku]);
  }
  assert.match(text,/Desk.issue \(vendor, sku\) matches one present Item \(depot_id, part_code\)/);
  assert.deepEqual(await actual(file),{batch:"batch-3",vendor:"West",sku:"hose",memo:"fragile"});
});

test("a legal edit keeps both column laws but a real queue mixes the records",async t=>{
  const {file,report,digest,answers,text}=await inspect(t,mixed);
  const [row]=checkedRecords(report,digest);
  assert.equal(row.status,"mixed");
  const warning=recordLines(report,digest,true);
  assert.equal(warning.length,2);
  assert.ok(warning.every(l=>l.length<=126));
  assert.match(warning[0],/Desk.issue \(vendor, sku\) can combine/);
  assert.match(warning[1],/saved.first .*saved.spare .*Queued/);
  assert.equal(answers[9],"sat");
  const [x]=row.examples;
  assert.deepEqual(x.inputs.slice(1).map(i=>i.event.kind),["Add","Get"]);
  assert.equal(x.request.status,"Pending");
  assert.deepEqual(x.hits,[]);
  const [first,spare]=x.records;
  assert.deepEqual(x.queued,[first[0],spare[1]]);
  assert.notDeepEqual(x.queued,first);
  assert.notDeepEqual(x.queued,spare);
  assert.match(text,/can combine values from different records/);
  assert.deepEqual(await actual(file),{batch:"batch-3",vendor:"East",sku:"hose",memo:"fragile"});
  for (const edit of [
    r=>r.columns[0].sent="sent.batch",r=>r.proof.expected[9]="unsat",r=>r.examples[0].hits.push(1),
    r=>r.examples[0].request.payload.vendor="West",r=>r.status="proved"
  ]) {
    const copy=structuredClone(report);
    edit(copy.rows[0]);
    assert.deepEqual(checkedRecords(copy,digest),[]);
    assert.deepEqual(recordLines(copy,digest),[]);
  }
  const {evidence,...rest}=structuredClone(report);
  rest.rows[0].examples[0].request.payload.vendor="another";
  assert.deepEqual(checkedRecords({...rest,evidence:hash(JSON.stringify(rest))},digest),[]);
  assert.deepEqual(checkedRecords(report,"different"),[]);
});

test("a symbolic mixture with no reachable second item stays open",async t=>{
  const app=mixed.replace("on Add(x) => stay Ready(r with { spare: Some(x) })","ignore Add");
  const {report,digest,row,answers,text}=await inspect(t,app);
  assert.equal(answers[9],"sat");
  assert.equal(row.status,"open");
  assert.match(row.reason,/No mixed SQLite request/);
  assert.deepEqual(checkedRecords(report,digest),[]);
  assert.doesNotMatch(text,/can combine/);
  assert.match(text,/Open .*No mixed SQLite request/);
  assert.deepEqual(recordLines(report,digest,true),[]);
});

test("a missing column or two equally good columns cannot select a mapping",async t=>{
  for (const code of [
    mixed.replace("x.wanted, x.note","x.wanted, r.first.depot_id"),
    mixed.replace("r.first.depot_id, x.wanted","x.note, x.wanted")
  ]) {
    const {analyze}=await prepare(t,code);
    assert.equal(await analyze(),undefined);
  }
});

test("incomplete layouts, output terms and stale rules cannot justify a tuple",async t=>{
  const {file,plan,e,analyze}=await prepare(t,base);
  const p=await enforcedProgram(gamma,file);
  const h=plan.handlers.find(h=>h.event==="Get"), r=h.routes.find(r=>r.sends.length);
  const [s]=r.sends, bounds={arguments:16,width:8,slots:4,bytes:8<<20};
  const [g]=recordGroups(p,h,s,bounds);
  assert.equal(g.record,"Item");
  const bad=structuredClone(h);
  delete bad.slots["saved.spare.#Some.part_code"];
  assert.throws(()=>[...recordGroups(p,bad,s,bounds)],/projection/);
  const noMarker=structuredClone(h);
  delete noMarker.vars["saved.spare.#isSome"];
  assert.throws(()=>[...recordGroups(p,noMarker,s,bounds)],/marker/);
  // Same shape, separate declared types. The verifier cannot assume
  // an association just because two records happen to look alike.
  const types={...p.layout.types,Spare:p.layout.types.Item,
    Rack:["record",{first:"Item",spare:["Option","Spare"]}]};
  assert.deepEqual([...recordGroups({...p,layout:{...p.layout,types}},h,s,bounds)],[]);
  const missing=structuredClone(r);
  delete missing.sends[0].fields["sent.sku"];
  assert.throws(()=>recordProof(plan,h,missing,g,bounds),/Incomplete outgoing/);
  const row=e.eventRules.rows.find(r=>r.event==="Get");
  row.claim.cells.find(c=>c.queue).queue.operation="Desk.revise";
  assert.equal(await analyze(),undefined);
});

for (const [part,mutation] of [
  ["outbox row","UPDATE outbox SET payload_json=json_set(payload_json,'$.vendor','alien')"],
  ["saved item","UPDATE envelopes SET state_json=json_set(state_json,'$.value.spare.value.depotId','alien') "+
    "WHERE json_extract(state_json,'$.value.spare.tag')='Some'"]
]) test("a changed "+part+" withdraws the joint conclusion",async t=>{
  const {analyze,digest}=await prepare(t,base);
  const dispatch=SqliteGammaStore.prototype.dispatchEvent;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(...args) {
    const result=dispatch.apply(this,args);
    this.db.exec(mutation);
    return result;
  });
  const report=await analyze();
  assert.equal(report.status,"disagreement");
  assert.deepEqual(checkedRecords(report,digest),[]);
  assert.match(recordLines(report,digest).join("\n"),/disagree/);
});

// Distractors resemble genuine columns on every concrete case.
// Membership needs a query over all valid decisions on this exit.
test("matching sample values do not establish a common source",async t=>{
  const alphabet=["","D-1","δ"],items=alphabet.flatMap(partCode=>alphabet.map(depotId=>({partCode,depotId})));
  for (const code of [base,mixed]) {
    const {file,row}=await inspect(t,code);
    const p=await enforcedProgram(gamma,file);
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"grid",nowMs:()=>4});
    const tally={histories:0,queues:0,split:0,aliases:0};
    try {
      const requests=db.db.prepare("SELECT payload_json FROM outbox WHERE instance_id=?");
      for (const first of items) for (const spare of [null,...items]) for (const wanted of alphabet) {
        const id=String(++tally.histories);
        const batch=first.depotId, note=wanted;
        db.createInstance(p.machine,id,{batch,item:first});
        if(spare) db.dispatchEvent(p.machine,id,{kind:"Add",payload:spare,eventId:"a"});
        db.dispatchEvent(p.machine,id,{kind:"Get",payload:{wanted,note},eventId:"g"});
        const rows=requests.all(id);
        const held=spare?[first,spare]:[first];
        const selected=held.find(x=>x.partCode===wanted);
        assert.equal(rows.length,Number(!!selected));
        if (!selected) continue;
        tally.queues++;
        const {vendor,sku,batch:actual,memo}=JSON.parse(rows[0].payload_json);
        assert.deepEqual([vendor,sku],[code===mixed?first.depotId:selected.depotId,selected.partCode]);
        assert.ok(held.some(x=>x.depotId===vendor) && held.some(x=>x.partCode===sku));
        if(!held.some(x=>x.partCode===sku && x.depotId===vendor))tally.split++;
        if(held.some(x=>x.depotId===actual) && memo===sku)tally.aliases++;
      }
      assert.deepEqual(tally,{histories:270,queues:144,split:code===mixed?36:0,aliases:144});
      assert.deepEqual(row.columns.map(c=>c.sent),["sent.vendor","sent.sku"]);
      assert.equal(row.status,tally.split?"mixed":"proved");
    } finally { db.close(); }
  }
});

test("the short review leads with the actual mixture without declaring a business error",t=>{
  const {file,dir}=fixture(t,mixed), out=join(dir,"audit");
  const text=execFileSync(gamma,["review",file,"--out",out,"--brief"],{encoding:"utf8",timeout:180000});
  const {evidence:e,status}=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(status,"analyzed");
  const lines=recordLines(e.recordMatches,e.currentInduction.digest,true);
  assert.equal(lines.length,2);
  assert.deepEqual(text.split("\n").slice(1,3),lines.map(s=>"  "+s));
  assert.match(lines[0],/Desk\.issue \(vendor, sku\)/);
  assert.equal(text.trimEnd().split("\n").length<=11,true);
});
