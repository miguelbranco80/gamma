// Independent SQLite schedules for the seven rows in verification-results.md.
// Run after building the compiler. Local clocks and adapters are simulated.
// The bare fixtures omit every contract. The final pair restores the original
// compliance guard to distinguish a blocked creation from an outbox mismatch.
import assert from "node:assert/strict";
import { compareAmounts } from "./original-amounts.mjs";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { SqliteGammaStore, createRunner, ContractError } from "@gamma/runtime";

assert.equal(process.argv.length, 3, "Usage: node 04-bench/automatic/original-controls.mjs NEW_DIRECTORY");
const root = resolve(import.meta.dirname, "../..");
const gamma = join(root, "compiler/bin/gamma");
const out = resolve(process.argv[2]);
mkdirSync(out);
const source = path => readFileSync(join(root, "04-bench", path), "utf8");
const literal = (path, name) => {
  const marker = "const " + name + " = `";
  const pieces = source(path).split(marker);
  assert.equal(pieces.length, 2, path);
  const code = pieces[1].split("`;")[0];
  assert.doesNotMatch(code, /\$\{|\\/);
  return code;
};
const replace = (src, from, to) => {
  assert.equal(src.split(from).length, 2, from);
  return src.replace(from, to);
};
// Fixture-specific. These files have one-line contracts or multiline
// contracts ending with } alone at the left margin. Preserve line numbers.
const strip = src => {
  const code = src.replace(/^contract \{(?:[^\n]*\}|[^\n]*\n[^]*?^\})[ \t]*$/gm, s => s.replace(/[^\n]/g,""));
  assert.doesNotMatch(code, /^\s*(?:contract|enforce|witness|invariant|assumes|fair|liveness)\b/m);
  assert.deepEqual(code.match(/^view\b.*/gm), src.match(/^view\b.*/gm));
  return code;
};
const timer = literal("timers.test.mjs", "source");
const request = literal("attempts.test.mjs", "restart");
// progress.test supplies the formula separately from the machine text.
const idle = literal("progress.test.mjs", "window") + "\ncontract { liveness test: always (in Idle) }";
const publish = source("exp5-publish/publish.gamma");
const payout = source("exp2-payout/payout.gamma");
// stay-idle is a hypothetical comparison. The original fixture starts in Idle and leaves it.
const programs = {
  "keep-timer": replace(timer, "Reset => { enter", "Reset => { stay"), timer,
  "keep-request": replace(request, "on Restart => { send API.fetch(timeout: 1s) enter Waiting }", "on Restart => stay Waiting"),
  request, "stay-idle": replace(idle, "Begin => enter Busy", "Begin => stay Idle"), idle,
  publish, refused: replace(publish, "if decision.accepted", "if !decision.accepted"),
  payout, reset: replace(payout, "p.attempts + 1", "1"),
  amount: replace(payout, "send Checks.run_compliance(req, amount", "send Checks.run_compliance(req, 1"),
  cutoff: replace(payout, "let safe_until = now + 6d", "let safe_until = now + 8d"),
};
for (const [name, code] of Object.entries({ ...programs, guarded: programs.amount })) {
  const path = join(out, name);
  mkdirSync(path);
  writeFileSync(join(path, "main.gamma"), name === "guarded" ? code : strip(code));
  if (["publish", "refused"].includes(name)) {
    writeFileSync(join(path, "protocol.gamma"), strip(source("exp5-publish/protocol.gamma")));
  } else if (["payout", "amount", "cutoff", "reset", "guarded"].includes(name)) {
    const approval = source("exp2-payout/approval.gamma");
    writeFileSync(join(path, "approval.gamma"), name === "guarded" ? approval : strip(approval));
  }
}

// Keep declared versions out of the inputs to the bare review. The
// optional owner run uses the original declarations with the same edit.
for (const [name, code] of Object.entries(programs)) {
  const dir = join(out,"declared",name);
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,"main.gamma"),code);
  if (["publish","refused"].includes(name))
    writeFileSync(join(dir,"protocol.gamma"),source("exp5-publish/protocol.gamma"));
  if (["payout","amount","cutoff","reset"].includes(name))
    writeFileSync(join(dir,"approval.gamma"),source("exp2-payout/approval.gamma"));
}

