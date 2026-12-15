// Review these inputs separately from the implementation. A matching
// history alone cannot distinguish a successful restart from two direct runs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tlcSummary } from "../compiler/tlc.mjs";
import { config, render, template } from "../compiler/bin/model/outcome-check.mjs";
import { forwarding, writeBound } from "../compiler/bin/model/outcome-static.mjs";
import { validateGraph } from "../compiler/bin/model/outcome-graph.mjs";
import { auditPiProof } from "./verify-concat.mjs";
import { defineOutcome } from "../runtime/src/outcome.ts";

const payment = {
  name: "Payment", base: "04-bench/exp2-payout/intro/payout", copies: 3,
  claims: ["Inv_no_blind_retry", "Reach_recovered"],
  owner: "c5264659a45a692186c7bd7cf3c4da7e8dbaf677e200c0aa0e6d68d8de7d1f63",
  policy: "275d0acafaf9f7702ab3a594aeaf6497f170ce351df472668e1f933bdd57b3b1",
};
const projects = [
  payment,
  { ...payment, label: "Review", program: "04-bench/exp2-payout/intro/review", copies: 4, resume: "Recheck" },
  {
    name: "ApprovedRecord", base: "04-bench/exp7-pi/proposal", copies: 2, proof: "LeanConcat_approved",
    claims: ["Inv_has_receipt", "Live_settles", "Inv_approved", "Inv_delay_fired", "Inv_no_replay", "Reach_available", "Reach_recovered"],
    owner: "476a1853b3650b6801448cdd970b378fe7fc6442c14543308f77b5ee08570034",
    policy: "bbac3d23552b1403c0d6f89c64172774798f14703bb5164bf6ca9b2faed6eb44",
  },
  {
    name: "OneLabel", base: "compiler/starter/main", copies: 4,
    claims: ["Inv_check_first", "Reach_can_print"],
    owner: "1d31a124fb7b59af45f63c3817226d633d0c540be9aed0b8bc0a5f343753c153",
    policy: "97d986ea574a58e57e7b1b7c725c269c92c82a1bb62fc81c1bd59f6c36e6fe6a",
  },
  {
    name: "Reservation", base: "04-bench/exp6-first-use/rooms/main", copies: 8,
    claims: ["Inv_known_room", "Inv_no_rewrite", "Reach_can_claim", "Reach_can_recover"],
    owner: "c68706a8cc63cece4ccc10fd65bdabd96780bd7351ff786e8d136e641fa1f394",
    policy: "5984cae6ef99bb8b3c0013964c7f316f3de06adad348172d26bb954a6ae72c68",
  },
];

const read = (...parts) => readFileSync(join(...parts), "utf8");
const json = (...parts) => JSON.parse(read(...parts));
const hash = text => createHash("sha256").update(text).digest("hex");
const properties = ["AuthorizedWrite", "AuthorizedLookup", "AtMostOnce", "AuthorizedCommit",
  "DeclaredResult", "HonestConfirmation"];
const modelPin = "2f758495e46163fb70a65bf29cf1b77706d1cc14cb694b06580aa6f8f386dba2";

function rows(file, sql) {
  // These private snapshots must stand alone. Immutable mode avoids
  // manufacturing WAL sidecars during the independent read.
  assert.equal(existsSync(file + "-wal"), false, "Worker did not checkpoint " + file);
  const db = new DatabaseSync(pathToFileURL(file).href + "?immutable=1", { readOnly: true });
  try { return db.prepare(sql).all().map(row => ({ ...row })); }
  finally { db.close(); }
}

