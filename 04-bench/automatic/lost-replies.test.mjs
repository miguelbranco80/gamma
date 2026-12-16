import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { lossLookups } from "../../compiler/bin/model/lost-replies.mjs";
import { subjects } from "../auto-holdout/subjects.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const subject = id => subjects.find(s => s.id === id).source;
function inspect(t, source, args = ["--recover", "--json"]) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-loss-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "app.gamma"), source);
  if (source.includes('use "./protocol.gamma"')) writeFileSync(join(dir, "protocol.gamma"), stripped("04-bench/exp4-payments/protocol.gamma"));
  const run = invoke(dir, gamma, ["review", "app.gamma", ...args]);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  return args.includes("--json") ? JSON.parse(run.stdout) : run.stdout;
}

test("what did the restarted program ask the recipient about?", t => {
  const { lossLookups: [row], evidence } = inspect(t, subject("badge/receipt-owner"));
  assert.deepEqual(row.triggers, ["TimedOut", "UncertainCrash"]);
  assert.equal(row.write, "Press.print");
  assert.equal(row.read, "Press.receipt");
  const [link] = row.links;
  assert.equal(link.writeSource, "arg.order");
  assert.equal(link.readSource, "arg.person");
  assert.equal(link.relation, "other-term");
  const { caseIndex, outcomeIndex, sent, asked, equal } = link.example;
  const c = evidence.recovery.cases[caseIndex];
  assert.equal(c.cut, "after-write");
  assert.deepEqual(c.saved.writes.map(w => w.payload), [{ order: "order-1", text: "value-1" }]);
  assert.equal(c.recovery.outcomes[outcomeIndex].trace[1].payload.order, "person-1");
  assert.deepEqual([sent, asked, equal], ["order-1", "person-1", false]);

  // Evidence must name the very same command, generation and branch.
  for (const mutate of [
    x => x.saved.work[0].claimGen++, x => x.saved.work[0].attemptId++,
    x => x.saved.work.push(x.saved.work[0]), x => x.saved.work[0].payload.order = "other",
    x => x.recovery.outcomes.forEach(o => o.trace[0].deferred = true),
    x => x.recovery.outcomes.forEach(o => o.trace[1].attemptId = x.interrupted.attemptId),
    x => x.recovery.outcomes.forEach(o => o.trace[0].event = "Desk::UncertainCrash"),
    x => x.recovery.outcomes.forEach(o => o.trace[1].payload = {}),
  ]) {
    const copy = structuredClone(c);
    mutate(copy);
    const [without] = lossLookups(evidence.current, { status: "sampled", cases: [copy] });
    assert.equal(without.links[0].example, undefined);
  }
  const withLog = structuredClone(c);
  for (const o of withLog.recovery.outcomes) o.trace.splice(1, 0, { emit: "Host.log" });
  const logged = () => lossLookups(evidence.current, { status: "sampled", cases: [withLog] })[0].links[0];
  assert.equal(logged().example.stepIndex, 2);
  for (const o of withLog.recovery.outcomes) o.trace.splice(1, 0, { event: "Next" });
  assert.equal(logged().example, undefined);
  const actual = inspect(t, subject("reserve/wrong-slot"), ["--recover"]);
  assert.match(actual, /Calendar\.claim\.slot L20 uses arg\.slot\. Calendar\.lookup\.slot L22 uses arg\.room/);
  assert.match(actual, /Before the crash "slot-1", read after restart "room-1"/);
  assert.match(actual, /Calendar\.claim\.room and Calendar\.lookup\.room use the same expression/);
});

test("the expression survives a helper, change of parameter name and a whole record", t => {
  const helper = inspect(t, subject("badge/helper").replace("receipt(order:", "receipt(ticket:"), ["--json"]);
  const [link] = helper.lossLookups[0].links;
  assert.deepEqual([link.from, link.to, link.relation], ["order", "ticket", "same-term"]);
  assert.equal(link.example, undefined);
  const payment = inspect(t, stripped("04-bench/exp4-payments/payout-v2.gamma"), ["--json"]);
  assert.deepEqual(payment.lossLookups[0].links.map(l => [l.to, l.relation]), [["order", "same-term"]]);
  const retry = inspect(t, subject("badge/retry-after-loss"), ["--json"]);
  assert.deepEqual(retry.lossLookups, []);
});

test("one matching example does not turn a constant into the original payment ID", t => {
  const original = stripped("04-bench/exp2-payout/intro/payout.gamma");
  const source = original.replace("send Bank.lookup(id,", 'send Bank.lookup("id-1",');
  assert.notEqual(original, source);
  const [link] = inspect(t, source).lossLookups[0].links;
  assert.equal(link.relation, "other-term");
  assert.equal(link.example.equal, true);
  const renamed = source.replace("lookup(id:", "lookup(ticket:");
  assert.deepEqual(inspect(t, renamed, ["--json"]).lossLookups[0].links, []);
});
