import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const gamma = resolve(import.meta.dirname, "../compiler/bin/gamma");
const intro = join(import.meta.dirname, "exp2-payout/intro");
const contract = join(intro, "payout.outcomes.json");
const read = path => readFileSync(path, "utf8");
const json = path => JSON.parse(read(path));
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma owner's outcomes "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function run(args, status, env = process.env) {
  const p = spawnSync(gamma, [...args, "--json"], { encoding: "utf8", timeout: 90000, env });
  assert.ifError(p.error);
  assert.equal(p.status, status, p.stdout + p.stderr);
  return JSON.parse(p.stdout);
}

test("audit exits distinguish matched, contradicted, inconclusive and malformed evidence", t => {
  const file = join(temp(t), "log.json");
  const h = json(join(intro, "history.json"));
  const audit = status => {
    writeFileSync(file, JSON.stringify(h));
    return run(["audit", contract, file, "--require", "Outcome_Payment"], status);
  };
  assert.equal(audit(0).status, "matched");
  h.statement.entries[0].body.id = "other";
  assert.equal(audit(1).problems[0].reason, "wrong-request");
  h.statement.entries.push(structuredClone(h.statement.entries[0]));
  assert.ok(audit(1).problems.some(p => p.reason === "duplicate-commit"));
  h.statement.entries = [];
  h.statement.complete = false;
  assert.equal(audit(2).status, "inconclusive");
  h.results.push({ operation: h.orders[0].operation, value: { tag: "Paid", value: "different" } });
  assert.equal(audit(1).problems[0].reason, "conflicting-results");
  h.orders = [];
  assert.equal(audit(3).status, "invalid");
  assert.match(run(["audit", contract, file, "--require", "Outcome_Other"], 3).message, /required/);
});

const pi = join(import.meta.dirname, "exp7-pi");
const proposal = join(pi, "proposal.outcomes.json");

function verify(t, program, owner, opts = [], status = 0) {
  const dir = temp(t);
  const file = join(dir, "client.gamma");
  writeFileSync(file, program);
  const args = ["verify", file, "--out", join(dir, "run"), ...opts];
  if (owner) args.push("--outcomes", owner);
  const report = run(args, status);
  assert.deepEqual(report, json(join(dir, "run/report.json")));
  return report;
}

