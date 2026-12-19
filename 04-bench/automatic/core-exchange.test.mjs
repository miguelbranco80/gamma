import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { load } from "../../compiler/bin/core/load.mjs";
import { copyFileSync,readFileSync } from "node:fs";
import { fixture,gamma } from "./choice-cases.mjs";
import { requests } from "../../compiler/bin/core/exchange.mjs";
import { prove } from "../../compiler/bin/core/proof.mjs";
import { solve } from "../../compiler/bin/core/questions.mjs";

const graph = name => load(gamma,join(import.meta.dirname,"../exp4-payments",name+".gamma")).graph;
const operation = "Ledger.record";

test("one checked exchange carries its own variables, definitions and rules without asserting any guard",() => {
  const client = graph("payout-v2").plan.exchanges, worker = graph("writer").plan.exchanges;
  assert.ok(client.task && !worker.task);
  const port = worker.entries.find(e=>e.operation === operation).port;
  const answer = client.entries.find(e=>e.operation === operation && e.reply === port.reply);
  assert.deepEqual(port,answer.port);
  assert.ok(port.subject.includes("Cents@where"));
  assert.deepEqual(answer.names,["own_receipt"]);
  for (const e of [...client.entries,...worker.entries]) {
    const q = e.predicate;
    assert.ok(q,e.reason);
    assert.deepEqual(q.rules.map(r=>r.name),e.names);
    assert.doesNotMatch(JSON.stringify(q),/\((?:assert|declare-|define-)/);
    const bound = new Set(q.inputs.map(i=>i.id));
    for (const [name,term] of q.bindings) {
      for (const id of term.match(/\b[xt]\d+\b/g) ?? []) assert.ok(bound.has(id),id);
      assert.ok(!bound.has(name));
      bound.add(name);
    }
  }
  const watch = worker.entries.find(e=>e.names.includes("queued_item")).predicate;
  assert.equal(watch.queue,operation);
  assert.ok(watch.inputs.some(v=>v.field === "queue.tail.#isSome"));
  assert.ok(answer.predicate.inputs.some(v=>v.field === "reply.value.entry"));
});


function outbound(g) {
  const o = requests(g), {model} = prove(g,o);
  return solve(model,o.questions(model)).rows;
}

test("outbound rules check the actual arguments, including a wrong but well typed operation",t => {
  const rows = outbound(graph("payout-v2"));
  assert.equal(rows.length,4);
  for (const q of rows) assert.equal(q.status,"proved",q.label);
  const app = join(import.meta.dirname,"../exp4-payments");
  const source = readFileSync(join(app,"payout-v2.gamma"),"utf8");
  const {dir,file} = fixture(t,source.replace("payment: payment(operation","payment: payment(payee"));
  copyFileSync(join(app,"protocol.gamma"),join(dir,"protocol.gamma"));
  const mutant = outbound(load(gamma,file).graph);
  assert.deepEqual(mutant.filter(q=>q.status !== "proved").map(q=>[q.label,q.status]),[["ledger_order","possible"]]);
});
