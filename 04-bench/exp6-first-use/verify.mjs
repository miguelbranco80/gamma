// Run projects outside the workspace. Keep the checks independent of package
// scripts and require a specific failure for each changed program and host.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";

const cases = [
  {
    app: "appointments", test: "appointments.test.mjs", count: 4,
    change: ["now >= deadline", "now > deadline"], rules: [],
    dataTest: "arrival before the deadline",
    host: ["cli.mjs", "await client.runner.pump(id);", "// Forgot to process due timers."],
    detects: "one-shot CLI preserves outcomes",
  },
  {
    app: "library", test: "library.test.mjs", count: 2,
    change: ["e.patron == loan.patron", "e.patron == e.patron"], rules: [],
    dataTest: "loans survive restarts",
    host: ["library.mjs", "client.issue(book, { patron })", 'client.issue(book, { patron: "wrong patron" })'],
    detects: "loans survive restarts",
  },
  {
    app: "print", test: "desk.test.mjs", count: 7,
    change: ['\n    Unreadable => return "Conflict"', "\n    Unreadable => resume operation"],
    violation: "Inv_check_first", rules: ["correct_job", "correct_lookup"],
    host: ["adapters.mjs", "JSON.stringify({ key, content })", 'JSON.stringify({ key, content: "other order" })'],
    detects: "a lost acknowledgment",
  },
  {
    app: "rooms", test: "rooms.test.mjs", count: 8,
    change: ['Unknown => return ResultView { status: "Unknown room", detail: room }', "Unknown => resume room"],
    violation: "Inv_known_room", rules: ["same_room", "same_request", "same_slot"],
    host: ["adapters.mjs", "insert.run(room, slot, customer, key)", 'insert.run(room, slot, "wrong customer", key)'],
    detects: "duplicate retries",
  },
  {
    app: "files", test: "archive.test.mjs", count: 14,
    change: [
      "Vault.publish::{TimedOut | UncertainCrash | Unavailable} => {",
      "Vault.publish::TimedOut => { send Vault.publish(id, data, sha256, timeout: 5s) enter Publishing(sha256) }\n" +
      "    on Vault.publish::{UncertainCrash | Unavailable} => {",
    ],
    violation: "Inv_reconcile_before_retry",
    rules: ["inspect_target", "lookup_target", "destination", "stored_digest", "recovered_digest"],
    host: ["adapters.mjs", "writeFileSync(fd, bytes)", "writeFileSync(fd, bytes.subarray(1))"],
    detects: "CLI saves exact binary bytes",
  },
  {
    app: "repairs", test: "repair.test.mjs", count: 4,
    change: ["ignore Decline\n    ignore Finish", "ignore Decline\n    on Finish(e) => { enter Finished(job) }"],
    violation: "Inv_finished_with_approval", rules: [],
    host: ["cli.mjs", "cents: Number(argument)", "cents: Number(argument) + 1"],
    detects: "a repair can be quoted",
  },
];
const env = { ...process.env, PATH: resolve(import.meta.dirname, "../../compiler/bin") + delimiter + process.env.PATH };
delete env.NODE_TEST_CONTEXT;
const read = file => readFileSync(file, "utf8");
function run(cwd, status, command, ...args) {
  const child = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 120000 });
  assert.ifError(child.error);
  assert.equal(child.status, status, child.stdout + child.stderr);
  return child.stdout;
}
function edit(cwd, name, before, after) {
  const file = join(cwd, name);
  const original = read(file);
  assert.equal(original.split(before).length, 2, "Expected exactly one edit in " + file);
  writeFileSync(file, original.replace(before, after));
  return () => writeFileSync(file, original);
}

const work = mkdtempSync(join(tmpdir(), "gamma first use "));
const reports = process.argv[2] ? resolve(process.argv[2]) : join(work, "reports");
try {
  mkdirSync(reports);
  for (const trial of cases) {
    const { app, test, count } = trial;
    const dir = join(work, app);
    cpSync(join(import.meta.dirname, app), dir, {
      recursive: true,
      filter: file => basename(file) === app || /^(fixtures|package\.json|main\.(gamma|policy|outcomes\.json)|[\w.-]+\.mjs)$/.test(basename(file)),
    });
    run(dir, 0, "npm", "run", "build");
    const tests = run(dir, 0, process.execPath, "--test", "--test-reporter=tap", test);
    assert.match(tests, new RegExp("^# pass " + count + "$", "m"));
    const check = (dest, status) => {
      const out = join(reports, dest);
      run(dir, status, "npm", "run", "verify", "--", "--out", out);
      return JSON.parse(read(join(out, "report.json")));
    };
    const good = check(app, 0);
    assert.equal(good.status, "bounded");
    if (app === "rooms") {
      assert.equal(good.outcomes.name, "Outcome_Reservation");
      assert.equal(good.outcomes.status, "bounded");
      assert.equal(good.outcomes.writeBound.status, "at-most-one");
      const saved = good.outcomes.forwarding.find(c => c.op === "Calendar.lookup" && c.field === "room");
      assert.deepEqual(saved.sites.map(s => s.source), ["room", "room"]);
    }
    assert.deepEqual(good.runtimeOnly.map(r => r.name).sort(), [...trial.rules].sort());
    assert.ok(good.witnesses.length && good.witnesses.every(w => w.status === "reached" && w.trace.length));

    function rejectedByTest(name) {
      const failed = run(dir, 1, process.execPath, "--test", "--test-reporter=tap", "--test-name-pattern", name, test);
      assert.match(failed, new RegExp("^not ok [0-9]+ - " + name, "m"));
      assert.match(failed, /ERR_ASSERTION/);
    }
    const restore = edit(dir, "main.gamma", ...trial.change);
    run(dir, 0, "gamma", "check", "main.gamma");
    if (trial.dataTest) {
      // The policy does not capture patron identity or the instant of arrival.
      const changed = check(app + "-changed", 0);
      assert.equal(changed.status, "bounded");
      run(dir, 0, "npm", "run", "build");
      rejectedByTest(trial.dataTest);
    } else {
      const bad = check(app + "-changed", 1);
      assert.equal(bad.status, "counterexample");
      assert.ok(bad.trace.length && bad.claims.some(c => c.name === trial.violation && c.status === "violated"));
    }
    restore();

    // Only the adapter or CLI changes for this control.
    if (trial.dataTest) run(dir, 0, "npm", "run", "build");
    edit(dir, ...trial.host);
    rejectedByTest(trial.detects);
    console.log(app, count, "tests passed,", good.distinctStates, "states. Caught",
      trial.violation ?? "a data error outside the policy", "and the host edit.");
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