test("verify automatically checks the companion and saves independently auditable restart evidence", t => {
  const dir = temp(t);
  const out = join(dir, "report");
  const report = run(["verify", join(intro, "payout.gamma"), "--out", out,
    "--policy", join(intro, "payout.policy"), "--require", "Outcome_Payment", "--require", "Inv_no_blind_retry"], 0);
  assert.equal(report.status, "bounded");
  assert.equal(report.controlStatus, "bounded");
  assert.deepEqual(report.outcomes, json(join(out, "outcomes/report.json")));
  assert.ok(report.outcomes.states > 0);
  assert.equal(report.outcomes.examples.length, 2);
  assert.deepEqual(report.outcomes.forwarding.map(item => [item.op, item.field, item.arg, item.sites.length]),
    [["Bank.pay", "id", "id", 1], ["Bank.pay", "cents", "cents", 1], ["Bank.lookup", "id", "id", 1]]);
  const built = join(dir, "separate.ts");
  const build = spawnSync(gamma, ["build", join(intro, "payout.gamma"), built], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  assert.equal(read(join(out, "outcomes/client.ts")), read(built));
  assert.match(report.replay, /--outcomes /);
  for (const example of report.outcomes.examples) {
    assert.deepEqual(example.direct.calls.map(r => r.op), ["Bank.pay"]);
    assert.deepEqual(example.recovery.calls.map(r => r.op), ["Bank.pay", "Bank.lookup"]);
    for (const result of [example.direct, example.recovery]) {
      assert.equal(result.verdict, "matched");
      const file = join(out, "outcomes", result.evidence);
      assert.equal(run(["audit", contract, file], 0).status, "matched");
      const state = (database, query) => {
        const db = new DatabaseSync(join(out, "outcomes", result.storage, database + ".sqlite"), { readOnly: true });
        try { return db.prepare(query).all().map(r => Object.values(r)); }
        finally { db.close(); }
      };
      const [[receipt]] = state("recipient", "SELECT receipt FROM entries");
      assert.equal(receipt, json(file).results[0].value.value);
      if (result === example.recovery) {
        assert.deepEqual(state("recipient-at-restart", "SELECT receipt FROM entries"), [[receipt]]);
        assert.deepEqual(state("worker-at-restart", "SELECT kind, status, boot_id FROM outbox"),
          [["Bank.pay", "Dispatched", "original"]]);
        assert.deepEqual(state("worker", "SELECT kind, status, boot_id FROM outbox ORDER BY attempt_id"),
          [["Bank.pay", "Settled", "original"], ["Bank.lookup", "Settled", "restarted"]]);
      }
    }
  }
  assert.match(read(join(out, "outcomes/Outcome.cfg")), /INVARIANT AtMostOnce/);
  assert.match(read(join(out, "outcomes/tlc.log")), /Model checking completed/);
  assert.equal(report.outcomes.name, "Outcome_Payment");
  assert.deepEqual(report.outcomes.writeBound, { op: "Bank.pay", status: "at-most-one" });
});

test("a wrong ID and lookup, a second debit and a fabricated result fail the installed CLI", t => {
  const source = read(join(intro, "payout.gamma"));
  for (const [from, to, violation] of [
    ["Bank.pay(id, cents", 'Bank.pay("other", cents', "AuthorizedWrite"],
    ["Bank.lookup(id,", 'Bank.lookup("other",', "AuthorizedLookup"],
    ["Bank.pay(id, cents", "Bank.pay(id, 4200", "AuthorizedWrite"],
    ["enter Paid(receipt)", 'enter Paid("somebody-else")', "DeclaredResult"],
    ["enter NeedsReview", 'enter Paid("receipt-A")', "HonestConfirmation"],
    ["on Bank.pay::{TimedOut | UncertainCrash} => {", `on Bank.pay::UncertainCrash => {
      send Bank.pay(id, cents, timeout: 5s)
      enter Paying
    }
    on Bank.pay::TimedOut => {`, "AtMostOnce"],
  ]) {
    const changed = source.replace(from, to);
    assert.notEqual(changed, source);
    const report = verify(t, changed, contract, [], 1);
    assert.equal(report.controlStatus, "bounded");
    assert.equal(report.status, "counterexample", JSON.stringify(report.diagnostics));
    assert.equal(report.outcomes.violation, violation, report.outcomes.message);
    assert.equal(report.diagnostics.at(-1).code, "E0816");
    assert.ok(report.outcomes.trace.at(-1).at.includes("client.gamma:"));
    if (to.includes("4200")) assert.equal(report.outcomes.trace.at(-1).example, 2);
    if (violation === "AtMostOnce") assert.equal(report.outcomes.trace.at(-1).commits, 2);
  }
});

test("unsampled startup choices cannot hide an extra debit or a changed payment ID", t => {
  const write = "send Bank.pay(id, cents, timeout: 5s)";
  const source = read(join(intro, "payout.gamma")).replace("init() => {",
    'init() => {\n    if cents != 42 { ' + write + ' enter Paying } else {')
    .replace("enter Paying\n", "enter Paying\n    }\n");
  const good = verify(t, source, contract);
  assert.equal(good.inputCoverage.initialPaths, 2);
  assert.equal(good.inputCoverage.initialStates, 1);
  assert.equal(good.outcomes.writeBound.status, "at-most-one");
  assert.equal(good.outcomes.forwarding[0].sites.length, 2);
  const wrong = source.replace("else {\n    " + write, 'else {\n    send Bank.pay("other", cents, timeout: 5s)');
  const invalid = verify(t, wrong, contract, [], 1);
  assert.equal(invalid.outcomes.status, "unverified");
  assert.ok(invalid.outcomes.forwarding.find(rule => rule.field === "id").sites.some(site => site.source !== "id"));
  const extra = source.replace("states v1 {", "states v1 { Extra")
    .replace("enter Paying\n", "enter Extra\n")
    .replace("  state Paying {", `  state Extra {
    on Bank.pay::{Posted | TimedOut | UncertainCrash} => { ` + write + ` enter Paying }
  }
  state Paying {`);
  const repeated = verify(t, extra, contract, [], 1);
  assert.equal(repeated.inputCoverage.initialStates, 2);
  assert.equal(repeated.outcomes.writeBound.status, "unverified");
  assert.deepEqual(repeated.outcomes.writeBound.trace.map(s => s.to), ["Extra", "Paying"]);
});

test("Pi crosses approval and a real SQLite timer, then the repeated write depends on the recipient", t => {
  const source = read(join(pi, "proposal.gamma"));
  const good = verify(t, source, proposal);
  assert.equal(good.outcomes.examples[1].recovery.calls[0].body.text, "after:red,blue");
  const changed = source.replace("send Tools.receipt", "send Tools.finish").replace("enter Looking", "enter Recording");
  const bad = verify(t, changed, proposal, [], 1);
  assert.equal(bad.outcomes.violation, "AtMostOnce");
  assert.equal(bad.outcomes.trace.at(-1).commits, 2);
  const file = join(temp(t), "keyed.json");
  writeFileSync(file, JSON.stringify({ ...json(proposal), recipient: "idempotent" }));
  // Idempotence protects the row. It cannot make an unbounded retry loop terminate.
  const protectedRun = verify(t, changed, file, [], 1);
  assert.equal(protectedRun.status, "counterexample");
  assert.equal(protectedRun.controlStatus, "counterexample");
  assert.ok(protectedRun.claims.some(c => c.name === "Live_settles" && c.status === "violated"));
  assert.equal(protectedRun.outcomes.status, "bounded");
  assert.deepEqual(protectedRun.outcomes.examples[0].recovery.calls.map(r => r.op), ["Tools.finish", "Tools.finish"]);
  assert.equal(protectedRun.outcomes.recipient, "idempotent");
  assert.deepEqual(protectedRun.outcomes.concat.map(item => [item.op, item.sites.length]),
    [["Tools.finish", 2], ["Tools.receipt", 0]]);
  assert.equal(protectedRun.outcomes.writeBound.status, "requires-idempotence");
});

test("a missing or weakened promise and a failure to demonstrate recovery cannot turn green", t => {
  const source = read(join(intro, "payout.gamma"));
  const missing = verify(t, source, null, ["--policy", join(intro, "payout.policy"), "--require", "Outcome_Payment"], 1);
  assert.ok(missing.diagnostics.some(d => d.code === "E0806"));
  assert.match(verify(t, source, contract, ["--require", "Outcome_Another"], 1).outcomes.message, /Missing required/);
  const dir = temp(t);
  const incomplete = json(contract);
  delete incomplete.lookup.missing;
  const file = join(dir, "missing.json");
  writeFileSync(file, JSON.stringify(incomplete));
  assert.match(verify(t, source, file, [], 1).outcomes.message, /complete reply coverage/);
  const review = source.replace("on Bank.lookup::Found(receipt) => {\n      enter Paid(receipt)",
    "on Bank.lookup::Found(receipt) => {\n      enter NeedsReview");
  assert.notEqual(review, source);
  const failed = verify(t, review, contract, [], 1);
  assert.equal(failed.status, "unverified");
  assert.match(failed.outcomes.message, /No confirmed recovery witness/);
});

test("an argument copy must hold beyond the examples, even at unvisited sends", t => {
  const source = read(join(intro, "payout.gamma"));
  const one = json(contract);
  one.examples.length = 1;
  const file = join(temp(t), "one.json");
  writeFileSync(file, JSON.stringify(one));
  const literal = source.replace("Bank.pay(id, cents", 'Bank.pay("case-1", cents');
  const branch = source.replace("      send Bank.lookup(id, timeout: 5s)\n      enter Checking", `      if cents == 42 {
        send Bank.lookup("case-1", timeout: 5s)
        enter Checking
      } else {
        send Bank.lookup(id, timeout: 5s)
        enter Checking
      }`);
  for (const edit of [literal, branch]) {
    assert.notEqual(edit, source);
    const report = verify(t, edit, file, [], 1);
    assert.equal(report.controlStatus, "bounded", JSON.stringify(report.diagnostics));
    const outcome = report.outcomes;
    assert.equal(outcome.status, "unverified");
    const op = edit === literal ? "Bank.pay" : "Bank.lookup";
    assert.ok(outcome.message.includes(op + ".id always forwards args.id at line"), outcome.message);
    assert.equal(outcome.examples[0].direct.verdict, "matched");
    assert.equal(outcome.examples[0].recovery.verdict, "matched");
    const { sites } = outcome.forwarding.find(entry => entry.op === op && entry.field === "id");
    assert.equal(sites.length, edit === literal ? 1 : 2);
    assert.equal(sites[0].source, null);
  }
  const alias = source.replace("send Bank.pay(id, cents", "let original = id\n    send Bank.pay(original, cents");
  const report = verify(t, alias, file);
  assert.equal(report.outcomes.forwarding[0].sites[0].source, "id");
});

test("a repeated write outside both samples blocks an append-only recipient", t => {
  const source = read(join(intro, "payout.gamma"));
  const edit = source.replace("      enter Paid(receipt)", `      if cents == 42 {
        send Bank.pay(id, cents, timeout: 5s)
        enter Paying
      } else {
        enter Paid(receipt)
      }`);
  assert.notEqual(edit, source);
  const report = verify(t, edit, contract, [], 1);
  assert.equal(report.controlStatus, "bounded", JSON.stringify(report.diagnostics));
  assert.equal(report.status, "unverified");
  const { writeBound, examples } = report.outcomes;
  assert.equal(writeBound.status, "unverified");
  assert.deepEqual(writeBound.trace.map(e => e.sends), [["Bank.pay"], ["Bank.pay"]]);
  for (const example of examples) {
    assert.equal(example.direct.verdict, "matched");
    assert.equal(example.recovery.verdict, "matched");
  }
  // Give TLC the exact same program with the omitted amount. Now there
  // is evidence for a real violation of the recipient model.
  const rule = json(contract);
  rule.examples[0].args.cents = 42;
  const file = join(temp(t), "trigger.json");
  writeFileSync(file, JSON.stringify(rule));
  const observed = verify(t, edit, file, [], 1);
  assert.equal(observed.status, "counterexample");
  assert.equal(observed.outcomes.violation, "AtMostOnce");
  assert.deepEqual(observed.outcomes.trace.map(s => s.action), ["Start", "Commit", "Acknowledge", "Commit"]);
});

test("a guarded process reopens the real bank, blocks a second send and checks the lookup independently", async t => {
  const source = read(join(intro, "payout.gamma"));
  const retry = source.replace("send Bank.lookup(id,", "send Bank.pay(id, cents,").replace("enter Checking", "enter Paying");
  const wrong = source.replace("send Bank.pay(id,", 'send Bank.pay("other",');
  for (const [program, fault, expected] of [
    [source, null, "matched"], [wrong, null, "inconclusive"], [retry, null, "inconclusive"],
    [source, "UPDATE ledger SET cents = 218", "violated"],
    [source, "INSERT INTO ledger SELECT * FROM ledger", "violated"],
  ]) {
    const cwd = temp(t);
    writeFileSync(join(cwd, "client.gamma"), program);
    const options = { cwd, timeout: 15000, encoding: "utf8" };
    const build = spawnSync(gamma, ["build", "client.gamma", "generated.ts", "--local"], options);
    assert.equal(build.status, 0, build.stderr);
    function worker(phase, exit) {
      const p = spawnSync(process.execPath, [join(intro, "guarded.mjs"), phase], options);
      assert.ifError(p.error);
      assert.equal(p.status, exit, p.stderr + p.stdout);
      return p.stdout && JSON.parse(p.stdout);
    }
    const first = worker("first", program === wrong ? 1 : 42);
    const ledger = new DatabaseSync(join(cwd, "bank.sqlite"));
    try {
      const count = () => ledger.prepare("SELECT COUNT(*) AS n FROM ledger").get().n;
      assert.equal(count(), program === wrong ? 0 : 1);
      if (fault) ledger.exec(fault);
      const answer = first || worker("restart", expected === "matched" ? 0 : 1);
      assert.equal(answer.audit.status, expected);
      assert.deepEqual(answer.calls, program === source ? ["lookup"] : []);
      assert.equal(count(), fault?.startsWith("INSERT") ? 2 : program === wrong ? 0 : 1);
      assert.equal(answer.blocked, fault ? "reply" : program !== source ? "request" : undefined);
      assert.equal(answer.value.tag, expected === "matched" ? "Paid" : fault ? "Checking" : "Paying");
      const history = join(cwd, "observed.json");
      writeFileSync(history, JSON.stringify(answer.history));
      const code = { matched: 0, violated: 1, inconclusive: 2 }[expected];
      assert.equal(run(["audit", contract, history], code).status, expected);
    } finally { ledger.close(); }
  }
});

test("the guarded Pi tool distinguishes a saved approval from a retry or a false receipt", t => {
  const source = read(join(pi, "proposal.gamma"));
  const retry = source.replace("send Tools.receipt", "send Tools.finish").replace("enter Looking", "enter Recording");
  const wrong = source.replace("Tools.finish(id, message(items)", 'Tools.finish(id, "unapproved"');
  assert.notEqual(wrong, source);
  assert.notEqual(retry, source);
  const order = { operation: "approval-82", args: { id: "draft-27" },
    values: { review: { first: "new", second: "input" }, approved: "after:new,input" } };
  for (const [program, cut, duplicate, state, blocked, verdict] of [
    [source, "after", false, "Done", undefined, "matched"],
    [source, "before", false, "NeedsReview", undefined, "inconclusive"],
    [retry, "after", false, "Recording", "request", "inconclusive"],
    [wrong, "after", false, "Recording", "request", "inconclusive"],
    [source, "after", true, "Looking", "reply", "violated"],
  ]) {
    const cwd = temp(t);
    writeFileSync(join(cwd, "client.gamma"), program);
    writeFileSync(join(cwd, "approval.json"), JSON.stringify(order));
    const options = { cwd, timeout: 15000, encoding: "utf8" };
    const build = spawnSync(gamma, ["build", "client.gamma", "generated.ts", "--local"], options);
    assert.equal(build.status, 0, build.stderr);
    function worker(phase) {
      const p = spawnSync(process.execPath, [join(pi, "guarded.mjs"), phase], options);
      assert.ifError(p.error);
      if (phase !== "restart" && program !== wrong) {
        assert.equal(p.signal, "SIGKILL", p.stderr + p.stdout);
        return;
      }
      assert.equal(p.status, 0, p.stderr + p.stdout);
      return JSON.parse(p.stdout);
    }
    const first = worker(cut);
    const db = new DatabaseSync(join(cwd, "recipient.sqlite"));
    try {
      const records = () => db.prepare("SELECT * FROM records ORDER BY rowid").all().map(r => ({ ...r }));
      const row = { operation: order.operation, id: order.args.id, message: order.values.approved };
      const saved = program === wrong || cut === "before" ? [] : [row];
      assert.deepEqual(records(), saved);
      if (duplicate) db.exec("INSERT INTO records SELECT * FROM records");
      const answer = first ?? worker("restart");
      assert.equal(answer.value.tag, state);
      assert.equal(answer.blocked, blocked);
      assert.equal(answer.audit.status, verdict);
      if (duplicate) assert.equal(answer.audit.problems[0].reason, "duplicate-commit");
      const expected = ["begin", "review"];
      if (program !== wrong) expected.push("finish");
      if (program === source) expected.push("receipt");
      assert.deepEqual(db.prepare("SELECT op FROM calls ORDER BY rowid").all().map(r => r.op), expected);
      assert.deepEqual(records(), duplicate ? [row, row] : saved);
    } finally { db.close(); }
  }
});

test("a quiet period can end in any handled input, even after repeated negative lookups", t => {
  const source = read(join(intro, "review.gamma"));
  const args = ["--policy", join(intro, "payout.policy"), "--require", "Inv_no_blind_retry",
    "--require", "Reach_recovered", "--require", "Outcome_Payment"];
  const report = verify(t, source, contract, args);
  for (const example of report.outcomes.examples) {
    assert.equal(example.frames, 4);
    assert.deepEqual(example.waitingInputs, ["Recheck"]);
  }
  const other = source.replace("event { Recheck }", "event { Recheck Other }")
    .replaceAll("ignore Recheck", "ignore Recheck\n    ignore Other")
    .replace("    on Recheck", '    on Other => { send Bank.lookup("wrong", timeout: 5s) enter Checking }\n    on Recheck');
  const failure = verify(t, other, contract, args, 1).outcomes;
  assert.equal(failure.violation, "AuthorizedLookup");
  assert.deepEqual(failure.actual, { id: "wrong" });
  assert.equal(failure.trace.at(-1).action, "Other");
  assert.equal(failure.trace.at(-1).at, "client.gamma:" + other.split("    on Other")[0].split("\n").length);
  assert.deepEqual(failure.examples[0].waitingInputs, ["Other", "Recheck"]);

  const invisible = json(contract);
  invisible.unresolved = [{ tag: "Manual" }];
  const file = join(temp(t), "other.json");
  writeFileSync(file, JSON.stringify(invisible));
  const unexpected = verify(t, source, file, args, 1).outcomes;
  assert.equal(unexpected.violation, "DeclaredResult");
  assert.deepEqual(unexpected.actual, { tag: "NeedsReview" });
  assert.deepEqual(unexpected.expected, invisible.unresolved);
});

test("no silent omission of a payload, concurrent event, or deferred input after setup", t => {
  const source = read(join(intro, "review.gamma"));
  for (const [edit, reason] of [
    [source.replace("event { Recheck }", "event { Recheck(String) }").replace("on Recheck =>", "on Recheck(x) =>"),
      /payload-free event for Recheck/],
    [source.replace("ignore Recheck", "on Recheck => { stay Paying }"), /races a pending command/],
    [source.replace("ignore Recheck", "defer Recheck"), /Deferred input/],
  ]) {
    const report = verify(t, edit, contract, [], 1);
    assert.equal(report.controlStatus, "bounded");
    assert.equal(report.outcomes.status, "unverified");
    assert.match(report.outcomes.message, reason);
  }
});

test("Resume pins the operation a caller can perform after every negative lookup", t => {
  const source = read(join(intro, "review.gamma"));
  const opts = ["--require", "Outcome_Payment", "--require", "Resume_Recheck"];
  const report = verify(t, source, contract, opts);
  assert.equal(report.outcomes.resume, "Resume_Recheck");
  for (const item of report.outcomes.examples) {
    assert.deepEqual(item.route, { event: "Recheck", lookups: 1, waits: 1 });
    assert.deepEqual(item.resume.calls.map(c => c.op), ["Bank.pay", "Bank.lookup", "Bank.lookup", "Bank.lookup"]);
    assert.equal(item.resume.verdict, "matched");
  }
  const stopped = read(join(intro, "payout.gamma"));
  const placebo = source.replace(/on Recheck => \{[^}]*\}/, "on Recheck => { stay NeedsReview }");
  const timeout = source.replace(/on Bank.lookup::\{Missing \| TimedOut\}/,
    "on Bank.lookup::TimedOut => { send Bank.lookup(id, timeout: 5s) enter Checking }\n    on Bank.lookup::Missing");
  for (const [program, reason] of [[stopped, /waiting state/], [placebo, /start the authorized lookup/],
    [timeout, /waiting state/]]) {
    // These programs are safe under the original no-double-payment rule.
    assert.equal(verify(t, program, contract).status, "bounded");
    const refused = verify(t, program, contract, opts, 1);
    assert.equal(refused.status, "unverified");
    assert.match(refused.outcomes.message, reason);
  }
  const absent = verify(t, source, null, ["--require", "Resume_Recheck"], 1);
  assert.ok(absent.diagnostics.some(d => d.code === "E0806"));
  assert.match(verify(t, source, contract, ["--require", "Resume_Unknown"], 1).outcomes.message, /Resume_Unknown/);
});

