import { test } from "node:test";
import assert from "node:assert/strict";
import { defineOutcome, type SendContext, type OutcomeStatement } from "../src/index.ts";

const spec = {
  schema: 1, name: "Parcel", recipient: "append",
  examples: [{ args: { id: "parcel" }, receipt: "tracking" }],
  write: { op: "Office.send", request: { id: "$args.id" }, ok: { tag: "Sent", value: "$receipt" } },
  lookup: { op: "Office.read", request: { id: "$args.id" }, found: { tag: "Found", value: "$receipt" }, missing: { tag: "Absent" } },
  confirmed: "$receipt", unresolved: ["Pending"],
};
const ctx: SendContext = { instanceId: "job", attemptId: 1, claimGen: 1, timeoutMs: 20,
  signal: new AbortController().signal, safeUntilMs: null, isShuttingDown: () => false };

function fixture() {
  const order = { operation: "A", args: { id: "unseen" } };
  const entry = { operation: "A", body: { id: "unseen" }, receipt: "live" };
  const statement: OutcomeStatement = { complete: true, entries: [entry] };
  const policy = defineOutcome(spec);
  const history = { orders: [order], results: [{ operation: "A", value: "live" }], statement };
  const calls: string[] = [];
  let onSend = () => {};
  const source = { order(id: string) { assert.equal(id, "job"); return order; },
    statement(id: string) { assert.equal(id, order.operation); return statement; } };
  const guarded = policy.guard({ Office: {
    async send(_: { id: string }, _ctx: SendContext) { calls.push("send"); onSend(); return { tag: "Sent", value: "live" }; },
    async read(_: { id: string }, _ctx: SendContext) { calls.push("read"); return { tag: "Found", value: "live" }; },
  } }, source);
  function commit(entries: OutcomeStatement["entries"]) {
    statement.entries = [];
    onSend = () => { statement.entries = entries; };
  }
  return { ...history, entry, order, calls, source, commit, Office: guarded.Office, audit: () => policy.audit(history) };
}

test("the live order, not the example case, determines the expected result", () => {
  const f = fixture();
  assert.equal(f.audit().status, "matched");
  f.results[0]!.value = "unrelated";
  assert.equal(f.audit().problems[0]?.reason, "wrong-result");
  f.results[0]!.value = "Pending";
  assert.equal(f.audit().status, "inconclusive");
  f.statement.complete = false;
  f.statement.entries.push({ ...f.entry, receipt: "second" });
  assert.equal(f.audit().status, "violated");
  assert.equal(f.audit().problems[0]?.reason, "duplicate-commit");
});

test("matching needs positive attribution, exactly one effect and a caller answer", () => {
  const f = fixture();
  f.statement.entries = [];
  assert.equal(f.audit().problems[0]?.reason, "missing-commit");
  f.statement.entries = [{ ...f.entry, operation: null }];
  assert.equal(f.audit().status, "inconclusive");
  f.statement.entries = [{ ...f.entry, operation: "B" }];
  assert.equal(f.audit().problems[0]?.reason, "unauthorized-commit");
  f.statement.entries = [f.entry];
  f.results.length = 0;
  assert.equal(f.audit().status, "inconclusive");
  f.statement.entries.push(f.entry);
  assert.equal(f.audit().problems[0]?.reason, "reused-receipt");
  f.orders.push(f.order);
  assert.throws(f.audit, /Duplicate authorization/);
});

test("a complete statement can expose two valid destinations exchanged between orders", () => {
  const orders = ["A", "B"].map(operation => ({ operation, args: { id: operation } }));
  const entries = ["A", "B"].map(operation => ({ operation, body: { id: operation === "A" ? "B" : "A" }, receipt: operation }));
  const results = ["A", "B"].map(operation => ({ operation, value: operation }));
  const audit = defineOutcome(spec).audit({ orders, results, statement: { complete: true, entries } });
  assert.deepEqual(audit.problems.map(p => p.reason), ["wrong-request", "wrong-request"]);
});

test("guard both paths before transport and before accepting an answer", async () => {
  const f = fixture();
  for (const op of [f.Office.send, f.Office.read])
    await assert.rejects(op({ id: "wrong" }, ctx), { name: "EvidenceError", phase: "request" });
  assert.deepEqual(f.calls, []);
  f.commit([f.entry]);
  await f.Office.send(f.order.args, ctx);
  await f.Office.read(f.order.args, ctx);
  assert.deepEqual(f.calls, ["send", "read"]);
  for (const entries of [
    [], [f.entry, f.entry], [{ ...f.entry, operation: "B" }], [{ ...f.entry, body: { id: "other" } }],
    [{ ...f.entry, receipt: "unrelated" }],
  ]) {
    f.commit(entries);
    for (const op of [f.Office.send, f.Office.read])
      await assert.rejects(op(f.order.args, ctx), { name: "EvidenceError", phase: "reply" });
  }
  f.statement.entries = [f.entry];
  f.statement.complete = false;
  await assert.rejects(f.Office.read(f.order.args, ctx), { phase: "reply" });
});

