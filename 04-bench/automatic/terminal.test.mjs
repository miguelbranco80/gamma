// The two application traces below are independent of the control graph. Both
// reached a terminal with old approvals and failed the next startup validation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SqliteGammaStore, NONE } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const cases = [
  {
    source: "exp2-payout/payout", binding: "payoutFlowMachine",
    args: { req: "r", amount: 100 }, early: { who: "bob", sig: "sig:r:bob", epoch: 1 },
    answers: [["Checks.run_budget", "Pass"], ["Checks.run_compliance", "Fail", "rejected"]],
    final: "Rejected",
  },
  {
    source: "exp1-scheduler/scheduler", binding: "taskSchedulerMachine",
    args: { taskId: "t", childId: "ch", safeWindowMs: NONE }, early: "bob",
    answers: [["ChildRuntime.run_child", "Failed", "cancelled"]], final: "Cancelled",
  },
];
for (const c of cases) test(c.source + " can restart after a deferred approval outlives its work", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-approval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = resolve(import.meta.dirname, "../" + c.source + ".gamma");
  const result = JSON.parse(execFileSync(gamma, ["verify", file, "--automatic", "--json"]));
  const approval = result.automatic.deferred.find(d => d.event === "Approve");
  assert.ok(approval.atTerminal.tags.includes(c.final));
  const output = join(dir, "machine.ts");
  execFileSync(gamma, ["build", file, output, "--local"]);
  const machine = (await import(pathToFileURL(output).href))[c.binding];
  const open = bootId => new SqliteGammaStore({ dbPath: join(dir, "store.db"), bootId, nowMs: () => 500 });
  const id = "instance";
  let store = open("first");
  const history = () => store.db.prepare("SELECT * FROM deferred_inbox ORDER BY seq").all();
  store.createInstance(machine, id, c.args);
  assert.equal(store.dispatchEvent(machine, id, { kind: "Approve", payload: c.early }).deferred, true);
  store.upgrade(machine);
  const pending = store.claimPendingOutbox(id, 500);
  for (const [op, tag, payload] of c.answers) {
    const { attemptId, claimGen } = pending.find(c => c.kind === op);
    assert.ok(store.dispatchEvent(machine, id, { kind: op + "::" + tag, payload, attemptId, claimGen }).accepted);
  }
  const saved = history();
  assert.equal(saved.length, 1);
  assert.equal(store.getState(id).state.tag, c.final);
  store.close();
  store = open("second");
  try {
    store.upgrade(machine);
    assert.equal(store.getState(id).state.tag, c.final);
    assert.deepEqual(history(), saved);
  } finally {
    store.close();
  }
});
