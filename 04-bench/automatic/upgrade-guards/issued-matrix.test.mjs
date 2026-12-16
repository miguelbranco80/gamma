// From the repository root after npm ci and npm run build:compiler, with Z3 on PATH
// node --test 04-bench/automatic/upgrade-guards/issued-matrix.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { guardEvidence } from "../../../compiler/bin/model/guard-evidence.mjs";
import { guardProvenance } from "../../../compiler/bin/model/guard-provenance.mjs";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../../compiler/bin/gamma");
const program = (update, next) => `module Scan
version 1
type Ticket { room_code: Int, bay: Int }
fn ticket(id: Int, bay: Int) -> Ticket { Ticket { room_code: id, bay: bay } }
external Desk { send readonly find(t: Ticket, timeout: Duration) -> Found(Int) | TimedOut }
event { Update(Int) Next }
states v1 { Waiting(Ticket) terminal Done }
machine Scan(order_id: Int, bay: Int) uses Desk {
  init() => { let t = ticket(order_id, bay) send Desk.find(t, timeout: 5ms) enter Waiting(t) }
  state Waiting(w) {
    on Update(n) => stay Waiting(${update})
    on Next => { send Desk.find(${next}, timeout: 5ms) enter Waiting(w) }
    on Desk.find::Found(n) => enter Done
    on Desk.find::TimedOut => enter Done
  }
}
`;

// Independently predict the saved room, replacement command and new admission.
const updates = [
  ["w", id => id],
  ["w with { room_code: n }", (id, n) => n ?? id],
];
const replacements = [
  ["ticket(order_id, bay)", (id, bay) => [id, bay]],
  ["Ticket { room_code: order_id, bay: bay }", (id, bay) => [id, bay]],
  ["w", (id, bay, saved) => [saved, bay]],
  ["w with { room_code: order_id }", (id, bay) => [id, bay]],
  ["w with { room_code: bay }", (id, bay) => [bay, bay]],
  ["if order_id == 1 { ticket(order_id, bay) } else { ticket(bay, order_id) }",
    (id, bay) => id === 1 ? [id, bay] : [bay, id]],
];
const rules = [
  ["sent.room_code == order_id", (id, bay, room) => room === id],
  ["sent.bay == bay", (id, bay, room, slot) => slot === bay],
  ["sent.room_code == sent.bay", (id, bay, room, slot) => room === slot],
  ["sent.room_code == order_id && sent.bay == bay", (id, bay, room, slot) => room === id && slot === bay],
];

function upgrade([old, candidate], orderId, bay, n, again, [roomCode, slot], accepts) {
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "matrix", nowMs: () => 0 });
  try {
    const runner = createRunner(old, db, {});
    runner.create("probe", { orderId, bay });
    if (n !== undefined) assert(runner.dispatch("probe", { kind: "Update", payload: n }).accepted);
    if (again) assert(runner.dispatch("probe", { kind: "Next" }).accepted);
    const rows = db.db.prepare("SELECT status, payload_json FROM outbox ORDER BY attempt_id").all();
    assert.deepEqual(rows.map(r => r.status), again ? ["Cancelled", "Pending"] : ["Pending"]);
    assert.deepEqual(JSON.parse(rows.at(-1).payload_json), { t: { roomCode, bay: slot } });
    if (accepts(orderId, bay, roomCode, slot)) {
      db.upgrade(candidate);
      return true;
    }
    assert.throws(() => db.upgrade(candidate), { name: "ContractError", message: /intended failed on Desk\.find/ });
    return false;
  } finally { db.close(); }
}

test("distinguish possible tuples from actual old requests across 48 guard upgrades", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-issued-matrix-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = ["old.gamma", "new.gamma"].map(f => join(dir, f));
  const totals = { pairs: 0, proved: 0, initialOnly: 0, upgrades: 0, rejected: 0 };
  for (const [update, save] of updates) for (const [next, replace] of replacements) for (const [rule, accepts] of rules) {
    const source = program(update, next);
    writeFileSync(files[0], source);
    writeFileSync(files[1], source + "contract { enforce intended on Desk.find(sent) => " + rule + " }");
    const raw = await guardEvidence(gamma, files);
    assert.equal(raw.status, "loss");
    const proof = guardProvenance(gamma, files, raw);
    assert.equal(proof.status, "analyzed", proof.error);
    assert.equal(proof.checks.length, 1);
    const pair = await Promise.all(files.map(async f => (await compile(gamma, f)).bindings.scanMachine));
    const failures = new Set();
    for (const id of [1, 2]) for (const bay of [1, 2]) for (const n of [undefined, 1, 2]) {
      // Inspect both frontiers. Two changes only break on the original command.
      for (const again of [false, true]) {
        const expected = again ? replace(id, bay, save(id, n)) : [id, bay];
        if (!upgrade(pair, id, bay, n, again, expected, accepts)) {
          failures.add(again ? "replacement" : "initial");
          totals.rejected++;
        }
        totals.upgrades++;
      }
    }
    // A precision target for this finite family. An open result in general
    // need not be reachable. Every open pair here has a concrete rejection.
    assert.equal(proof.checks[0].status, failures.size ? "open" : "preserved", [update, next, rule].join(" / "));
    if (!failures.size) totals.proved++;
    if (failures.size === 1 && failures.has("initial")) totals.initialOnly++;
    totals.pairs++;
  }
  t.diagnostic(JSON.stringify(totals));
  assert.deepEqual(totals, { pairs: 48, proved: 24, initialOnly: 2, upgrades: 1152, rejected: 182 });
});
