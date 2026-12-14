import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mock } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { drive } from "./host.mjs";
import { compare } from "./eligibility.mjs";
import { missRelease, relink, silentPayout } from "./prototype.mjs";

const here = import.meta.dirname;
const gamma = resolve(here, "../../../compiler/bin/gamma");
const tmp = mkdtempSync(join(tmpdir(), "gamma-drive-"));
const id = "one";
const read = path => readFileSync(resolve(here, path), "utf8");
async function build(name, code) {
  const file = join(tmp, name + ".gamma");
  const ts = join(tmp, name + ".ts");
  writeFileSync(file, code);
  execFileSync(gamma, ["build", file, ts, "--local"]);
  return { original: await import(ts), candidate: await relink(ts) };
}

function setup(create, mode, externals, args = {}, leaseDurationMs = 200) {
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const errors = [];
  const host = drive(create, { db: ":memory:", externals, leaseDurationMs,
    onPumpError: e => errors.push(e.message) }, mode, id);
  host.client.create(id, args);
  const snapshot = () => host.client.get(id);
  async function tick(ms) { mock.timers.tick(ms); await turn(); }
  async function close() {
    try { await host.close(); }
    finally { mock.timers.reset(); }
  }
  return { ...host, errors, tick, snapshot, close };
}

async function deadline(create, mode, at) {
  const reply = Promise.withResolvers();
  const d = setup(create, mode, { Api: { fetch: () => reply.promise } });
  try {
    d.start();
    await turn();
    assert.equal(d.snapshot().wake.dueAtMs, 1030);
    await d.tick(at);
    const before = d.snapshot();
    reply.resolve({ tag: "Ready" });
    await turn();
    assert.deepEqual(d.errors, []);
    return [before.state.tag, before.wake.kind, d.snapshot().state.tag];
  } finally { reply.resolve({ tag: "Ready" }); await d.close(); }
}

async function interrupted(create, mode, begin) {
  const ledger = [];
  const tools = {
    async begin() {
      if (begin) throw Error("begin failed");
      return { tag: "Saved" };
    },
    async review() { return { tag: "Checked", value: { first: "ONE", second: "TWO" } }; },
    async finish({ text }) { ledger.push(text); throw Error("reply lost"); },
    async receipt({ text }) { return { tag: ledger.includes(text) ? "Found" : "Missing" }; },
  };
  const d = setup(create, mode, { Tools: tools }, { id });
  try {
    if (!begin) {
      await d.client.runner.pumpUntilQuiescent(id);
      d.client.approve(id);
      await d.tick(30);
    }
    d.start();
    await turn();
    assert.deepEqual(d.errors, [begin ? "begin failed" : "reply lost"]);
    assert.equal(d.snapshot().wake.dueAtMs, Date.now() + 200);
    await d.tick(199);
    assert.equal(d.snapshot().wake.kind, "DueAt");
    await d.tick(1);
    const before = d.snapshot();
    if (before.wake.kind === "RunnableNow") {
      assert.equal(before.wake.reason, "abandoned_dispatched");
      if (mode === "missed-release") {
        await d.tick(799);
        assert.equal(d.snapshot().state.tag, before.state.tag);
        await d.tick(1); // separate retry for the failed round at 1000 ms
      } else {
        await d.client.runner.pump(id);
      }
    }
    assert.deepEqual(ledger, begin ? [] : ["after:ONE,TWO"]);
    assert.equal(d.snapshot().state.tag, begin ? "NeedsReview" : "Done");
    return before.state.tag;
  } finally { await d.close(); }
}

