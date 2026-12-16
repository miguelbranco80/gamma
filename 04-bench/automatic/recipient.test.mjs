// A compiler-only limit is tested against both TLC's unmodified labelled
// graph and an unrelated SQLite recipient, using generated executable code.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SqliteGammaStore } from "@gamma/runtime";
import { stripped, invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const payout = "04-bench/exp2-payout/";

// Independent product search. Each run counts a supplied set of labels.
// A path with N increments among N nodes must contain a positive cycle.
function counts(dot, report) {
  const initial = dot.match(/^(-?\d+) \[label=.*?,style = filled\]/m)[1];
  const edges = new Map();
  let n = 0;
  for (const [,from,to,action] of dot.matchAll(/^(-?\d+) -> (-?\d+) \[label="(\w+)"/gm)) {
    if (!edges.has(from)) edges.set(from, []);
    edges.get(from).push({ to, action });
    n++;
  }
  assert.equal(n, report.inputCoverage.edges);
  return labels => {
    const todo = [[initial, 0]], seen = new Set();
    let best = 0;
    for (const [from, count] of todo) {
      if (count >= report.distinctStates) return null;
      const key = from + "/" + count;
      if (seen.has(key)) continue;
      seen.add(key);
      best = Math.max(best, count);
      for (const { to, action } of edges.get(from) ?? []) {
        todo.push([to, count + Number(labels.includes(action))]);
      }
    }
    return best;
  };
}

async function inspect(t, text) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-recipient-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "main.gamma"), text);
  if (text.includes('use "./approval.gamma"')) {
    writeFileSync(join(dir, "approval.gamma"), stripped(payout + "approval.gamma"));
  }
  const v = invoke(dir, bin, ["verify", "main.gamma", "--automatic", "--json", "--out", "review"]);
  assert.equal(v.status, 0, v.stdout + v.stderr);
  const report = JSON.parse(v.stdout);
  assert.equal(report.status, "analyzed");
  assert.equal(report.automatic.omittedContractItems, 0);
  const count = counts(readFileSync(join(dir, "review/Control.dot"), "utf8"), report);
  const writes = report.automatic.recipientWrites;
  for (const input of writes.inputs) {
    assert.equal(count(input.handledActions), input.maxHandled);
    assert.equal(count(input.possibleSourceActions), input.maxSources);
  }
  const b = invoke(dir, bin, ["build", "main.gamma", "main.ts", "--runtime-import", import.meta.resolve("@gamma/runtime")]);
  assert.equal(b.status, 0, b.stdout + b.stderr);
  const compiled = await import(pathToFileURL(join(dir, "main.ts")).href);
  return { ...writes, compiled };
}

function execute(t, machine, args) {
  let now = 1000;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "a", nowMs: () => now });
  t.after(() => store.close());
  store.createInstance(machine, "job", args);
  function send(event) {
    const result = store.dispatchEvent(machine, "job", event);
    assert.equal(result.accepted, true);
    return result.state.tag;
  }
  const claim = () => store.claimPendingOutbox("job", now);
  return {
    send, claim,
    single(kind) {
      const rows = claim();
      assert.deepEqual(rows.map(r => r.kind), [kind]);
      return rows[0];
    },
    reply({ kind, attemptId, claimGen }, tag, payload) {
      return send({ kind: kind + "::" + tag, attemptId, claimGen, payload });
    },
    advance(ms) {
      now += ms;
      const [timer] = store.findDueTimers("job", now);
      return send({ kind: timer.name, timerId: timer.timerId });
    },
  };
}

// Three separate recipient policies. Re-deliver each command and commit
// again unless that recipient's own durable unique constraint prevents it.
function receipts(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE request(method, attempt, UNIQUE(method,attempt));" +
          "CREATE TABLE dedup(method, payload, UNIQUE(method,payload));" +
          "CREATE TABLE accepted(method, payload);" +
          "CREATE TRIGGER record AFTER INSERT ON dedup BEGIN INSERT INTO accepted VALUES (NEW.method, NEW.payload); END;" +
          "CREATE TABLE raw(method, attempt, payload)");
  const request = db.prepare("INSERT OR IGNORE INTO request VALUES (?,?)");
  const dedup = db.prepare("INSERT OR IGNORE INTO dedup VALUES (?,?)");
  const raw = db.prepare("INSERT INTO raw VALUES (?,?,?)");
  const count = table => db.prepare("SELECT count(*) AS n FROM " + table).get().n;
  return {
    deliver({ kind, attemptId, payload }) {
      const body = JSON.stringify(payload, (_, v) => v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
      for (let i = 0; i < 2; i++) {
        request.run(kind, attemptId);
        dedup.run(kind, body);
        raw.run(kind, attemptId, body);
      }
    },
    forget: () => db.exec("DELETE FROM dedup"),
    totals: () => [count("request"), count("accepted"), count("raw")],
  };
}

