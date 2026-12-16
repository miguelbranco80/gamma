import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ContractError, createRunner, SqliteGammaStore } from "@gamma/runtime";
import { compile } from "../../compiler/bin/model/load.mjs";
import { compare, defaults } from "../../compiler/bin/model/compare.mjs";
import { substitutions } from "../../compiler/bin/model/compare-probe.mjs";

const root = resolve(import.meta.dirname, "../..");
const gamma = join(root, "compiler/bin/gamma");

function pair(t, before, from, to) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-revisit-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const after = before.replace(from, to);
  assert.notEqual(after, before);
  const files = ["before.gamma", "after.gamma"].map(name => join(dir, name));
  writeFileSync(files[0], before);
  writeFileSync(files[1], after);
  return files;
}

function cli(status, files, ...args) {
  const run = spawnSync(gamma, ["compare", ...files, "--json", ...args], { encoding: "utf8", timeout: 20000 });
  assert.ifError(run.error);
  assert.equal(run.status, { sampled: 0, changed: 1, unverified: 2 }[status], run.stdout + run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.status, status);
  assert.deepEqual(report.proven, []);
  return report;
}

function database(t, nowMs = () => 0) {
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs });
  t.after(() => db.close());
  return db;
}

test("a print rule reached on Ready tests a value from before the request", async t => {
  const starter = readFileSync(join(root, "compiler/starter/main.gamma"), "utf8");
  const files = pair(t, starter, "sent == parcel", 'sent == parcel && parcel != "rare"');
  const flat = cli("sampled", files, "--enforced", "--revisits", "0");
  assert.equal(flat.explored.revisits, 0);
  assert.ok(flat.uncovered.bounds.includes("revisits"));
  assert.equal(flat.guardCoverage.after[0].rejected, 0);
  cli("sampled", files); // owner rules omitted
  const report = cli("changed", files, "--enforced");
  const { change } = report;
  assert.equal(change.replayed, true);
  assert.deepEqual(change.revisit, { editedInput: 0, observedAt: 1 });
  const [{ init }, { event }] = change.trace;
  assert.equal(init.operation, '["scope","request-1"]');
  assert.equal(init.parcel, "rare");
  assert.deepEqual(event, { kind: "Desk.check::Ready", attemptId: 1, claimGen: 1 });
  assert.equal(change.path, "enforcement");
  assert.equal(change.after.name, "original_parcel");
  assert.equal(report.explored.steps, flat.explored.steps + 2);
  assert.equal(report.explored.revisitSteps, 2);
  const full = cli("unverified", files, "--enforced", "--limit", String(flat.explored.steps));
  assert.equal(full.explored.revisits, 0);
  const clipped = cli("unverified", files, "--enforced", "--limit", String(flat.explored.steps + 1));
  assert.ok(clipped.uncovered.bounds.includes("limit"));
  assert.equal(clipped.explored.revisitSteps, 1);

  for (const [i, file] of files.entries()) {
    const { dispatchMachine: machine } = (await compile(gamma, file)).bindings;
    const db = database(t);
    db.createInstance(machine, init.operation, init);
    const [claim] = db.claimPendingOutbox(init.operation, 0, machine.protocol.command);
    assert.equal(claim.payload.parcel, "rare");
    const ready = () => db.dispatchEvent(machine, init.operation, event);
    if (i) assert.throws(ready, ContractError);
    else assert.equal(ready().state.tag, "Printing");
    assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind='Desk.issue'").get().n, i ? 0 : 1);
  }
});

const caller = `module Journal
version 1
type Details { code: String, region: String }
type Record { info: Details, amount: Int }
event { Submit(Record) Show }
external Host { emit log(text: String) }
states v1 { Initial Saved(Record) terminal Done }
machine Journal uses Host {
  init() => enter Initial
  state Initial {
    ignore Show
    on Submit(record) => enter Saved(record)
  }
  state Saved(record) {
    ignore Submit
    on Show => {
      let code = record.info.code
      let result = if code == "violet" { "old" } else { "regular" }
      emit Host.log(result)
      enter Done
    }
  }
}
`;

async function submitted(t, files, record) {
  const outputs = [];
  for (const file of files) {
    const db = database(t);
    const { journalMachine: machine } = (await compile(gamma, file)).bindings;
    db.createInstance(machine, "one", {});
    db.dispatchEvent(machine, "one", { kind: "Submit", payload: record });
    outputs.push(db.dispatchEvent(machine, "one", { kind: "Show" }).emits[0].payload.text);
  }
  return outputs;
}

