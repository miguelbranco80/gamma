import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { ArithmeticError, ProtocolError, SqliteGammaStore } from "@gamma/runtime";

const here = import.meta.dirname;
const work = mkdtempSync(join(here, ".dispatch-"));
after(() => rmSync(work, { recursive: true, force: true }));
const gamma = process.env.GAMMA || join(here, "../../../compiler/bin/gamma");
const source = process.env.DISPATCH_PROGRAM || join(here, "dispatch.gamma");
const output = join(work, "dispatch.ts");
execFileSync(gamma, ["build", source, output]);
const { createDispatch, dispatchViews } = await import(pathToFileURL(output));

const id = "desk-8";
const order = "print-42";
const run = { artwork: "festival.pdf", copies: 80 };
const revised = { artwork: "festival-alt.pdf", copies: 120 };
const offer = value => ({ tag: "Offered", value });
const busy = { tag: "Busy" };
const timeout = { tag: "TimedOut" };
const quote = (press, fields = {}) => ({
  press, run, ticket: press + "-7", cents: 600, ready: 40_000, expires: 25_000, ...fields,
});
const pier = quote("Pier");
const hill = quote("Hill");
const receipt = { order, press: "Pier", ticket: "Pier-7" };
const confirm = value => ({ tag: "Reserved", value });

function desk(t, opts = {}) {
  const h = { now: opts.start ?? 0, reads: [], writes: [], trace: [] };
  const Press = {
    async quote(args) {
      h.reads.push(args);
      if (opts.quote) return opts.quote(args);
      return opts[args.press] ?? busy;
    },
    async book(args, { safeUntilMs, timeoutMs }) {
      h.writes.push({ args, safeUntilMs, timeoutMs });
      if (opts.book) return opts.book(args);
      return confirm({ order: args.order, press: args.quote.press, ticket: args.quote.ticket });
    },
  };
  let boot = 0;
  function open() {
    const store = new SqliteGammaStore({
      dbPath: opts.path ?? ":memory:", bootId: "boot-" + ++boot,
      nowMs: () => h.now,
      onTrace(step) {
        h.trace.push(step.eventKind);
        opts.onCommit?.(step, h);
      },
    });
    h.client = createDispatch({ db: store, externals: { Press } });
  }
  async function close() {
    await h.client.close();
    h.client.store.close();
  }
  open();
  t.after(close);
  h.restart = async () => { await close(); open(); };
  h.client.create(id, { order, run, due: 60_000, budget: opts.budget ?? 800 });
  h.snapshot = () => h.client.get(id);
  h.view = () => dispatchViews.v1(h.snapshot().state);
  h.pump = at => {
    h.now = at;
    return h.client.runner.pump(id);
  };
  return h;
}

// Each expected press is specified independently of the Gamma ranking calculation.
for (const [name, Pier, Hill, winner, budget] of [
  ["lower price beats earlier pickup", offer(pier), offer({ ...hill, cents: 590, ready: 50_000 }), "Hill"],
  ["earlier pickup breaks a price tie", offer(pier), offer({ ...hill, ready: 35_000 }), "Hill"],
  ["Pier wins an exact tie", offer(pier), offer(hill), "Pier"],
  ["a busy press leaves its sibling live", busy, offer(hill), "Hill"],
  ["a timeout leaves its sibling live", timeout, offer(hill), "Hill"],
  ["no responses worth booking", busy, timeout, null],
  ["budget and pickup deadline are inclusive", offer({ ...pier, cents: 800, ready: 60_000 }), busy, "Pier"],
  ["budget is hard", offer({ ...pier, cents: 801 }), busy, null],
  ["pickup after the deadline", offer({ ...pier, ready: 60_001 }), busy, null],
  ["expiry at selection", offer({ ...pier, expires: 10_000 }), busy, null],
  ["pickup at selection", offer({ ...pier, ready: 10_000 }), busy, null],
  ["last millisecond to submit", busy, offer({ ...hill, ready: 10_001 }), "Hill"],
  ["a quote from the wrong press", offer(hill), busy, null],
  ["a quote with no ticket", offer({ ...pier, ticket: "" }), busy, null],
  ["art changed", offer({ ...pier, run: { ...run, artwork: "old.pdf" } }), busy, null],
  ["quantity changed", offer({ ...pier, run: { ...run, copies: 90 } }), busy, null],
  ["maximum representable cap", offer(pier), busy, "Pier", Number.MAX_SAFE_INTEGER],
]) {
  test(name, async t => {
    const h = desk(t, { Pier, Hill, budget });
    await h.pump(0);
    assert.deepEqual(h.reads, [{ press: "Pier", run }, { press: "Hill", run }]);
    await h.pump(9_999);
    assert.equal(h.view(), "Open");
    assert.equal(h.writes.length, 0);
    await h.pump(10_000);
    const q = winner && ({ Pier, Hill })[winner].value;
    assert.deepEqual(h.writes, q ? [{
      args: { order, quote: q }, safeUntilMs: Math.min(q.expires, q.ready), timeoutMs: 3_000,
    }] : []);
    assert.equal(h.view(), q ? "Reserved " + winner + " / " + q.ticket : "Unavailable");
  });
}

