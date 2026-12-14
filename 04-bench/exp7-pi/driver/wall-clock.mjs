// Opt-in timing experiment. Keep absolute latency outside the portable CI
// contract. Run repeated mixed traffic on a real clock and a fresh file.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { SqliteGammaStore } from "../../../runtime/src/index.ts";

const dir = mkdtempSync(join(tmpdir(), "gamma-clock-"));
const here = import.meta.dirname;
async function compile(name, source) {
  const file = join(dir, name + ".ts");
  execFileSync(resolve(here, "../../../compiler/bin/gamma"), ["build", resolve(here, source), file, "--local"]);
  return (await import(file))["create" + name];
}

async function trial(n, payout, parallel, deadline) {
  const dbPath = join(dir, n + ".sqlite");
  const db = new SqliteGammaStore({ dbPath, bootId: "trial", leaseDurationMs: 25 });
  const view = new DatabaseSync(dbPath, { readOnly: true });
  const claim = view.prepare("SELECT lease_until_ms FROM outbox WHERE instance_id = ? AND kind = 'Bank.pay'");
  const bank = Promise.withResolvers(), slow = Promise.withResolvers();
  const errors = [], sent = [], lookups = [];
  const started = new Map();
  const options = { db, onPumpError: e => errors.push(e.message) };
  const pays = payout({ ...options, externals: { Bank: {
    async pay({ id }) {
      const at = Date.now();
      sent.push(id);
      started.set(id, { at, due: claim.get(id).lease_until_ms });
      if (Number(id) % 2 === 0) throw Error("dropped-" + id);
      return bank.promise;
    },
    async lookup({ id }) {
      const t = Date.now(), { at, due } = started.get(id);
      lookups.push({ id, sinceSend: t - at, sinceDue: t - due });
      return { tag: "Found", value: "receipt-" + id };
    },
  } } });
  const pair = parallel({ ...options, externals: { Api: {
    slow: () => slow.promise, fast: async () => ({ tag: "Ready" }), next: async () => ({ tag: "Ready" }),
  } } });
  const timer = deadline({ ...options, externals: { Api: { fetch: () => slow.promise } } });
  const ids = Array.from({ length: 48 }, (_, i) => String(i));
  const dropped = ids.filter(id => Number(id) % 2 === 0);
  const release = () => {
    bank.resolve({ tag: "Posted", value: "accepted" });
    slow.resolve({ tag: "Ready" });
  };
  const independent = () => {
    assert.equal(timer.get("alarm").state.tag, "Expired");
    assert.equal(pair.get("pair").state.tag, "Done");
    assert.deepEqual(sent.toSorted(), ids.toSorted());
    assert.deepEqual(lookups.map(r => r.id).sort(), dropped.toSorted());
    assert.ok(lookups.every(r => r.sinceDue >= 0), JSON.stringify(lookups));
    assert.deepEqual(errors.toSorted(), dropped.map(id => "dropped-" + id).sort());
  };
  try {
    for (const id of ids) pays.create(id, { id, cents: 42 });
    pair.create("pair", {});
    timer.create("alarm", {});
    const stop = performance.now() + 2500;
    pays.start();
    pair.start();
    timer.start();
    while (performance.now() < stop && (lookups.length < dropped.length ||
      timer.get("alarm").state.tag !== "Expired" || pair.get("pair").state.tag !== "Done")) await wait(5);
    // Hold the other half well past their leases as the clients keep scanning.
    await wait(65);
    independent();
    assert.ok([...started.values()].every(r => Date.now() > r.due));
    for (const id of ids) assert.equal(pays.get(id).state.tag, dropped.includes(id) ? "Paid" : "Paying");
    release();
    await wait(0);
    independent();
    for (const id of ids) assert.equal(pays.get(id).state.tag, "Paid");
    return lookups;
  } finally {
    release();
    await Promise.all([pays.close(), pair.close(), timer.close()]);
    view.close();
    db.close();
  }
}

try {
  const payout = await compile("Payout", "../../exp2-payout/intro/payout.gamma");
  const parallel = await compile("Parallel", "parallel.gamma");
  const deadline = await compile("Deadline", "deadline.gamma");
  const observations = [];
  for (let i = 0; i < 10; i++) observations.push(...await trial(i, payout, parallel, deadline));
  console.log(process.version, "10 runs, 480 payments,", observations.length, "lookups, 10 independent alarms and 10 parallel jobs");
  console.log("Earliest lookup relative to lease expiry (ms)", Math.min(...observations.map(r => r.sinceDue)));
  console.log("Shortest wait since entering the payment adapter (ms)", Math.min(...observations.map(r => r.sinceSend)));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