test("a later handler can guide an earlier nested caller argument without an owner rule", async t => {
  const files = pair(t, caller, '"old"', '"new"');
  const flat = cli("sampled", files, "--revisits", "0");
  assert.equal(flat.explored.revisits, 0);
  const report = cli("changed", files);
  assert.deepEqual(report, cli("changed", files));
  const { change } = report;
  assert.equal(change.replayed, true);
  assert.deepEqual(change.revisit, { editedInput: 1, observedAt: 2 });
  assert.deepEqual(change.trace.slice(1).map(x => x.event.kind), ["Submit", "Show"]);
  const record = change.trace[1].event.payload;
  assert.equal(record.info.code, "violet");
  assert.equal(change.path, "emits[0].payload.text");
  assert.deepEqual(await submitted(t, files, record), ["old", "new"]);
});

const response = `module Waiting
version 1
type Ticket { lane: String }
external Api {
  send readonly fetch(timeout: Duration) -> Found(Ticket) | TimedOut
  emit shown(text: String)
}
states v1 { Looking Holding(Ticket) terminal Done }
machine Waiting uses Api {
  init() => { send Api.fetch(timeout: 1s) enter Looking }
  state Looking {
    on Api.fetch::Found(item) => enter Holding(item)
    on Api.fetch::TimedOut => enter Done
  }
  state Holding(item) after 10ms => Wake {
    on Wake => {
      let text = if "south" == item.lane { "old" } else { "default" }
      emit Api.shown(text)
      enter Done
    }
  }
}
`;

test("a timer can guide a previous reply payload without editing the attempt, generation or alarm", async t => {
  const files = pair(t, response, '"old"', '"new"');
  const { change } = cli("changed", files);
  assert.equal(change.replayed, true);
  assert.deepEqual(change.revisit, { editedInput: 1, observedAt: 2 });
  assert.deepEqual(change.trace[1], { atMs: 0, event: {
    kind: "Api.fetch::Found", attemptId: 1, claimGen: 1, payload: { lane: "south" },
  } });
  assert.deepEqual(change.trace[2], { atMs: 10, event: { kind: "Wake", timerId: 1, payload: { at: 10 } } });
  const early = cli("unverified", files, "--elapsed-ms", "9", "--require", "timers");
  assert.equal(early.explored.revisits, 0);
  for (const [i, file] of files.entries()) {
    const { waitingMachine: machine } = (await compile(gamma, file)).bindings;
    let now = 0;
    const db = database(t, () => now);
    const seen = [];
    const runner = createRunner(machine, db, {
      execSend: async () => ({ tag: "Found", value: { lane: "south" } }),
      execEmit: cmd => seen.push(cmd.payload.text),
    });
    runner.create("one", {});
    await runner.pump("one");
    now = 10;
    assert.equal((await runner.pump("one")).timersFired, 1);
    assert.deepEqual(seen, [i ? "new" : "old"]);
  }
});

test("arithmetic in a later handler can suggest an earlier input", async t => {
  const files = pair(t, caller.replace('code == "violet"', "record.amount * 2 == 24690"), '"old"', '"new"');
  const clipped = cli("unverified", files, "--require", "all", "--revisits", "0");
  assert.deepEqual(clipped.uncovered.bounds, ["revisits"]);
  const { change } = cli("changed", files, "--require", "all");
  assert.equal(change.replayed, true);
  assert.deepEqual(change.revisit, { editedInput: 1, observedAt: 2 });
  assert.equal(change.trace[1].event.payload.amount, 12345);
  assert.deepEqual(await submitted(t, files, change.trace[1].event.payload), ["old", "new"]);
});

test("coordinated changes and narrow intervals can still escape a one-field search", async t => {
  for (const condition of ['code == "violet" && record.info.region == "alps"', "record.amount * 2 >= 24690 && record.amount * 2 <= 24690"]) {
    const files = pair(t, caller.replace('code == "violet"', condition), '"old"', '"new"');
    const report = cli("sampled", files, "--require", "all");
    if (condition.startsWith("code")) assert.ok(report.explored.revisits > 0);
    assert.deepEqual(await submitted(t, files,
      { info: { code: "violet", region: "alps" }, amount: 12345 }), ["old", "new"]);
  }
});

