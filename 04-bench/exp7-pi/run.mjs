import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

const here = import.meta.dirname;
const gamma = resolve(here, "../../compiler/bin/gamma");
const tmp = mkdtempSync(join(tmpdir(), "gamma-pi-"));
const read = file => readFileSync(join(here, file), "utf8");
const source = read("proposal.gamma");
const policy = read("proposal.policy");
const pair = { first: "ONE", second: "TWO" };
const text = "after:ONE,TWO";
const demo = process.env.PI_DEMO;
const node = process.execPath;

function run(dir, program, args, expected = 0) {
  const p = spawnSync(program, args, { cwd: dir, timeout: 30000, encoding: "utf8" });
  assert.ifError(p.error);
  assert.equal(p.signal ?? p.status, expected, p.stderr + p.stdout);
  return p.stdout;
}

function fixture(name, program = source, worker = read("worker.mjs"), recipient = "plain") {
  const dir = mkdtempSync(join(tmp, name));
  writeFileSync(join(dir, "proposal.gamma"), program);
  writeFileSync(join(dir, "worker.mjs"), worker);
  if (demo) {
    for (const part of ["pi", "node_modules"]) symlinkSync(resolve(demo, part), join(dir, part), "dir");
    copyFileSync(join(here, "pi-review.mjs"), join(dir, "pi-review.mjs"));
  }
  run(dir, gamma, ["build", "proposal.gamma", "proposal.ts", "--local"]);
  function step(mode, cut = "", clock = "") {
    const out = run(dir, node, ["--conditions=source", "worker.mjs", mode, cut, String(clock), recipient], cut ? "SIGKILL" : 0);
    if (!cut) return JSON.parse(out);
  }
  function log() {
    const db = new DatabaseSync(join(dir, "effects.sqlite"), { readOnly: true });
    try {
      const rows = db.prepare("SELECT * FROM log ORDER BY rowid").all();
      assert.ok(rows.every(x => x.id === "case-7"));
      return rows.map(r => [r.kind, r.text]);
    } finally { db.close(); }
  }
  return { dir, step, log };
}

function verify(name, program, rules, exit) {
  const dir = mkdtempSync(join(tmp, name));
  writeFileSync(join(dir, "proposal.gamma"), program);
  writeFileSync(join(dir, "proposal.policy"), rules);
  run(dir, gamma, ["check", "proposal.gamma"]);
  const report = JSON.parse(run(dir, gamma, ["verify", "proposal.gamma", "--policy", "proposal.policy",
    "--require", "Inv_approved", "--require", "Inv_delay_fired", "--require", "Inv_no_replay", "--require", "Inv_has_receipt",
    "--require", "Live_settles", "--require", "Reach_available", "--require", "Reach_recovered", "--json"], exit));
  if (exit === 0) {
    assert.equal(report.status, "bounded");
    assert.equal(report.witnesses.filter(w => w.status === "reached").length, 2);
  }
  console.log(name, report.status, report.distinctStates ?? "", report.trace?.map(x => x.event).join(" → "));
  return report;
}

async function crashes(cut) {
  const { step, log } = fixture("crash");
  step("start", "approval");
  const wait = step("read");
  assert.deepEqual(wait.state, { tag: "Waiting", value: pair });
  assert.equal(wait.initial.kind, "Blocked");
  const first = log();
  assert.deepEqual(first.map(r => r[0]), ["before", "child"]);
  assert.equal(first[0][1], "before");
  if (demo) assert.match(first[1][1], /^\d+\/\d+$/);
  step("approve", "timer");
  await delay(45);
  if (cut) step("read", cut);
  if (cut === "after-write") step("read", "lookup");
  const result = step("read");
  assert.equal(result.initial.reason, cut ? "abandoned_dispatched" : "due_timer:Elapsed");
  const missing = cut === "before-write";
  assert.deepEqual(result.state, missing ? { tag: "NeedsReview" } : { tag: "Done", value: pair });
  assert.deepEqual(step("read").state, result.state);
  const expected = [...first, ["call", text]];
  if (!missing) expected.push(["after", text]);
  if (cut) expected.push(["lookup", text]);
  if (cut === "after-write") expected.push(["lookup", text]);
  assert.deepEqual(log(), expected);
  console.log(cut || "approval + timer", result.state.tag, expected.map(row => row[0]).join(" → "));
}

