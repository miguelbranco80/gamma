import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SqliteGammaStore } from "@gamma/runtime";

const dir = process.argv[2];
if (!dir) throw Error("Usage: node exercise.mjs NEW_DIR");
const gamma = process.env.GAMMA || resolve("compiler/bin/gamma");
const cases = JSON.parse(readFileSync(resolve(dir, "cases.json"), "utf8"));
assert.equal(cases.length, 16);

// Times in the examples are milliseconds relative to the directory answer.
const id = "ticket-7", start = 800_000;
const order = { parcel: "box-38", station: "Zürich-02" };
const slot = { ...order, bay: "C07", lease: "visit-913" };
const proof = { slot, slip: "opened/2185" };
const display = (label, detail = "") => ({ label, detail });
const locating = display("Locating"), ready = display("Scan", slot.bay);
const working = display("Working"), opened = display("Opened", proof.slip);
const expired = display("Expired"), cancelled = display("Cancelled");
const staff = display("Ask staff"), unavailable = display("Unavailable");

const scan = (at, view = working, bay = slot.bay) => ({ action: "scan", at, bay, view });
const cancel = (at, view = cancelled) => ({ action: "cancel", at, view });
const tick = (at, view) => ({ action: "pump", at, view });
const answer = (at, method, tag, value, view) =>
  ({ action: "pump", at, method, reply: value === undefined ? { tag } : { tag, value }, view });
const locate = (tag, value, view) => answer(0, "locate", tag, value, view);
const release = (tag, value, view) => answer(200, "release", tag, value, view);
const history = (tag, value, view) => answer(15_000, "history", tag, value, view);

function examples(windowMs = 60_000, queueEarly = false) {
  const assigned = locate("Assigned", slot, ready);
  const accept = [assigned, scan(100)];
  const lost = release("TimedOut", undefined, working);
  const recover = history("Found", proof, opened);
  const wrong = scan(28_000, ready, "C70");
  const last = windowMs - 1;
  const direct = answer(last, "release", "Released", proof, opened);
  const rows = [
    ["cancel-search", cancel(-500)],
    ["cancel-in-flight", { ...locate("Assigned", slot, cancelled), interrupt: true }],
    ["early-scan", scan(-500, locating), locate("Assigned", slot, queueEarly ? working : ready),
      ...(queueEarly ? [direct] : [])],
    ["missing", locate("Missing", undefined, unavailable)],
    ["directory-timeout", locate("TimedOut", undefined, staff)],
    ["cancel-offer", assigned, cancel(1)],
    ["idle", assigned, tick(last, ready), tick(windowMs, expired)],
    ["wrong-bay", assigned, wrong, tick(windowMs, expired)],
    ["last-ms", assigned, wrong, scan(last), direct],
    ["late-answer", assigned, scan(last), { ...direct, delayMs: 20 }],
    ["at-cutoff", assigned, scan(windowMs, expired)],
    ["late-scan", assigned, scan(windowMs + 1, expired)],
    ["late-worker", assigned, scan(last), tick(windowMs, expired)],
    ["75-seconds", assigned, scan(75_000, windowMs > 75_000 ? working : expired),
      ...(windowMs > 75_000 ? [direct] : [])],
    ["committed", ...accept, cancel(101, working), scan(102), release("Released", proof, opened)],
    ["refused", ...accept, release("Refused", undefined, unavailable)],
    ["lost-reply", ...accept, lost, recover],
    ["cancel-tracing", ...accept, lost, cancel(300, working), recover],
    ["lost-worker", ...accept, release("Abandon", undefined, working), recover],
    ["history-down", ...accept, lost, history("TimedOut", undefined, staff)],
    ["late-opening", ...accept, { ...lost, delayedWrite: true }, history("Absent", undefined, staff)],
  ];
  for (const [field, other] of Object.entries({ parcel: "box-83", station: "Zürich-20", bay: "", lease: "" })) {
    rows.push(["directory-" + field, locate("Assigned", { ...slot, [field]: other }, staff)]);
  }
  for (const [field, other] of Object.entries({ parcel: "box-83", station: "Zürich-20", bay: "C70", lease: "visit-912", slip: "" })) {
    const stale = field === "slip" ? { slot, slip: other } : { ...proof, slot: { ...slot, [field]: other } };
    rows.push(["direct-" + field, ...accept, release("Released", stale, staff)]);
    rows.push(["history-" + field, ...accept, lost, history("Found", stale, staff)]);
  }
  return rows;
}

