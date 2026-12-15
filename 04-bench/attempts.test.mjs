import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { project } from "./verify-program.mjs";

const restart = `module Restart
version 1
external API { send readonly fetch(timeout: Duration) -> Ok | TimedOut }
event { Restart }
states v1 { Waiting terminal Done }
machine Restart uses API {
  init() => { send API.fetch(timeout: 1s) enter Waiting }
  state Waiting {
    on Restart => { send API.fetch(timeout: 1s) enter Waiting }
    on API.fetch::Ok | API.fetch::TimedOut => enter Done
  }
}
contract { liveness settles: always (in Waiting ~> in Done) }`;

test("a stream of cancelled requests can wait forever despite successful replies", async t => {
  const { verify, build } = project(t);
  const { report } = verify(restart, null, "counterexample");
  assert.equal(report.claims[0].status, "violated");
  assert.ok(report.trace.some(s => s.event === "Restart"));
  assert.equal(report.weakFairness.filter(a => a.includes("API.fetch")).length, 2);

  const { restartMachine } = await build();
  let now = 97, sends = 0;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "race", nowMs: () => now });
  t.after(() => store.close());
  const runner = createRunner(restartMachine, store, {
    execEmit() {},
    async execSend() {
      now += 300;
      // A fresh input commits while the answer to the old attempt is in flight.
      if (++sends <= 100) assert.ok(runner.dispatch("one", { kind: "Restart" }).accepted);
      now += 10;
      return { tag: "Ok" };
    },
  });
  runner.create("one", {});
  for (let i = 0; i < 100; i++) {
    await runner.pump("one");
    assert.equal(runner.getState("one").state.tag, "Waiting");
  }
  assert.equal(sends, 100);
  const count = status => store.db.prepare("SELECT count(*) n FROM outbox WHERE status=?").get(status).n;
  assert.equal(count("Cancelled"), 100);
  assert.equal(count("Pending"), 1);
  assert.equal(count("Settled"), 0);
  await runner.pump("one");
  assert.equal(runner.getState("one").state.tag, "Done");
  assert.equal(count("Settled"), 1);
  assert.equal(sends, 101);
});

test("keeping a request or replacing it just once preserves default progress", t => {
  const { verify } = project(t);
  const kept = restart.replace("on Restart => { send API.fetch(timeout: 1s) enter Waiting }",
    "on Restart => stay Waiting");
  const once = restart.replace("Waiting terminal", "Waiting { count: Nat } terminal")
    .replace("enter Waiting }", "enter Waiting { count: 0 } }")
    .replace("state Waiting {", "state Waiting(s) {")
    .replace("on Restart =>", "on Restart => if s.count == 0")
    .replace("enter Waiting }", "enter Waiting { count: 1 } } else { stay Waiting(s) }");
  for (const source of [kept, once]) {
    const { report } = verify(source, null, "bounded");
    assert.equal(report.inputCoverage.progressChecks, 1);
  }
  // A stronger environmental promise over the reply handler is explicit.
  const promised = restart.replace("contract {", "contract { fair API.fetch::Ok");
  assert.equal(verify(promised, null, "bounded").report.assumptions[0].name, "fair API.fetch::Ok");
});

const pair = `module Pair
version 1
external API {
  send readonly a(timeout: Duration) -> TimedOut
  send readonly b(timeout: Duration) -> TimedOut
}
event { Restart }
states v1 { Waiting terminal Done }
machine Pair uses API {
  init() => { send API.a(timeout: 1s) send API.b(timeout: 1s) enter Waiting }
  state Waiting {
    on Restart => { send API.a(timeout: 1s) send API.b(timeout: 1s) enter Waiting }
    on API.a::TimedOut => { send API.b(timeout: 1s) enter Waiting }
    on API.b::TimedOut => enter Done
  }
}`;

test("parallel reentry interrupts both attempts and a reply can replace its sibling", t => {
  const { verify } = project(t);
  const live = "contract { liveness settles: always (pending(API.b) ~> is_terminal) }";
  const { report } = verify(pair, live, "counterexample");
  assert.ok(report.trace.some(s => s.event === "Restart"));
  const both = verify(pair, "contract { witness answered: seen(API.a::TimedOut) && seen(API.b::TimedOut) }", "bounded");
  assert.equal(both.report.inputCoverage.openGuards.length, 0);
  assert.deepEqual(both.report.witnesses[0].trace.map(s => s.event), ["init", "API.a::TimedOut", "API.b::TimedOut"]);
  const keepSibling = pair.replace("send API.a(timeout: 1s) send API.b(timeout: 1s) enter Waiting }\n    on",
    "enter Done }\n    on")
    .replace("on API.a::TimedOut => { send API.b(timeout: 1s) enter Waiting }",
      "on API.a::TimedOut => { send API.a(timeout: 1s) stay Waiting }");
  // A times out and retries without limit. B remains continuously eligible.
  verify(keepSibling, live, "bounded");
});