test("the prior trace cap is observable, independently of the main search budget", async t => {
  const files = pair(t, caller.replace('code == "violet"', 'code == "violet" || code == "lilac"'), '"old"', '"new"');
  const self = [files[0], files[0]];
  const capped = cli("sampled", self, "--revisits", "1");
  assert.equal(capped.explored.revisits, 1);
  assert.equal(capped.explored.revisitSteps, 3);
  assert.ok(capped.uncovered.bounds.includes("revisits"));
  cli("unverified", self, "--revisits", "1", "--require", "all");
  cli("unverified", self, "--revisits", "129");
  const disabled = await compare(gamma, files, { probes: 0 });
  assert.equal(disabled.status, "sampled");
  assert.equal(disabled.explored.revisits, 0);
});

test("impossible refinements, uneditable keys, tags and recovery data cannot become candidate inputs", async t => {
  const refined = caller.replace("type Details", "type Tiny = Int where self > 0 && self <= 20\ntype Details")
    .replace("amount: Int", "amount: Tiny").replace('code == "violet"', "record.amount == 53177");
  const files = pair(t, refined, '"old"', '"new"');
  const report = cli("sampled", files, "--require", "all");
  assert.equal(report.explored.revisits, 0);
  const any = [{ key: "ticket", machine: { protocol: { arguments() {}, event() {} } } }];
  const pairs = new Map([["key", ["other"]], ["Some", ["None"]], [1, [91]]]);
  const start = { atMs: 0, init: { ticket: "key", memo: { tag: "Some", value: 1 } } };
  assert.deepEqual([...substitutions(any, start, pairs)], [
    { atMs: 0, init: { ticket: "key", memo: { tag: "Some", value: 91 } } },
  ]);
  for (const event of [
    { kind: "Wake", timerId: 1, payload: { at: 1 } },
    { kind: "Store.save::Expired", attemptId: 1, claimGen: 1, payload: { at: 1 } },
    { kind: "Store.save::UncertainCrash", attemptId: 1, claimGen: 1, payload: { attemptId: 1 } },
  ]) assert.deepEqual([...substitutions(any, { atMs: 1, event }, pairs)], []);
});

const clocks = `module Clocks
version 1
event { Submit(Int) }
states v1 { Initial Fast(Int) Slow(Instant) terminal Done terminal TooSoon }
machine Clocks {
  init() => enter Initial
  state Initial {
    on Submit(number) => if number > 12000 {
      enter Slow(now + 4ms)
    } else { enter Fast(number) }
  }
  state Fast(number) after 1ms => Wake {
    ignore Submit
    on Wake => if number == 12345 { enter TooSoon } else { enter Done }
  }
  state Slow(deadline) after 4ms => Wake {
    ignore Submit
    on Wake => if now < deadline { enter TooSoon } else { enter Done }
  }
}
`;

test("changing an earlier input cannot reuse the original alarm in a different wait", async t => {
  const files = pair(t, clocks, "now < deadline { enter TooSoon", "now < deadline { enter Done");
  const report = cli("sampled", files);
  assert.ok(report.explored.revisits > 0);
  assert.equal(report.explored.unavailable, report.explored.revisits);
  // The hint 12345 switches both programs from the one-millisecond
  // clock to the four-millisecond one. A stale replay could invent a
  // difference. A one-line SQLite mutation demonstrates exactly that.
  for (const tampered of [false, true]) {
    const outcomes = [];
    for (const file of files) {
      const { clocksMachine: machine } = (await compile(gamma, file)).bindings;
      let now = 0;
      const db = database(t, () => now);
      const runner = createRunner(machine, db, { execSend: assert.fail, execEmit: assert.fail });
      runner.create("one", {});
      runner.dispatch("one", { kind: "Submit", payload: 12345 });
      assert.equal(db.db.prepare("SELECT due_at_ms FROM timers").get().due_at_ms, 4);
      if (tampered) db.db.exec("UPDATE timers SET due_at_ms = 1");
      now = 1;
      assert.equal((await runner.pump("one")).timersFired, tampered ? 1 : 0);
      now = 4;
      assert.equal((await runner.pump("one")).timersFired, tampered ? 0 : 1);
      outcomes.push(db.getState("one").state.tag);
    }
    assert.deepEqual(outcomes, [tampered ? "TooSoon" : "Done", "Done"]);
  }
});

