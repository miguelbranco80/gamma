import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { SqliteGammaStore, createRunner, type MachineDefinition } from "@gamma/runtime";

const root = path.resolve(import.meta.dirname, "../../..");
const source = fs.readFileSync(path.join(import.meta.dirname, "fixtures/transfer.gamma"), "utf8");
function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-task-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"));
  const file = path.join(dir, "transfer.gamma");
  const ts = path.join(dir, "transfer.ts");
  const dbPath = path.join(dir, "jobs.sqlite");
  function gamma(code: string, command = "check", ...args: string[]) {
    fs.writeFileSync(file, code);
    return spawnSync(path.join(root, "compiler/bin/gamma"), [command, file, ...args], { encoding: "utf8" });
  }
  return { dir, ts, dbPath, gamma };
}

test("a saved approval survives a lost bank acknowledgment, a retry and two restarts", async t => {
  const { dir, ts, dbPath, gamma } = fixture(t);
  const gen = gamma(source, "build", ts);
  assert.equal(gen.status, 0, gen.stderr);
  const typed = spawnSync(path.join(root, "node_modules/.bin/tsc"), [
    "--noEmit", "--strict", "--target", "ES2023", "--module", "NodeNext", "--allowImportingTsExtensions",
    "--types", "node", "--skipLibCheck", ts,
  ], { cwd: dir, encoding: "utf8" });
  assert.equal(typed.status, 0, typed.stdout + typed.stderr);
  const { transferMachine }: { transferMachine: MachineDefinition<{ tag: string }, { id: string; gross: number }> } =
    await import(pathToFileURL(ts).href);
  const calls: string[] = [];
  function open(bootId: string) {
    const store = new SqliteGammaStore({ dbPath, bootId, nowMs: () => 100 });
    return createRunner(transferMachine, store, {
      execEmit() { assert.fail("no notifications"); },
      async execSend(c) {
        calls.push(c.kind);
        if (c.kind === "Bank.approve") return { tag: "Approved", value: "authorization-A" };
        if (c.kind === "Bank.pay") {
          assert.deepEqual(c.payload, { id: "A", cents: 9901, proof: "authorization-A" });
          throw new Error("posted but acknowledgment lost");
        }
        assert.equal(c.kind, "Bank.lookup");
        assert.deepEqual(c.payload, { id: "A" });
        return bootId === "b" ? { tag: "TimedOut" } : { tag: "Found", value: "receipt-A" };
      },
    });
  }
  const a = open("a");
  try {
    a.create("A", { id: "A", gross: 10001 });
    await a.pump("A");
    assert.equal(a.getState("A")?.state.tag, "Paying");
    await assert.rejects(a.pump("A"), /acknowledgment lost/);
  } finally { a.store.close(); }
  const b = open("b");
  try {
    assert.equal((await b.pump("A")).abandonedRecovered, 1);
    assert.deepEqual(b.getState("A")?.state, { tag: "Looking", value: { proof: "authorization-A" } });
    b.dispatch("A", { kind: "Cancel" });
    assert.equal(b.getState("A")?.state.tag, "Looking");
  } finally { b.store.close(); }
  const c = open("c");
  try {
    await c.pumpUntilQuiescent("A");
    assert.deepEqual(c.getState("A")?.state,
      { tag: "Returned", value: { tag: "Paid", value: { proof: "authorization-A", receipt: "receipt-A" } } });
    c.create("B", { id: "B", gross: 10001 });
    assert.deepEqual(c.dispatch("B", { kind: "Cancel" }).state, { tag: "Returned", value: { tag: "Cancelled" } });
    await c.pumpUntilQuiescent("B");
    assert.deepEqual(calls, ["Bank.approve", "Bank.pay", "Bank.lookup", "Bank.lookup"]);
  } finally { c.store.close(); }
});

test("missing replies, unsafe retries, ambiguous labels and incorrect result types fail at source", t => {
  const { gamma } = fixture(t);
  for (const [mutant, message] of [
    [source.replace("TimedOut | UncertainCrash =>", "TimedOut =>"), /E0602.*UncertainCrash/],
    [source.replace("Posted(r) => resume r", "Posted(r) => retry"), /retry requires a readonly/],
    [source.replace("as Looking", "as Paying"), /duplicate task checkpoint/],
    [source.replace("Found(r) => resume r", "Found(r) => resume 99"), /E0110.*receipt/],
    [source.replace("TimedOut => retry", 'TimedOut => resume "fabricated"'), /inconclusive reply/],
    [source.replace("ignore Cancel", "on Cancel => return Cancelled"), /caller interruption/],
    [source.replace("version 1", "version 2"), /E0401.*prior/],
    [source.replace("as Paying", "as Returned"), /duplicate task checkpoint/],
    [source.replace("Found(r) => resume r", "Found(r) => resume r\n      Found(p) => resume p"), /duplicate task arm/],
    [source.replace("let receipt: String", "let receipt: Unknown"), /Unknown/],
  ] as const) {
    assert.notEqual(mutant, source);
    const result = gamma(mutant);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
  }
  const explained = gamma(source, "explain", "Paying");
  assert.match(explained.stdout, /task Transfer[\s\S]*UncertainCrash[\s\S]*send readonly Bank.lookup[\s\S]*enter Looking/);
});
