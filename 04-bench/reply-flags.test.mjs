import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { project } from "./verify-program.mjs";

const event = "API.read::Answer";
const answer = "Answer(a) => if a.accepted { enter Yes } else { enter No }";
const machine = `module Decide
version 1
type Row { accepted: Bool, other: Bool, text: String }
external API { send readonly read(timeout: Duration) -> Answer(Row) | Alternative(Row) | TimedOut }
event { Cancel(Row) }
states v1 { Open { accepted: Bool } terminal Yes terminal No terminal Failed }
machine Decide uses API {
  init() => { send API.read(timeout: 1s) enter Open { accepted: false } }
  state Open(s) {
    on API.read::${answer}
    on API.read::Alternative | API.read::TimedOut => enter Failed
    on Cancel => enter Failed
  }
}
view v1 -> String { Open => "wait" Yes => "yes" No => "no" Failed => "failed" }
`;
const yes = `seen(${event} where accepted == true)`;
const no = `seen(${event} where accepted == false)`;
const policy = `contract {
  invariant accept: always (${yes} ==> view(v1) == "yes")
  invariant decline: always (${no} ==> view(v1) == "no")
  invariant partition: always (seen(${event}) ==> (${yes} || ${no}))
  liveness ready: always (${yes} ~> is_terminal)
  witness ok: ${yes} && is_terminal
  witness refused: ${no} && is_terminal
}`;

async function run({ decideMachine, decideViews }, accepted, other) {
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 3 });
  try {
    const worker = createRunner(decideMachine, store, {
      execEmit: assert.fail,
      async execSend() { return { tag: "Answer", value: { accepted, other, text: "ignored" } }; },
    });
    worker.create("id", {});
    await worker.pump("id");
    return decideViews.v1(worker.getState("id").state);
  } finally { store.close(); }
}

test("the selected reply bit determines the answer with aliases and Boolean operators", async t => {
  const { verify, build } = project(t);
  for (const handler of [
    answer, "Answer(a) => { let d = a let ok = !d.accepted if false == ok { enter Yes } else { enter No } }",
    answer.replace("a.accepted", "a.accepted != false"), answer.replace("a.accepted", "a.accepted && (true || !a.accepted)"),
  ]) {
    const { report } = verify(machine.replace(answer, handler), policy, "bounded");
    assert.deepEqual(report.projection.replyFlags, { [event]: "accepted" });
    assert.deepEqual(report.inputCoverage.openGuards, []);
    const client = await build();
    for (const accepted of [false, true]) {
      const w = report.witnesses.find(w => w.name === (accepted ? "Reach_ok" : "Reach_refused"));
      assert.deepEqual(w.trace[0].seenFlags, []);
      const end = w.trace.at(-1);
      assert.deepEqual(end.seenFlags, [`${event}.accepted=${accepted}`]);
      assert.deepEqual(end.replyFlag, { field: "accepted", value: accepted });
      assert.equal(end.views.v1, accepted ? "yes" : "no");
      for (const other of [false, true]) assert.equal(await run(client, accepted, other), end.views.v1);
    }
  }
});

test("both possible inputs survive a constant, reversed, omitted or unrelated condition", async t => {
  const { verify, build } = project(t);
  for (const guard of ["!a.accepted", "true", "s.accepted", "a.other", null]) {
    const code = guard ? machine.replace("if a.accepted", "if " + guard) : machine.replace(answer, "Answer => enter Yes");
    const { report } = verify(code, policy, "counterexample");
    const end = report.trace.at(-1);
    assert.equal(end.event, event);
    const accepted = end.seenFlags[0] === event + ".accepted=true";
    assert.notEqual(end.views.v1, accepted ? "yes" : "no");
    const client = await build();
    // A guard on untracked data may also have spurious abstract executions.
    const wrong = await run(client, true, false) !== "yes" || await run(client, false, true) !== "no";
    assert.ok(wrong, guard);
  }
});

test("seen remembers both values across retries and keeps grouped replies distinct", t => {
  const { verify } = project(t);
  const loop = machine.replace(answer, "Answer => { send API.read(timeout: 1s) stay Open(s) }");
  const { report } = verify(loop, `contract {
    invariant handled: always ((${yes} || ${no}) ==> seen(${event}))
    witness repeated: ${yes} && ${no}
  }`, "bounded");
  const steps = report.witnesses[0].trace;
  assert.deepEqual(steps.map(s => s.seenFlags.length), [0, 1, 2]);
  assert.equal(steps[0].replyFlag, undefined);
  assert.notEqual(steps[1].replyFlag.value, steps[2].replyFlag.value);
  assert.deepEqual(steps.at(-1).seenFlags, [event + ".accepted=false", event + ".accepted=true"]);
  const grouped = machine.replace(answer, "{Answer | Alternative} => enter Yes")
    .replace("API.read::Alternative | ", "");
  const alt = "seen(API.read::Alternative where other == true)";
  verify(grouped, `contract {
    invariant distinct: always (!(${alt} && ${yes}))
    witness first: ${yes}
    witness second: ${alt}
  }`, "bounded");
  const ignored = machine.replace("on API.read::" + answer, "ignore API.read::Answer");
  verify(ignored, `contract {
    invariant never: always (!${yes} && !${no} && !seen(${event}))
    witness retired: !pending(API.read) && !is_terminal
  }`, "bounded");
});

test("a reply observation must name one direct Bool on a declared reply", t => {
  const { verify } = project(t);
  for (const [formula, status, code] of [
    [yes.replace("accepted", "text"), "invalid", "E0711"],
    [no.replace("accepted", "typo"), "invalid", "E0711"],
    [yes.replace(event, "Cancel"), "invalid", "E0711"],
    [no.replace(event, "API.read::TimedOut"), "invalid", "E0711"],
    [yes + " || " + no.replace("accepted", "other"), "unverified", "E0824"],
  ]) {
    const { report } = verify(machine, `contract {\n  witness bad: ${formula}\n}`, status);
    assert.equal(report.diagnostics[0].code, code);
    assert.equal(report.diagnostics[0].line, 2);
    assert.match(report.diagnostics[0].file, /owner\.policy$/);
  }
});