const commits = (oncePerRequest, fullPayloadDedup) => ({ oncePerRequest, fullPayloadDedup, arbitraryRedelivery: null });

test("unbounded rejected approvals, one accepted source and five writes under three recipient policies", async t => {
  const original = stripped(payout + "payout.gamma");
  for (const [text, keys] of [
    [original, 1],
    [original.replace("amount, p.key, timeout:", 'amount, p.key + ":retry", timeout:'), 2],
  ]) {
    const { inputs, methods, compiled } = await inspect(t, text);
    const bank = methods.find(m => m.method === "Bank.bank_payout");
    assert(!methods.some(m => m.method === "Bank.bank_lookup"));
    assert.equal(inputs[0].event, "Approve");
    assert.equal(inputs[0].maxHandled, null);
    assert.equal(inputs[0].maxSources, 1);
    assert.deepEqual(inputs[0].possibleSourceActions, ["Replay_WaitingApproval_Approve_0", "Step_WaitingApproval_Approve_0"]);
    assert.equal(bank.templates.length, keys);
    assert.equal(bank.maxFromOrigins, keys);
    assert.deepEqual(bank.maxCommits, commits(5, keys));
    const ledger = receipts(t);
    const forgetful = receipts(t);
    const app = execute(t, compiled.payoutFlowMachine, { req: "R", amount: 100 });
    for (const sig of ["bad", "sig:R:Ada"]) app.send({ kind: "Approve", payload: { who: "Ada", epoch: 3, sig } });
    const checks = app.claim();
    assert.equal(checks.length, 2);
    for (const c of checks) app.reply(c, "Pass");
    for (let i = 0; i < 5; i++) {
      const c = app.single("Bank.bank_payout");
      assert.deepEqual(c.payload.token, { req: "R", approver: "Ada", epoch: 3 });
      ledger.deliver(c);
      forgetful.deliver(c);
      if (!i) forgetful.forget(); // restoring a stale dedup table invalidates the assumption
      app.reply(c, "TimedOut");
      const state = app.reply(app.single("Bank.bank_lookup"), "NotFound");
      if (i < 4) assert.equal(app.advance(5000), "Paying");
      else assert.equal(state, "NeedsReconciliation");
    }
    assert.deepEqual(ledger.totals(), [5, keys, 10]);
    assert.deepEqual(forgetful.totals(), [5, 2, 10]);
  }
  const reset = await inspect(t, original.replace("p.attempts + 1", "1"));
  assert.deepEqual(reset.methods.find(m => m.method === "Bank.bank_payout").maxCommits, commits(null, 1));
});

const pairs = `module Pairs
version 1
event { Pick(String) }
external Shelf {
  send save(left: String, right: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash
}
states v1 {
  First
  Second(String)
  Writing { first: String, second: String }
  terminal Done
}
machine Pairs() uses Shelf {
  init() => enter First
  state First { on Pick(v) => enter Second(v) }
  state Second(a) {
    on Pick(b) => {
      send Shelf.save(a, a, timeout: 1s)
      enter Writing { first: a, second: b }
    }
  }
  state Writing(s) {
    ignore Pick
    on Shelf.save::Saved => enter Done
    on Shelf.save::{TimedOut | UncertainCrash} => {
      send Shelf.save(s.first, s.second, timeout: 1s)
      stay Writing(s)
    }
  }
}`;

test("two occurrences of one source name can yield distinct values even for syntactically equal paths", async t => {
  const { inputs, methods: [save], compiled } = await inspect(t, pairs);
  assert.equal(inputs[0].maxSources, 2);
  assert.equal(save.templates.length, 1);
  assert.equal(save.maxFromOrigins, 4); // both fields can draw from either occurrence
  assert.deepEqual(save.maxCommits, commits(null, 4));
  const app = execute(t, compiled.pairsMachine, {});
  const ledger = receipts(t);
  for (const payload of ["A", "B"]) app.send({ kind: "Pick", payload });
  for (const right of ["A", "B", "B"]) {
    const c = app.single("Shelf.save");
    assert.deepEqual(c.payload, { left: "A", right });
    ledger.deliver(c);
    app.reply(c, "TimedOut");
  }
  assert.deepEqual(ledger.totals(), [3, 2, 6]);
  // Re-entering the first state can admit unlimited new sources.
  const again = await inspect(t, pairs.replace("::Saved => enter Done", "::Saved => enter First"));
  assert.equal(again.inputs[0].maxSources, null);
  assert.deepEqual(again.methods[0].maxCommits, commits(null, null));
});