test("a handled timer can be early or late by one millisecond and pass the control property", t => {
  const source = read(join(pi, "proposal.gamma"));
  const opts = ["--policy", join(pi, "proposal.policy"), "--require", "Inv_delay_fired", "--require", "Outcome_ApprovedRecord"];
  for (const ms of [1, 29, 31]) {
    const report = verify(t, source.replace("30ms", ms + "ms"), proposal, opts, 1);
    assert.equal(report.controlStatus, "bounded");
    const outcome = report.outcomes;
    assert.equal(outcome.status, "counterexample");
    assert.equal(outcome.violation, "TimerDelay");
    assert.equal(outcome.expected, 30);
    assert.equal(outcome.actual, ms);
    assert.deepEqual(outcome.trace, [{ step: 4, state: "Delaying", timer: "Elapsed", at: "client.gamma:55" }]);
  }
  const orderOnly = json(proposal);
  delete orderOnly.before.at(-1).afterMs;
  const owner = join(temp(t), "order.json");
  writeFileSync(owner, JSON.stringify(orderOnly));
  assert.deepEqual(verify(t, source.replace("30ms", "1ms"), owner, opts).outcomes.timers, []);
});

test("a second timer declaration must agree even if no supplied example takes that route", t => {
  const source = read(join(pi, "proposal.gamma")).replace("  Delaying(Pair)", "  Another(Pair)\n  Delaying(Pair)")
    .replace("on Approve => { enter Delaying(items) }",
      'on Approve => { if id == "rare" { enter Another(items) } else { enter Delaying(items) } }')
    .replace("  state Delaying(items)", `  state Another(items) after 30ms => Elapsed {
    ignore Approve
    on Elapsed => {
      send Tools.finish(id, message(items), timeout: 5s)
      enter Recording(items)
    }
  }

  state Delaying(items)`);
  const result = verify(t, source, proposal);
  assert.deepEqual(result.outcomes.timers[0].sites.map(s => s.state), ["Another", "Delaying"]);
  const bad = verify(t, source.replace("30ms", "9ms"), proposal, [], 1);
  assert.equal(bad.outcomes.status, "unverified");
  assert.match(bad.outcomes.message, /Elapsed in Another at line .* declares 9 ms/);
});

