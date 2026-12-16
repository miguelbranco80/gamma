import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { printRanking, rankingChanges } from "../../compiler/bin/model/ranking-text.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { recurrence } from "../../compiler/bin/model/ranking-graph.mjs";
import { source as timerTable } from "./ranking-matrix.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const steps = (r, level) => r.steps.filter(s => s.finite === level);
const needs = (r, kind) => r.assumptions.filter(a => a.kind === kind).map(a => a.operation ?? a.event).sort();

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-ranking-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "app.gamma");
  const review = (source, keep = false) => {
    writeFileSync(file, source);
    const p = sourceFacts(gamma, file, keep ? dir : undefined);
    assert.equal(p.status, "proved", p.error);
    const r = p.ranking;
    assert.notEqual(r.status, "unverified", r.error);
    if (r.proof) assert.equal(r.proof.requires, p.proof.digest);
    return r;
  };
  return { dir, file, review };
}

function solve(input) {
  const p = spawnSync("z3", ["-in", "-smt2"], { input, encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr + p.stdout);
  return p.stdout.trim();
}

const poll = `module Poll
version 1
states v1 { Waiting(Nat) terminal Done(Nat) }
machine Poll(goal: Nat) {
  init() => enter Waiting(0)
  state Waiting(done) after 1ms => Wake {
    on Wake => if done < goal { enter Waiting(done + 1) } else { enter Done(done) }
  }
}`;

test("a runtime bound suffices even if every alarm replaces itself", async t => {
  const { dir, file, review } = setup(t);
  const r = review(poll, true);
  assert.equal(r.status, "proved");
  assert.equal(r.sufficient, "rank");
  assert.deepEqual(r.assumptions, []);
  assert.equal(r.measures[0].direction, "increasing");
  assert.equal(r.measures[0].strict[0].bound, "start.goal");
  const script = readFileSync(join(dir, r.proof.file), "utf8");
  assert.equal(hash(script), r.proof.digest);
  assert.equal(solve(script), "unsat");
  assert.equal(solve(script.replace(/\(define-fun rank .*?\n/, "(define-fun rank () Bool control)\n")), "sat");

  const mutant = poll.replace("done + 1", "0");
  for (const [source, expected] of [[poll, "Done"], [mutant, "Waiting"]]) {
    assert.equal(review(source).status, expected === "Done" ? "proved" : "open");
    const { bindings: { pollMachine: m } } = await compile(gamma, file);
    let now = 0;
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "ticks", nowMs: () => now });
    t.after(() => db.close());
    db.createInstance(m, "poll", { goal: 37 });
    for (now = 1; now <= 38; now++) {
      const [{ timerId }] = db.findDueTimers("poll", now);
      const { state } = db.dispatchEvent(m, "poll", { kind: "Wake", timerId });
      assert.equal(state.tag, now === 38 ? expected : "Waiting");
      assert.equal(state.value, source === poll ? Math.min(37, now) : 0);
    }
  }
});

test("a countdown and a bad unbounded increment do not share a proof", t => {
  const { review } = setup(t);
  const down = poll.replace("Waiting(0)", "Waiting(goal)").replace("done < goal", "done > 0")
    .replace("done + 1", "done - 1");
  const r = review(down);
  assert.equal(r.status, "proved");
  assert.equal(r.measures[0].direction, "decreasing");
  // Eventual safe-integer overflow is not an acceptable stopping argument.
  const more = review(poll.replace("done < goal", "goal > 0"));
  assert.equal(more.status, "open");
  assert.deepEqual(more.measures, []);
  const impossible = review(poll.replace("done < goal", "done > goal && done < goal"));
  assert.equal(impossible.sufficient, "control");
  assert.equal(impossible.steps[0].excluded, true);
});

test("a reset in either direction can undo the other branch's descent", t => {
  const { review } = setup(t);
  const alternating = `module Pair
version 1
states v1 { Live { a: Nat, b: Nat } terminal Done }
machine Pair {
  init() => enter Live { a: 1, b: 0 }
  state Live(s) after 1ms => Tick {
    on Tick => if s.a > 0 {
      enter Live { a: s.a - 1, b: 1 }
    } else {
      if s.b > 0 { enter Live { a: 1, b: s.b - 1 } } else { enter Done }
    }
  }
}`;
  assert.equal(review(alternating).status, "open");
  const nested = review(alternating.replace("a: 1, b: s.b", "a: 0, b: s.b"));
  assert.equal(nested.sufficient, "rank");
  assert.deepEqual(new Set(nested.measures.map(m => m.field)), new Set(["saved.a", "saved.b"]));
});

