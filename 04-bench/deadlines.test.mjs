import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { project } from "./verify-program.mjs";

const delivery = `module Delivery
version 1
external API { send readonly fetch(timeout: Duration, safe_until: Instant) -> Ok | TimedOut | Expired }
states v1 { Waiting terminal Done terminal Skipped }
machine Delivery uses API {
  init() => { send API.fetch(timeout: 1s, safe_until: now + 1s) enter Waiting }
  state Waiting {
    on API.fetch::Ok | API.fetch::TimedOut => enter Done
    on API.fetch::Expired => enter Skipped
  }
}
contract { liveness finishes: always (in Waiting ~> is_terminal) witness expired: in Skipped }`;

test("every automatic delivery has a matching reply in the remote interface", t => {
  const { verify } = project(t);
  const noCutoff = delivery.replace(", safe_until: Instant", "").replace(", safe_until: now + 1s", "");
  const missing = delivery.replace(" | Expired", "").replace("on API.fetch::Expired => enter Skipped", "");
  const payload = delivery.replace("readonly ", "").replace("| Expired", "| Expired | UncertainCrash(String)")
    .replace("on API.fetch::Expired", "on API.fetch::UncertainCrash => enter Done\n    on API.fetch::Expired");
  for (const [source, detail] of [
    [missing, "safe_until"], [noCutoff, "Expired"],
    [delivery.replace("| Expired", "| Expired(String)"), "::Expired"],
    [delivery.replace("| TimedOut", "| TimedOut(Int)"), "::TimedOut"],
    [payload, "::UncertainCrash"],
    [delivery.replace("timeout: Duration", "timeout: Bool"), "timeout"],
    [delivery.replace("safe_until: Instant", "safe_until: String"), "safe_until"],
  ]) {
    const { report } = verify(source, null, "invalid");
    assert.ok(report.diagnostics.some(d => d.line === 3 && d.code === "E0320" && d.message.includes(detail)), detail);
    assert.equal(report.distinctStates, null);
  }
  for (const value of ["0ms", "-1", "25d", "2147483647 + 1"]) {
    const { report } = verify(delivery.replace("timeout: 1s", "timeout: " + value), null, "invalid");
    assert.ok(report.diagnostics.some(d => d.code === "E0321" && d.line === 6), value);
  }
});

test("reopening a pending request at the exact cutoff delivers Expired and skips the adapter", async t => {
  const { verify, build, dir } = project(t);
  const { report } = verify(delivery, null, "bounded");
  assert.equal(report.witnesses[0].trace.at(-1).event, "API.fetch::Expired");
  const { deliveryMachine: m } = await build();
  for (const offset of [-1, 0, 1]) {
    let now = 97, calls = 0;
    const open = bootId => new SqliteGammaStore({ dbPath: join(dir, offset + ".db"), bootId, nowMs: () => now });
    const first = open("before");
    try { first.createInstance(m, "test", {}); } finally { first.close(); }
    now += 1000 + offset;
    const s = open("after");
    try {
      const r = createRunner(m, s, { execEmit() {}, async execSend() { calls++; return { tag: "Ok" }; } });
      const stats = await r.pump("test");
      assert.equal(r.getState("test").state.tag, offset < 0 ? "Done" : "Skipped");
      assert.equal(stats.intentsExpired, Number(offset >= 0));
      assert.equal(calls, Number(offset < 0));
      assert.equal((await r.pump("test")).intentsDispatched, 0);
    } finally { s.close(); }
  }
});
