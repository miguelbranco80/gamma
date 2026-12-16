// Run after opening the answer key. This uses the ordinary SQLite runner,
// independent of review, its input search and its simulated worker.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";

assert.equal(process.argv.length, 3, "node clock-oracle.mjs RELEASE_DIRECTORY");
const root = resolve(process.argv[2]);
const gamma = process.env.GAMMA || resolve(import.meta.dirname, "../../../compiler/bin/gamma");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const key = readFileSync(join(root, "answers.json"));
assert.equal(hash(key), "a8def0fb18cffad8a60fd3a48e5da8739ac5ed77702de6753b0c68ce5bafc399");
assert.equal(readFileSync(join(root, "answers.sha256"), "utf8").trim(), hash(key) + "  answers.json");
const { original, candidates } = JSON.parse(key);

async function build(id) {
  const hits = candidates.filter(c => c.sha256.startsWith(id));
  if (id !== "original") assert.equal(hits.length, 1);
  const digest = id === "original" ? original : hits[0].sha256;
  const name = id === "original" ? "original" : digest;
  const source = readFileSync(join(root, "blind", name + ".gamma"));
  assert.equal(hash(source), digest);
  const dir = mkdtempSync(join(tmpdir(), "gamma-clock-"));
  try {
    const entry = join(dir, "dispatch.gamma"), output = join(dir, "dispatch.ts");
    writeFileSync(entry, source);
    execFileSync(gamma, ["build", entry, output, "--runtime-import", import.meta.resolve("@gamma/runtime")]);
    return await import(pathToFileURL(output));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function play({ dispatchMachine, dispatchViews }, { replyAt, alarmFirst, dispatchAt, cents, ready, expires }) {
  const order = "order-549", run = { artwork: "Night sky", copies: 75 };
  const quote = { cents, run, press: "Hill", ticket: "Q-8", ready, expires };
  const hill = Promise.withResolvers(), calls = [], events = [];
  let now = 0, store, claimed;
  store = new SqliteGammaStore({
    dbPath: ":memory:", bootId: "desk",
    // Let time pass only once SQLite has committed the booking claim.
    nowMs() {
      if (!claimed && store) {
        claimed = store.db.prepare("SELECT * FROM outbox WHERE kind='Press.book' AND status='Dispatched'").get();
        if (claimed) now = dispatchAt;
      }
      return now;
    },
    onTrace: t => events.push([t.eventKind, t.nowMs]),
  });
  try {
    const runner = createRunner(dispatchMachine, store, { execSend(c) {
      calls.push([c.kind, now]);
      if (c.kind === "Press.quote.pier") return { tag: "Busy" };
      if (c.kind === "Press.quote.hill") {
        assert.deepEqual(c.payload, { press: "Hill", run });
        return hill.promise;
      }
      assert.deepEqual(c.payload, { order, quote });
      return { tag: "Reserved", value: { order, press: "Hill", ticket: "Q-8" } };
    } });
    runner.create("job", { run, order, budget: cents, due: 18_000 });
    const pending = runner.pump("job");
    await tick();
    assert.deepEqual(calls, [["Press.quote.pier", 0], ["Press.quote.hill", 0]]);
    now = replyAt;
    if (alarmFirst) assert.equal((await runner.pump("job")).timersFired, 1);
    hill.resolve({ tag: "Offered", value: quote });
    await pending;
    if (!alarmFirst) {
      now = Math.max(now, 10_000);
      assert.equal((await runner.pump("job")).timersFired, 1);
    }
    const bookings = store.db.prepare("SELECT * FROM outbox WHERE kind='Press.book'").all();
    assert.equal(bookings.length, claimed ? 1 : 0);
    if (claimed) {
      assert.equal(bookings[0].status, "Settled");
      assert.equal(bookings[0].attempt_id, claimed.attempt_id);
      assert.equal(claimed.lease_until_ms, 10_000 + store.leaseDurationMs);
      assert.deepEqual(JSON.parse(claimed.payload_json), { order, quote });
    }
    const offered = "Press.quote.hill::Offered", select = ["Select", Math.max(replyAt, 10_000)];
    assert.deepEqual(events.filter(([e]) => e === offered || e === "Select"),
      alarmFirst ? [select] : [[offered, replyAt], select]);
    return {
      cutoff: claimed?.safe_until_ms, calls: calls.slice(2),
      expired: events.filter(([e]) => e === "Press.book::Expired").map(([, at]) => at),
      view: dispatchViews.v1(runner.getState("job").state),
    };
  } finally { store.close(); }
}

function* schedules() {
  const orders = [[9_999, false], [10_000, false], [10_000, true], [10_001, false], [10_001, true]];
  const handoffs = [10_001, 11_999, 12_000, 12_001, 14_999, 15_000, 15_001];
  for (const cents of [700, Number.MAX_SAFE_INTEGER]) {
    for (const [ready, expires] of [[12_000, 15_000], [15_000, 12_000]]) {
      for (const [replyAt, alarmFirst] of orders) for (const dispatchAt of handoffs) {
        yield { replyAt, alarmFirst, dispatchAt, cents, ready, expires };
      }
    }
  }
}

function expected(id, { replyAt, alarmFirst, ready, expires, dispatchAt }) {
  const accepted = replyAt < 10_000 || (id === "65e2f" && !alarmFirst && replyAt === 10_000);
  const cutoff = id === "99ed7" ? expires : Math.min(ready, expires);
  const send = accepted && dispatchAt < cutoff;
  return {
    cutoff: accepted ? cutoff : undefined,
    calls: send ? [["Press.book", dispatchAt]] : [],
    expired: accepted && !send ? [dispatchAt] : [],
    view: send ? "Reserved Hill / Q-8" : "Unavailable",
  };
}

for (const id of ["original", "65e2f", "99ed7"]) {
  const program = await build(id);
  let runs = 0, reserved = 0, expired = 0;
  for (const input of schedules()) {
    const actual = await play(program, input);
    assert.deepEqual(actual, expected(id, input), id + " " + JSON.stringify(input));
    runs++;
    reserved += actual.calls.length;
    expired += actual.expired.length;
  }
  assert.equal(runs, 140);
  console.log(id + " · " + runs + " runs · " + reserved + " reserved · " + expired +
    " expired · " + (runs - reserved - expired) + " never queued");
}
