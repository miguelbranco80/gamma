import assert from "node:assert/strict";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SqliteGammaStore } from "@gamma/runtime";

const day = 86_400_000;
const start = Date.UTC(2027, 0, 5, 12);
const accession = "P-1914-03";
const lender = "Basel";
const borrower = "Lugano";
const good = "IN-83";
const stored = "stored";
const review = "staff review";
const found = (sound, sealIntact) => ({ tag: "Found", value: { sound, sealIntact } });
const lab = new Map([
  [good, found(true, true)],
  ["IN-84", found(true, false)],
  ["IN-85", found(false, true)],
  ["IN-86", { tag: "TimedOut" }],
]);

// Expected excess and final phase are set by hand. The optional columns
// specify the exceptions for policy D and for the lost-peak error E.
const returns = [
  ["no samples", [], good, [0, stored]],
  ["zero", [0], good, [0, stored]],
  ["stricter boundary", [55], good, [0, stored]],
  ["between limits", [57], good, [0, stored], [2, review]],
  ["original boundary", [60], good, [0, stored], [5, review]],
  ["one point", [61], good, [1, review], [6, review]],
  ["saturated", [100], good, [40, review], [45, review]],
  ["dried out", [74,45], good, [14, review], [19, review], [0, stored]],
  ["tie", [74,74], good, [14, review], [19, review]],
  ["climbing", [45,74], good, [14, review], [19, review]],
  ["seal broken", [48], "IN-84", [0, review]],
  ["unsound", [48], "IN-85", [0, review]],
  ["timed out", [48], "IN-86", [0, review]],
  ["not filed", [48], "IN-87", [0, review]],
];

// This driver knows nothing about which change is under test. It records
// observations from the published client, including calls to real adapters.
async function drive(mod, dbPath, crossedHost = false) {
  let t = start, store, client, boots = 0;
  const reminders = [], queries = [], observations = {};
  const externals = {
    Desk: { remind(args) { reminders.push({ at: t - start, ...args }); } },
    Lab: { async lookup(args) {
      queries.push({ ...args });
      const [item, ticket] = crossedHost ? [args.receipt, args.accession] : [args.accession, args.receipt];
      if (item === accession && lab.has(ticket)) return structuredClone(lab.get(ticket));
      return { tag: "Missing" };
    } },
  };
  function open() {
    store = new SqliteGammaStore({ dbPath, bootId: "office-" + ++boots, nowMs: () => t });
    client = mod.createLoan({ db: store, externals });
  }
  async function close() {
    await client.close();
    store.close();
  }
  async function restart(id) {
    const snapshot = client.get(id);
    await close();
    open();
    assert.deepEqual(client.get(id), snapshot, id + " after restart");
  }
  function card(id) {
    const before = client.get(id);
    try {
      return mod.loanViews.v1(before.state);
    } catch (error) {
      assert.match(error.message, /nat|negative|integer/i);
      assert.deepEqual(client.get(id), before, "a read changed durable data");
      return { error: error.name, message: error.message };
    }
  }
  function create(id) {
    assert.equal(client.get(id), null);
    client.create(id, { accession, lender, borrower });
  }
  function issue(id) {
    create(id);
    client.decision(id, { curator: true, conservator: true });
    client.handedOver(id);
    assert.deepEqual(card(id), { phase: "on loan", custodian: borrower, excess: 0 });
  }
  open();
  try {
    for (const curator of [true,false]) for (const conservator of [true,false]) {
      const id = "approval " + curator + "/" + conservator;
      create(id);
      assert.deepEqual(card(id), { phase: "requested", custodian: lender, excess: 0 });
      client.decision(id, { curator, conservator });
      await restart(id);
      observations[id] = card(id);
    }
    const probe = "admission";
    issue(probe);
    for (const humidity of [-1, 101, 42.5]) {
      const before = client.get(probe);
      assert.throws(() => client.reading(probe, { humidity }));
      assert.deepEqual(client.get(probe), before);
    }
    await restart(probe);
    for (const [id, samples, receipt] of returns) {
      issue(id);
      for (const humidity of samples) client.reading(id, { humidity });
      await restart(id);
      const away = card(id);
      const n = queries.length;
      client.checkedIn(id, { receipt });
      assert.equal(queries.length, n, "lab already ran");
      await restart(id);
      const intake = card(id);
      await client.runner.pumpUntilQuiescent(id, 8);
      assert.equal(queries.length, n + 1, "lab calls");
      const settled = card(id);
      await restart(id);
      assert.deepEqual(card(id), settled);
      assert.equal(client.get(id).wake.kind, "Blocked", "old alarm or call remains");
      observations[id] = { away, intake, request: queries[n], settled };
    }
    const id = "calendar";
    issue(id);
    const firstDue = client.get(id).wake.dueAtMs - start;
    t += 6 * day;
    client.reading(id, { humidity: 45 });
    await restart(id);
    const nextDue = client.get(id).wake.dueAtMs - start;
    const counts = [];
    for (const when of [7*day-1, 7*day, 14*day-1, 14*day, 20*day-1, 20*day, 40*day]) {
      t = start + when;
      await client.runner.pumpUntilQuiescent(id, 8);
      await restart(id);
      counts.push(reminders.length);
    }
    assert.deepEqual(card(id), { phase: "on loan", custodian: borrower, excess: 0 });
    observations[id] = { firstDue, nextDue, counts, reminders };
    client.checkedIn(id, { receipt: good });
    await restart(id);
    await client.runner.pumpUntilQuiescent(id, 8);
    await restart(id);
    observations["late return"] = card(id);
    return { observations, boots, queries };
  } finally { await close(); }
}

