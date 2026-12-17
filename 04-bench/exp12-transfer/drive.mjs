import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteGammaStore } from "@gamma/runtime";
import { expectations } from "./oracle.mjs";

class Interrupted extends Error {}

// One-shot transport faults. "drop" leaves the dispatched claim unanswered.
// A timeout here is a scripted adapter reply, not a wall-clock wait.
function transport(fleet, faults, calls, clock) {
  return Object.fromEntries(Object.entries(fleet).map(([method, invoke]) => [
    method, async args => {
      calls.push([method, structuredClone(args)]);
      const fault = faults[method];
      delete faults[method];
      if (fault === "drop before") throw new Interrupted();
      const reply = await invoke(args);
      if (fault === "drop after") throw new Interrupted();
      if (fault === "timeout") return { tag: "TimedOut" };
      if (fault === "late") clock.ms += 2;
      if (reply.value) {
        if (fault === "different quantity") reply.value.order.bikes++;
        if (fault === "old revision") reply.value.order.revision--;
        if (fault === "empty code") reply.value.code = "";
      }
      return reply;
    },
  ]));
}

export async function drive(dir, app, openFleet, trip) {
  mkdirSync(dir);
  const id = "dispatch-13";
  const { stock, request, prior } = trip;
  const clock = { ms: 10_000 };
  const check = expectations(trip);
  const faults = { ...trip.transport };
  const calls = [];
  let db, store, client;
  let boot = 0;

  function open() {
    db = new DatabaseSync(join(dir, "fleet.sqlite"));
    const fleet = openFleet(db);
    if (!boot) {
      db.prepare("INSERT INTO docks VALUES (?, ?, ?, ?, ?)")
        .run(request.dock, stock.ready, stock.floor, stock.revision, stock.open);
      db.prepare("INSERT INTO vans VALUES (?, ?)").run(request.van, stock.spaces);
      if (prior) {
        db.prepare("INSERT INTO holds VALUES (?, ?, ?, ?, ?, ?)")
          .run(prior.serial, prior.job, prior.dock, prior.van, prior.bikes, prior.revision);
      }
    }
    store = new SqliteGammaStore({
      dbPath: join(dir, "crew.sqlite"), bootId: `boot-${++boot}`,
      nowMs: () => clock.ms, exclusiveRecovery: true,
    });
    const Fleet = transport(fleet, faults, calls, clock);
    client = app.createRebalance({ db: store, externals: { Fleet } });
  }

  async function close() {
    await client?.close();
    store?.close();
    db?.close();
    client = store = db = undefined;
  }

  async function perform(action) {
    if (typeof action === "number") {
      clock.ms += action;
      return;
    }
    switch (action) {
      case "start":
        open();
        client.create(id, { ...request });
        break;
      case "restart":
        await close();
        open();
        break;
      case "pump":
        try {
          await client.runner.pump(id);
        } catch (error) {
          if (!(error instanceof Interrupted)) throw error;
        }
        break;
      case "cancel":
        client.cancel(id);
        break;
      case "rental":
        db.prepare("UPDATE docks SET ready = ready - 1, revision = revision + 1 WHERE id = ?")
          .run(request.dock);
        break;
      case "scan":
      case "wrong van":
      case "wrong dock":
      case "wrong pair":
        client.scan(id, {
          dock: action === "wrong dock" || action === "wrong pair" ? "Hill" : request.dock,
          van: action === "wrong van" || action === "wrong pair" ? "V8" : request.van,
        });
        break;
      default:
        throw new Error(`Unknown action ${action}`);
    }
  }

  try {
    const [, status, bikes] = trip.steps.at(-1);
    const script = [["start", "Checking"], ...trip.steps, ["pump", status, bikes]];
    for (const [step, row] of script.entries()) {
      await perform(row[0]);
      const panel = app.rebalanceViews.v1(client.get(id).state);
      const mismatch = check(row, panel, calls.splice(0), db);
      if (mismatch) return { trip: trip.name, step, ...mismatch };
    }
    const wake = client.get(id).wake.kind;
    if (wake !== "Blocked") return { trip: trip.name, field: "wake", expected: "Blocked", actual: wake };
    if (Object.keys(faults).length) throw new Error(`Unused transport stimulus in ${trip.name}`);
    return null;
  } finally {
    await close();
  }
}