test("an in-flight request cannot quietly change owners and missing must be substantiated", async () => {
  const f = fixture();
  const service = defineOutcome(spec).guard({ Office: {
    async send(_: unknown, _ctx: SendContext) {
      f.order.operation = "B";
      f.entry.operation = "B";
      f.statement.entries = [f.entry];
      return { tag: "Sent", value: "live" };
    },
    async read(_: unknown, _ctx: SendContext) { return { tag: "Absent" }; },
  } }, f.source);
  f.statement.entries = [];
  await assert.rejects(service.Office.send(f.order.args, ctx), { phase: "reply" });
  await assert.rejects(service.Office.read(f.order.args, ctx), { phase: "reply" });
  f.statement.entries = [];
  assert.deepEqual(await service.Office.read(f.order.args, ctx), { tag: "Absent" });
});

test("mistyped contracts, unchecked setup and empty evidence block the check", () => {
  assert.throws(() => defineOutcome({ ...spec, examples: [] }), /examples/);
  assert.throws(() => defineOutcome({ ...spec, misspelled: true }), /Unknown field/);
  assert.throws(() => defineOutcome({ ...spec, before: [{ op: "Office.send", request: {}, reply: { tag: "Sent" } }] }), /hide/);
  assert.throws(() => defineOutcome({ ...spec, confirmed: "$unknown" }), /reference/);
  assert.throws(() => defineOutcome({ ...spec, confirmed: "Pending" }), /confirmed/);
  assert.throws(() => defineOutcome(spec).audit({}), /Missing/);
  assert.throws(() => defineOutcome(spec).guard({ Office: {} }, fixture().source), /Missing adapter/);
});

test("an existing append, an incomplete statement or an overlapping call blocks the transport", async () => {
  const f = fixture();
  const denied = () => assert.rejects(f.Office.send(f.order.args, ctx), { name: "EvidenceError", phase: "request" });
  await denied();
  f.statement.entries = [];
  f.statement.complete = false;
  await denied();
  assert.deepEqual(f.calls, []);
  f.statement.complete = true;
  const first = f.Office.send(f.order.args, ctx);
  const racing = denied();
  await assert.rejects(first, { phase: "reply" });
  await racing;
  assert.deepEqual(f.calls, ["send"]);
  f.commit([f.entry]);
  await f.Office.send(f.order.args, ctx);
  await denied();
  assert.deepEqual(f.calls, ["send", "send"]);
});

test("the generated method for an idempotent operation may repeat a matching request only", async () => {
  const f = fixture();
  const idempotent = defineOutcome({ ...spec, recipient: "idempotent", write: { ...spec.write, op: "Office.send_label" } });
  const office = idempotent.guard({ Office: {
    async sendLabel(_: unknown, _ctx: SendContext) { f.calls.push("sendLabel"); return { tag: "Sent", value: "live" }; },
    async read() { return { tag: "Found", value: "live" }; },
  } }, f.source).Office;
  await office.sendLabel(f.order.args, ctx);
  f.entry.body.id = "different";
  await assert.rejects(office.sendLabel(f.order.args, ctx), { phase: "request" });
  assert.deepEqual(f.calls, ["sendLabel"]);
  f.entry.body.id = "unseen";
  const changed = idempotent.guard({ Office: {
    async sendLabel(_: unknown, _ctx: SendContext) {
      f.entry.receipt = "replacement";
      return { tag: "Sent", value: "replacement" };
    },
    async read() { return { tag: "Found", value: "live" }; },
  } }, f.source);
  await assert.rejects(changed.Office.sendLabel(f.order.args, ctx), { phase: "reply" });
  const collision = defineOutcome({ ...spec, write: { ...spec.write, op: "Office.send_label" },
    lookup: { ...spec.lookup, op: "Office.sendLabel" } });
  assert.throws(() => collision.guard({ Office: office }, f.source), /Ambiguous adapter/);
});

