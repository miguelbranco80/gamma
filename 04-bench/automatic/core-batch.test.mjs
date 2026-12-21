import assert from "node:assert/strict";
import { copyFileSync,readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { exercise } from "../../compiler/bin/core/pair-search.mjs";
import { executable } from "../../compiler/bin/core/replay.mjs";
import { together } from "../../compiler/bin/core/observe.mjs";
import { copies } from "../../compiler/bin/core/copy.mjs";
import { advancePrefix,batch } from "../../compiler/bin/core/batch.mjs";
import { load } from "../../compiler/bin/core/load.mjs";
import { prove } from "../../compiler/bin/core/proof.mjs";
import { solve } from "../../compiler/bin/core/questions.mjs";
import { search } from "../../compiler/bin/core/search.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const app = join(import.meta.dirname,"../exp4-payments"), git = join(import.meta.dirname,"../exp5-publish");
const writer = join(app,"writer.gamma"), caller = join(app,"payout-v2.gamma");

function edit(t,old,replacement,entry=writer) {
  const source = readFileSync(entry,"utf8");
  assert.equal(source.split(old).length,2);
  const {file,dir} = fixture(t,source.replace(old,replacement));
  copyFileSync(join(app,"protocol.gamma"),join(dir,"protocol.gamma"));
  return file;
}

function check(w=writer,c=caller) {
  const g = load(gamma,w).graph, peer = load(gamma,c).graph;
  const o = batch(g,peer), {model} = prove(g,o);
  const qs = o.questions(model), {rows} = solve(model,qs);
  const paths = label=>search(model,qs.find(q=>q.label === label),
    {steps:5,queries:4},{queries:0,inconclusive:0}).next().value?.steps;
  return {paths,rows,status:name=>rows.find(q=>q.label === name || q.id === name)?.status};
}

test("the immutable prefix, worker cursor and caller's predicate agree on every proposal",() => {
  const {rows} = check();
  assert.equal(rows.length,8);
  for (const r of rows) {
    assert.equal(r.trigger,"sat",r.label);
    assert.equal(r.status,r.quantifier === "every" ? "proved" : "possible",r.label);
  }
});

test("weakening the comparison permits the right operation with the wrong posting",t => {
  const {paths,status} = check(edit(t," && item.posting == receipt.posting",""));
  assert.equal(status("batch/subject"),"proved");
  assert.equal(status("own_receipt"),"possible");
  const steps = paths("own_receipt"), init = steps[0].fields, input = steps.at(-1).fields;
  assert.equal(steps.length,3);
  assert.equal(init["init.head.payment.operation"],input["input.operation"]);
  assert.notEqual(init["init.head.posting"],input["input.posting"]);
});

test("a changed caller rule changes the question even when the worker is byte identical",t=>{
  const other = edit(t,"proof.posting == item.posting","proof.entry == item.posting",caller);
  const {status} = check(writer,other);
  assert.equal(status("own_receipt"),"possible");
  assert.equal(status("batch/cursor"),"proved");
});

test("the old head is correct for the reply and wrong for the command in the very same decision",t=>{
  const watch = check(edit(t,"Storage.watch(batch, next, timeout","Storage.watch(batch, s.head, timeout"));
  assert.equal(watch.status("queued_item"),"possible");
  for (const key of ["batch/cursor","batch/subject","own_receipt"]) assert.equal(watch.status(key),"proved");
  assert.equal(watch.paths("queued_item")[0].fields["init.tail.#isSome"],true);
  const keep = check(edit(t,"enter Watching { head: next, tail: None }","enter Watching { head: s.head, tail: None }"));
  assert.equal(keep.status("batch/cursor"),"possible");
  assert.equal(keep.status("batch/subject"),"possible");
  const drop = check(edit(t,"Storage.write(batch, head, tail, timeout","Storage.write(batch, head, None, timeout"));
  assert.equal(drop.status("queued_batch"),"possible");
});

test("the Git publisher has a different protocol and the same prefix proof",()=>{
  const indexer = join(git,"indexer.gamma"), publisher = join(git,"publish.gamma");
  const {status} = check(indexer,publisher);
  for (const key of ["batch/subject","batch/cursor","batch/complete","compare_base","read_queued","find_queued"])
    assert.equal(status(key),"proved",key);
  assert.equal(status("decision_matches"),"possible");
  assert.throws(()=>check(indexer,caller),/exchange|protocol/);
});

test("copying a whole receipt, satisfying the owner and trusting it are separate statements",t=>{
  function copy(file) {
    const g = load(gamma,file).graph, o = copies(g);
    const {model} = prove(g,o);
    const [row] = solve(model,o.questions(model)).rows;
    return row.status;
  }
  const changed = 'Evidence { operation: receipt.operation, posting: receipt.posting, entry: "other" }';
  const worker = edit(t,"reply Ledger.record(s.head, receipt)","reply Ledger.record(s.head, "+changed+")");
  const task = edit(t,"return Paid(receipt)","return Paid("+changed+")",caller);
  assert.equal(check(worker).status("own_receipt"),"proved");
  assert.equal(copy(writer),"proved");
  assert.equal(copy(caller),"proved");
  assert.equal(copy(worker),"possible");
  assert.equal(copy(task),"possible");
  assert.equal(copy(edit(t,"return Paid(receipt)",
    "return if gross == 1 { Cancelled } else { Paid(receipt) }",caller)),"possible");
  // This task intentionally projects a revision rather than returning a receipt.
  assert.equal(copy(join(git,"publish.gamma")),"open");
});

test("the path solver uses real assignments and reproduces each failure at its own boundary",async t=>{
  const other = load(gamma,caller).graph;
  const task = {p:await executable(gamma,caller,other.plan),...prove(other,copies(other))};
  async function run(file,label,size) {
    const g = load(gamma,file).graph, o = together(copies(g),batch(g,other));
    const worker = {p:await executable(gamma,file,g.plan),...prove(g,o)};
    const goal = o.questions(worker.model).find(q=>q.id === label || q.label === label);
    if (label) assert.ok(goal);
    const log = await exercise(task,worker,goal,size);
    assert.ok(log.reopened,log.gap);
    const last = log.steps.at(-1);
    return {log,last};
  }
  for (const size of [1,2]) {
    const {log} = await run(writer,undefined,size);
    assert.equal(log.published,size);
    const replies = log.steps.filter(s=>s.published);
    assert.deepEqual(replies.map(r=>r.published),log.assigned.map(t=>t.route));
    for (const [i,r] of replies.entries()) {
      assert.ok(r.original && r.cursor);
      assert.deepEqual(r.proposal.subject,log.assigned[i].subject);
      assert.deepEqual(r.proposal.value,r.reply.value);
      assert.deepEqual(r.resumed.value.value,r.reply.value);
    }
  }
  const weaker = edit(t," && item.posting == receipt.posting","");
  const refused = await run(weaker,"own_receipt");
  assert.ok(refused.last.rolledBack && !refused.log.published);
  assert.equal(refused.last.refusal.name,"own_receipt");
  assert.equal(refused.last.refusal.owner,"task");
  assert.notEqual(refused.last.reply.value.posting,refused.log.assigned[0].subject.posting);
  const kept = edit(t,"enter Watching { head: next, tail: None }","enter Watching { head: s.head, tail: None }");
  const {log,last} = await run(kept,"batch/cursor");
  assert.equal(log.published,1);
  assert.equal(last.cursor,false);
  assert.equal(last.remaining,1);
  const oldWatch = edit(t,"Storage.watch(batch, next, timeout","Storage.watch(batch, s.head, timeout");
  const stop = await run(oldWatch,"queued_item");
  assert.equal(stop.last.refusal.owner,"worker");
  assert.equal(stop.last.refusal.name,"queued_item");
  assert.equal(stop.log.published,0);
});

test("an answer consumes exactly one slot and only exposes a present successor",()=>{
  const q = {live:"true",more:"true",first:"a",second:"b"};
  const fields = {head:"live",tail:"more",columns:[["first","second"]]};
  const answer=advancePrefix(q,"true",fields);
  assert.deepEqual(answer,{live:"true",more:"false",first:"b"});
  assert.equal(advancePrefix({...q,...answer},"true",fields).live,"false");
  assert.deepEqual(advancePrefix(q,"when",fields),{
    live:"(ite when true true)",more:"(ite when false true)",first:"(ite when b a)"});
  const projection=advancePrefix(q,"true",{tail:"more",columns:fields.columns});
  assert.deepEqual(projection,{more:"false",first:"b"});
  assert.throws(()=>advancePrefix({...q,second:null},"true",fields),/queue field/);
  assert.throws(()=>advancePrefix(q,"true",{...fields,columns:[...fields.columns,...fields.columns]}),/queue field/);
});
