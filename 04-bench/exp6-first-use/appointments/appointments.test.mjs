import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createAppointment, appointmentViews } from "./generated.ts";
import { withVisits } from "./scenario.mjs";

test("one-shot CLI preserves outcomes across downtime and never extends a window", async () => {
  await withVisits(async cli => {
    const pending = cli("open", "on-time");
    assert.equal(pending.status, "waiting");
    const present = cli("check-in", "on-time");
    assert.deepEqual(present, { ...pending, status: "checked-in", finished: true });
    const absent = cli("open", "absent");
    assert.deepEqual(cli("open", "absent"), absent);
    const late = cli("open", "late");
    // Each invocation exited and closed SQLite. No appointment worker is running.
    await delay(Math.max(0, late.deadline - Date.now() + 100));
    const missed = { ...absent, status: "no-show", finished: true };
    assert.deepEqual(cli("status", "absent"), missed);
    assert.deepEqual(cli("check-in", "absent"), missed);
    assert.deepEqual(cli("open", "absent"), missed);
    // First operation after the late appointment expired is an attempted check-in.
    assert.deepEqual(cli("check-in", "late"), { ...late, status: "no-show", finished: true });
    assert.deepEqual(cli("status", "on-time"), present);
    assert.deepEqual(cli("check-in", "on-time"), present);
  });
});

test("arrival before the deadline wins, arrival on the deadline loses even between pump and dispatch", async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const client = createAppointment({ db: ":memory:", externals: {} });
  const read = id => appointmentViews.v1(client.get(id).state);
  try {
    for (const id of ["early", "exact", "absent"]) client.create(id, {});
    const deadline = read("exact").deadline;
    assert.equal(deadline, now + 3000);
    assert.equal(client.get("exact").wake.dueAtMs, deadline);
    t.mock.timers.tick(deadline - now - 1);
    client.checkIn("early");
    await client.runner.pump("exact");
    assert.equal(read("exact").status, "waiting");
    t.mock.timers.tick(1);
    // Being due does not change the saved state or give the timer priority.
    assert.equal(client.get("exact").wake.kind, "RunnableNow");
    assert.equal(read("exact").status, "waiting");
    client.checkIn("exact");
    assert.equal(read("exact").status, "no-show");
    await client.runner.pump("early");
    assert.equal(read("early").status, "checked-in");
    await client.runner.pump("absent");
    assert.equal(read("absent").status, "no-show");
    const version = client.get("absent").version;
    await client.runner.pump("absent");
    assert.equal(client.get("absent").version, version);
  } finally {
    await client.close();
  }
});

test("watch drives a newly opened timer without a user event", async () => {
  await withVisits(async cli => {
    const pending = cli("open", "watch");
    assert.deepEqual(cli("watch", "watch"), { ...pending, status: "no-show", finished: true });
    assert.ok(Date.now() >= pending.deadline);
    assert.equal(cli("status", "watch").status, "no-show");
  });
});

test("unknown IDs do not implicitly create a visit", async () => {
  await withVisits(async cli => {
    for (const action of ["status", "check-in", "watch"]) {
      assert.throws(() => cli(action, "unknown"), error =>
        error.status === 1 && error.stderr.includes("Unknown visit unknown")
      );
    }
  });
});
