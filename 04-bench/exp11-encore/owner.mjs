import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteGammaStore } from "@gamma/runtime";

const first = "poll-71", rival = "poll-99", slot = "Friday 23:00";
const defender = "Aster", challenger = "Nuit d’été";
const pick = (song, turnout, poll = first) => ({ poll, slot, song, turnout });
const request = (value) => ({ book: { pick: value } });
const lookup = (poll = first) => ({ find: { poll } });
const booked = (value) => ({ ...value, accepted: 1 });
const refused = (value) => ({ ...value, accepted: 0 });

// The driver observes caller-visible answers, adapter invocations and the
// scheduler's actual table. It never reads the Gamma database or private tags.
async function studio(root, binding, playlist, test) {
  const dir = mkdtempSync(join(root, "studio-"));
  const file = join(dir, "radio.sqlite");
  let client, store, db, boot = 0, elapsed = 0;
  const calls = [], wire = {};

  function open() {
    db = new DatabaseSync(file);
    const service = playlist(db);
    const external = (op) => async (args) => {
      calls.push({ [op]: structuredClone(args) });
      const deliver = () => service[op](args);
      return wire[op] ? wire[op](deliver, args) : deliver();
    };
    store = new SqliteGammaStore({
      dbPath: join(dir, "poll.sqlite"), bootId: "worker-" + ++boot,
      nowMs: () => 1700000000000 + elapsed, exclusiveRecovery: true, enforceClockOrder: true,
    });
    client = binding.createEncore({
      db: store, externals: { Playlist: { book: external("book"), find: external("find") } },
    });
  }

  async function close() {
    await client.close();
    store.close();
    db.close();
  }

  const radio = {
    wire, calls,
    start(poll = first) { client.create(poll, { poll, slot, defender, challenger }); },
    at(ms) { assert.ok(ms >= elapsed); elapsed = ms; },
    report(channel, revision, home, away, poll = first) {
      client[channel](poll, { report: { revision, defender: home, challenger: away } });
    },
    withdraw() { client.withdraw(first); },
    step(poll = first) { return client.runner.pump(poll); },
    async restart(resumeAt = elapsed) { await close(); radio.at(resumeAt); open(); },
    board(phase, value, poll = first) {
      const actual = binding.encoreViews.v1(client.get(poll).state);
      assert.deepEqual(actual, { phase, pick: value ? { tag: "Some", value } : { tag: "None" } });
    },
    rows(...expected) {
      const observer = new DatabaseSync(file, { readOnly: true });
      try {
        const actual = observer.prepare("SELECT * FROM decisions ORDER BY rowid").all();
        assert.deepEqual(actual.map(row => ({ ...row })), expected);
      } finally {
        observer.close();
      }
    },
  };
  open();
  try {
    radio.start();
    radio.board("Voting");
    await test(radio);
  } finally {
    await close();
    rmSync(dir, { recursive: true });
  }
}