test("payout retry stops even under arbitrary inputs, cancellation needs stronger conditions", t => {
  const { review, dir } = setup(t);
  writeFileSync(join(dir, "approval.gamma"), stripped("04-bench/exp2-payout/approval.gamma"));
  const payout = stripped("04-bench/exp2-payout/payout.gamma");
  const r = review(payout);
  assert.equal(r.sufficient, "service");
  assert.deepEqual(needs(r, "service"), ["Checks.cancel_budget", "Checks.cancel_compliance"]);
  assert.deepEqual(needs(r, "caller"), ["Approve"]);
  assert.equal(r.measures[0].field, "saved.attempts");
  assert.equal(r.measures[0].strict[0].bound, 4);
  const draining = ["Checking", "Draining"];
  assert.deepEqual(new Set(steps(r, "rank").map(s => s.from)), new Set([...draining, "Paying", "Reconciling", "RetryWait"]));
  const reset = review(payout.replace("p.attempts + 1", "1"));
  assert.deepEqual(steps(reset, "rank"), steps(r, "rank").filter(e => draining.includes(e.from)));
  assert.ok(steps(reset, "service").some(s => s.from === "RetryWait"));
  assert.ok(needs(reset, "service").includes("Bank.bank_payout"));
  const changed = rankingChanges(r, reset);
  assert.ok(changed.some(c => c.condition?.operation === "Bank.bank_payout" && c.condition.kind === "service"));
  assert.deepEqual(rankingChanges(r,r),[]);
});

test("consuming an alarm once, rearming it and waiting for a caller differ", t => {
  const { review } = setup(t);
  const once = poll.replace("enter Waiting(done + 1)", "stay Waiting(done)");
  const stopped = review(once);
  assert.equal(stopped.sufficient, "protocol");
  assert.deepEqual(needs(stopped, "timer"), ["Wake"]);
  const again = review(once.replace("stay Waiting", "enter Waiting"));
  assert.equal(again.status, "open");
  assert.match(rankingChanges(stopped,again)[0].text,/No longer proved/);
  const caller = review(stripped("04-bench/exp2-payout/intro/review.gamma"));
  assert.equal(caller.sufficient, "callers");
  assert.deepEqual(needs(caller, "caller"), ["Recheck"]);
  const parallel = review(stripped("04-bench/exp7-pi/driver/parallel.gamma"));
  assert.equal(parallel.sufficient, "protocol");
  assert.deepEqual(needs(parallel, "reply"), ["Api.fast", "Api.slow"]);
  const lanes = review(stripped("04-bench/automatic/lanes/race.gamma"));
  assert.equal(lanes.sufficient, "protocol");
  assert.deepEqual(needs(lanes, "reply"), ["Api.read.left", "Api.read.right"]);
});

test("recurring answers need not settle a business decision", t => {
  const { review } = setup(t);
  const retry = `module Client
version 1
external Api { send readonly read(timeout: Duration) -> Ok | TimedOut }
event { Stop }
states v1 { Working terminal Done }
machine Client uses Api {
  init() => { send Api.read(timeout: 1s) enter Working }
  state Working {
    on Api.read::TimedOut => { send Api.read(timeout: 1s) stay Working }
    on Api.read::Ok => enter Done
    on Stop => enter Done
  }
}`;
  const r = review(retry);
  assert.equal(r.sufficient, "service");
  assert.deepEqual(needs(r, "service"), ["Api.read"]);
  assert.equal(review(retry.replace("Api.read::Ok => enter Done",
    "Api.read::Ok => { send Api.read(timeout: 1s) stay Working }")).status, "open");
  const loss = review(retry.replace("Ok | ", "").replace("on Api.read::Ok => enter Done", ""));
  assert.equal(loss.status, "open");
  assert.deepEqual(needs(loss, "service"), []);
  const print = review(stripped("04-bench/exp6-first-use/print/main.gamma"));
  assert.ok(steps(print, null).some(s => s.from === "Reconciling" && s.event === "Spool.inspect::Empty"));
  assert.ok(steps(print, "service").some(s => s.from === "Checking" && s.event === "Spool.inspect::TimedOut"));
});

test("a one-shot timer can leave a real wait forever, unlike a reissued timer", async t => {
  const { file, review } = setup(t);
  const once = poll.replace("enter Waiting(done + 1)", "stay Waiting(done)");
  for (const source of [once, once.replace("stay Waiting", "enter Waiting")]) {
    const frozen = source === once, r = review(source), lines = [];
    printRanking(r, line => lines.push(line));
    assert.match(lines.join("\n"), frozen ? /permits an endless wait/ : /leaves endless repetition open/);
    const { bindings: { pollMachine: m } } = await compile(gamma, file);
    let now = 0;
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "one", nowMs: () => now });
    t.after(() => store.close());
    store.createInstance(m, "job", { goal: 10 });
    const [{ timerId }] = store.findDueTimers("job", ++now);
    const after = store.dispatchEvent(m, "job", { kind: "Wake", timerId });
    assert.deepEqual(after.state, { tag: "Waiting", value: 0 });
    // Same saved data. In one case no request, timer or caller can move it.
    assert.equal(m.inputs.events.size, 0);
    assert.deepEqual(store.claimPendingOutbox("job", now), []);
    assert.equal(store.findDueTimers("job", now + 1000000).length, frozen ? 0 : 1);
  }
});