async function run({ createPickup, pickupViews }, [, ...steps], windowMs) {
  let now = start - 1000;
  const db = new SqliteGammaStore({
    dbPath: ":memory:", bootId: "test", nowMs: () => now, leaseDurationMs: 5_000,
  });
  const calls = [], expected = [], views = [], openings = [];
  const abandon = Error("adapter lost after opening");
  let transport, delayed;
  const adapter = method => async (args, ctx) => {
    calls.push([method, args, ctx.safeUntilMs]);
    const reply = transport.reply ?? { tag: "Released", value: proof };
    if (transport.interrupt) client.cancel(id);
    now += transport.delayMs ?? 0;
    if (method === "release") {
      if (transport.delayedWrite) delayed = args.slot;
      else if (reply.tag !== "Refused") openings.push(args.slot);
      if (reply.tag === "Abandon") throw abandon;
    }
    return reply;
  };
  const client = createPickup({ db, externals: {
    Directory: { locate: adapter("locate") },
    Locker: { release: adapter("release"), history: adapter("history") },
  } });
  const view = () => pickupViews.v1(client.get(id).state);
  try {
    client.create(id, order);
    views.push(view());
    for (const step of steps) {
      now = start + step.at;
      if (step.method) expected.push([
        step.method, step.method === "locate" ? order : { slot },
        step.method === "release" ? start + windowMs : null,
      ]);
      if (step.action === "scan") client.scan(id, { bay: step.bay });
      if (step.action === "cancel") client.cancel(id);
      if (step.action === "pump") {
        transport = step;
        if (step.reply?.tag === "Abandon") await assert.rejects(client.runner.pump(id), e => e === abandon);
        else await client.runner.pump(id);
      }
      views.push(view());
    }
    if (delayed) {
      // The original request reaches the locker after an empty history read.
      openings.push(delayed);
      transport = {};
      await client.runner.pump(id);
      assert.deepEqual(openings, [slot], "only one opening even after delayed delivery");
    }
    const final = steps.at(-1).view;
    if (final === ready || final === working) assert.deepEqual(db.listActiveInstanceIds(), [id]);
    else {
      assert.equal(client.get(id).wake.kind, "Blocked");
      assert.deepEqual(db.listActiveInstanceIds(), []);
    }
    assert.deepEqual(calls, expected);
    assert.deepEqual(views, [locating, ...steps.map(step => step.view)]);
    assert(openings.length <= 1);
    if (final === opened) assert.deepEqual(openings, [slot]);
  } finally {
    await client.close();
    db.close();
  }
}

async function failures(app, windowMs = 60_000, queueEarly = false) {
  const failed = [];
  for (const row of examples(windowMs, queueEarly)) {
    try { await run(app, row, windowMs); }
    catch (error) {
      if (error.code !== "ERR_ASSERTION") throw error;
      if (process.env.VERBOSE) console.error(row[0], error.message);
      failed.push(row[0]);
    }
  }
  return failed;
}

// Compare the entire observed set. An unrelated failure cannot stand in for a lost example.
const mismatches = ["parcel", "station", "bay", "lease", "slip"];
const recovered = ["lost-reply", "cancel-tracing", "lost-worker"];
const traced = [...recovered, "history-down", "late-opening", ...mismatches.map(f => "history-" + f)];
const dispatched = ["last-ms", "late-answer", "late-worker", "committed", "refused",
  ...traced, ...mismatches.map(f => "direct-" + f)];
const differences = {
  p01: ["directory-station"],
  p03: dispatched,
  p04: ["early-scan"],
  p05: traced,
  p07: ["direct-lease", "history-lease"],
  p08: ["wrong-bay"],
  p10: ["cancel-tracing"],
  p11: [...dispatched, "idle", "wrong-bay", "at-cutoff", "late-scan", "75-seconds"],
  p12: ["at-cutoff"],
  p14: recovered,
  p15: ["late-opening"],
};

for (const { id, kind } of cases) {
  const source = resolve(dir, id + ".gamma"), output = resolve(dir, id + ".ts");
  execFileSync(gamma, ["check", source]);
  execFileSync(gamma, ["build", source, output, "--runtime-import", resolve("runtime/src/index.ts")]);
  const app = await import(pathToFileURL(output));
  const failed = await failures(app);
  console.log(id, kind, failed.length, "differences in", examples().length, "examples", ...failed);
  assert.deepEqual(failed.toSorted(), (differences[id] ?? []).toSorted(), id);
  assert.equal(failed.length === 0, kind === "baseline" || kind === "equivalent");
  if (id === "p04") assert.deepEqual(await failures(app, 60_000, true), []);
  if (id === "p11") assert.deepEqual(await failures(app, 90_000), []);
}