// Each expected pick is adjudicated here by hand. The two alternate mandates
// change specific answers in the table and leave all other checks in force.
function scenarios(policy) {
  const tests = new Map();
  const quorum = policy === "ten";
  const tie = policy === "challenger" ? challenger : defender;
  const polls = [
    ["empty", [], "Quiet"],
    ["four", [[1, "phone", 1, 3, 1]], "Quiet"],
    ["five", [[0, "text", 1, 2, 3]], quorum ? "Quiet" : pick(challenger, 5)],
    ["nine", [[1, "phone", 1, 9, 0]], quorum ? "Quiet" : pick(defender, 9)],
    ["ten", [[1, "text", 1, 9, 1]], pick(defender, 10)],
    ["tie", [[1, "phone", 1, 7, 0], [2, "text", 1, 0, 7]], pick(tie, 14)],
    ["split", [[3, "text", 5, 2, 9], [4, "phone", 2, 9, 1]], pick(defender, 21)],
    ["repeat", [[0, "phone", 3, 8, 4], [2, "phone", 3, 0, 30]], pick(defender, 12)],
    ["channels", [[0, "phone", 8, 9, 3], [7, "text", 1, 1, 18]], pick(challenger, 31)],
    ["correction", [[0, "phone", 2, 50, 0], [33000, "restart"], [59999, "phone", 4, 1, 11],
      [59999, "phone", 3, 60, 0]], pick(challenger, 12)],
    ["limits", [[1, "text", 1, 1000000, 1000000], [2, "phone", 1, 1000000, 1000000]], pick(tie, 4000000)],
    ["zero", [[0, "text", 0, 99, 0]], "Quiet"],
    ["withdraw", [[0, "text", 1, 8, 6], [59999, "withdraw"]], "Withdrawn"],
    ["late-withdraw", [[0, "text", 1, 8, 6], [60000, "withdraw"]], pick(defender, 14)],
    ["outage", [[10000, "phone", 2, 11, 1], [13000, "text", 4, 2, 7],
      [59999, "restart", 65000], [65000, "text", 5, 0, 99]], pick(defender, 21)],
    ["late-report", [[0, "phone", 1, 8, 6], [60000, "text", 2, 0, 99],
      [60001, "phone", 3, 0, 50]], pick(defender, 14)],
  ];
  for (const [name, events, outcome] of polls) {
    tests.set(name, async r => {
      for (const [ms, op, ...args] of events) {
        r.at(ms);
        if (op === "restart") await r.restart(...args);
        else if (op === "withdraw") r.withdraw();
        else r.report(op, ...args);
      }
      const last = events.at(-1)?.[0] ?? 0;
      if (last < 60000) {
        r.at(59999);
        await r.step();
      }
      r.board(outcome === "Withdrawn" ? "Withdrawn" : "Voting");
      r.rows();
      assert.deepEqual(r.calls, []);
      r.at(Math.max(last, 60000));
      await r.step();
      const expected = typeof outcome === "string" ? undefined : outcome;
      for (let pass = 0; pass < 2; pass++) {
        if (pass) {
          r.at(150000);
          await r.restart();
          await r.step();
        }
        r.board(expected ? "Booked" : outcome, expected);
        r.rows(...(expected ? [booked(expected)] : []));
        assert.deepEqual(r.calls, expected ? [request(expected)] : []);
      }
    });
  }

  const a = pick(challenger, 15), b = pick(defender, 17, rival);
  function openPolls(r, two = false) {
    r.report("phone", 2, 4, 11);
    if (two) {
      r.start(rival);
      r.report("text", 3, 16, 1, rival);
    }
    r.at(60000);
  }

  tests.set("overlap", async r => {
    openPolls(r, true);
    const written = Promise.withResolvers(), release = Promise.withResolvers();
    r.wire.book = async (deliver, { pick }) => {
      const result = await deliver();
      if (pick.poll === first) {
        written.resolve();
        await release.promise;
      }
      return result;
    };
    const active = r.step();
    try {
      await Promise.race([written.promise, active.then(() => assert.fail("no booking"))]);
      r.withdraw();
      r.report("text", 4, 30, 0);
      r.board("Booking");
      r.rows(booked(a));
      await r.step(rival);
      r.board("Full", undefined, rival);
    } finally {
      release.resolve();
      await active;
    }
    await r.restart();
    r.board("Booked", a);
    r.board("Full", undefined, rival);
    r.rows(booked(a), refused(b));
    assert.deepEqual(r.calls, [request(a), request(b)]);
  });

  for (const poll of [first, rival]) {
    tests.set(poll === first ? "lost-booking" : "lost-refusal", async r => {
      openPolls(r, true);
      if (poll === rival) await r.step(first);
      const dropped = new Error("disconnected after commit");
      r.wire.book = async deliver => { await deliver(); throw dropped; };
      await assert.rejects(r.step(poll), err => err === dropped);
      delete r.wire.book;
      const rows = poll === first ? [booked(a)] : [booked(a), refused(b)];
      r.rows(...rows);
      await r.restart();
      r.board("Booking", undefined, poll);
      r.at(60001);
      await r.step(poll);
      if (poll === first) r.board("Booked", a);
      else r.board("Full", undefined, rival);
      r.rows(...rows);
      const writes = poll === first ? [request(a)] : [request(a), request(b)];
      assert.deepEqual(r.calls, [...writes, lookup(poll)]);
    });
  }

  tests.set("read-retry", async r => {
    openPolls(r);
    r.wire.book = async deliver => { await deliver(); return { tag: "TimedOut" }; };
    r.wire.find = () => ({ tag: "TimedOut" });
    await r.step();
    r.board("Checking");
    await r.step();
    r.board("Checking");
    delete r.wire.find;
    await r.restart();
    r.withdraw();
    await r.step();
    r.board("Booked", a);
    r.rows(booked(a));
    assert.deepEqual(r.calls, [request(a), lookup(), lookup()]);
  });

  tests.set("lost-read", async r => {
    openPolls(r);
    r.wire.book = async deliver => { await deliver(); return { tag: "TimedOut" }; };
    await r.step();
    const dropped = new Error("read reply lost");
    r.wire.find = async deliver => { await deliver(); throw dropped; };
    await assert.rejects(r.step(), err => err === dropped);
    delete r.wire.find;
    await r.restart(60001);
    r.board("Checking");
    await r.step();
    r.rows(booked(a));
    r.board("Booked", a);
    assert.deepEqual(r.calls, [request(a), lookup(), lookup()]);
  });

  tests.set("late-write", async r => {
    openPolls(r);
    let late;
    r.wire.book = deliver => { late = deliver; return { tag: "TimedOut" }; };
    await r.step();
    r.board("Checking");
    delete r.wire.book;
    await r.step();
    await r.step();
    assert.deepEqual(r.calls, [request(a), lookup()]);
    r.rows();
    r.board("Investigate");
    await late();
    await r.restart();
    await r.step();
    r.rows(booked(a));
    r.board("Investigate");
    assert.deepEqual(r.calls, [request(a), lookup()]);
  });

  for (const route of ["book", "find"]) {
    for (const field of ["poll", "slot", "song", "turnout"]) {
      tests.set("crossed-" + route + "-" + field, async r => {
        openPolls(r);
        if (route === "find") {
          r.wire.book = async deliver => { await deliver(); return { tag: "TimedOut" }; };
        }
        r.wire[route] = async deliver => {
          const result = await deliver();
          if (!result.value) return result;
          return { ...result, value: { ...result.value, [field]: field === "turnout" ? 16 : "other" } };
        };
        await r.step();
        if (route === "find") await r.step();
        r.board("Investigate");
        r.rows(booked(a));
        assert.deepEqual(r.calls, route === "book" ? [request(a)] : [request(a), lookup()]);
      });
    }
  }
  return tests;
}

export async function assess(root, binding, playlist, policy = "station") {
  const failures = [];
  const tests = scenarios(policy);
  for (const [name, test] of tests) {
    try {
      await studio(root, binding, playlist, test);
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      failures.push({ name, error });
    }
  }
  return { count: tests.size, failures };
}