function checkExecution(folder, rule, index, path, witness) {
  const lost = path !== "direct", late = path === "resume";
  const name = "example-" + (index + 1) + "-" + path;
  const dir = join(folder, name);
  const example = rule.examples[index];
  const { args, values, receipt, write, lookup, confirmed } = example;
  const operation = args.operation ?? "witness";
  const order = { operation, args, ...(values === undefined ? {} : { values }) };
  const history = json(folder, name + ".json");
  const setup = example.before.filter(s => s.op);
  const commands = [...setup, write, ...Array(late ? 3 : lost ? 1 : 0).fill(lookup)];
  const expected = [{ operation, body: write.request, receipt }];
  assert.deepEqual(history, { orders: [order], statement: { complete: true, entries: expected },
    results: [{ operation, value: confirmed }] });
  assert.equal(rule.audit(history).status, "matched");
  assert.deepEqual(witness, { verdict: "matched", storage: name, evidence: name + ".json",
    calls: commands.slice(setup.length).map(c => ({ op: c.op, body: c.request })) });

  const snapshots = [""];
  if (lost) snapshots.push("-at-restart");
  if (late) snapshots.push("-waiting");
  for (const snapshot of snapshots) {
    const interrupted = snapshot === "-at-restart";
    const suffix = snapshot + ".sqlite";
    const worker = join(dir, "worker" + suffix);
    const recipient = join(dir, "recipient" + suffix);
    const entries = rows(recipient, "SELECT operation, body, receipt FROM entries ORDER BY rowid")
      .map(r => ({ ...r, body: JSON.parse(r.body) }));
    assert.deepEqual(entries, late && snapshot ? [] : expected);
    const jobs = rows(worker, "SELECT * FROM envelopes");
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].id, operation);
    assert.equal(jobs[0].is_terminal, Number(!snapshot));
    assert.deepEqual(JSON.parse(jobs[0].context_json), args);
    if (snapshot === "-waiting") assert.deepEqual(JSON.parse(jobs[0].state_json), { tag: "NeedsReview" });
    if (!snapshot) {
      const result = JSON.parse(jobs[0].state_json);
      const value = !rule.view ? result : rule.name === "Outcome_Reservation" ?
        { ...result.value, done: true } : result.value;
      assert.deepEqual(value, confirmed);
    }
    const outbox = rows(worker, "SELECT * FROM outbox ORDER BY attempt_id");
    const expectedCalls = interrupted ? commands.slice(0, setup.length + 1) :
      snapshot === "-waiting" ? commands.slice(0, -1) : commands;
    assert.equal(outbox.length, expectedCalls.length);
    for (const [i, { op, request }] of expectedCalls.entries()) {
      const row = outbox[i];
      assert.equal(row.instance_id, operation);
      assert.equal(row.kind, op);
      assert.equal(row.claim_gen, 1);
      assert.deepEqual(JSON.parse(row.payload_json), request);
      const boot = i <= setup.length ? "original" : late && i === commands.length - 1 ? "resumed" : "restarted";
      assert.equal(row.boot_id, boot);
      assert.equal(row.status, interrupted && i === setup.length ? "Dispatched" : "Settled");
      if (i >= setup.length) assert.equal(row.readonly, Number(i > setup.length));
    }
  }
}

// The owner pins the delay. Read both branches without the runner, including
// the first request claimed after firing. A missing timer row is not a firing.
function checkClock(folder, index, example, clocks) {
  const storage = "example-" + (index + 1) + "-timer-4";
  assert.deepEqual(clocks, [{
    storage, timer: "Elapsed", armedAtMs: 1000003, dueAtMs: 1000033,
    early: { now: 1000032, fired: 0, calls: [] },
    exact: { now: 1000033, fired: 1, calls: ["Tools.finish"] },
    late: { now: 1000034, fired: 1, calls: ["Tools.finish"] },
  }]);
  for (const phase of ["armed", "early", "exact", "late"]) {
    const file = join(folder, storage, phase + ".sqlite");
    const fired = phase === "exact" || phase === "late";
    assert.deepEqual(rows(file, "SELECT * FROM timers"), [{
      timer_id: 1, instance_id: "witness", name: "Elapsed", due_at_ms: 1000033, status: fired ? "Fired" : "Active",
    }]);
    const [saved] = rows(file, "SELECT state_json FROM envelopes WHERE id='witness'");
    assert.deepEqual(JSON.parse(saved.state_json), { tag: fired ? "Recording" : "Delaying", value: example.values.review });
    const calls = rows(file, "SELECT kind, status, boot_id, payload_json FROM outbox ORDER BY attempt_id");
    assert.deepEqual(calls.map(row => [row.kind, row.status, row.boot_id, JSON.parse(row.payload_json)]), [
      ["Tools.begin", "Settled", "arming", example.args],
      ["Tools.review", "Settled", "arming", example.args],
      ...(fired ? [["Tools.finish", "Dispatched", phase, example.write.request]] : []),
    ]);
  }
}