test("the public verifier catches both a premature retirement and a late wake hint in the runner", t => {
  const dir = temp(t);
  const changes = [
    ["retireTimerInTx", "id, timer, kind, now", "id, timer, kind, now + 1", "early", "manual retirement"],
    ["findDueTimers", "id, now", "id, now - 1", "exact", "due wake"],
  ];
  for (const [method, params, args, phase, reason] of changes) {
    // Give the verifier child its own modified runtime. This leaves the
    // generated program and all the owner's files intact.
    const file = join(dir, method + ".mjs");
    writeFileSync(file, `import { SqliteGammaStore } from "${import.meta.resolve("@gamma/runtime")}";
      const store = SqliteGammaStore.prototype;
      const prior = store.${method};
      store.${method} = function (${params}) { return prior.call(this, ${args}); };`);
    const report = run(["verify", join(pi, "proposal.gamma")], 1,
      { ...process.env, NODE_OPTIONS: "--import=" + pathToFileURL(file).href });
    assert.equal(report.controlStatus, "bounded");
    assert.equal(report.outcomes.status, "counterexample");
    assert.equal(report.outcomes.violation, "TimerDelivery");
    assert.equal(report.outcomes.trace[0].phase, phase);
    assert.ok(report.outcomes.message.includes(reason));
  }
});