// Compare the Payout worker model's normal, fallback and silent cases
// against the same generated client linked to three real runtime variants.
async function rejection(create, mode) {
  const calls = [], ledger = [];
  const Bank = {
    async pay({ id, cents }) {
      calls.push(["pay", id, cents]);
      ledger.push({ id, cents, receipt: "receipt" });
      throw Error("lost reply");
    },
    async lookup({ id }) {
      calls.push(["lookup", id]);
      const payment = ledger.find(entry => entry.id === id);
      return payment ? { tag: "Found", value: payment.receipt } : { tag: "Missing" };
    },
  };
  const d = setup(create, "managed", { Bank }, { id, cents: 4200 });
  try {
    d.start();
    await turn();
    assert.deepEqual(d.errors, ["lost reply"]);
    const at = mode === "normal" ? 200 : mode === "fallback" ? 1000 : Infinity;
    let elapsed = 0;
    for (const ms of [199, 200, 999, 1000, 5000]) {
      await d.tick(ms - elapsed);
      elapsed = ms;
      const { state, wake } = d.snapshot();
      assert.equal(state.tag, ms >= at ? "Paid" : "Paying");
      assert.equal(wake.kind, ms >= at ? "Blocked" : ms < 200 ? "DueAt" : "RunnableNow");
      assert.equal(calls.length, ms >= at ? 2 : 1);
    }
    if (mode === "silent") {
      await d.client.runner.pump(id);
      assert.equal(d.snapshot().state.tag, "Paid");
    }
    assert.deepEqual(calls, [["pay", id, 4200], ["lookup", id]]);
    assert.deepEqual(ledger, [{ id, cents: 4200, receipt: "receipt" }]);
    assert.deepEqual(d.errors, ["lost reply"]);
    console.log("Payout", mode, Number.isFinite(at) ? "recovered at " + at + "ms" : "needed a manual sweep at 5000ms");
  } finally { await d.close(); }
}

// A claim lease and an adapter deadline are two independent clocks.
async function slowWrite(create, mode, lease) {
  const gate = Promise.withResolvers();
  const ledger = [];
  const d = setup(create, mode, { Tools: {
    async begin() { return { tag: "Saved" }; },
    async review() { return { tag: "Checked", value: { first: "ONE", second: "TWO" } }; },
    async finish({ text }) { await gate.promise; ledger.push(text); return { tag: "Saved" }; },
    async receipt({ text }) { return { tag: ledger.includes(text) ? "Found" : "Missing" }; },
  } }, { id }, lease);
  try {
    await d.client.runner.pumpUntilQuiescent(id);
    d.client.approve(id);
    await d.tick(30);
    d.start();
    await turn();
    await d.tick(200);
    const before = d.snapshot().state.tag;
    assert.deepEqual(ledger, []);
    gate.resolve();
    await turn();
    assert.deepEqual(ledger, ["after:ONE,TWO"]);
    return [before, d.snapshot().state.tag];
  } finally { gate.resolve(); await d.close(); }
}

async function parallel(create, mode) {
  const slow = Promise.withResolvers();
  const fast = Promise.withResolvers();
  let calls = 0;
  const d = setup(create, mode, { Api: {
    slow: () => slow.promise, fast: () => fast.promise,
    async next() { calls++; return { tag: "Ready" }; },
  } });
  try {
    d.start();
    await turn();
    fast.resolve({ tag: "Ready" });
    await turn();
    const before = d.snapshot();
    if (before.state.tag === "Waiting") assert.equal(before.wake.reason, "pending_outbox");
    slow.resolve({ tag: "Ready" });
    await turn();
    assert.equal(d.snapshot().state.tag, "Done");
    assert.equal(calls, 1);
    assert.deepEqual(d.errors, []);
    return before.state.tag;
  } finally { slow.resolve({ tag: "Ready" }); fast.resolve({ tag: "Ready" }); await d.close(); }
}

// All release orders, including a response already available when Next starts.
// Cross the short claim lease while the two initial calls are still live.
function orders(xs) {
  return xs.length ? xs.flatMap(x => orders(xs.filter(y => y !== x)).map(t => [x, ...t])) : [[]];
}
async function releaseOrder(create, order) {
  const gates = { slow: Promise.withResolvers(), fast: Promise.withResolvers(), next: Promise.withResolvers() };
  const calls = [];
  const Api = Object.fromEntries(Object.entries(gates).map(([key, gate]) => [
    key, () => { calls.push(key); return gate.promise; },
  ]));
  const d = setup(create, "managed", { Api }, {}, 10);
  try {
    d.start();
    await turn();
    await d.tick(10);
    const prefix = [];
    for (const event of order) {
      if (event === "alarm") await d.tick(20);
      else { gates[event].resolve({ tag: "Ready" }); await turn(); }
      prefix.push(event);
      const alarm = prefix.indexOf("alarm");
      const active = alarm < 0 ? prefix : prefix.slice(0, alarm);
      const done = active.includes("fast") && active.includes("next");
      assert.equal(d.snapshot().state.tag, done ? "Done" : alarm < 0 ? "Waiting" : "Failed", prefix.join(","));
      assert.deepEqual(calls, active.includes("fast") ? ["slow", "fast", "next"] : ["slow", "fast"]);
    }
    assert.deepEqual(d.errors, []);
    assert.equal(d.snapshot().wake.kind, "Blocked");
  } finally {
    for (const gate of Object.values(gates)) gate.resolve({ tag: "Ready" });
    await d.close();
  }
}