test("partial evidence cannot excuse incompatible confirmations or an impossible public answer", () => {
  const rule = defineOutcome({ ...spec, confirmed: { id: "$args.id", copies: ["$receipt", "$receipt"], literal: "$$receipt" } });
  const { order } = fixture();
  const answer = (operation: string, first: unknown, second = first, id = "unseen") =>
    ({ operation, value: { id, copies: [first, second], literal: "$receipt" } });
  const check = (...results: unknown[]) => rule.audit({ orders: [order, { ...order, operation: "B" }],
    statement: { complete: false, entries: [] }, results });
  const a = answer("A", "r");
  assert.equal(check(a, a, answer("B", "r2")).status, "inconclusive");
  assert.equal(check(a, answer("A", "r2")).problems[0]?.reason, "conflicting-results");
  assert.equal(check(a, answer("B", "r")).problems[0]?.reason, "reused-receipt");
  for (const wrong of [answer("A", "r", "r2"), answer("A", "r", "r", "elsewhere"), answer("A", null),
    answer("A", ""), { operation: "A", value: { tag: "Undeclared" } }]) {
    assert.equal(check(wrong).problems[0]?.reason, "wrong-result");
  }
});

test("an unattributed receipt can contradict the order but cannot establish a match", () => {
  const f = fixture();
  f.statement.entries = [{ ...f.entry, operation: null }];
  assert.equal(f.audit().status, "inconclusive");
  f.entry.body.id = "other";
  assert.equal(f.audit().problems[0]?.reason, "wrong-request");
});

test("an owner can pin a literal timer duration including zero, or ask only for the firing", () => {
  const check = (...before: unknown[]) => defineOutcome({ ...spec, before });
  const timer = "Ready";
  check({ timer }, { timer, afterMs: 0 });
  check({ timer, afterMs: 30 }, { timer, afterMs: 30 });
  for (const afterMs of [-1, 1.1, "30", null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => check({ timer, afterMs }), /afterMs|safe integers/);
  }
  assert.throws(() => check({ timer, afterMs: 29 }, { timer, afterMs: 30 }), /Conflicting/);
  assert.throws(() => check({ timer: "$args.id", afterMs: 1 }), /literal timer name/);
  assert.throws(() => check({ event: timer, afterMs: 30 }), /Unknown field/);
});

const composed = {
  ...spec, before: [{ event: "Approved", payload: "$values.review" }],
  concat: { label: ["$$", "$values.review.x", "⇒", "$values.review.y", "#", "$args.id"] },
  write: { ...spec.write, request: { id: "$args.id", text: "$values.label" } },
  lookup: { ...spec.lookup, request: { text: "$values.label" } },
  examples: [{ args: { id: "p" }, receipt: "R", values: { review: { x: "A", y: "B" }, label: "$A⇒B#p" } }],
};

test("an inconsistent approval cannot authorize itself even if the stored row and receipt agree", async () => {
  const policy = defineOutcome(composed);
  const order = { operation: "A", args: { id: "live" }, values: { review: { x: "é", y: "é" }, label: "$é#live" } };
  const entry = { operation: "A", body: { id: "live", text: order.values.label }, receipt: "R" };
  const evidence = { orders: [order], results: [{ operation: "A", value: "R" }],
    statement: { complete: true, entries: [entry] } };
  const calls: string[] = [];
  const guarded = policy.guard({ Office: {
    async send(_: unknown, _ctx: SendContext) { calls.push("send"); return { tag: "Sent", value: "R" }; },
    async read(_: unknown, _ctx: SendContext) { calls.push("read"); return { tag: "Found", value: "R" }; },
  } }, { order: () => order, statement: () => evidence.statement });
  assert.deepEqual(policy.audit(evidence).problems, [{ reason: "inconsistent-authorization", operation: "A",
    expected: { label: "$é⇒é#live" }, actual: { label: "$é#live" } }]);
  assert.equal(policy.audit({ ...evidence, results: [], statement: { complete: false, entries: [] } }).status, "violated");
  await assert.rejects(guarded.Office.read({ text: entry.body.text }, ctx), { name: "EvidenceError", phase: "request" });
  evidence.statement.entries = [];
  await assert.rejects(guarded.Office.send(entry.body, ctx), { name: "EvidenceError", phase: "request" });
  assert.deepEqual(calls, []);
  order.values.label = entry.body.text = "$é⇒é#live";
  evidence.statement.entries = [entry];
  assert.equal(policy.audit(evidence).status, "matched");
  await guarded.Office.read({ text: entry.body.text }, ctx);
  assert.deepEqual(calls, ["read"]);
});

test("string equations must name independent string inputs and a request field", () => {
  const check = (concat: unknown) => defineOutcome({ ...composed, concat });
  for (const bad of [{}, { label: [] }, { other: ["ok"] }, { label: [7] }, { label: ["$receipt"] },
    { label: ["$values.label"] }, { label: ["$values.no"] }, { label: ["$values.review"] }]) {
    assert.throws(() => check(bad), TypeError);
  }
  assert.throws(() => check({ label: ["$args.id"] }), /Inconsistent authorization in example 1/);
});