test("a zero delay can be due immediately, with no fictional step before arming", t => {
  const owner = json(proposal);
  owner.before.at(-1).afterMs = 0;
  const file = join(temp(t), "zero.json");
  writeFileSync(file, JSON.stringify(owner));
  const report = verify(t, read(join(pi, "proposal.gamma")).replace("30ms", "0ms"), file);
  for (const { clocks } of report.outcomes.examples) {
    assert.equal(clocks[0].armedAtMs, clocks[0].dueAtMs);
    assert.equal(clocks[0].early, undefined);
    assert.equal(clocks[0].exact.fired, 1);
    assert.equal(clocks[0].late.fired, 1);
  }
});

test("local bindings and host fields use distinct names even when their camel-case spelling agrees", t => {
  const source = read(join(intro, "payout.gamma"))
    .replace("states v1 {", "event { Start }\nstates v1 {\n  Ready(String)")
    .replace("machine Payout(id: String, cents: Cents)", "machine Payout(id: String, cents: Cents, savedId: String)")
    .replace("  init() => {\n    send Bank.pay(id, cents, timeout: 5s)\n    enter Paying", `  init() => enter Ready(id)

  state Ready(saved_id) {
    on Start => {
      send Bank.pay(saved_id, cents, timeout: 5s)
      enter Paying
    }`)
    .replace(/  state (Paying|Checking) \{/g, "$&\n    ignore Start");
  const owner = json(contract);
  owner.before = [{ event: "Start" }];
  for (const example of owner.examples) example.args.savedId = "other-id";
  const file = join(temp(t), "names.json");
  writeFileSync(file, JSON.stringify(owner));
  const result = verify(t, source, file).outcomes;
  assert.equal(result.forwarding[0].sites[0].source, "id");
  assert.equal(result.examples[0].direct.calls[0].body.id, "case-1");
  assert.equal(result.examples[1].recovery.calls[0].body.id, "case-2");
  const edit = source.replace("Bank.pay(saved_id", "Bank.pay(savedId");
  const wrong = verify(t, edit, file, [], 1).outcomes;
  assert.equal(wrong.forwarding[0].sites[0].source, "savedId");
  assert.equal(wrong.violation, "AuthorizedWrite");
  assert.equal(wrong.actual.id, "other-id");
});

const pairFormula = '"after:" + items.first + "," + items.second';

test("a formula catches a missing repeated value with the same two unequal examples", t => {
  const code = read(join(pi, "proposal.gamma"));
  const changed = code.replace(pairFormula, 'if items.first == items.second { "after:" + items.first } else { ' + pairFormula + " }");
  assert.notEqual(code, changed);
  const owner = json(proposal);
  assert.ok(owner.examples.every(({ values: { review } }) => review.first !== review.second));
  const file = join(temp(t), "legacy.json");
  delete owner.concat;
  writeFileSync(file, JSON.stringify(owner));
  assert.equal(verify(t, changed, file).outcomes.status, "bounded");
  const bad = verify(t, changed, proposal, [], 1);
  assert.equal(bad.controlStatus, "bounded");
  assert.equal(bad.outcomes.status, "unverified");
  assert.match(bad.outcomes.message, /concat.approved for Tools.finish.text/);
  assert.ok(bad.outcomes.examples.every(e => e.direct.verdict === "matched" && e.recovery.verdict === "matched"));
  assert.deepEqual(bad.outcomes.concat.map(c => c.sites[0].matches), [false, false]);
  const h = bad.outcomes.probe.hypothetical;
  assert.equal(h.violation, "AuthorizedWrite");
  assert.equal(h.expected, "after:TWO,TWO");
  assert.equal(h.actual, "after:TWO");
  assert.match(bad.outcomes.message, /synthetic order/);
});

test("a formula follows the arguments of helpers and the recovery send through harmless refactors", t => {
  const code = read(join(pi, "proposal.gamma"));
  const changed = code.replace("fn message", 'fn rest(v: String) -> String { "er:" + v }\nfn message')
    .replace(pairFormula, 'let a = items.first\n  "aft" + (rest(a) + ("," + (items.second + "")))');
  const result = verify(t, changed, proposal).outcomes;
  assert.deepEqual(result.concat.map(c => [c.op, c.field, c.inputs, c.sites[0].matches]), [
    ["Tools.finish", "text", ["Tools.review::Checked"], true],
    ["Tools.receipt", "text", ["Tools.review::Checked"], true],
  ]);
  const rare = changed.replace("send Tools.receipt(id, message(items), timeout: 5s)\n      enter Looking(items)", `if id == "rare" {
        send Tools.receipt(id, items.first, timeout: 5s)
        enter Looking(items)
      } else {
        send Tools.receipt(id, message(items), timeout: 5s)
        enter Looking(items)
      }`);
  assert.notEqual(rare, changed);
  const bad = verify(t, rare, proposal, [], 1).outcomes;
  assert.equal(bad.status, "unverified");
  assert.match(bad.message, /Tools.receipt.text at line /);
  assert.deepEqual(bad.concat[1].sites.map(s => s.matches), [false, true]);
  assert.ok(bad.probe.executed > 0 && !bad.probe.hypothetical);
  assert.equal(bad.status, "unverified");
});

test("a recipe cannot quietly equate two different occurrences of a review", t => {
  const code = read(join(pi, "proposal.gamma"));
  const changed = code.replace("on Approve => { enter Delaying(items) }", `on Approve => {
      if id == "again" {
        send Tools.review(id, timeout: 5s)
        enter Reviewing
      } else {
        enter Delaying(items)
      }
    }`);
  const bad = verify(t, changed, proposal, [], 1);
  assert.equal(bad.controlStatus, "bounded");
  assert.equal(bad.outcomes.status, "unverified");
  assert.match(bad.outcomes.message, /second Tools.review::Checked.*Waiting.*Reviewing.*Waiting/);
});

test("both Pi sends have Lean statements and changing only one input breaks the proof", t => {
  const dir = temp(t);
  const args = ["verify", join(pi, "proposal.gamma"), "--require", "LeanConcat_approved"];
  const result = run([...args, "--out", join(dir, "proof")], 0);
  const proof = result.outcomes.lean;
  assert.deepEqual(proof.goals.map(g => g.op + "." + g.field), ["Tools.finish.text", "Tools.receipt.text"]);
  assert.deepEqual(proof.axioms, []);
  assert.match(result.replay, /LeanConcat_approved/);
  const source = read(join(dir, "proof/outcomes/Concat.lean"));
  const broken = source.replace("(.input 1)", "(.input 0)");
  assert.notEqual(broken, source);
  const file = join(dir, "Wrong.lean");
  writeFileSync(file, broken);
  const bundled = resolve(import.meta.dirname, "../tools/lean-4.22.0/bin/lean");
  const tool = process.env.LEAN ?? (existsSync(bundled) ? bundled : "lean");
  const p = spawnSync(tool, ["-DwarningAsError=true", file], { encoding: "utf8", timeout: 90000 });
  assert.ifError(p.error);
  assert.equal(p.status, 1, p.stdout + p.stderr);
  assert.match(p.stdout + p.stderr, /rfl.*failed/);
  const noProof = run(args, 1, { ...process.env, LEAN: process.execPath });
  assert.equal(noProof.outcomes.status, "unverified");
  assert.match(noProof.outcomes.message, /Lean 4.22.0/);
  const omitted = json(proposal);
  delete omitted.concat;
  const owner = join(dir, "changed.json");
  writeFileSync(owner, JSON.stringify(omitted));
  const missing = run([...args, "--outcomes", owner], 1);
  assert.equal(missing.outcomes.status, "invalid");
  assert.match(missing.outcomes.message, /Missing required equation LeanConcat_approved/);
});

test("a hypothetical lookup mismatch must replay through the recipient with the public verifier", t => {
  const dir = temp(t);
  const code = read(join(pi, "proposal.gamma"));
  const edit = code.replace("Tools.receipt(id, message(items),",
    'Tools.receipt(id, if items.first == items.second { "short" } else { message(items) },');
  const path = join(dir, "sensitive.gamma");
  const out = join(dir, "out");
  writeFileSync(path, edit);
  const result = run(["verify", path, "--outcomes", proposal, "--out", out], 1).outcomes;
  assert.equal(result.status, "unverified", JSON.stringify(result));
  assert.equal(result.examples.length, 2);
  const h = result.probe.hypothetical;
  assert.equal(h.violation, "AuthorizedLookup");
  assert.equal(h.actual, "short");
  assert.equal(h.trace.at(-1).operation, "Tools.receipt");
  const owner = join(out, "outcomes", h.owner);
  assert.deepEqual(json(join(out, "outcomes/owner.json")), json(proposal));
  assert.deepEqual(json(owner).examples[0].values.review, { first: "TWO", second: "TWO" });
  const replay = run(["verify", path, "--outcomes", owner], 1).outcomes;
  assert.equal(replay.status, "counterexample");
  assert.equal(replay.violation, h.violation);
  assert.deepEqual(replay.trace, h.trace);
});
