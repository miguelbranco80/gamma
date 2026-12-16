import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SqliteGammaStore } from "@gamma/runtime";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-service-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function inspect(t, source, protocol) {
  const dir = scratch(t);
  writeFileSync(join(dir, "app.gamma"), source);
  if (protocol) writeFileSync(join(dir, "protocol.gamma"), stripped(protocol));
  const v = invoke(dir, gamma, ["verify", "app.gamma", "--automatic", "--json"]);
  assert.equal(v.status, 0, v.stdout + v.stderr);
  const r = JSON.parse(v.stdout);
  assert.equal(r.status, "analyzed");
  assert.equal(r.automatic.omittedContractItems, 0);
  assert.deepEqual(r.claims, []);
  const p = r.automatic.conditionalProgress;
  assert.equal(p.allSnapshotsHaveFairContinuation, true);
  return { ...p, baseline: r.automatic.fairActiveLoopWithoutNewCallers, waits: r.automatic.callerWaits };
}

function loop(result) {
  const w = result.activeLoopWithBoth;
  assert.equal(result.oneMinimalSetToEndActiveWork, null);
  assert.equal(w.trace.at(-1).state, w.trace[w.cycleStart].state);
  return w.trace.slice(w.cycleStart + 1).map(p => p.event);
}

const wait = `module Check
version 1
external Api { send readonly read(timeout: Duration) -> Ready | TimedOut }
states v1 { Waiting terminal Done }
machine Check uses Api {
  init() => { send Api.read(timeout: 1s) enter Waiting }
  state Waiting {
    on Api.read::Ready => enter Done
    on Api.read::TimedOut => { send Api.read(timeout: 1s) stay Waiting }
  }
}`;

test("only the additional hypothesis excludes endless timeout and crash recovery", t => {
  const write = wait.replace("send readonly", "send")
    .replace("Ready | TimedOut", "Ready | TimedOut | UncertainCrash")
    .replace("on Api.read::TimedOut", "on Api.read::{TimedOut | UncertainCrash}");
  const p = inspect(t, write);
  assert.ok(p.baseline);
  assert.deepEqual(p.lossEvents, ["Api.read::TimedOut", "Api.read::UncertainCrash"]);
  assert.deepEqual(p.adapterEvents, ["Api.read::Ready"]);
  assert.deepEqual(p.oneMinimalSetToEndActiveWork, ["Api.read"]);
  assert.equal(p.activeLoopWithRemoteOnly, false);
  assert.equal(p.activeLoopWithLocalOnly, true);
  assert.equal(p.activeLoopWithBoth, null);
  const changed = inspect(t, write.replace("Ready |", "Ready | Busy |")
    .replace("{TimedOut |", "{Busy | TimedOut |"));
  assert.deepEqual([...new Set(loop(changed))], ["Api.read::Busy"]);
});

test("no invented adapter replies for an operation declaring only runner losses", t => {
  const p = inspect(t, wait.replace("Ready | ", "").replace("on Api.read::Ready => enter Done", ""));
  assert.deepEqual(p.remoteRoutes, []);
  assert.deepEqual(p.noAdapterReply, ["Api.read"]);
  assert.ok(loop(p).includes("Api.read::TimedOut"));
});

test("timers that replace a request and pre-dispatch expiry expose no recurring service opportunity", t => {
  const timer = wait.replace("state Waiting {", "state Waiting after 30ms => Alarm {")
    .replace("on Api.read::TimedOut", "on Api.read::TimedOut => enter Done\n    on Alarm")
    .replace("stay Waiting", "enter Waiting");
  assert.deepEqual([...new Set(loop(inspect(t, timer)))], ["Alarm"]);
  const expiry = wait.replace("timeout: Duration", "timeout: Duration, safe_until: Instant")
    .replaceAll("timeout: 1s", "timeout: 1s, safe_until: now")
    .replace("Ready |", "Ready | Expired |")
    .replace("on Api.read::TimedOut", "on Api.read::TimedOut => enter Done\n    on Api.read::Expired");
  const e = inspect(t, expiry);
  assert.deepEqual(e.lossEvents, ["Api.read::TimedOut"]);
  assert.deepEqual(e.adapterEvents, ["Api.read::Ready"]);
  assert.deepEqual([...new Set(loop(e))], ["Api.read::Expired"]);
});

test("a different lane's real reply cannot discharge this route's recurring losses", t => {
  const lanes = `module Lanes
version 1
external Api { send readonly read(timeout: Duration) -> Ready | TimedOut lanes(left, right) }
states v1 { Left Right terminal Done }
machine Lanes uses Api {
  init() => { send Api.read.left(timeout: 1s) enter Left }
  state Left {
    on Api.read.left::Ready => enter Done
    on Api.read.left::TimedOut => { send Api.read.right(timeout: 1s) enter Right }
  }
  state Right {
    on Api.read.right::Ready => { send Api.read.left(timeout: 1s) enter Left }
    on Api.read.right::TimedOut => enter Done
  }
}`;
  const p = inspect(t, lanes);
  assert.ok(p.baseline);
  assert.deepEqual(p.oneMinimalSetToEndActiveWork, ["Api.read.left"]);
  const reversed = inspect(t, lanes.replaceAll("left", "temp").replaceAll("right", "left").replaceAll("temp", "right"));
  assert.deepEqual(reversed.oneMinimalSetToEndActiveWork, ["Api.read.right"]);
  // Merge both roles into one route. A real answer in Right can now
  // alternate with a loss in Left. The promise has no per-input identity.
  const merged = lanes.replace(" lanes(left, right)", "").replaceAll(".left", "").replaceAll(".right", "");
  assert.deepEqual([...new Set(loop(inspect(t, merged)))].sort(), ["Api.read::Ready", "Api.read::TimedOut"]);
});