function auditProject(project, dir) {
  const folder = join(dir, "outcomes");
  const report = json(dir, "report.json");
  const result = json(folder, "report.json");
  assert.deepEqual(report.outcomes, result);
  assert.equal(report.file, (project.program ?? project.base) + ".gamma");
  assert.equal(report.policy, project.base + ".policy");
  assert.equal(report.status, "bounded");
  assert.equal(report.controlStatus, "bounded");
  assert.deepEqual(report.diagnostics, []);
  for (const claim of project.claims) {
    const witness = claim.startsWith("Reach_");
    const found = (witness ? report.witnesses : report.claims).filter(c => c.name === claim);
    assert.equal(found.length, 1, claim);
    assert.equal(found[0].status, witness ? "reached" : "bounded", claim);
    if (witness) assert.ok(found[0].trace.length > 0);
  }
  assert.equal(hash(read(dir, "owner.policy")), project.policy);
  assert.equal(hash(read(folder, "owner.json")), project.owner);
  assert.equal(result.file, project.base + ".outcomes.json");
  assert.equal(result.name, "Outcome_" + project.name);
  assert.equal(result.status, "bounded");
  assert.equal(result.recipient, "append");
  assert.equal(result.resume, project.resume && "Resume_" + project.resume);
  assert.deepEqual(result.invariants, properties);
  assert.deepEqual(result.bounds, { operations: 1, pending: 1, delayed: 1, framesPerExample: 64 });
  assert.deepEqual(result.inputs, { owner: project.owner, template: modelPin,
    origins: hash(read(folder, "origins.json")), routes: hash(read(folder, "routes.json")),
    timers: hash(read(folder, "timers.json")), compiled: hash(read(folder, "client.ts")) });
  const timers = json(folder, "timers.json");
  const recorded = project.name === "ApprovedRecord";
  assert.deepEqual(timers.map(({ state, event, afterMs }) => [state, event, afterMs]),
    recorded ? [["Delaying", "Elapsed", 30]] : []);
  assert.deepEqual(result.timers, recorded ? [{ event: "Elapsed", afterMs: 30, sites: timers }] : []);
  assert.equal(hash(template), modelPin);
  const spec = json(folder, "owner.json");
  const rule = defineOutcome(spec);
  assert.deepEqual(result.forwarding, forwarding(spec, json(folder, "origins.json")));
  assert.deepEqual(result.writeBound, writeBound(spec, json(folder, "routes.json")));
  if (recorded) {
    const origins = json(folder, "origins.json");
    auditPiProof(folder, result, origins);
    const a = ["input", "Tools.review::Checked", "first"], b = ["input", "Tools.review::Checked", "second"];
    const prefix = ["lit", "after:"], comma = ["lit", ","];
    assert.deepEqual(result.concat, [spec.write, spec.lookup].map(({ op }) => {
      const sites = origins.filter(o => o.op === op);
      assert.ok(sites.length > 0);
      return { name: "approved", inputs: ["Tools.review::Checked"], op, field: "text",
        expected: ["+", prefix, ["+", a, ["+", comma, b]]],
        sites: sites.map(site => {
          const term = site.terms.text;
          // Evaluate the actual grouping independently on fresh, ordered inputs.
          function render([kind, left, right], first, second) {
            if (kind === "lit") return left;
            if (kind === "+") return render(left, first, second) + render(right, first, second);
            assert.equal(kind, "input");
            assert.equal(left, "Tools.review::Checked");
            assert.ok(["first", "second"].includes(right));
            return right === "first" ? first : second;
          }
          for (const [x, y] of [["", "α"], ["λ", "λ"], ["x,y", "🌐"]]) {
            assert.equal(render(term, x, y), "after:" + x + "," + y);
          }
          return { line: site.line, term, matches: true };
        }) };
    }));
  } else {
    assert.deepEqual(result.concat, []);
    assert.equal(result.lean, undefined);
  }
  assert.deepEqual(result.writeBound, { op: spec.write.op, status: "at-most-one" });
  let copies = 0;
  for (const { sites, arg } of result.forwarding) {
    assert.ok(sites.length);
    for (const site of sites) {
      assert.ok(site.line > 0);
      assert.equal(site.source, arg);
      copies++;
    }
  }
  assert.equal(copies, project.copies);
  const frames = json(folder, "frames.json");
  const rendered = render(rule, frames.tables);
  assert.deepEqual(frames.values, rendered.values);
  const graph = read(folder, "Outcome.dot");
  assert.ok(graph.startsWith("strict digraph "));
  assert.deepEqual(result.graph, validateGraph(graph, result.states, rule, frames));
  if (project.resume) {
    assert.deepEqual(result.graph, { initial: 2, states: 42, transitions: 80, inputs: 12, lateAfterMissing: 2 });
  }
  assert.equal(read(folder, "Outcome.tla"), rendered.source);
  assert.equal(read(folder, "Outcome.cfg"), config);
  assert.deepEqual(config.trim().split("\n").slice(2), properties.map(p => "INVARIANT " + p));
  for (const [path, states] of [[dir, report.distinctStates], [folder, result.states]]) {
    assert.deepEqual(tlcSummary(read(path, "tlc.log"), 0), { success: true, states });
  }
  assert.equal(result.examples.length, rule.examples.length);
  assert.equal(frames.tables.length, rule.examples.length);
  const paths = project.resume ? ["direct", "recovery", "resume"] : ["direct", "recovery"];
  for (const [i, example] of result.examples.entries()) {
    assert.equal(example.frames, frames.tables[i].length);
    if (recorded) checkClock(folder, i, rule.examples[i], example.clocks);
    else assert.deepEqual(example.clocks, []);
    assert.equal(frames.tables[i][0].kind, "write");
    assert.deepEqual(example.waitingInputs, project.resume ? [project.resume] : []);
    if (project.resume) {
      assert.deepEqual(example.route, { event: "Recheck", waits: 1, lookups: 1 });
      const [write, paid, lookup, waiting] = frames.tables[i];
      assert.equal(example.frames, 4);
      assert.deepEqual([write.timeout, write.crash, write.success], [3, 3, 2]);
      assert.deepEqual([lookup.timeout, lookup.missing, lookup.success], [4, 4, 2]);
      assert.deepEqual([waiting.kind, waiting.inputs.map(e => [e.event, e.to])], ["wait", [["Recheck", 3]]]);
      assert.deepEqual(paid.value, rule.examples[i].confirmed);
    }
    for (const path of paths) checkExecution(folder, rule, i, path, example[path]);
  }
  const label = project.label ?? project.name;
  return { verifiedOutcome: label, copies, states: result.states, orders: rule.examples.length,
    ...(project.proof ? { equationProofs: result.lean.goals.length } : {}),
    histories: rule.examples.length * paths.length, report: "verified-outcomes/" + label + "/report.json" };
}