const copy = `module Copy
version 1
external Scan { send readonly read(timeout: Duration) -> Item(String) | TimedOut }
external Log { send save(id: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash }
states v1 { Reading Writing(String) terminal Done }
machine Copy() uses Scan, Log {
  init() => { send Scan.read(timeout: 1s) enter Reading }
  state Reading {
    on Scan.read::Item(v) => { send Log.save(v, timeout: 1s) enter Writing(v) }
    on Scan.read::TimedOut => enter Done
  }
  state Writing(id) {
    on Log.save::Saved => enter Done
    on Log.save::{TimedOut | UncertainCrash} => { send Log.save(id, timeout: 1s) stay Writing(id) }
  }
}`;

test("retry a single reply value or re-read it after every lost answer", async t => {
  for (const reread of [false, true]) {
    const source = reread ? copy.replace("send Log.save(id, timeout: 1s) stay Writing(id)",
      "send Scan.read(timeout: 1s) enter Reading") : copy;
    const { inputs, methods, compiled } = await inspect(t, source);
    assert.deepEqual(methods.map(m => m.method), ["Log.save"]);
    assert.equal(inputs[0].event, "Scan.read::Item");
    assert.equal(inputs[0].maxSources, reread ? null : 1);
    assert.deepEqual(methods[0].maxCommits, commits(null, reread ? null : 1));
    const app = execute(t, compiled.copyMachine, {});
    const ledger = receipts(t);
    for (let i = 0; i < 4; i++) {
      if (!i || reread) app.reply(app.single("Scan.read"), "Item", "item-" + i);
      const command = app.single("Log.save");
      ledger.deliver(command);
      app.reply(command, "UncertainCrash");
    }
    assert.deepEqual(ledger.totals(), [4, reread ? 4 : 1, 8]);
  }
});