const day = 86_400_000;
const db = (name, clock, bootId = "first") => new SqliteGammaStore({
  dbPath: join(out, name + ".sqlite"), bootId, nowMs: () => clock.ms,
});
const data = {};
const log = (name, value) => {
  data[name] = value;
  writeFileSync(join(out, "observed.json"), JSON.stringify(data, null, 2) + "\n");
  console.log(name, JSON.stringify(value));
};
const builds = new Map();
async function build(id, path = join(out, id, "main.gamma")) {
  if (!builds.has(id)) {
    const generated = join(out, id + ".ts");
    execFileSync(gamma, ["build", path, generated, "--local"], { stdio: "pipe" });
    builds.set(id, await import(pathToFileURL(generated).href));
  }
  return builds.get(id);
}
const quiet = { execEmit: assert.fail, execSend: assert.fail };
for (const id of ["keep-timer", "timer"]) {
  const { wakeMachine } = await build(id);
  const clock = { ms: 0 };
  const s = db(id, clock);
  const runner = createRunner(wakeMachine, s, quiet);
  const get = () => runner.getState("a").state.tag;
  try {
    runner.create("a", {});
    for (let i = 1; i <= 100; i++) {
      clock.ms = i * 29;
      await runner.pump("a");
      if (get() === "Done") break;
      assert.ok(runner.dispatch("a", { kind: "Reset" }).accepted);
      assert.equal(s.deriveWake("a").dueAtMs, id === "timer" ? clock.ms + 30 : 30);
    }
    const cancelled = s.db.prepare("SELECT COUNT(*) n FROM timers WHERE status='Cancelled'").get().n;
    const status = get();
    const due = s.deriveWake("a").dueAtMs ?? null;
    assert.deepEqual([cancelled, status, due], id === "timer" ? [100, "Waiting", 2930] : [0, "Done", null]);
    clock.ms += 30;
    await runner.pump("a");
    assert.equal(get(), "Done");
    log(id, { cancelled, status, due, whenResetsStop: get() });
  } finally { s.close(); }
}
for (const id of ["keep-request", "request"]) {
  const { restartMachine } = await build(id);
  const clock = { ms: 0 };
  const s = db(id, clock);
  let calls = 0;
  const runner = createRunner(restartMachine, s, {
    execEmit: assert.fail,
    async execSend(cmd) {
      assert.equal(cmd.kind, "API.fetch");
      clock.ms += 9;
      if (++calls <= 100) assert.ok(runner.dispatch("a", { kind: "Restart" }).accepted);
      return { tag: "Ok" };
    },
  });
  try {
    runner.create("a", {});
    for (let i = 0; i < 100; i++) await runner.pump("a");
    const status = runner.getState("a").state.tag;
    const rows = s.db.prepare("SELECT status, count(*) n FROM outbox GROUP BY status").all();
    const counts = Object.fromEntries(rows.map(row => [row.status, row.n]));
    assert.deepEqual(counts, id === "request" ? { Cancelled: 100, Pending: 1 } : { Settled: 1 });
    assert.equal(status, id === "request" ? "Waiting" : "Done");
    const replies = calls;
    assert.equal(replies, id === "request" ? 100 : 1);
    await runner.pump("a");
    assert.equal(runner.getState("a").state.tag, "Done");
    log(id, { status, replies, counts, whenRestartsStop: "Done" });
  } finally { s.close(); }
}
for (const id of ["stay-idle", "idle"]) {
  const { windowMachine } = await build(id);
  const clock = { ms: 0 }, s = db(id, clock);
  try {
    s.createInstance(windowMachine, "a", {});
    const next = s.dispatchEvent(windowMachine, "a", { kind: "Begin" }).state.tag;
    assert.equal(next, id === "idle" ? "Busy" : "Idle");
    const due = s.deriveWake("a").dueAtMs ?? null;
    assert.equal(due, id === "idle" ? 1000 : null);
    const r = createRunner(windowMachine,s,quiet);
    clock.ms = 999;
    assert.equal((await r.pump("a")).timersFired,0);
    clock.ms = 1000;
    const {timersFired} = await r.pump("a");
    const ending = r.getState("a").state.tag;
    assert.deepEqual([timersFired,ending],id==="idle" ? [1,"Done"] : [0,"Idle"]);
    log(id, { next, due, ending });
  } finally { s.close(); }
}

