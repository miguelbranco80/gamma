// Exercise the real runner and store on synthetic claim/clock combinations.
// No generated application transition is replaced by the test.
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { SqliteGammaStore, createRunner } from "../../../../runtime/src/index.ts";

const id = "case-1";
const args = { Payout: { id, cents: 4200 }, Proposal: { id }, Parallel: {}, Deadline: {} };
const values = {
  "Tools.review::Checked": { first: "ONE", second: "TWO" },
  "Bank.pay::Posted": "receipt", "Bank.lookup::Found": "receipt",
};
const group = s => JSON.stringify([s.state, s.work]);
const dropped = Error("injected rejection");

// Get one typed history for each reachable (tag, outstanding operations) pair.
// Walk the compiled decisions, without consulting the TLC graph.
function histories(machine) {
  const paths = new Map(), queue = [[]];
  while (queue.length) {
    const path = queue.shift();
    const f = setup(machine, path);
    try {
      const view = f.view();
      if (paths.has(group(view))) continue;
      assert.ok(paths.size < 64);
      paths.set(group(view), path);
      const source = machine.source.states[view.state];
      for (const event of Object.keys(source?.on ?? {})) {
        if (!event.includes("::") || view.work.includes(event.split("::")[0])) queue.push([...path, event]);
      }
    } finally { f.store.close(); }
  }
  return paths;
}

function setup(machine, path, Store = SqliteGammaStore) {
  let now = 1000;
  const events = [], sends = [], gates = new Map(), rounds = [], errors = [];
  const store = new Store({ dbPath: ":memory:", bootId: "b", nowMs: () => now, leaseDurationMs: 200,
    onTrace(step) { events.push(step.eventKind); } });
  const { db } = store;
  const active = db.prepare("SELECT * FROM outbox WHERE status IN ('Pending','Dispatched') ORDER BY kind");
  const timer = db.prepare("SELECT * FROM timers WHERE status='Active'");
  const runner = createRunner(machine, store, {
    execEmit() { assert.fail(); },
    execSend(claim) {
      assert.ok(!gates.has(claim.kind), "duplicate " + claim.kind);
      sends.push(claim.kind);
      const gate = Promise.withResolvers();
      gates.set(claim.kind, gate);
      return gate.promise;
    },
  });
  runner.create(id, args[machine.name]);
  for (const kind of path) {
    let delivery = { kind };
    if (kind.includes("::")) {
      store.claimPendingOutbox(id, now, machine.protocol.command);
      const row = active.all().find(r => r.kind === kind.split("::")[0]);
      delivery = { kind, payload: values[kind], attemptId: row.attempt_id, claimGen: row.claim_gen };
    } else if (machine.inputs.timers.has(kind)) {
      const row = timer.get();
      now = row.due_at_ms;
      delivery = { kind, timerId: row.timer_id, payload: { at: now } };
    }
    assert.equal(runner.dispatch(id, delivery).accepted, true);
  }
  const view = () => {
    const rows = active.all();
    const calls = rows.filter(r => r.status === "Dispatched");
    return {
      state: runner.getState(id).state.tag, work: rows.map(r => r.kind),
      live: calls.filter(r => gates.has(r.kind)).map(r => r.kind),
      lost: calls.filter(r => !gates.has(r.kind)).map(r => r.kind),
      expired: calls.filter(r => r.lease_until_ms <= now).map(r => r.kind),
      due: timer.get()?.due_at_ms <= now,
    };
  };
  function pump() {
    rounds.push(runner.pump(id).catch(e => { if (e !== dropped) errors.push(e); }));
  }
  function stage(snapshot) {
    // Start *real* live calls with held transports first. Other commands
    // stay behind a future lease until we set up the requested test case.
    const mark = db.prepare("UPDATE outbox SET status=?, boot_id=?, lease_until_ms=?, claim_gen=? WHERE kind=? AND status IN ('Pending','Dispatched')");
    for (const op of snapshot.work) {
      if (snapshot.live.includes(op)) mark.run("Pending", null, null, 0, op);
      else mark.run("Dispatched", "b", now + 200, 1, op);
    }
    if (snapshot.live.length) pump();
    if (snapshot.due) now = timer.get().due_at_ms;
    for (const op of snapshot.work) {
      if (!snapshot.live.includes(op) && !snapshot.lost.includes(op)) mark.run("Pending", null, null, 0, op);
      else mark.run("Dispatched", "b", now + (snapshot.expired.includes(op) ? 0 : 200), 1, op);
    }
    assert.deepEqual(view(), snapshot);
    sends.length = 0;
    events.length = 0;
  }
  async function deliver(event) {
    if (event.startsWith("reject ")) {
      const op = event.slice(7);
      gates.get(op).reject(dropped);
      gates.delete(op);
    } else if (event.includes("::")) {
      const [op, tag] = event.split("::");
      gates.get(op).resolve(Object.hasOwn(values, event) ? { tag, value: values[event] } : { tag });
      gates.delete(op);
    } else {
      assert.equal(runner.dispatch(id, { kind: event }).accepted, true);
    }
    await turn();
    assert.deepEqual(events, event.startsWith("reject ") ? [] : [event]);
  }
  async function close() {
    for (const gate of gates.values()) gate.reject(dropped);
    await Promise.all(rounds);
    store.close();
    assert.deepEqual(errors, []);
  }
  return { store, view, stage, pump, deliver, close, events, sends, wake: () => runner.wake(id) };
}

export async function compare(machine, cases, Store = SqliteGammaStore) {
  const paths = histories(machine);
  assert.deepEqual(new Set(cases.map(c => group(c.before))), new Set(paths.keys()));
  let deliveries = 0;
  const observed = [];
  for (const { before, expected, deliveries: next } of cases) {
    const path = paths.get(group(before));
    const note = machine.name + " " + JSON.stringify(before);
    const f = setup(machine, path, Store);
    try {
      f.stage(before);
      const wake = f.wake();
      const label = wake.kind !== "RunnableNow" ? "Park" :
        wake.reason.startsWith("due_timer:") ? "Fire" :
        wake.reason === "abandoned_dispatched" ? "Recover" :
        wake.reason === "pending_outbox" ? "Claim" : assert.fail(wake.reason);
      // Force a sweep even if the implementation says no work is ready.
      f.pump();
      await turn();
      const actual = { kind: wake.kind, label, sends: f.sends.sort(), after: f.view(), events: f.events };
      assert.deepEqual(actual, expected, "sweep mismatch " + note);
      observed.push({ before, actual, deliveries: {} });
    } finally { await f.close(); }

    const possible = [...before.live.flatMap(op => [
      "reject " + op,
      ...[...machine.inputs.replies].filter(e => e.startsWith(op + "::") && !e.endsWith("::UncertainCrash")),
    ]), ...[...machine.inputs.events].filter(e => machine.source.states[before.state]?.on[e])];
    assert.deepEqual(possible.sort(), Object.keys(next).sort(), "missing event " + note);
    for (const event of possible) {
      const probe = setup(machine, path, Store);
      try {
        probe.stage(before);
        await probe.deliver(event);
        const result = probe.view();
        assert.deepEqual(result, next[event], "event mismatch " + event + " " + note);
        observed.at(-1).deliveries[event] = result;
        deliveries++;
      } finally { await probe.close(); }
    }
  }
  return { snapshots: cases.length, deliveries, observed };
}