test("unknown terms fall back to finite queued bounds, or no bound if there is a cycle", async t => {
  const source = copy.replace("save(id: String,", "save(id: String, at: Instant,")
    .replaceAll(/send Log.save\((\w+),/g, "send Log.save($1, now,");
  const looping = await inspect(t, source);
  assert.equal(looping.methods[0].maxFromOrigins, null);
  assert.deepEqual(looping.methods[0].maxCommits, commits(null, null));
  const once = await inspect(t, source.replace("send Log.save(id, now, timeout: 1s) stay Writing(id)", "enter Done"));
  assert.equal(once.methods[0].maxFromOrigins, null);
  assert.deepEqual(once.methods[0].maxCommits, commits(1, 1));
});

const signals = `module Signals
version 1
event { Update(Option<Bool>) }
external Lamp { send set(id: String, flag: Option<Bool>, timeout: Duration) -> Saved | TimedOut | UncertainCrash }
states v1 { Idle Writing terminal Done }
machine Signals(id: String) uses Lamp {
  init() => enter Idle
  state Idle {
    on Update(v) => { send Lamp.set(id, v, timeout: 1s) enter Writing }
  }
  state Writing {
    ignore Update
    on Lamp.set::Saved => enter Idle
    on Lamp.set::{TimedOut | UncertainCrash} => enter Done
  }
}`;

test("unlimited input, fixed ID and an exact finite wire shape give a tight combined limit", async t => {
  const { inputs, methods: [set], compiled } = await inspect(t, signals);
  assert.equal(inputs[0].maxSources, null);
  assert.equal(set.maxFromOrigins, null);
  assert.equal(set.maxFromTypes, null); // the ID is a String
  assert.equal(set.maxFromTemplates, 3);
  assert.deepEqual(set.maxCommits, commits(null, 3));
  const app = execute(t, compiled.signalsMachine, { id: "porch" });
  const ledger = receipts(t);
  for (const payload of [{ tag: "Some", value: false }, { tag: "None" }, { tag: "Some", value: true }, { tag: "None" }]) {
    app.send({ kind: "Update", payload });
    const command = app.single("Lamp.set");
    ledger.deliver(command);
    app.reply(command, "Saved");
  }
  assert.deepEqual(ledger.totals(), [4, 3, 8]);
  assert.throws(() => app.send({ kind: "Update", payload: { tag: "None", value: "extra" } }), /Invalid/);
  const open = await inspect(t, signals.replaceAll("Option<Bool>", "Option<String>"));
  assert.deepEqual(open.methods[0].maxCommits, commits(null, null));
});

test("the entire wire type caps overlapping templates and overflow yields no small number", async t => {
  const bare = signals.replace("id: String, flag:", "flag:").replace("set(id, v,", "set(v,");
  const source = bare.replace("send Lamp.set(v, timeout: 1s) enter Writing",
    'if id == "" { send Lamp.set(v, timeout: 1s) enter Writing } else { send Lamp.set(Some(true), timeout: 1s) enter Writing }');
  const { methods: [set] } = await inspect(t, source);
  assert.equal(set.maxFromTypes, 3);
  assert.equal(set.maxFromTemplates, 4);
  assert.deepEqual(set.maxCommits, commits(null, 3));
  const flags = "type Flags { " + Array.from({length: 55}, (_,i) => "flag" + i + ": Bool").join(", ") + " }\n";
  const huge = await inspect(t, bare.replaceAll("Option<Bool>", "Flags").replace("event {", flags + "event {"));
  assert.equal(huge.methods[0].maxFromTypes, null);
  assert.deepEqual(huge.methods[0].maxCommits, commits(null, null));
});

test("only a genuine pass-through can discount the same-line input loop", async t => {
  const fresh = pairs.replace("on Pick(b) => {", 'on Pick(b) => if b == "" { stay Second(a) } else {')
    .replace(/\s+/g, " ");
  const kept = await inspect(t, fresh);
  assert.equal(kept.inputs[0].maxHandled, null);
  assert.equal(kept.inputs[0].maxSources, 2);
  assert.deepEqual(kept.methods[0].maxCommits, commits(null, 4));
  for (const update of ["stay Second(b)", "let a = b stay Second(a)"]) {
    const changed = await inspect(t, fresh.replace("stay Second(a)", update));
    assert.equal(changed.inputs[0].maxSources, null);
    assert.deepEqual(changed.methods[0].maxCommits, commits(null, null));
  }
});

test("two lanes share one host method and one deduplication domain", async t => {
  for (const equal of [true, false]) {
    const program = `module Paired
version 1
external Api {
  send post(key: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash lanes(left, right)
}
event { Stop }
states v1 { Waiting terminal Done }
machine Paired uses Api {
  init() => {
    send Api.post.left("first", timeout: 1s)
    send Api.post.right("${equal ? "first" : "second"}", timeout: 2s)
    enter Waiting
  }
  state Waiting {
    on Stop => enter Done
    on Api.post.left::{Saved | TimedOut | UncertainCrash} => stay Waiting
    on Api.post.right::{Saved | TimedOut | UncertainCrash} => stay Waiting
  }
}`;
    const { methods, compiled } = await inspect(t, program);
    assert.deepEqual(methods.map(m => m.method), ["Api.post"]);
    assert.deepEqual(methods[0].operations, ["Api.post.left", "Api.post.right"]);
    assert.deepEqual(methods[0].maxCommits, commits(2, equal ? 1 : 2));
    const ledger = receipts(t);
    const client = compiled.createPaired({ db: ":memory:", externals: { Api: {
      post(payload, context) {
        ledger.deliver({ kind: "Api.post", attemptId: context.attemptId, payload });
        return { tag: "Saved" };
      },
    } } });
    t.after(() => client.close());
    client.create("id", {});
    await client.runner.pump("id");
    assert.deepEqual(ledger.totals(), [2, equal ? 1 : 2, 4]);
  }
});

test("a hidden alias cannot make a stream of arbitrary strings a two-value protocol", async t => {
  const program = `module Wire
version 1
external Log {
  send add(item: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash
}
event { Submit(String), Finish }
states v1 { Ready Waiting terminal Done }
machine Wire() uses Log {
  init() => enter Ready
  state Ready {
    on Submit(v) => { send Log.add(v, timeout: 1s) enter Waiting }
    on Finish => enter Done
  }
  state Waiting {
    ignore Submit
    ignore Finish
    on Log.add::{Saved | TimedOut | UncertainCrash} => enter Ready
  }
}`;
  const dir = mkdtempSync(join(tmpdir(), "gamma-type-names-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const alias = "type String = Bool";
  writeFileSync(join(dir, "alias.gamma"), "module Other\nversion 1\n" + alias);
  for (const body of [alias, 'use "./alias.gamma"']) {
    writeFileSync(join(dir, "wire.gamma"), program.replace("external Log", body + "\nexternal Log"));
    const result = invoke(dir, bin, ["verify", "wire.gamma", "--automatic", "--json"]);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "invalid");
    assert.ok(report.diagnostics.some(d => d.code === "E0111" && d.message.includes("String")), result.stdout);
    assert.ok(!report.automatic);
  }
  const { compiled, methods: [log] } = await inspect(t, program);
  assert.equal(log.maxDistinctPayloads, null);
  const runner = execute(t, compiled.wireMachine, {});
  const seen = new Set();
  for (const item of ["A", "B", "C"]) {
    runner.send({ kind: "Submit", payload: item });
    const row = runner.single("Log.add");
    seen.add(row.payload.item);
    runner.reply(row, "Saved");
  }
  assert.equal(seen.size, 3);
});