test("an ignored answer can end active work in an idle, nonterminal state", t => {
  const p = inspect(t, wait.replace("states v1", "event { Stop }\nstates v1")
    .replace("on Api.read::Ready => enter Done", "ignore Api.read::Ready\n    on Stop => enter Done"));
  assert.deepEqual(p.waits, ["Waiting"]);
  assert.ok(p.baseline);
  assert.deepEqual(p.oneMinimalSetToEndActiveWork, ["Api.read"]);
});

test("readonly recovery resets a request, so a declared UncertainCrash payload comes from the adapter", t => {
  const p = inspect(t, wait.replace("Ready |", "UncertainCrash(String) |")
    .replace("on Api.read::Ready", "on Api.read::UncertainCrash"));
  assert.deepEqual(p.lossEvents, ["Api.read::TimedOut"]);
  assert.deepEqual(p.adapterEvents, ["Api.read::UncertainCrash"]);
});

test("a local answer at a waiting checkpoint is an independent assumption", t => {
  const dir = "04-bench/exp5-publish/";
  const p = inspect(t, stripped(dir + "publish.gamma"), dir + "protocol.gamma");
  assert.deepEqual(p.localCalls, ["Catalog.publish"]);
  assert.equal(p.activeLoopWithRemoteOnly, true);
  assert.equal(p.activeLoopWithLocalOnly, true);
  assert.equal(p.activeLoopWithBoth, null);
  assert.deepEqual(p.oneMinimalSetToEndActiveWork, ["Catalog.publish", "Objects.inspect"]);
});

test("NotFound is a reply. The payout can keep asking its bank indefinitely", t => {
  const dir = "04-bench/exp4-payments/";
  const code = stripped(dir + "payout.gamma");
  const protocol = dir + "protocol.gamma";
  const p = inspect(t, code, protocol);
  assert.deepEqual([...new Set(loop(p))], ["Bank.lookup::NotFound"]);
  // Deliberately settle on absence just to change the progress property.
  // This does not establish a safe payment decision.
  const changed = inspect(t, code.replace("NotFound | TimedOut => retry",
    "NotFound => return Declined\n      TimedOut => retry"), protocol);
  assert.deepEqual(changed.oneMinimalSetToEndActiveWork, ["Approvals.check", "Bank.lookup", "Ledger.record"]);
});

test("SQLite repeats two reported loops 100 times each, then finishes on changed evidence", async t => {
  const dir = scratch(t);
  const source = "04-bench/exp4-payments/";
  writeFileSync(join(dir, "protocol.gamma"), stripped(source + "protocol.gamma"));
  async function build(name) {
    writeFileSync(join(dir, name + ".gamma"), stripped(source + name + ".gamma"));
    const p = invoke(dir, gamma, ["build", name + ".gamma", name + ".ts",
      "--runtime-import", import.meta.resolve("@gamma/runtime")]);
    assert.equal(p.status, 0, p.stderr);
    return import(pathToFileURL(join(dir, name + ".ts")).href);
  }
  const { payoutMachine, createPayout } = await build("payout");
  const { writerMachine, createWriter } = await build("writer");
  let posts = 0, reads = 0, receipts = 0;
  const externals = {
    Approvals: { check: () => ({ tag: "Granted", value: "permit" }) },
    Bank: {
      post() { posts++; return { tag: "TimedOut" }; },
      lookup: () => ++reads <= 100 ? { tag: "NotFound" } : { tag: "Found", value: "posting" },
    },
    Storage: {
      write: () => ({ tag: "Submitted" }),
      watch: () => ({ tag: "Confirmed", value: {
        operation: ++receipts <= 100 ? "other" : "one", entry: "entry", posting: "posting",
      } }),
    },
  };
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test" });
  const queue = db.linkWriter(payoutMachine, writerMachine, (item, answer) =>
    item.payment.operation === answer.operation && item.posting === answer.posting);
  const payout = createPayout({ db, externals });
  const writer = createWriter({ db, externals });
  t.after(async () => { await Promise.all([payout.close(), writer.close()]); db.close(); });
  payout.create("one", { operation: "one", payee: "Ann", currency: "CHF", gross: 10001 });
  await payout.runner.pump("one");
  await payout.runner.pump("one");
  for (let i = 0; i < 100; i++) {
    await payout.runner.pump("one");
    assert.equal(payout.get("one").state.tag, "Looking");
  }
  await payout.runner.pump("one");
  const batch = queue.flush();
  await writer.runner.pump(batch);
  for (let i = 0; i < 100; i++) {
    await writer.runner.pump(batch);
    assert.equal(writer.get(batch).state.tag, "Watching");
    assert.equal(payout.get("one").state.tag, "Recording");
  }
  await writer.runner.pump(batch);
  assert.equal(writer.get(batch).state.tag, "Complete");
  assert.equal(payout.get("one").state.value.tag, "Paid");
  assert.deepEqual([posts, reads, receipts], [1, 101, 101]);
});
