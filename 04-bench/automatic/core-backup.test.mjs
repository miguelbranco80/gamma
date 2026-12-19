import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { batch } from "../../compiler/bin/core/batch.mjs";
import { difference } from "../../compiler/bin/core/compare.mjs";
import { requests } from "../../compiler/bin/core/exchange.mjs";
import { load } from "../../compiler/bin/core/load.mjs";
import { together } from "../../compiler/bin/core/observe.mjs";
import { exercise } from "../../compiler/bin/core/pair-search.mjs";
import { prove } from "../../compiler/bin/core/proof.mjs";
import { executable } from "../../compiler/bin/core/replay.mjs";
import { capture,observable,saved } from "../../compiler/bin/core/saved.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

async function program(name,peer) {
  const file = join(import.meta.dirname,"../exp4-payments",name+".gamma");
  const {graph} = load(gamma,file);
  const {model} = prove(graph,together(requests(graph),...(peer ? [batch(graph,peer)] : [])));
  return {p:await executable(gamma,file,graph.plan),model};
}

test("a cold copy retains the old callers, the published prefix and the unanswered request",async t=>{
  const {dir} = fixture(t,"");
  const task = await program("payout"), worker = await program("writer",task.model.graph);
  const {cuts,record} = capture(dir);
  const run = await exercise(task,worker,null,2,undefined,{accepted:true,onCommit:record});
  assert.equal(run.published,2,run.gap);
  assert.ok(run.reopened);
  const copy = cuts.find(c=>c.image.tickets[0]?.answer && !c.image.tickets[1]?.answer);
  assert.deepEqual(saved(copy.file),copy.image);
  const [a,b] = copy.image.tickets;
  assert.equal(a.answer.operation,a.route[0]);
  assert.notEqual(a.route[0],b.route[0]);
  assert.equal(a.batch,b.batch);
  const pending = copy.image.commands.filter(c=>c.status === "Pending");
  assert.equal(pending.length,1);
  assert.equal(pending[0].kind,"Storage.watch");
  assert.deepEqual(JSON.parse(pending[0].payload_json).item,b.subject);
  const view = file=>observable(saved(file),[task.p,worker.p],task.p);
  const original = view(copy.file);
  assert.deepEqual(original.owners.slice(0,2).map(o=>[o.view.v1.status,o.view.v2.status]),
    [["Paid","Paid"],["Pending","Posted"]]);
  let n = 0;
  function edit(sql) {
    const file = join(dir,++n+".db");
    copyFileSync(copy.file,file);
    const db = new DatabaseSync(file);
    try { assert.equal(db.prepare(sql).run().changes,1); }
    finally { db.close(); }
    return difference(original,view(file),"saved");
  }
  const active = " WHERE status='Pending'";
  assert.match(edit("UPDATE outbox SET claim_gen=4"+active),/commands.*claim_gen/);
  assert.match(edit("UPDATE outbox SET timeout_ms=50"+active),/commands.*timeout_ms/);
  assert.match(edit("UPDATE envelopes SET next_attempt_id=9 WHERE ver=4 AND is_terminal=1"),/owners.*next/);
  assert.match(edit("UPDATE local_calls SET answer_json='{}' WHERE seq=1"),/tickets.*answer/);
  assert.throws(()=>edit("UPDATE local_calls SET answer_json=NULL WHERE seq=1"),/Wrong waiting caller/);
  assert.deepEqual(saved(copy.file),copy.image);
});
