import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { guardEvidence } from "../../../compiler/bin/model/guard-evidence.mjs";
import { compile, read } from "../../../compiler/bin/model/load.mjs";
import { stripped } from "../bare.mjs";

const root = resolve(import.meta.dirname, "../../.."), gamma = join(root, "compiler/bin/gamma");
const entry = name => join(root, "04-bench", name + ".gamma");
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-guard-queue-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (name, source) => {
    const file = join(dir, name + ".gamma");
    writeFileSync(file, source);
    return file;
  };
}

test("the old queue is an independent typed input shared by both protocols", async t => {
  for (const [folder, name, operation, count] of [
    ["exp4-payments", "writer", "Ledger.record", 2],
    ["exp5-publish", "indexer", "Catalog.publish", 4],
  ]) {
    const put = fixture(t);
    const old = base => put(base, stripped("04-bench/" + folder + "/" + base + ".gamma"));
    old("protocol");
    const next = entry(folder + "/" + name);
    const r = await guardEvidence(gamma, [old(name), next]);
    assert.equal(r.checks.length, count);
    const { bindings } = await compile(gamma, next);
    const { protocol } = bindings[name + "Machine"];
    for (const c of r.checks) {
      assert.equal(c.status, "loss", c.reason);
      assert.deepEqual(c.answers, { common: "sat", lost: "sat", added: "unsat" });
      assert.equal(c.queue, operation);
      for (const [tuple, accepted] of [[c.common, true], [c.lost, false]]) {
        const { context, request, result, queue } = tuple;
        assert.equal(queue.operation, operation);
        protocol.arguments({ ...context, head: queue.head, tail: queue.tail });
        const call = () => protocol.exchange(c.operation, request, context, result, queue);
        if (accepted) call();
        else assert.throws(call, { name: "ContractError" });
      }
      if (c.reply) {
        assert.equal(c.reply, "Known");
        assert.deepEqual(c.lost.queue.head, c.lost.request.edit);
        assert.notDeepEqual(c.lost.result.value.change, c.lost.request.edit);
      }
    }
  }
});

test("the tail still matters when the head and batch agree", async t => {
  const put = fixture(t), valid = entry("exp4-payments/writer");
  put("protocol", read(entry("exp4-payments/protocol")));
  const old = put("writer", read(valid).replace(" && later == second", ""));
  const r = await guardEvidence(gamma, [old, valid]);
  assert.deepEqual(r.checks.map(c => c.status), ["loss", "equal"]);
  const { lost, common } = r.checks[0];
  assert.equal(lost.request.batch, lost.context.batch);
  assert.deepEqual(lost.request.head, lost.queue.head);
  assert.notDeepEqual(lost.request.tail, lost.queue.tail);
  assert.deepEqual(common.request.tail, common.queue.tail);
  const reverse = await guardEvidence(gamma, [valid, old]);
  assert.equal(reverse.status, "extended");
  const { protocol } = (await compile(gamma, valid)).bindings.writerMachine;
  const { head } = common.queue;
  const altered = { ...head, payment: { ...head.payment, payee: head.payment.payee + "-new" } };
  const tails = [{ tag: "None" }, { tag: "Some", value: head }, { tag: "Some", value: altered }];
  for (const a of tails) for (const b of tails) {
    const run = () => protocol.exchange("Storage.write", { ...common.request, tail: a },
      common.context, undefined, { ...common.queue, tail: b });
    if (a === b) run();
    else assert.throws(run, /queued_batch/);
  }
});

test("an uninhabited Some payload does not remove the valid None exchange", async t => {
  const put = fixture(t);
  const source = `module Probe
version 1
type Never = Int where self < 0 && self > 0
external Sink { send readonly check(data: Option<Never>, timeout: Duration) -> DoneReading | TimedOut }
states v1 { Holding terminal Done }
machine Probe(data: Option<Never>) uses Sink {
  init() => { send Sink.check(data, timeout: 1s) enter Holding }
  state Holding {
    on Sink.check::DoneReading => enter Done
    on Sink.check::TimedOut => enter Done
  }
}
contract { enforce original on Sink.check(item) => item == data }`;
  const same = await guardEvidence(gamma, [put("old", source), put("new", source.replace("item == data", "true"))]);
  assert.equal(same.status, "equal", JSON.stringify(same));
  assert.deepEqual(same.checks[0].common.request.data, { tag: "None" });
  assert.deepEqual(same.checks[0].common.context.data, { tag: "None" });
});
