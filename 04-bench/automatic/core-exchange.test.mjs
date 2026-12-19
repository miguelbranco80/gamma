import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { load } from "../../compiler/bin/core/load.mjs";
import { gamma } from "./choice-cases.mjs";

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