function check(code, observations) {
  const summary = (phase, custodian, excess = 0) => ({ phase, custodian, excess });
  for (const [bits, phase] of [
    ["true/true", "approved"], ["true/false", "declined"],
    ["false/true", "declined"], ["false/false", "declined"],
  ]) {
    assert.deepEqual(observations["approval " + bits], summary(phase, lender));
  }
  const home = code === "G" ? borrower : lender;
  const wrongKey = code === "H";
  const missing = wrongKey || code === "host";
  const alarms = {
    C: [7, 7, [0,1,1,1,1,1,1]],
    F: [14, 20, [0,0,0,0,0,1,1]],
    base: [14, 14, [0,0,0,1,1,1,1]],
  };
  const [first, next, counts] = alarms[code] ?? alarms.base;
  assert.deepEqual(observations.calendar, {
    firstDue: first * day, nextDue: next * day, counts,
    reminders: [{ at: next * day, accession, recipient: borrower }],
  });
  assert.deepEqual(observations["late return"], summary(missing ? review : stored, home));
  for (const [id, , receipt, normal, strict, latest] of returns) {
    const [excess, result] = (code === "D" ? strict : code === "E" ? latest : undefined) ?? normal;
    const { away, intake, request, settled } = observations[id];
    assert.deepEqual(request, { accession, receipt: wrongKey ? accession : receipt }, id);
    if (code === "I" && excess > 0) {
      for (const observed of [away, intake, settled]) {
        assert.match(observed.message, /excess/i);
        assert.match(observed.message, /nat|negative|integer/i);
      }
    } else {
      assert.deepEqual(away, summary("on loan", borrower, excess), id);
      assert.deepEqual(intake, summary("at intake", home, excess), id);
      assert.deepEqual(settled, summary(missing ? review : result, home, excess), id);
    }
  }
}

export async function exercise(compiled,dir) {
  const outputs = {};
  for (const code of ["base", ..."ABCDEFGHI", "host"]) {
    const mod = compiled.get(code === "host" ? "base" : code);
    if (code === "base" || code === "B") {
      for (let old = 0; old <= 100; old++) for (let sample = 0; sample <= 100; sample++) {
        assert.equal(mod.maximum(old, sample), Math.max(old, sample));
      }
    }
    const run = await drive(mod, join(dir,code + ".sqlite"), code === "host");
    check(code, run.observations);
    outputs[code] = run;
    run.changes = Object.keys(run.observations).filter(k =>
      !isDeepStrictEqual(run.observations[k], outputs.base.observations[k]));
    assert.equal(run.changes.length === 0, ["base", "A", "B"].includes(code), code);
  }
  assert.deepEqual(outputs.host.queries, outputs.base.queries);
  return outputs;
}
