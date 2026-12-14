import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { openPayout as original } from "./generated/payout.ts";
import { openPayout as upgraded } from "./generated/payout-v2.ts";
import { writerProgram } from "./generated/writer.ts";
import { createAdapters } from "./faults.ts";
import { startProcess } from "./process.ts";

type Mode = "caller" | "main";
type Customer = "A" | "B";
const id = "same";
const key = (customer: Customer) => JSON.stringify([customer, id]);
const order = (customer: Customer) => ({
  payee: customer === "A" ? "Ann" : "Bob", gross: 10001, currency: "CHF",
});

async function open(mode: Mode, db: string, version: 1 | 2, fault = "") {
  if (mode === "main") {
    const child = await startProcess(db, {
      task: version === 1 ? "payout.gamma" : "payout-v2.gamma",
      adapters: "faults.ts", env: { GAMMA_TEST_FAULT: fault },
    });
    return {
      submit: (scope: Customer) => child.call({ op: "submit", scope, id, args: order(scope) }),
      status: (scope: Customer, view: string) => child.call({ op: "status", scope, id, view }),
      cancel: (scope: Customer) => child.call({ op: "cancel", scope, id }),
      step: () => child.call({ op: "step" }),
      flush: () => child.call({ op: "flush" }),
      interrupt: () => child.write({ op: "step" }),
      close: (kill = false) => child.close(kill ? "SIGKILL" : undefined),
    };
  }
  const adapters = createAdapters({ db, fault });
  const service = (version === 1 ? original : upgraded)({ db, writer: writerProgram, ...adapters });
  let interrupted: Promise<void> | undefined;
  return {
    submit: async (scope: Customer) => ({ id: service.for(scope).submit(id, order(scope)).id }),
    status: async (scope: Customer, view: "v1" | "v2") => service.for(scope).resume(id).status(view),
    cancel: async (scope: Customer) => service.for(scope).resume(id).cancel(),
    step: service.step, flush: service.flush,
    interrupt: () => { interrupted = assert.rejects(service.step(), { name: "ShutdownAbortError" }); },
    close: async (_kill = false) => {
      await service.close();
      adapters.close();
      await interrupted;
    },
  };
}

// Omit boot UUID and lease timestamps. Everything else, including attempt
// generations, payloads, recipient invocations and ordered routes, must agree.
function snapshot(db: string, afterEnvelopes?: () => void) {
  const local = new DatabaseSync(db, { readOnly: true });
  const remote = new DatabaseSync(db + ".recipients.sqlite", { readOnly: true });
  try {
    // Each file has its own read transaction. A writer may commit between
    // queries. A read in either file must keep seeing its own first snapshot.
    local.exec("BEGIN");
    remote.exec("BEGIN");
    const envelopes = local.prepare("SELECT * FROM envelopes ORDER BY id").all();
    afterEnvelopes?.();
    return {
      envelopes,
      commands: local.prepare(`SELECT instance_id, attempt_id, claim_gen, status, kind, payload_json, readonly,
        timeout_ms, safe_until_ms FROM outbox ORDER BY instance_id, attempt_id`).all(),
      routes: local.prepare("SELECT * FROM local_calls ORDER BY seq").all(),
      requests: remote.prepare("SELECT * FROM requests ORDER BY seq").all(),
      bank: remote.prepare("SELECT * FROM bank ORDER BY operation").all(),
      ledger: remote.prepare("SELECT * FROM ledger ORDER BY operation").all(),
    };
  } finally { local.close(); remote.close(); }
}

test("a commit between reads cannot splice a new outbox onto an old envelope snapshot", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-observer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "observer.sqlite");
  const adapters = createAdapters({ db, fault: "" });
  const host = original({ db, writer: writerProgram, ...adapters });
  try {
    const before = snapshot(db, () => host.for("A").submit(id, order("A")));
    assert.deepEqual(before.envelopes, []);
    assert.deepEqual(before.commands, []);
    const after = snapshot(db);
    assert.deepEqual(after.envelopes.map(row => row.id), [key("A")]);
    assert.deepEqual(after.commands.map(row => row.instance_id), [key("A")]);
  } finally {
    await host.close();
    adapters.close();
  }
});