try {
  const source = read("deadline.gamma");
  missRelease(tmp);
  const deadlineCode = await build("deadline", source);
  const guardedSource = source
    .replace("  Waiting\n", "  Waiting(Instant)\n")
    .replace("enter Waiting", "enter Waiting(now + 30ms)")
    .replace("state Waiting after", "state Waiting(limit) after")
    .replace("enter Received", "if now >= limit { enter Expired } else { enter Received }");
  const guarded = await build("guarded", guardedSource);
  const strict = await build("strict", guardedSource.replace("now >= limit", "now > limit"));
  // Withhold the host alarm to exercise the application cutoff independently.
  assert.deepEqual(await deadline(strict.original.createDeadline, "commits-only", 30),
    ["Waiting", "RunnableNow", "Received"]);
  const payout = await build("payout", read("../../exp2-payout/intro/payout.gamma"));
  await rejection(payout.original.createPayout, "normal");
  await rejection(payout.candidate.createPayout, "fallback");
  await rejection(await silentPayout(tmp), "silent");
  const proposal = await build("proposal", read("../proposal.gamma"));
  const parallelCode = await build("parallel", read("parallel.gamma"));
  for (const mode of ["managed", "commits-only", "claims-only", "both", "missed-release"]) {
    const version = mode === "missed-release" ? "candidate" : "original";
    const { createDeadline } = deadlineCode[version];
    const { createProposal } = proposal[version];
    const { createParallel } = parallelCode[version];
    const early = await deadline(createDeadline, mode, 29);
    assert.deepEqual(early, ["Waiting", "DueAt", "Received"]);
    const late = await deadline(createDeadline, mode, 30);
    const guard = await deadline(guarded[version].createDeadline, mode, 30);
    const begin = await interrupted(createProposal, mode, true);
    const final = await interrupted(createProposal, mode, false);
    const sibling = await parallel(createParallel, mode);
    const short = await slowWrite(createProposal, mode, 200);
    const long = await slowWrite(createProposal, mode, 6000);
    assert.deepEqual(long, ["Recording", "Done"]);
    console.log(mode, "timer", late[0], "→", late[2], "guard", guard[0], "→", guard[2],
      "begin", begin, "final", final, "sibling", sibling, "slow write", short.join(" → "));
    const timer = mode === "commits-only"
      ? ["Waiting", "RunnableNow", "Received"] : ["Expired", "Blocked", "Expired"];
    assert.deepEqual(late, timer);
    assert.deepEqual(await deadline(createDeadline, mode, 31), timer);
    assert.deepEqual(await deadline(guarded[version].createDeadline, mode, 29), early);
    assert.deepEqual(await deadline(guarded[version].createDeadline, mode, 31), guard);
    assert.deepEqual(guard, [timer[0], timer[1], "Expired"]);
    // The production scheduler observes the call ending on rejection.
    // The fallback retry comes later. The three test hosts need a manual pump.
    assert.equal(begin, mode === "managed" ? "NeedsReview" : "Starting");
    assert.equal(final, mode === "managed" ? "Done" : "Recording");
    assert.equal(sibling, mode === "claims-only" ? "Waiting" : "Done");
    assert.deepEqual(short, ["Recording", "Done"]);
  }
  const timed = await build("timed", read("parallel.gamma")
    .replace("state Waiting {", "state Waiting after 30ms => Alarm {\n    on Alarm => { enter Failed }"));
  const cases = orders(["slow", "fast", "next", "alarm"]);
  assert.equal(cases.length, 24);
  for (const order of cases) await releaseOrder(timed.original.createParallel, order);
  console.log("checked", cases.length, "orders of three replies and one timer");
  await compare(tmp);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
