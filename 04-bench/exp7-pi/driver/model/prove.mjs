// Extract the literal predicates and branch order of this version of the store.
// The binding from JS/SQL into typed rows below is trusted. This is not an
// interpreter for SQL, JavaScript, or SQLite's value conversions.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { observations, declarations } from "./observations.mjs";

const here = import.meta.dirname;
const root = resolve(here, "../../../..");
const src = join(root, "runtime/src");
const read = f => readFileSync(f, "utf8");
const hash = t => createHash("sha256").update(t).digest("hex");
const local = join(root, "tools/lean-4.22.0/bin/lean");
const lean = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const store = read(join(src, "sqlite-store.ts"));
const rule = read(join(here, "Schedule.lean.in"));
const proof = read(join(here, "Sound.lean.in"));
const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "gamma-lean-"));

function extract(text) {
  const one = re => {
    const matches = [...text.matchAll(re)];
    assert.equal(matches.length, 1, "Review store expression " + re);
    return matches[0].slice(1);
  };
  const [queued] = one(/^const pendingRow = "status = '(Pending|Dispatched)'";$/gm);
  const [lease] = one(/^const lostLease = "\(boot_id != \? OR lease_until_ms (<=|<) \?\)";$/gm);
  const [timer] = one(/^const dueTimerRow = "status = 'Active' AND due_at_ms (<=|<) \?";$/gm);
  const [boot] = one(/if \(row.boot_id (===|!==) this.bootId && executing\(this, instanceId, row.attempt_id, row.claim_gen\)\) continue;/g);
  // Reject changes to the trusted inputs that this projection depends on.
  // The separate clock control changes a call site while keeping the SQL.
  for (const fragment of [
    "this.recovery(instanceId, now);",
    "this.findDueTimers(instanceId, now)[0]",
    "WHERE instance_id = ? AND ${pendingRow} LIMIT 1",
    "status = 'Dispatched' ORDER BY attempt_id",
    "${lostLease} AS lost",
    ".all(this.bootId, now, instanceId)",
    "if (row.lost) {",
    "row.lease_until_ms < due",
    "due = row.lease_until_ms;",
    "WHERE instance_id = ? AND ${dueTimerRow}",
    "WHERE instance_id = ? AND status = 'Active'\n         ORDER BY due_at_ms",
    "ORDER BY due_at_ms ASC, timer_id ASC LIMIT 1",
    "lease === undefined || nextTimer.due_at_ms <= lease",
    "dueAtMs: nextTimer.due_at_ms, timerName: nextTimer.name",
    "if (lease !== undefined) return { kind: \"DueAt\", dueAtMs: lease,",
  ]) assert.equal(text.split(fragment).length, 2, "Review binding " + fragment);
  const code = text.slice(text.indexOf("  deriveWake(instanceId:"));
  const branches = [...code.matchAll(/if \((\w+(?:\.length)?)\) return \{ kind: "RunnableNow", reason: ([^}]+(?:\}`)?) \};/g)];
  const actions = {
    "abandoned.length": ['"abandoned_dispatched"', "(reclaim t)", "recover"],
    timer: ["`due_timer:${timer.name}`", "(fire t)", "fire"],
    pending: ['"pending_outbox"', "pending", "send"],
  };
  assert.deepEqual(branches.map(m => m[1]).sort(), Object.keys(actions).sort());
  const order = branches.map(([,condition,reason]) => {
    const [literal, predicate, action] = actions[condition];
    assert.equal(reason, literal);
    return "if rs.any " + predicate + " then ." + action + " else";
  }).join("\n  ");
  const compare = op => "decide (d " + (op === "<=" ? "≤" : "<") + " t)";
  const predicates = [
    "def reclaim (t : Int) : Row → Bool",
    "  | .call s same held d => decide (s = .dispatched) && !(" + (boot === "===" ? "" : "!") +
      "same && held) && (!same || " + compare(lease) + ")",
    "  | _ => false", "",
    "def fire (t : Int) : Row → Bool",
    "  | .timer active d => active && " + compare(timer),
    "  | _ => false", "",
    "def pending : Row → Bool",
    "  | .call s _ _ _ => decide (s = ." + queued.toLowerCase() + ")",
    "  | _ => false",
  ].join("\n");
  return rule.replace("-- @PREDICATES@", predicates).replace("-- @ORDER@", order);
}

function audit(dir, name, code) {
  writeFileSync(join(dir, "Schedule.lean"), code);
  const p = spawnSync(lean, ["-DwarningAsError=true", "Schedule.lean"], { cwd: dir, encoding: "utf8", timeout: 45_000 });
  assert.ifError(p.error);
  const log = p.stdout + p.stderr;
  writeFileSync(join(dir, "lean.log"), log);
  assert.equal(p.status, 0, log);
  const match = log.trim().match(/^'([^']+)' depends on axioms: \[([^\]]+)\]$/);
  assert.equal(match?.[1], name, log);
  const axioms = match[2].split(", ");
  assert.ok(axioms.every(a => ["propext", "Classical.choice", "Quot.sound"].includes(a)), log);
  return { theorem: name, axioms, proofHash: hash(code) };
}

const call = ".call .dispatched true false 30";
const alarm = ".timer true 30";
const recover = '    if (abandoned.length) return { kind: "RunnableNow", reason: "abandoned_dispatched" };';
const fire = '    if (timer) return { kind: "RunnableNow", reason: `due_timer:${timer.name}` };';
const cases = {
  timer: { edit: ["due_at_ms <= ?", "due_at_ms < ?"], rows: alarm, correct: "fire", wrong: "(.due 30)" },
  lease: { edit: ["lease_until_ms <= ?", "lease_until_ms < ?"], rows: call, correct: "recover", wrong: "(.due 30)" },
  live: { edit: ["row.boot_id === this.bootId", "row.boot_id !== this.bootId"],
    rows: ".call .dispatched true true 30", correct: "blocked", wrong: ".recover" },
  pending: { edit: [`const pendingRow = "status = 'Pending'";`, `const pendingRow = "status = 'Dispatched'";`],
    rows: ".call .pending true false 30", correct: "send", wrong: ".blocked" },
  order: { rows: call + ", " + alarm, correct: "recover", wrong: ".fire" },
};

function witness(c) {
  const simp = c.wrong === ".blocked" ? "sound, ready, needsRecovery, needsTimer, needsSend" :
    c.wrong === ".recover" ? "sound, needsRecovery" : c.wrong === ".fire" ? "sound, needsRecovery" : "sound";
  return "theorem witness : ¬sound [" + c.rows + "] 30 (choose 30 [" + c.rows + "]) := by\n" +
    "  change ¬sound [" + c.rows + "] 30 " + c.wrong + "\n  simp [" + simp + "]\n#print axioms witness";
}

async function observe(runtime, test) {
  const { createRunner, SqliteGammaStore } = runtime;
  let now = 0;
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "b", nowMs: () => now, leaseDurationMs: 30 });
  const gate = Promise.withResolvers();
  let round;
  try {
    const machine = {
      name: "Sample", version: 1, terminalTags: new Set(),
      init(_, next) {
        return { nextState: { tag: "Wait" }, entered: true, emits: [], cancelledAttempts: [],
          outboxCmds: test === "timer" ? [] : [{ attemptId: next(), kind: "Save", timeoutMs: 50, readonly: false, payload: {} }],
          timers: test === "timer" || test === "order" ? [{ name: "Alarm", delayMs: 30 }] : [] };
      },
      step() { assert.fail(); },
    };
    const runner = createRunner(machine, db, { execEmit() { assert.fail(); }, execSend: () => gate.promise });
    runner.create("id", {});
    if (test === "lease" || test === "order") db.claimPendingOutbox("id", now);
    if (test === "live") round = assert.rejects(runner.pump("id"), /cleanup/);
    now = 30;
    const wake = runner.wake("id");
    if (wake.kind === "Blocked") return ".blocked";
    if (wake.kind === "DueAt") return "(.due " + wake.dueAtMs + ")";
    return { "due_timer:Alarm": ".fire", abandoned_dispatched: ".recover", pending_outbox: ".send" }[wake.reason];
  } finally {
    if (round) { gate.reject(Error("cleanup")); await round; }
    db.close();
  }
}

async function variant(dir, source, run) {
  const copy = join(dir, "runtime");
  cpSync(src, copy, { recursive: true });
  try {
    writeFileSync(join(copy, "sqlite-store.ts"), source);
    return await run(await import(join(copy, "index.ts")));
  } finally { rmSync(copy, { recursive: true, force: true }); }
}

if (process.argv[2]) mkdirSync(out);
try {
  const drift = store.replace("this.findDueTimers(instanceId, now)[0]", "this.findDueTimers(instanceId, now - 1)[0]");
  assert.throws(() => extract(drift), /Review binding this.findDueTimers/);
  const code = extract(store).replace("-- @CHECK@", proof);
  const result = { ruleHash: hash(rule), sourceHash: hash(store), ...audit(out, "schedule_sound", code), controls: {} };
  console.log(result.theorem, result.axioms);
  const original = await import(join(src, "index.ts"));
  for (const [name, c] of Object.entries(cases)) {
    const dir = join(out, name);
    mkdirSync(dir);
    if (c.edit) assert.equal(store.split(c.edit[0]).length, 2);
    const mutated = c.edit ? store.replace(...c.edit) : store.replace(recover, "").replace(fire, fire + "\n" + recover);
    assert.notEqual(mutated, store);
    const counter = extract(mutated).replace("-- @CHECK@", witness(c));
    const checked = audit(dir, "witness", counter);
    const observed = await variant(dir, mutated, runtime => observe(runtime, name));
    const baseline = await observe(original, name);
    assert.equal(baseline, "." + c.correct);
    assert.equal(observed, c.wrong);
    result.controls[name] = { baseline, observed, ...checked };
    console.log(name, baseline, "→", observed);
  }
  const dir = join(out, "observed");
  mkdirSync(dir);
  const fragment = "status = 'Dispatched' ORDER BY attempt_id";
  const truncated = store.replace(fragment, fragment + " LIMIT 1");
  assert.notEqual(truncated, store);
  // The abstract row predicates cannot see that a query dropped a sibling.
  assert.equal(extract(truncated), extract(store));
  const samples = await variant(dir, truncated, runtime => observations(original, runtime));
  const samplesFile = join(dir, "observations.json");
  writeFileSync(samplesFile, JSON.stringify(samples, null, 2) + "\n");
  const wrong = samples.filter(s => s.original !== s.truncated);
  console.log("SQLite observations", samples.length, "truncation disagreements", wrong.length);
  assert.ok(wrong.some(s => s.original === ".recover" && s.truncated === ".blocked"));
  const evidence = read(join(here, "Observations.lean.in")).replace("-- @SAMPLES@", declarations(samples));
  const certificate = code.replace("#print axioms schedule_sound", evidence);
  result.observed = { count: samples.length, mismatches: wrong.length, inputHash: hash(read(samplesFile)),
    ...audit(dir, "sqlite_evidence", certificate) };
  writeFileSync(join(out, "report.json"), JSON.stringify(result, null, 2) + "\n");
} finally { if (!process.argv[2]) rmSync(out, { recursive: true, force: true }); }
