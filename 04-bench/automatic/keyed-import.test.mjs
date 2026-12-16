import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

test("a stay preserves a key through an imported record and aliases", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-imported-key-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "keys.gamma"), `module Keys
version 1
linear type Job { id: String, count: Nat }
fn choose(a: String, b: String) -> String { a }
fn subject(a: String, b: String) -> String { choose(a, b) }`);
  const file = join(dir, "trial.gamma");
  async function build(type, update, callee = "Keys.subject") {
    writeFileSync(file, `module Trial
version 1
use "./keys.gamma"
type Alias = Job
type Ticket = Alias
fn choose(a: String, b: String) -> String { b }
external Jobs { send readonly drain(id: String, timeout: Duration) -> Drained closes Job(id) | TimedOut }
event { Bump }
states v1 { Waiting(${type}) terminal Done }
machine Trial(id: String, other: String) uses Jobs {
  init() => {
    send Jobs.drain(${callee}(id, other), timeout: 1s)
    enter Waiting(Job { id: id, count: 0 })
  }
  state Waiting(j) {
    on Bump => { let n = j.count + 1 stay Waiting(j with { ${update} }) }
    ignore Jobs.drain::TimedOut
    on Jobs.drain::Drained => { close j enter Done }
  }
}`);
    return (await compile(gamma, file)).bindings.trialMachine;
  }
  for (const type of ["Job", "Ticket"]) {
    const machine = await build(type, "count: n");
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => 0 });
    t.after(() => store.close());
    store.createInstance(machine, "i", { id: "A", other: "B" });
    const [request] = store.claimPendingOutbox("i", 0, machine.protocol.command);
    assert.deepEqual(request.payload, { id: "A" });
    assert.deepEqual(store.dispatchEvent(machine, "i", { kind: "Bump" }).state.value, { id: "A", count: 1 });
    const { attemptId, claimGen } = request;
    assert.equal(store.dispatchEvent(machine, "i", { kind: "Jobs.drain::Drained", attemptId, claimGen }).state.tag, "Done");
    await assert.rejects(build(type, "count: n, id: other"), /E0211/);
    await assert.rejects(build(type, "count: n", "choose"), /E0211/);
  }
});