test("increase the budget between concurrent responses without resetting the clock", async t => {
  const pending = Promise.withResolvers();
  const h = desk(t, { Hill: offer(hill), Pier: pending.promise, budget: 400 });
  const both = h.pump(0);
  await tick();
  assert.equal(h.reads.length, 2);
  assert.deepEqual(h.trace, ["Init", "Press.quote.hill::Offered"]);
  h.now = 4_000;
  h.client.setBudget(id, { cents: 650 });
  pending.resolve(offer({ ...pier, cents: 640 }));
  await both;
  assert.equal(h.snapshot().wake.dueAtMs, 10_000);
  await h.pump(10_000);
  assert.equal(h.view(), "Reserved Hill / Hill-7");
});

test("the quote window is exclusive even if the timer is waiting to run", async t => {
  const pending = Promise.withResolvers();
  const h = desk(t, { Pier: offer(pier), Hill: pending.promise });
  const both = h.pump(0);
  await tick();
  h.now = 10_000;
  pending.resolve(offer({ ...hill, cents: 100 }));
  await both;
  await h.pump(10_000);
  assert.equal(h.view(), "Reserved Pier / Pier-7");
});

test("revision supersedes both reads and keeps the edited cap", async t => {
  const stale = Promise.withResolvers();
  const h = desk(t, { quote({ press, run: input }) {
    if (input.artwork === run.artwork) return press === "Pier" ? offer(pier) : stale.promise;
    return press === "Pier" ? offer({ ...pier, run: revised, cents: 920 }) : busy;
  } });
  const old = h.pump(0);
  await tick();
  h.now = 4_000;
  h.client.setBudget(id, { cents: 950 });
  h.client.revise(id, { run: revised });
  stale.resolve(offer({ ...hill, cents: 1 }));
  await old;
  assert.deepEqual(h.snapshot().state.value.pier, { tag: "None" });
  assert.deepEqual(h.snapshot().state.value.hill, { tag: "None" });
  await h.pump(5_000);
  assert.deepEqual(h.reads.slice(2), [{ press: "Pier", run: revised }, { press: "Hill", run: revised }]);
  await h.pump(10_000);
  assert.equal(h.view(), "Open");
  await h.pump(14_000);
  assert.equal(h.view(), "Reserved Pier / Pier-7");
  assert.deepEqual(h.writes[0].args.quote.run, revised);
});

test("withdraw before selection retires both requests", async t => {
  const h = desk(t, { Pier: offer(pier), Hill: offer(hill) });
  h.client.withdraw(id);
  await h.pump(10_000);
  assert.equal(h.view(), "Withdrawn");
  assert.deepEqual([h.reads, h.writes], [[], []]);
});

test("booking already submitted cannot be withdrawn or revised locally", async t => {
  const pending = Promise.withResolvers();
  const h = desk(t, { Pier: offer(pier), book: () => pending.promise });
  await h.pump(0);
  const writing = h.pump(10_000);
  await tick();
  assert.equal(h.view(), "Booking Pier");
  h.client.withdraw(id);
  h.client.revise(id, { run: revised });
  h.client.setBudget(id, { cents: 0 });
  pending.resolve(confirm(receipt));
  await writing;
  assert.equal(h.view(), "Reserved Pier / Pier-7");
  assert.equal(h.writes.length, 1);
});

test("handoff at pickup time skips the booking even when the quote has not expired", async t => {
  const h = desk(t, { Pier: offer({ ...pier, ready: 12_000 }),
    onCommit(step, desk) { if (step.eventKind === "Select") desk.now = 12_000; },
  });
  await h.pump(0);
  await h.pump(10_000);
  assert.equal(h.trace.at(-1), "Press.book::Expired");
  assert.equal(h.view(), "Unavailable");
  assert.deepEqual(h.writes, []);
});