// The real local worker runs against a repository with an independently
// chosen head. It can return a genuine refusal or a genuine acceptance.
const worker = join(out, "worker");
mkdirSync(worker);
for (const file of ["protocol.gamma", "indexer.gamma"]) {
  const src = source("exp5-publish/" + file);
  writeFileSync(join(worker, file), strip(src));
}
const { indexerProgram } = await build("indexer", join(worker, "indexer.gamma"));
for (const id of ["publish", "refused"]) for (const win of [false, true]) {
  const name = id + (win ? "-accept" : "-decline");
  const { openPublish } = await build(id);
  const previous = win ? "-" : "peer";
  let decision;
  const externals = {
    Objects: { async inspect({ blob }) { return { tag: "Present", value: blob }; } },
    Repository: {
      async current() { return { tag: "Head", value: previous }; },
      async apply({ edit, observed, accept }) {
        assert.equal(observed, previous);
        assert.equal(accept, win);
        decision = { change: edit, previous, accepted: win, revision: win ? "ours" : previous };
        return { tag: "Stored" };
      },
      async find({ edit }) {
        assert.deepEqual(edit, decision.change);
        return { tag: "Known", value: decision };
      },
    },
  };
  const open = () => openPublish({
    db: join(out, name + ".sqlite"), writer: indexerProgram, externals,
    verify: (edit, reply) => isDeepStrictEqual(edit, decision?.change) && isDeepStrictEqual(reply, decision),
  });
  const first = open();
  try {
    first.for("one").submit("job", { channel: "guide", base: "-", blob: "blob" });
    for (let i = 0; i < 12; i++) { first.flush(); if (await first.step() === 0) break; }
  } finally { await first.close(); }
  const next = open();
  try {
    const answer = next.for("one").resume("job").status("v1");
    const expected = id === "publish" ? win : !win;
    assert.equal(answer.status, expected ? "Published" : "Conflict");
    assert.equal(answer.revision.value, decision.revision);
    log(name, { accepted: decision.accepted, answer });
  } finally { await next.close(); }
}

