import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";

const root = resolve(import.meta.dirname, "../../../..");
const gamma = process.env.GAMMA || join(root, "compiler/bin/gamma");
const slot = { parcel: "box-38", station: "Zürich-02", bay: "C07", lease: "visit-913" };

// Select the actual read answer on the delayed-write path. Only this pickup
// adapter decides to use that answer for a missing lease in its own database.
function readAnswer(source, out) {
  execFileSync(gamma, ["review", source, "--recover", "--out", out]);
  const { recovery } = JSON.parse(readFileSync(join(out, "report.json"), "utf8")).evidence;
  const sample = recovery.cases.find(c => c.cut === "before-write" && c.kind === "Locker.release");
  const path = sample.recovery.outcomes.find(o => o.delayedOriginal && o.state.tag === "Opened");
  const { readStep, nextWriteStep, recordsAtRead, recordsAfterArrival } = path.delayedOriginal;
  const query = path.trace[readStep], retry = path.trace[nextWriteStep];
  assert.deepEqual(recordsAtRead, []);
  assert.deepEqual(recordsAfterArrival.map(r => [r.ordinary, r.idempotent]), [[2, 1]]);
  assert.equal(query.send, "Locker.history");
  assert.equal(retry.send, sample.kind);
  assert.deepEqual(query.payload, sample.interrupted.payload);
  assert.deepEqual(retry.payload, sample.interrupted.payload);
  assert.deepEqual(Object.keys(query.reply), ["tag"]);
  return query.reply;
}

// Here the first release times out instead of losing its worker. The adapter
// can still deliver the original message after the kiosk shows a final answer.
async function run(app, miss, { scan = 100, wait = 0, unique, early, cancel, wrongKey }) {
  let now = 0, held;
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE openings(lease TEXT, slot TEXT, slip TEXT)");
  if (unique) db.exec("CREATE UNIQUE INDEX once_per_lease ON openings(lease)");
  const save = (s, slip) => db.prepare("INSERT OR IGNORE INTO openings VALUES (?,?,?)")
    .run(s.lease, JSON.stringify(s), slip);
  const slips = () => db.prepare("SELECT slip FROM openings WHERE lease=? ORDER BY rowid")
    .all(slot.lease).map(r => r.slip);
  save({ ...slot, lease: "previous" }, "unrelated");

  const calls = [];
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => now });
  const runner = createRunner(app.pickupMachine, store, { execSend(claim) {
    assert.ok(store.ownsClaim(claim));
    const { kind, payload, attemptId, safeUntilMs } = claim;
    calls.push([kind, attemptId, now, safeUntilMs]);
    if (kind === "Directory.locate") return { tag: "Assigned", value: slot };
    if (kind === "Locker.history") {
      assert.deepEqual(payload.slot, wrongKey ? { ...slot, lease: slot.parcel } : slot);
      const row = db.prepare("SELECT slot, slip FROM openings WHERE lease=?").get(payload.slot.lease);
      assert.equal(db.prepare("SELECT count(*) AS n FROM openings").get().n, early ? 2 : 1);
      assert.equal(!!row, !!early && !wrongKey);
      if (cancel) assert.ok(runner.dispatch("one", { kind: "Cancel" }).accepted);
      return row ? { tag: "Found", value: { slot: JSON.parse(row.slot), slip: row.slip } } : miss;
    }
    assert.equal(kind, "Locker.release");
    assert.deepEqual(payload.slot, slot);
    if (attemptId === 2) {
      if (early) save(payload.slot, "first");
      else held = structuredClone(payload.slot);
      now += claim.timeoutMs;
      return { tag: "TimedOut" };
    }
    assert.equal(attemptId, 4);
    save(payload.slot, "second");
    return { tag: "Released", value: { slot: payload.slot, slip: "second" } };
  } });
  const view = () => app.pickupViews.v1(runner.getState("one").state);
  try {
    runner.create("one", { parcel: slot.parcel, station: slot.station });
    await runner.pump("one"); // directory
    now = scan;
    runner.dispatch("one", { kind: "Scan", payload: { bay: slot.bay } });
    await runner.pump("one"); // original
    await runner.pump("one"); // history
    now += wait;
    const { intentsExpired } = await runner.pump("one"); // possible retry
    const display = view(), before = slips();
    assert.equal(runner.wake("one").kind, "Blocked");
    if (held) save(held, "first");
    await runner.pump("one");
    assert.deepEqual(view(), display);
    assert.deepEqual(store.listActiveInstanceIds(), []);
    return { calls, display, before, after: slips(), intentsExpired };
  } finally { store.close(); db.close(); }
}

test("pickup with a nonempty locker history", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-pickup-key-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = join(dir, "programs");
  execFileSync(process.execPath, [join(import.meta.dirname, "prepare.mjs"), files]);
  const miss = readAnswer(join(files, "p15.gamma"), join(dir, "report"));
  const apps = {};
  for (const id of ["base", "p05", "p10", "p15"]) {
    const output = join(files, id + ".ts");
    execFileSync(gamma, ["build", join(files, id + ".gamma"), output,
      "--runtime-import", join(root, "runtime/src/index.ts")]);
    apps[id] = await import(pathToFileURL(output));
  }

  const first = ["first"], second = ["second"], both = ["second", "first"];
  // Expected display, actual retry handoff time, lease receipts before/after delivery.
  for (const [id, opts, label, retryAt, before, after, expired = 0] of [
    ["base", {}, "Ask staff", null, [], first],
    ["p15", {}, "Opened", 4100, second, both],
    ["p15", { early: true }, "Opened", null, first, first],
    ["p05", { early: true, wrongKey: true }, "Ask staff", null, first, first],
    ["p15", { unique: true }, "Opened", 4100, second, second],
    ["p15", { cancel: true }, "Opened", 4100, second, both],
    ["p10", { cancel: true }, "Cancelled", null, [], first],
    ["p15", { wait: 3999 }, "Opened", 8099, second, both],
    ["p15", { wait: 4000 }, "Expired", null, [], first, 1],
    ["p15", { scan: 59999 }, "Opened", 63999, second, both],
    ["p15", { scan: 60000 }, "Expired", null, [], []],
  ]) await t.test(id + " " + JSON.stringify(opts), async () => {
    const scan = opts.scan ?? 100;
    const calls = [["Directory.locate", 1, 0, null]];
    if (scan < 60000) calls.push(["Locker.release", 2, scan, 60000], ["Locker.history", 3, scan + 4000, null]);
    if (retryAt !== null) calls.push(["Locker.release", 4, retryAt, scan + 8000]);
    const display = { label, detail: label === "Opened" ? before[0] : "" };
    assert.deepEqual(await run(apps[id], miss, opts), { calls, display, before, after, intentsExpired: expired });
  });
});