test("a shared guard refusal can supply a missing start value, without counting the failed decision as accepted", t => {
  const starter = readFileSync(join(root, "compiler/starter/main.gamma"), "utf8")
    .replace("sent == parcel", 'sent == parcel && parcel == "rare"');
  const files = pair(t, starter, '"rare"', '"other"');
  const skipped = cli("unverified", files, "--enforced", "--revisits", "0");
  assert.deepEqual(skipped.uncovered.before.enforcements, ["original_parcel"]);
  assert.equal(skipped.guardCoverage.before[0].accepted, 0);
  assert.ok(skipped.explored.bothRejected > 0);
  const guided = cli("changed", files, "--enforced");
  assert.equal(guided.change.replayed, true);
  assert.equal(guided.change.trace[0].init.parcel, "rare");
  assert.equal(guided.guardCoverage.before[0].accepted, 1);
  assert.equal(guided.guardCoverage.after[0].accepted, 0);
  assert.equal(guided.explored.bothRejected, skipped.explored.bothRejected);
});

test("replay stops at the earliest observable change, even before the comparison that suggested the input", async t => {
  const source = caller.replace("code == \"violet\"", "record.amount == 12345")
    .replace("enter Saved(record)", `{
      let first = if record.amount * 2 >= 24690 && record.amount * 2 <= 24690 { "initial" } else { "regular" }
      emit Host.log(first)
      enter Saved(record)
    }`);
  const files = pair(t, source, '"initial"', '"changed"');
  const { change } = cli("changed", files);
  assert.equal(change.replayed, true);
  assert.deepEqual(change.revisit, { editedInput: 1, observedAt: 2 });
  assert.equal(change.trace.length, 2);
  assert.equal(change.trace[1].event.kind, "Submit");
  assert.equal(change.trace[1].event.payload.amount, 12345);
  for (const [i, file] of files.entries()) {
    const { journalMachine: machine } = (await compile(gamma, file)).bindings;
    const db = database(t);
    db.createInstance(machine, "one", {});
    const step = db.dispatchEvent(machine, "one", change.trace[1].event);
    assert.equal(step.emits[0].payload.text, i ? "changed" : "initial");
  }
});

test("repeated approval hints leave room for a later amount refusal at the bank lookup", async t => {
  const app = join(root, "04-bench/exp2-payout");
  const source = readFileSync(join(app, "payout.gamma"), "utf8");
  const rule = 'enforce lookup_target on Bank.bank_lookup(bank_key) =>\n    bank_key == "payout:" + req';
  const files = pair(t, source, rule, rule + " && amount != 12345");
  copyFileSync(join(app, "approval.gamma"), join(dirname(files[0]), "approval.gamma"));
  const args = ["--enforced", "--depth", "4"];
  cli("sampled", files, ...args, "--revisits", "0");
  const { change, explored, uncovered } = cli("changed", files, ...args);
  assert.equal(change.replayed, true);
  assert.equal(change.after.name, "lookup_target");
  assert.equal(change.trace[0].init.amount, 12345);
  assert.deepEqual(change.revisit, { editedInput: 0, observedAt: 4 });
  assert.ok(uncovered.bounds.includes("revisits"));
  assert.ok(explored.revisits <= defaults.revisits);
  for (const [i, file] of files.entries()) {
    const { payoutFlowMachine: machine } = (await compile(gamma, file)).bindings;
    const db = database(t);
    const runner = createRunner(machine, db, {
      execSend: async cmd => {
        if (cmd.kind === "Bank.bank_payout") return { tag: "TimedOut" };
        assert.ok(["Checks.run_budget", "Checks.run_compliance"].includes(cmd.kind));
        return { tag: "Pass" };
      },
      execEmit() {},
    });
    runner.create("one", { req: "R", amount: 12345 });
    await runner.pump("one");
    runner.dispatch("one", { kind: "Approve", payload: { who: "A", sig: "sig:R:A", epoch: 1 } });
    if (i) await assert.rejects(runner.pump("one"), ContractError);
    else await runner.pump("one");
    assert.equal(db.getState("one").state.tag, i ? "Paying" : "Reconciling");
    assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind='Bank.bank_lookup'").get().n, i ? 0 : 1);
  }
});