// An external posting is a real insert into this second database.
const recipient = new DatabaseSync(join(out, "bank.sqlite"));
recipient.exec("CREATE TABLE posted (test TEXT, ref TEXT, units INTEGER, at_ms INTEGER, receipt TEXT) STRICT");
const entries = name => recipient.prepare("SELECT ref,units,at_ms,receipt FROM posted WHERE test=? ORDER BY rowid").all(name);
function post(name, ref, units, at, retain = 0) {
  const rows = entries(name);
  const prior = rows.find(r => r.ref === ref && at - r.at_ms < retain);
  if (prior) return prior.receipt;
  const receipt = "receipt-" + (rows.length + 1);
  recipient.prepare("INSERT INTO posted VALUES (?,?,?,?,?)").run(name, ref, units, at, receipt);
  return receipt;
}
const signed = { kind: "Approve", payload: { who: "ria", sig: "sig:ticket:ria", epoch: 1 } };
// All full payouts use a valid approval and two passing checks.
// many       Each attempt and lookup times out. Count persisted requests.
// dispute    The first debit commits but its answer is lost. Retry is refused.
// restart    Queue at day 5. Reopen just after seven-day retention expires.
// long       Same schedule, with 30 days of retention.
// one-day    Hand off just before the six-day cutoff. Deliver a day later.
// late       One extra millisecond reaches the retention boundary.
async function full(id, scenario, amount = 100) {
  const name = id + "-" + scenario + "-" + amount;
  const { payoutFlowMachine: m } = await build(id);
  const clock = { ms: 0 };
  const delayed = scenario === "late" || scenario === "one-day";
  let s = db(name, clock), budget, compliance, paid = [], lookups = 0, inFlight;
  const runner = () => createRunner(m, s, {
    execEmit() {},
    async execSend({ kind, payload, safeUntilMs, timeoutMs }) {
      function timeout(expected) {
        assert.equal(timeoutMs,expected);
        clock.ms += timeoutMs;
        return {tag:"TimedOut"};
      }
      if (kind === "Checks.run_budget") { budget = payload.amount; return { tag: "Pass" }; }
      if (kind === "Checks.run_compliance") { compliance = payload.amount; return { tag: "Pass" }; }
      if (kind === "Bank.bank_lookup") { lookups++; return timeout(5000); }
      assert.equal(kind, "Bank.bank_payout");
      assert.equal(payload.key, "payout:ticket");
      assert.equal(payload.amount, amount);
      paid.push({ at: clock.ms, cutoff: safeUntilMs, amount: payload.amount });
      if (scenario === "many") return timeout(10000);
      if (scenario === "dispute" && paid.length === 2) return { tag: "Fatal", value: "refused second attempt" };
      if (delayed && paid.length === 2) {
        inFlight = structuredClone(payload);
        return timeout(10000);
      }
      const commit = post(name, payload.key, amount, clock.ms, scenario === "long" ? 30 * day : 7 * day);
      if (scenario === "immediate" || paid.length === 2) return { tag: "Paid", value: commit };
      return timeout(10000);
    },
  });
  try {
    let r = runner();
    r.create("p", { req: "ticket", amount });
    assert.ok(r.dispatch("p", signed).accepted);
    await r.pumpUntilQuiescent("p", 12);
    if (scenario === "many" || scenario === "dispute") {
      for (let i = 1; i <= 6; i++) {
        clock.ms += 5000;
        await r.pumpUntilQuiescent("p", 12);
      }
    } else if (scenario !== "immediate") {
      clock.ms = 5 * day;
      const [alarm] = s.findDueTimers("p", clock.ms);
      assert.equal(alarm.name, "RetryNow");
      const event = { kind: alarm.name, timerId: alarm.timerId, payload: { at: alarm.dueAtMs } };
      assert.ok(r.dispatch("p", event).accepted);
      assert.equal(paid.length, 1);
      const pending = s.db.prepare("SELECT safe_until_ms FROM outbox WHERE kind='Bank.bank_payout' AND status='Pending'").get();
      assert.equal(pending.safe_until_ms, (id === "cutoff" ? 8 : 6) * day);
      s.close();
      clock.ms = delayed ? 6 * day - 1 : 7 * day + 1;
      s = db(name, clock, "second");
      r = runner();
      await r.pumpUntilQuiescent("p", 12);
      if (delayed) {
        assert.equal(r.getState("p").state.tag, "NeedsReconciliation");
        assert.equal(entries(name).length, 1);
        clock.ms = paid.at(-1).at + day + Number(scenario === "late");
        post(name, inFlight.key, inFlight.amount, clock.ms, 7 * day);
      }
    }
    const state = r.getState("p").state;
    const n = s.db.prepare("SELECT count(*) n FROM outbox WHERE kind='Bank.bank_payout'").get().n;
    const commits = entries(name).length;
    assert.equal(budget, amount);
    assert.equal(compliance, id === "amount" ? 1 : amount);
    assert.deepEqual(paid.map(x => x.cutoff), Array(paid.length).fill((id === "cutoff" ? 8 : 6) * day));
    if (scenario === "many") {
      assert.deepEqual([n, paid.length, state.tag], id === "reset" ? [7, 7, "RetryWait"] : [5, 5, "NeedsReconciliation"]);
      assert.deepEqual(paid.map(x=>x.at),Array.from({length:n},(_,i)=>i*20000));
      assert.equal(lookups,n);
      if (id === "reset") assert.equal(state.value.attempts, 1);
    } else if (scenario === "dispute") {
      assert.deepEqual([n, commits, state.tag], [2, 1, id === "reset" ? "Rejected" : "NeedsReconciliation"]);
    } else if (scenario === "immediate") {
      assert.deepEqual([n, commits, state.tag], [1, 1, "Paid"]);
    } else if (delayed) {
      assert.deepEqual([n, paid.length, commits, state.tag], [2, 2, scenario === "late" ? 2 : 1, "NeedsReconciliation"]);
    } else {
      const expired = id === "payout";
      assert.deepEqual([n, paid.length, commits, state.tag],
        [2, expired ? 1 : 2, expired || scenario === "long" ? 1 : 2, expired ? "NeedsReconciliation" : "Paid"]);
    }
    log(name, { budget, compliance, queued: n, sends: paid, lookups, commits, state: state.tag, attempts: state.value?.attempts });
  } finally { s.close(); }
}
for (const id of ["payout", "amount"]) for (const units of [100, 1]) await full(id, "immediate", units);
for (const id of ["payout", "reset"]) for (const scenario of ["many", "dispute"]) await full(id, scenario);
for (const id of ["payout", "cutoff"]) await full(id, "restart");
await full("cutoff", "long");
await full("payout", "one-day");
await full("payout", "late");
for (const amount of [100, 1]) {
  const { payoutFlowMachine: m } = await build("guarded");
  const s = db("owner-" + amount, { ms: 0 });
  try {
    const launch = () => s.createInstance(m, "p", { req: "ticket", amount });
    if (amount === 100) assert.throws(launch, ContractError);
    else launch();
    const n = s.db.prepare("SELECT count(*) n FROM outbox").get().n;
    assert.equal(n, amount === 100 ? 0 : 2);
    assert.equal(!!s.getState("p"), amount === 1);
    log("guard-" + amount, { queued: n, created: !!s.getState("p") });
  } finally { s.close(); }
}

recipient.close();
assert.equal(Object.keys(data).length, 25);

const amounts = {};
for (const id of ["payout","reset","cutoff","amount"])
  amounts[id] = compareAmounts(id,(await build(id)).payoutFlowMachine);
writeFileSync(join(out,"amounts.json"),JSON.stringify(amounts,null,2)+"\n");