test("the independent replay catches a false bound and omitted arming", async t => {
  const { file, dir } = setup(t);
  writeFileSync(file, poll);
  const proof = sourceFacts(gamma, file);
  const out = join(dir, "archive");
  const result = invoke(dir, gamma, ["verify", file, "--automatic", "--out", out]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const run = p => crosscheck(gamma, file, out, undefined, p);
  const good = await run(proof);
  assert.equal(good.status, "sampled", good.error);
  assert.ok(good.explored.induction.ranking.strict > 0);
  for (const edit of [
    r => { r.measures[0].strict[0].bound = 0; },
    r => { r.steps[0].alarms = []; },
  ]) {
    const broken = structuredClone(proof);
    edit(broken.ranking);
    const bad = await run(broken);
    assert.equal(bad.status, "disagreement", bad.error);
    assert.equal(bad.disagreement.check, "ranking");
    assert.equal(bad.disagreement.replayed, true);
  }
});

test("two visits need compatible saved data and independent handler variables", async t => {
  const { file, dir, review } = setup(t);
  // 0 -> 2 -> 1 -> Done needs neither an increasing nor a decreasing counter.
  // In the other two tables, 1 could move again if it were ever reached.
  for (const table of [[2,3,1],[2,1,3],[2,0,3]]) {
    for (const inline of [false, true]) {
      const r = review(timerTable(table, inline));
      assert.equal(r.sufficient, "sequence");
      assert.ok(r.sequence.incompatible > 0);
      if (inline) assert.ok(r.steps.some(e => e.cut));
    }
  }
  // Reusing the same input variables for the first and second handler
  // would falsely disallow the real alternating path 0 -> 1 -> 0.
  assert.equal(review(timerTable([1,0,3])).status, "open");

  writeFileSync(file, timerTable([2,3,1], true));
  const proof = sourceFacts(gamma, file);
  const out = join(dir, "archive");
  const result = invoke(dir, gamma, ["verify", file, "--automatic", "--out", out]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const run = () => crosscheck(gamma, file, out, undefined, proof);
  const good = await run();
  assert.equal(good.status, "sampled", good.error);
  assert.ok(good.explored.induction.ranking.links > 0);
  const clean = proof.ranking;
  for (const edit of [
    r => { r.sequence.links.find(s => !s.initial).after = []; },
    r => { r.steps.find(s => s.cut?.equals === 0).cut.equals = 1; },
  ]) {
    proof.ranking = structuredClone(clean);
    edit(proof.ranking);
    const bad = await run();
    assert.equal(bad.status, "disagreement", bad.error);
    assert.equal(bad.disagreement.check, "ranking");
    assert.equal(bad.disagreement.replayed, true);
  }
});

test("a saved integer outside the selected constants keeps its own possible cycle", t => {
  const { review } = setup(t);
  const r = review(`module Hidden
version 1
states v1 { Waiting(Nat) terminal Done }
machine Hidden(seed: Nat) {
  init() => enter Waiting(seed)
  state Waiting(n) after 1ms => Tick {
    on Tick => if n == 1 { enter Done } else {
      let next = if n == 0 { 2 } else { if n == 2 { 1 } else { n } }
      enter Waiting(next)
    }
  }
}`);
  assert.equal(r.status, "open");
  assert.ok(steps(r, null).some(s => s.cut?.except));
});

test("all 512 supports on three tags match an independent walk search", () => {
  const edges = Array.from({ length: 9 }, (_, i) => ({
    from: Math.floor(i / 3), to: i % 3, id: "s" + i, line: i + 1, event: "Tick",
  }));
  // Is there a nonempty closed walk using exactly these edges?
  function covers(rows) {
    if (!rows.length) return false;
    const start = rows[0].from, stack = [[start,0]], visited = new Set();
    while (stack.length) {
      const [state, used] = stack.pop();
      if (state === start && used === (1 << rows.length) - 1) return true;
      const key = state + "/" + used;
      if (visited.has(key)) continue;
      visited.add(key);
      rows.forEach((e,i) => { if (e.from === state) stack.push([e.to, used | (1 << i)]); });
    }
    return false;
  }
  let script = recurrence(edges);
  const expected = [];
  for (let mask = 0; mask < 512; mask++) {
    const terms = edges.map((e, i) => (mask & (1 << i)) ? "again_" + e.id : "(not again_" + e.id + ")");
    script += "(push 1)\n(assert (and connected " + terms.join(" ") + "))\n(check-sat)\n(pop 1)\n";
    expected.push(covers(edges.filter((_, i) => mask & (1 << i))) ? "sat" : "unsat");
  }
  assert.deepEqual(solve(script).split(/\s+/), expected);
});
