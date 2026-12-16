// Compare the reported records with independently selected fields on the
// committed commands. No policy, manually supplied inputs or other release.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { observeRecords } from "../../compiler/bin/model/request-record-replay.mjs";
import { requestRecords } from "../../compiler/bin/model/request-records.mjs";
import { recordShort } from "../../compiler/bin/model/request-record-text.mjs";
import { fixture,gamma } from "./choice-cases.mjs";
import { invoke } from "./bare.mjs";

const original = readFileSync(join(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8");
const issue = r=>r.operation==="Press.book" && r.name==="Run";
const text = result=>recordShort(result).join("\n");
async function inspect(t,source) {
  const {dir,file} = fixture(t,source);
  const facts = sourceFacts(gamma,file,dir);
  assert.equal(facts.status,"proved",facts.error);
  const result = await requestRecords(gamma,file,facts);
  assert.equal(result?.status,"analyzed",result?.error??result?.disagreement?.error);
  assert.equal(result.digest,facts.digest);
  for (const [proof,digest] of [[facts.proof,result.induction],[facts.outgoing.proof,result.outgoing]]) {
    const path = join(dir,proof.file);
    assert.equal(hash(readFileSync(path,"utf8")),digest);
    assert.deepEqual(execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\s+/),proof.expected);
  }
  assert.equal(facts.outgoing.proof.requires,result.induction);
  return result;
}

test("every coordinate of the saved run survives to the chosen booking",async t=>{
  const r = await inspect(t,original), run = r.rows.find(issue);
  assert.equal(run.complete,true);
  assert.deepEqual(run.fields.map(f=>[f.a,f.b,f.equal]),[
    ["sent.quote.run.artwork","saved.run.artwork",true],
    ["sent.quote.run.copies","saved.run.copies",true]
  ]);
  const example = r.traces[run.witness.trace], [command] = example.requests;
  assert.equal(command.kind,"Press.book");
  assert.deepEqual(command.payload.quote.run,example.before.value.run);
  assert.match(text(r),/Press\.book\.quote\.run matches saved\.run \(artwork, copies\)/);
  const altered = structuredClone(example);
  ++altered.requests[0].payload.quote.run.copies;
  observeRecords(r,altered);
  assert.equal(r.disagreement.field.path,"copies");
});

test("one missing comparison yields a positive copy-count example in the short report",t=>{
  const {dir,file} = fixture(t,original.replace("q.run == round.run","q.run.artwork == round.run.artwork"));
  const cli = invoke(dir,gamma,["review",file,"--out","proof","--brief"]);
  assert.equal(cli.status,0,cli.stderr);
  const r = JSON.parse(readFileSync(join(dir,"proof/report.json"))).evidence.requestRecords;
  const run = r.rows.find(issue);
  assert.equal(run.complete,false);
  const field = run.fields.find(x=>!x.equal);
  assert.equal(field.path,"copies");
  const {trace,attemptId} = field.different;
  const {requests,before} = r.traces[trace];
  const sent = requests.find(x=>x.attemptId===attemptId).payload.quote.run;
  assert.equal(before.value.run.artwork,sent.artwork);
  assert.ok(sent.copies>0 && before.value.run.copies>0 && before.value.run.copies!==sent.copies);
  assert.ok(cli.stdout.includes("Press.book.quote.run.copies was "+sent.copies+
    " with saved.run.copies "+before.value.run.copies+". Matched on artwork."));
});

test("the revised job goes to one shop while the other gets the earlier run",async t=>{
  const r = await inspect(t,original.replace('hill("Hill", change.run','hill("Hill", round.run'));
  const h = r.rows.find(x=>x.operation==="Press.quote.hill" && x.source==="input.run");
  const {requests,before,trace} = r.traces[h.fields.find(x=>x.different).different.trace];
  const old = before.value.run, next = trace.at(-1).event.payload.run;
  assert.notDeepEqual(old,next);
  assert.deepEqual(requests.map(x=>[x.kind,x.payload.run]),[["Press.quote.pier",next],["Press.quote.hill",old]]);
  assert.match(text(r),/hill.run copies saved.run and Press.quote.pier.run copies input.run/);
});

test("a sibling equality helps explain a different order, without assuming names must match",async t=>{
  const r = await inspect(t,original.replace("book(order, winner","book(winner.ticket, winner"));
  const [{trace,before,requests:[{payload}]}] = r.traces;
  assert.equal(payload.order,payload.quote.ticket);
  assert.notEqual(payload.order,trace[0].init.order);
  assert.deepEqual(payload.quote.run,before.value.run);
  assert.match(text(r),/order = Press.book.quote.ticket was "ticket-1" with start.order "order-1"/);
});

const packing = `
module Containers
version 1
type Label { crate_code: String, seals: Nat }
type Box { label: Label }
external Depot {
  send receive(box: Box, timeout: Duration) -> Done | TimedOut | UncertainCrash
}
event { Pack }
states v1 { Open(Label) Sent terminal Closed }
machine PackBox uses Depot {
  init(label: Label) => enter Open(label)
  state Open(label) {
    on Pack => {
      send Depot.receive(Box { label: label }, timeout: 2s)
      enter Sent
    }
  }
  state Sent {
    ignore Pack
    on Depot.receive::{Done | TimedOut | UncertainCrash} => enter Closed
  }
}
`;

test("an offset equality is not a copy and one exceptional seal count defeats the whole record",async t=>{
  const good = await inspect(t,packing);
  const row = good.rows.find(x=>x.name==="Label");
  assert.equal(row.source,"saved");
  assert.equal(row.complete,true);
  assert.deepEqual(row.fields.map(x=>x.path),["crateCode","seals"]);
  for (const change of ["label.seals + 1","if label.seals == 7301 { 1 } else { label.seals }"]) {
    const bad = await inspect(t,packing.replace("Box { label: label }","Box { label: label with { seals: "+change+" } }"));
    const r = bad.rows.find(x=>x.name==="Label");
    assert.equal(r.complete,false);
    const f = r.fields.find(x=>x.path==="seals");
    assert.equal(f.equal,false);
    const {actual,original} = f.different;
    if (change.includes("7301")) assert.deepEqual([original,actual],[7301,1]);
    else assert.equal(actual,original+1);
  }
});
