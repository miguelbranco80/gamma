// Collect responses from two actual stores. The oracle reads every row
// through a separate SELECT and records which adapters are still held.
import assert from "node:assert/strict";

const kinds = ["closed", "pending", "previous", "late", "equal", "soon", "later", "live"];
const alarms = [[], [-1], [0], [3], [80, 3], [3, 80], [null, 80]];
const clocks = [1000, 2 ** 32 + 1, Number.MAX_SAFE_INTEGER - 1000];

function action(w) {
  if (w.kind === "Blocked") return ".blocked";
  if (w.kind === "DueAt") {
    assert.ok(Number.isSafeInteger(w.dueAtMs));
    return "(.due " + w.dueAtMs + ")";
  }
  assert.equal(w.kind, "RunnableNow");
  if (w.reason === "abandoned_dispatched") return ".recover";
  if (w.reason.startsWith("due_timer:")) return ".fire";
  assert.equal(w.reason, "pending_outbox");
  return ".send";
}

async function collect({ SqliteGammaStore, createRunner }, pair, offsets, t, skew) {
  let now = t - 200 + skew;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "here", nowMs: () => now, leaseDurationMs: 200 });
  const { db } = store;
  const machine = {
    name: "Observed", version: 1, terminalTags: new Set(),
    init(_, next) {
      return { nextState: { tag: "Waiting" }, entered: true, emits: [], cancelledAttempts: [],
        outboxCmds: pair.map((_, i) => ({ attemptId: next(), kind: "Op" + i, timeoutMs: 5000, readonly: false, payload: {} })),
        timers: offsets.map((ms, i) => ({ name: "Alarm" + i, delayMs: t - now + (ms ?? -10) })) };
    },
    step() { assert.fail(); },
  };
  const held = new Set();
  const gate = Promise.withResolvers();
  const runner = createRunner(machine, store, {
    execEmit() { assert.fail(); },
    execSend(claim) { held.add(claim.kind); return gate.promise; },
  });
  let cleanup;
  try {
    runner.create("j", {});
    // Hold real transports only for rows designated live. Stage the other
    // calls as closed until those transports have been claimed.
    const update = db.prepare("UPDATE outbox SET status=?, boot_id=?, lease_until_ms=?, claim_gen=? WHERE kind=?");
    pair.forEach((s, i) => { if (s !== "live") update.run("Cancelled", null, null, 0, "Op" + i); });
    if (pair.includes("live")) cleanup = assert.rejects(runner.pump("j"), /fixture closed/);
    assert.deepEqual([...held], pair.flatMap((s, i) => s === "live" ? ["Op" + i] : []));
    pair.forEach((s, i) => {
      if (s === "pending") update.run("Pending", null, null, 0, "Op" + i);
      const delay = { previous: 80, late: -1, equal: 0, soon: 3, later: 80 }[s];
      if (delay !== undefined) update.run("Dispatched", s === "previous" ? "old" : "here", t + delay, 1, "Op" + i);
    });
    if (offsets.includes(null)) db.exec("UPDATE timers SET status='Cancelled' WHERE name='Alarm0'");
    now = t;
    const rows = db.prepare("SELECT * FROM outbox ORDER BY attempt_id").all().map(c => {
      const status = { Pending: "pending", Dispatched: "dispatched", Cancelled: "closed" }[c.status];
      return [".call", "." + status, c.boot_id === "here", held.has(c.kind), c.lease_until_ms ?? 0].join(" ");
    });
    for (const timer of db.prepare("SELECT * FROM timers ORDER BY timer_id").all()) {
      rows.push([".timer", timer.status === "Active", timer.due_at_ms].join(" "));
    }
    assert.equal(rows.length, 2 + offsets.length);
    return { time: t, rows, answer: action(runner.wake("j")) };
  } finally {
    if (cleanup) { gate.reject(Error("fixture closed")); await cleanup; }
    store.close();
  }
}

export async function observations(original, truncated) {
  const samples = [];
  for (const a of kinds) for (const b of kinds) for (const offsets of alarms) {
    const n = samples.length;
    const args = [[a, b], offsets, clocks[n % 3], Math.floor(n / 3) % 3 - 1];
    const { answer, ...input } = await collect(original, ...args);
    const { answer: changed, ...other } = await collect(truncated, ...args);
    assert.deepEqual(input, other);
    samples.push({ ...input, original: answer, truncated: changed });
  }
  return samples;
}

export function declarations(samples) {
  const entries = samples.map(s =>
    "  ⟨" + s.time + ", [" + s.rows.join(", ") + "], " + s.original + ", " + s.truncated + "⟩");
  return "def observed : List Sample := [\n" + entries.join(",\n") + "\n]\n\n" +
    "set_option maxRecDepth 4096 in\nset_option maxHeartbeats 4000000 in\n" +
    "theorem sqlite_evidence : certificates observed := certify observed (by decide)";
}