try {
  for (const cut of ["", "before-write", "after-write"]) await crashes(cut);
  for (const cut of ["start", "child"]) {
    const { step, log } = fixture("unconfirmed");
    step("start", cut);
    const result = step("read");
    assert.equal(result.initial.reason, "abandoned_dispatched");
    assert.equal(result.state.tag, "NeedsReview");
    assert.deepEqual(log().map(r => r[0]), cut === "start" ? ["before"] : ["before", "child"]);
    console.log(cut, result.state.tag);
  }

  // Leave the same interrupted write on disk and compare two host decisions.
  const stopped = fixture("wake");
  stopped.step("start", "", 1000);
  stopped.step("approve", "", 1000);
  stopped.step("read", "after-write", 1030);
  const host = join(stopped.dir, "worker.mjs");
  const worker = read("worker.mjs");
  writeFileSync(host, worker.replace('client.runner.wake(id).kind === "RunnableNow"',
    'client.runner.wake(id).reason === "pending_outbox"'));
  const stranded = stopped.step("read", "", 1031);
  assert.equal(stranded.wake.reason, "abandoned_dispatched");
  assert.equal(stranded.state.tag, "Recording");
  assert.deepEqual(stranded.steps, []);
  writeFileSync(host, worker);
  assert.equal(stopped.step("read", "", 1031).state.tag, "Done");
  assert.equal(stopped.log().filter(r => r[0] === "after").length, 1);
  console.log("Host ignoring abandoned work stayed in Recording. Original host reached Done.");

  const clock = fixture("clock");
  assert.equal(clock.step("early", "", 1000).state.tag, "Waiting");
  assert.equal(clock.step("approve", "", 1000).wake.dueAtMs, 1030);
  assert.equal(clock.step("approve", "", 1029).wake.dueAtMs, 1030);
  assert.equal(clock.log().length, 2);
  assert.equal(clock.step("read", "", 1030).state.tag, "Done");
  console.log("Early approval ignored, duplicate preserved deadline, fired at +30ms");

  const short = source.replace("after 30ms", "after 1ms");
  const early = fixture("short", short);
  early.step("start", "", 1000);
  early.step("approve", "", 1000);
  assert.equal(early.step("read", "", 1001).state.tag, "Done");
  assert.deepEqual(early.log().at(-1), ["after", text]);

  // Change only the recovery decision. Repeat against a plain recipient
  // and one that atomically deduplicates this single final record per case.
  const replay = source.replace("send Tools.receipt", "send Tools.finish").replace("enter Looking", "enter Recording");
  const plain = read("worker.mjs");
  for (const cut of ["before-write", "after-write"]) {
    for (const host of ["plain", "keyed"]) {
      const { step, log } = fixture("retry", replay, plain, host);
      step("start", "approval");
      step("approve", "timer");
      await delay(45);
      step("read", cut);
      assert.equal(step("read").state.tag, "Done");
      const calls = log().filter(r => r[0] === "call");
      const effects = log().filter(r => r[0] === "after");
      assert.deepEqual(calls, [["call", text], ["call", text]]);
      const count = cut === "after-write" && host === "plain" ? 2 : 1;
      assert.deepEqual(effects, Array(count).fill(["after", text]));
      console.log("retry", cut, host, calls.length, "calls", count, "effects");
    }
  }

  const badHost = read("worker.mjs").replace('record(id, "after", text)', 'record(id, "after", "wrong")');
  const bad = fixture("adapter", source, badHost);
  bad.step("start", "", 1000);
  bad.step("approve", "", 1000);
  assert.equal(bad.step("read", "", 1030).state.tag, "Done");
  assert.deepEqual(bad.log().at(-1), ["after", "wrong"]);
  console.log("Controls caught a 1ms delay and a successful reply with wrong stored text");

  if (process.argv.includes("--verify")) {
    const good = verify("proposal", source, policy, 0);
    const skip = source.replace("enter Waiting(items)", "enter Delaying(items)");
    const rejected = verify("skip approval", skip, policy, 1);
    assert.equal(rejected.claims.find(c => c.status === "violated")?.name, "Inv_approved");
    const again = verify("replay", replay, policy, 1);
    assert.equal(again.claims.find(c => c.status === "violated")?.name, "Inv_no_replay");
    const fast = verify("short timer", short, policy, 0);
    assert.equal(fast.distinctStates, good.distinctStates);
    const timer = verify("observe timer", source, policy.replace("seen(Approve)", "seen(Approve) && seen(Elapsed)"), 0);
    assert.deepEqual(timer.weakFairness, good.weakFairness);
    const early = source.replace("enter Delaying(items)", "send Tools.finish(id, message(items), timeout: 5s) enter Recording(items)");
    const bypass = verify("bypass timer", early, policy, 1);
    assert.equal(bypass.claims.find(c => c.status === "violated")?.name, "Inv_delay_fired");
    const unknown = verify("unknown timer", source, policy.replace("Elapsed", "NoSuchTimer"), 1);
    assert.ok(unknown.diagnostics.some(d => d.code === "E0607" && d.message.includes("NoSuchTimer")));
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
