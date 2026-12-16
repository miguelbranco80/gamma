import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore, createRunner } from "../../runtime/src/index.ts";
import { invoke } from "./bare.mjs";
import { graph, readArchive } from "./bounds/archive.mjs";
import { certificates } from "./bounds/certificates.mjs";

const gamma = process.env.GAMMA ?? resolve(import.meta.dirname, "../../compiler/bin/gamma");

const batch = `module Batch
version 1
external Catalog { send readonly read(item: String, timeout: Duration) -> Found | TimedOut }
event { Stop }
states v1 { Starting BatchReading terminal Done }
machine Batch uses Catalog {
  init() => { send Catalog.read("start", timeout: 1s) enter Starting }
  state Starting {
    on Stop => enter Done
    on Catalog.read::TimedOut => enter Done
    on Catalog.read::Found => {
      send Catalog.read("A", timeout: 1s)
      send Catalog.read("B", timeout: 1s)
      send Catalog.read("C", timeout: 1s)
      enter BatchReading
    }
  }
  state BatchReading {
    on Stop => enter Done
    on Catalog.read::{Found | TimedOut} => stay BatchReading
  }
}`;

const wake = `module Wake
version 1
external Service { send readonly load(timeout: Duration) -> Ok | TimedOut }
event { Open }
states v1 { Waiting Ready Sent terminal Done }
machine Wake() uses Service {
  init() => enter Waiting
  state Waiting after 3ms => Bell { defer Bell on Open => enter Ready }
  state Ready {
    on Open => stay Ready
    on Bell => {
      send Service.load(timeout: 1s)
      send Service.load(timeout: 1s)
      enter Sent
    }
  }
  state Sent {
    ignore Open
    on Service.load::{Ok | TimedOut} => enter Done
  }
}`;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-later-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "program.gamma"), archive = join(dir, "model");
  function verify(source, ...flags) {
    writeFileSync(file, source);
    const p = invoke(dir, gamma, ["verify", file, ...flags, "--json"]);
    const report = JSON.parse(p.stdout);
    assert.equal(p.status, ["bounded", "analyzed"].includes(report.status) ? 0 : 1, p.stderr);
    return report;
  }
  return { file, archive, verify };
}

async function analyze(t, source) {
  const { file, archive, verify } = fixture(t);
  const report = verify(source, "--automatic", "--out", archive);
  assert.equal(report.status, "analyzed", JSON.stringify(report.diagnostics));
  const input = readArchive(archive), g = graph(input);
  const [count] = certificates(g, input.report);
  const checked = await crosscheck(gamma, file, archive);
  assert.equal(checked.status, "sampled", JSON.stringify(checked.disagreement));
  const { bindings } = await compile(gamma, file);
  const [request] = report.automatic.requests, [operation] = report.automatic.operations;
  return { bindings, g, input, count, request, operation, verify };
}

test("one initial read, then a wider batch drains in a different order from dispatch", async t => {
  const { bindings, g, input, count, request, operation, verify } = await analyze(t, batch);
  assert.equal(count.maxSends, 4);
  assert.equal(operation.maxPending, 3);
  assert.deepEqual(request.issueCounts, { Init: 1, Step_Starting_Catalog_read__Found: 3 });

  // Count SQLite attempts without consulting the graph or using a model trace.
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 0 });
  t.after(() => store.close());
  const calls = new Map();
  const runner = createRunner(bindings.batchMachine, store, {
    execSend({ attemptId }) {
      const call = Promise.withResolvers();
      calls.set(attemptId, call);
      return call.promise;
    },
  });
  const statuses = () => store.db.prepare("SELECT status FROM outbox ORDER BY attempt_id").all().map(r => r.status);
  runner.create("job", {});
  const first = runner.pump("job");
  await setImmediate();
  calls.get(1).resolve({ tag: "Found" });
  await first;
  assert.deepEqual(statuses(), ["Settled", "Pending", "Pending", "Pending"]);
  const second = runner.pump("job");
  await setImmediate();
  assert.equal(calls.size, count.maxSends);
  const pending = () => statuses().filter(s => s === "Dispatched").length;
  const sizes = [pending()];
  for (const id of [3, 2, 4]) {
    calls.get(id).resolve({ tag: "Found" });
    await setImmediate();
    sizes.push(pending());
  }
  await second;
  assert.deepEqual(sizes, [3, 2, 1, 0]);
  assert.equal(runner.getState("job").state.tag, "BatchReading");
  assert.deepEqual(g.vertices.filter(v => v.tag === "BatchReading").map(v => v.pending.length).sort(), sizes.reverse());

  // Re-create the original omission in the archive. A claimed maximum
  // cannot make up for an undeclared third slot.
  input.tla = input.tla.replace(', "Catalog.read#3"', "");
  assert.throws(() => graph(input), /unknown operation Catalog.read#3/);
  const contract = "\ncontract { invariant cap: always (sent(Catalog.read) <= 4) }";
  assert.equal(verify(batch + contract).status, "bounded");
  const bad = verify(batch + contract.replace("<= 4", "<= 3"));
  assert.equal(bad.status, "counterexample");
  assert.equal(bad.claims.find(c => c.status === "violated").name, "Inv_cap");
});

test("the first batch can be queued by replay of a deferred timer", async t => {
  const { bindings, count, request, operation } = await analyze(t, wake);
  assert.deepEqual(request.issueCounts, { Replay_Ready_Bell: 2 });
  assert.equal(count.maxSends, 2);
  assert.equal(operation.maxPending, 2);

  let now = 0;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => now });
  t.after(() => store.close());
  const runner = createRunner(bindings.wakeMachine, store, { execSend() { assert.fail("unexpected send"); } });
  runner.create("job", {});
  now = 3;
  assert.equal((await runner.pump("job")).timersFired, 1);
  const deferred = () => store.db.prepare("SELECT event_json FROM deferred_inbox").all().map(r => JSON.parse(r.event_json).kind);
  const rows = () => store.db.prepare("SELECT kind FROM outbox WHERE status = 'Pending'").all().map(r => r.kind);
  assert.deepEqual(deferred(), ["Bell"]);
  assert.deepEqual(rows(), []);
  runner.dispatch("job", { kind: "Open" });
  assert.deepEqual(deferred(), []);
  assert.equal(runner.getState("job").state.tag, "Sent");
  assert.deepEqual(rows(), ["Service.load", "Service.load"]);
});

test("later batches obey the same eligibility checks as initial batches", t => {
  const { verify } = fixture(t);
  for (const source of [
    batch.replace("send readonly", "send").replaceAll("Found | TimedOut", "Found | TimedOut | UncertainCrash")
      .replace("on Catalog.read::TimedOut", "on Catalog.read::{TimedOut | UncertainCrash}"),
    batch.replace("timeout: Duration", "timeout: Duration, safe_until: Instant")
      .replaceAll("timeout: 1s)", "timeout: 1s, safe_until: now + 1h)")
      .replaceAll("Found | TimedOut", "Found | TimedOut | Expired")
      .replace("on Catalog.read::TimedOut", "on Catalog.read::{TimedOut | Expired}"),
    batch.replace("TimedOut => enter Done", 'TimedOut => { send Catalog.read("again", timeout: 1s) stay Starting }'),
  ]) {
    const report = verify(source, "--automatic");
    assert.equal(report.status, "unverified", JSON.stringify(report.diagnostics));
    assert.equal(report.distinctStates, null);
    assert.deepEqual(report.diagnostics.map(d => d.code), ["E0804"]);
  }
});