async function scenario(mode: Mode, db: string, lost: Customer) {
  const first = lost === "A" ? "B" : "A";
  const history: unknown[] = [];
  const one = await open(mode, db, 1, "lose-" + lost);
  try {
    for (const scope of ["A", "B"] as const) assert.deepEqual(await one.submit(scope), { id });
    assert.equal(await one.step(), 2);
    one.interrupt();
    // Observe both durable bank commits and exactly one acknowledged caller
    // before interrupting. The five-second send timeout must not win this race.
    let observed = snapshot(db);
    for (let n = 0; n < 400 && (observed.routes.length !== 1 || observed.bank.length !== 2); n++) {
      await delay(5);
      observed = snapshot(db);
    }
    assert.equal(observed.bank.length, 2);
    assert.deepEqual(observed.routes.map(row => row.caller), [key(first)]);
    assert.deepEqual(observed.commands.filter(row => row.status === "Dispatched").map(row => row.instance_id), [key(lost)]);
  } finally { await one.close(true); }
  history.push(snapshot(db));

  const two = await open(mode, db, 1);
  try {
    await two.step();
    assert.deepEqual(snapshot(db).routes.map(row => row.caller), [key(first), key(lost)]);
    assert.equal(await two.flush(), true);
    await two.step();
    await two.step();
    history.push(await two.status(first, "v2"), await two.status(lost, "v2"));
  } finally { await two.close(true); }
  const partial = snapshot(db);
  assert.deepEqual(partial.routes.map(row => row.answer_json !== null), [true, false]);
  history.push(partial);

  const three = await open(mode, db, 2, "corrupt");
  try {
    assert.deepEqual(await three.submit(lost), { id });
    const a = await three.status(lost, "v1"), b = await three.status(lost, "v2");
    assert.deepEqual(a, { status: "Pending", receipt: { tag: "None" } });
    assert.deepEqual(b, { status: "Posted", receipt: { tag: "Some", value: "bank/" + key(lost) }, entry: { tag: "None" } });
    assert.deepEqual(await three.status(first, "v2"), history[1]);
    assert.deepEqual(b, history[2]);
    assert.equal(await three.cancel(lost), false);
    assert.equal(await three.flush(), false);
    await three.step(); // Replay the previous head.
    assert.deepEqual(await three.status(lost, "v1"), a);
    await assert.rejects(three.step(), /Unconfirmed local evidence/); // Correct envelope, wrong entry.
    assert.deepEqual(await three.status(lost, "v2"), b);
    history.push(a, b);
  } finally { await three.close(); }
  const poisoned = snapshot(db);
  assert.deepEqual(poisoned.routes, partial.routes);
  history.push(poisoned);

  const four = await open(mode, db, 2);
  try {
    await four.step();
    assert.equal(await four.step(), 0);
    for (const scope of ["A", "B"] as const) {
      const receipt = { tag: "Some", value: "bank/" + key(scope) };
      const v1 = await four.status(scope, "v1"), v2 = await four.status(scope, "v2");
      assert.deepEqual(v1, { status: "Paid", receipt });
      assert.deepEqual(v2, { status: "Paid", receipt, entry: { tag: "Some", value: "entry/" + key(scope) } });
      history.push(v1, v2);
    }
  } finally { await four.close(); }
  const end = snapshot(db);
  assert.deepEqual(end.requests.map(row => row.kind), [
    "approve", "approve", "post", "post", "lookup", "write", "watch", "watch", "watch", "watch",
  ]);
  assert.equal(end.bank.length, 2);
  assert.equal(end.ledger.length, 2);
  assert.ok(end.envelopes.every(row => row.is_terminal));
  assert.ok(end.routes.every(row => row.answer_json));
  history.push(end);
  return history;
}

for (const lost of ["A", "B"] as const) {
  test("same answers, commands and recipient histories after losing " + lost + " then upgrading", { timeout: 20000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), "gamma-parity-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const host = await scenario("caller", join(dir, "host.sqlite"), lost);
    const main = await scenario("main", join(dir, "main.sqlite"), lost);
    assert.deepEqual(main, host);
  });
}

test("transfer recovery from Gamma to TypeScript and back on the same database", { timeout: 20000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-switch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Stop after admission, approval, posting, batch formation, write or confirmation.
  const progress = ["step", "step", "flush", "step", "step"] as const;
  const paid = {
    status: "Paid", receipt: { tag: "Some", value: "bank/" + key("A") },
    entry: { tag: "Some", value: "entry/" + key("A") },
  };
  for (let stop = 0; stop <= progress.length; stop++) {
    const db = join(dir, stop + ".sqlite");
    const main = await open("main", db, 1);
    let before;
    try {
      assert.deepEqual(await main.submit("A"), { id });
      for (const action of progress.slice(0, stop)) await main[action]();
      before = await main.status("A", "v2");
      const none = { tag: "None" };
      const pending = { status: "Pending", receipt: none, entry: none };
      const posted = { status: "Posted", receipt: paid.receipt, entry: none };
      assert.deepEqual(before, [pending, pending, posted, posted, posted, paid][stop]);
    } finally { await main.close(); }

    const host = await open("caller", db, 2);
    try {
      assert.deepEqual(await host.submit("A"), { id });
      assert.deepEqual(await host.status("A", "v2"), before);
      for (const action of progress.slice(stop)) await host[action]();
      assert.deepEqual(await host.status("A", "v2"), paid);
    } finally { await host.close(); }

    const reopened = await open("main", db, 2);
    try {
      assert.deepEqual(await reopened.submit("A"), { id });
      assert.deepEqual(await reopened.status("A", "v2"), paid);
      assert.equal(await reopened.step(), 0);
    } finally { await reopened.close(); }
    assert.deepEqual(snapshot(db).requests.map(r => r.kind), ["approve", "post", "write", "watch"]);
  }
});