// A copied direct result, an empty ledger or an incomplete search must
// fail independently of the summary and of each other.
function negativeControls(project, dir) {
  const changes = [
    ["worker-at-restart.sqlite", "UPDATE outbox SET status='Settled'"],
    ["worker.sqlite", "UPDATE outbox SET boot_id='original'"],
    ["recipient-at-restart.sqlite", "DELETE FROM entries"],
    ["recipient.sqlite", "UPDATE entries SET receipt='wrong'"],
  ];
  if (project.name === "ApprovedRecord") changes.push(
    ["Concat.lean"], ["Concat.log"],
    ["early.sqlite", "UPDATE timers SET status='Fired'", "timer-4"],
    ["armed.sqlite", "UPDATE timers SET due_at_ms=due_at_ms-1", "timer-4"],
    ["exact.sqlite", "DELETE FROM timers", "timer-4"],
    ["late.sqlite", "DELETE FROM outbox WHERE kind='Tools.finish'", "timer-4"],
  );
  if (project.resume) changes.push(
    ["worker-waiting.sqlite", "UPDATE envelopes SET is_terminal=1", "resume"],
    ["recipient-waiting.sqlite", "INSERT INTO entries VALUES ('witness','{}','premature')", "resume"],
    ["worker.sqlite", "UPDATE outbox SET boot_id='restarted' WHERE boot_id='resumed'", "resume"],
  );
  for (const [name, sql, path = "recovery"] of [...changes, ["tlc.log"], ["owner.json"], ["Outcome.dot"]]) {
    const scratch = mkdtempSync(join(tmpdir(), "gamma-evidence-"));
    try {
      cpSync(dir, scratch, { recursive: true });
      const folder = join(scratch, "outcomes");
      if (sql) {
        const db = new DatabaseSync(join(folder, "example-1-" + path, name));
        try { db.exec(sql); } finally { db.close(); }
      } else writeFileSync(join(folder, name), "");
      assert.throws(() => auditProject(project, scratch), { code: "ERR_ASSERTION" }, name);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }
  return changes.length + 3;
}

export function verifyOutcomes(dest, annotate) {
  mkdirSync(dest);
  return projects.map(project => {
    const label = project.label ?? project.name;
    const entry = { name: "Outcome " + label, ok: false };
    const dir = join(dest, label);
    const file = (project.program ?? project.base) + ".gamma";
    try {
      const required = [...project.claims, "Outcome_" + project.name];
      if (project.resume) required.push("Resume_" + project.resume);
      if (project.proof) required.push(project.proof);
      const args = ["verify", file, "--policy", project.base + ".policy", "--json", "--out", dir,
        ...(project.program ? ["--outcomes", project.base + ".outcomes.json"] : []),
        ...required.flatMap(key => ["--require", key])];
      const run = spawnSync("compiler/bin/gamma", args, { encoding: "utf8", timeout: 180000 });
      assert.ifError(run.error);
      const report = JSON.parse(run.stdout);
      assert.equal(run.status, 0, JSON.stringify(report.diagnostics) + run.stderr);
      assert.deepEqual(report, json(dir, "report.json"));
      const summary = auditProject(project, dir);
      const rejected = negativeControls(project, dir);
      Object.assign(entry, summary, { rejected, ok: true });
    } catch (error) {
      annotate(file, 1, "Check the outcome evidence. " + String(error.stack ?? error).slice(0, 850));
    }
    return entry;
  });
}

// Exercise the public CLI against the original experiment's databases.
// The earlier experiment keeps its own independent auditor and verdicts.
export function verifyCapturedHistories(dir, dest) {
  mkdirSync(dest);
  const reference = json(dir, "results.json");
  const counts = { matched: 0, violated: 0, inconclusive: 0 };
  for (const [name, { status, problems }] of Object.entries(reference)) {
    const sub = join(dir, name);
    const instructions = json(sub, "orders.json");
    const pi = instructions[0].operation === "approval-P";
    const project = projects.find(p => p.name === (pi ? "ApprovedRecord" : "Payment"));
    const orders = instructions.map(({ operation, body }) => pi ?
      { operation, args: { id: body.id }, values: { approved: body.text, review: { first: "ONE", second: "TWO" } } } :
      { operation, args: body });
    // The control pair starts B first. Two jobs can also share one order.
    // Derive the mapping from launch order, never from the payment body.
    const jobs = ["two-jobs", "keyed-jobs"].includes(name) ? [orders[0], orders[0]] :
      name === "pair" ? orders.toReversed() : orders;
    const states = rows(join(sub, "machine.sqlite"), "SELECT id, state_json, is_terminal FROM envelopes ORDER BY id");
    assert.equal(states.length, jobs.length);
    const results = states.map((r, i) => {
      assert.equal(r.id, "job-" + i);
      assert.equal(r.is_terminal, 1);
      return { operation: jobs[i].operation, value: JSON.parse(r.state_json) };
    });
    const entries = rows(join(sub, "recipient.sqlite"), "SELECT rowid AS seq, operation, body FROM entries ORDER BY rowid")
      .map(r => ({ operation: r.operation, body: JSON.parse(r.body), receipt: "receipt-" + r.seq }));
    const file = join(dest, name + ".json");
    writeFileSync(file, JSON.stringify({ orders, statement: { complete: true, entries }, results }, null, 2) + "\n");
    const run = spawnSync("compiler/bin/gamma", ["audit", project.base + ".outcomes.json", file,
      "--require", "Outcome_" + project.name, "--json"], { encoding: "utf8", timeout: 10000 });
    assert.ifError(run.error);
    const verdict = JSON.parse(run.stdout);
    writeFileSync(join(dest, name + ".verdict.json"), run.stdout);
    assert.equal(run.status, { matched: 0, violated: 1, inconclusive: 2 }[status], name);
    assert.equal(verdict.status, status, name);
    for (const [fault, operation] of problems) {
      const reason = { "wrong-id": "wrong-request", "wrong-amount": "wrong-request",
        "wrong-text": "wrong-request", "wrong-receipt": "wrong-result" }[fault] ?? fault;
      assert.ok(verdict.problems.some(p => p.reason === reason && p.operation === operation), name + " " + reason);
    }
    counts[status]++;
  }
  assert.deepEqual(counts, { matched: 7, violated: 15, inconclusive: 1 });
  return Object.keys(reference).length;
}

if (import.meta.main) {
  if (process.argv.length !== 3) {
    console.error("Usage: node scripts/verify-outcomes.mjs NEW_DIR");
    process.exit(2);
  }
  const results = verifyOutcomes(process.argv[2], console.error);
  console.log(JSON.stringify(results, null, 2));
  if (!results.every(r => r.ok)) process.exitCode = 1;
}