for (const [name, reply, expected] of [
  ["wrong order", confirm({ ...receipt, order: "other" }), "Check Pier / Pier-7"],
  ["wrong press", confirm({ ...receipt, press: "Hill" }), "Check Pier / Pier-7"],
  ["wrong ticket", confirm({ ...receipt, ticket: "other" }), "Check Pier / Pier-7"],
  ["no answer", timeout, "Check Pier / Pier-7"],
  ["explicit refusal", { tag: "Gone" }, "Unavailable"],
]) {
  test(name, async t => {
    const h = desk(t, { Pier: offer(pier), book: () => reply });
    await h.pump(0);
    await h.pump(10_000);
    await h.pump(20_000);
    assert.equal(h.view(), expected);
    assert.equal(h.writes.length, 1);
  });
}

test("a malformed receipt cannot commit and a restart does not resend the write", async t => {
  const h = desk(t, { Pier: offer(pier), path: join(work, "abandoned.sqlite"),
    book: () => confirm({ ...receipt, ticket: 7 }),
  });
  await h.pump(0);
  await assert.rejects(h.pump(10_000), ProtocolError);
  assert.equal(h.view(), "Booking Pier");
  assert.equal(h.trace.at(-1), "Select");
  await h.restart();
  await h.pump(11_000);
  assert.equal(h.trace.at(-1), "Press.book::UncertainCrash");
  assert.equal(h.view(), "Check Pier / Pier-7");
  assert.equal(h.writes.length, 1);
});

test("overflow during revision rolls back state, proposals and event consumption", t => {
  const h = desk(t, { start: Number.MAX_SAFE_INTEGER - 10_001 });
  const before = h.snapshot();
  h.now += 2;
  const revise = () => h.client.revise(id, { run: revised }, { eventId: "revision-2" });
  assert.throws(revise, ArithmeticError);
  assert.throws(revise, ArithmeticError);
  assert.deepEqual(h.snapshot(), before);
  assert.deepEqual(h.trace, ["Init"]);
});

test("a failed host transaction leaves the old round usable and the edit retryable", async t => {
  const h = desk(t, { Pier: offer(pier) });
  await h.pump(0);
  const before = h.snapshot();
  const edit = () => h.client.revise(id, { run: revised }, { eventId: "revision-3" });
  assert.throws(() => h.client.store.withTransaction(() => {
    edit();
    throw new Error("editor transaction aborted");
  }), /editor transaction aborted/);
  assert.deepEqual(h.snapshot(), before);
  assert.equal(h.trace.length, 3);
  assert.equal(edit().duplicate, false);
  await h.pump(2_000);
  assert.equal(h.reads.length, 4);
});

test("a matching receipt alone cannot establish a reservation at the shop", async t => {
  for (const persist of [true, false]) {
    const ledger = [];
    const h = desk(t, { Pier: offer(pier), book(args) {
      if (persist) ledger.push(args);
      return confirm(receipt);
    } });
    await h.pump(0);
    await h.pump(10_000);
    assert.equal(h.view(), "Reserved Pier / Pier-7");
    assert.deepEqual(ledger, persist ? [{ order, quote: pier }] : []);
  }
});

test("selection can run while the other press is still answering", async t => {
  const slow = Promise.withResolvers();
  const h = desk(t, { Pier: offer(pier), Hill: slow.promise });
  const both = h.pump(0);
  await tick();
  await h.pump(10_000);
  assert.equal(h.view(), "Reserved Pier / Pier-7");
  slow.resolve(offer({ ...hill, cents: 1 }));
  await both;
  assert.equal(h.view(), "Reserved Pier / Pier-7");
  assert.equal(h.writes.length, 1);
});

test("a late timer rechecks the stored quote at decision time", async t => {
  const h = desk(t, { Pier: offer(pier), Hill: offer({ ...hill, expires: 35_000, cents: 700 }) });
  await h.pump(0);
  await h.pump(26_000);
  assert.equal(h.view(), "Reserved Hill / Hill-7");
});

test("SQLite abort while enqueuing a booking rolls back selection and leaves the timer due", async t => {
  const path = join(work, "blocked.sqlite");
  const h = desk(t, { path, Pier: offer(pier) });
  await h.pump(0);
  h.now = 10_000;
  const before = h.snapshot();
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TRIGGER blocked BEFORE INSERT ON outbox
             BEGIN SELECT RAISE(ABORT, 'queue full'); END`);
    await assert.rejects(h.pump(10_000), /queue full/);
    assert.deepEqual(h.snapshot(), before);
    assert.equal(h.trace.includes("Select"), false);
    assert.deepEqual(h.writes, []);
    db.exec("DROP TRIGGER blocked");
  } finally {
    db.close();
  }
  await h.pump(10_001);
  assert.equal(h.view(), "Reserved Pier / Pier-7");
  assert.equal(h.writes.length, 1);
});
