// Independent schedules and expected durable counts. The replay receives
// the sources and the verifier reports only.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { boundReplay } from "../../compiler/bin/model/bound-replay.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { stripped, invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const payout = stripped("04-bench/exp2-payout/payout.gamma");

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-count-replay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "approval.gamma"), stripped("04-bench/exp2-payout/approval.gamma"));
  let index = 0;
  const inspect = (source, induct = false) => {
    const file = join(dir, ++index + ".gamma");
    writeFileSync(file, source);
    const p = invoke(dir, gamma, ["verify", file, "--automatic", "--json"]);
    assert.equal(p.status, 0, p.stdout + p.stderr);
    const model = JSON.parse(p.stdout);
    assert.equal(model.status, "analyzed");
    const proof = induct ? sourceFacts(gamma, file) : undefined;
    if (induct) assert.equal(proof.status, "proved", proof.error);
    return { file, model, proof };
  };
  return { inspect, run: (a, b, patch = {}) => boundReplay(gamma, [a.file, b.file],
    { previous: a.model, current: b.model, previousInduction: a.proof, currentInduction: b.proof, ...patch }) };
}

test("the first five misses finish one build, then the candidate queues a sixth payment", async t => {
  const { inspect, run } = setup(t);
  const original = inspect(payout, true);
  assert.equal(await run(original, original), undefined);
  for (const [source, max] of [
    [payout.replace("p.attempts + 1", "1"), null],
    [payout.replace("attempts >= 5", "attempts >= 6"), 6],
  ]) {
    const edited = inspect(source, true);
    const r = await run(original, edited);
    assert.equal(r.status, "sampled", r.error);
    const [pay, lookup] = r.trials;
    assert.deepEqual(r.trials.map(t => t.operation), ["Bank.bank_payout", "Bank.bank_lookup"]);
    for (const attempt of r.trials) {
      assert.equal(attempt.status, "changed", attempt.reason);
      assert.equal(attempt.previousLimit, 5);
      assert.equal(attempt.basis, "source");
      assert.equal(attempt.modeledLimit, max);
      assert.equal(attempt.count, 6);
      assert.deepEqual(attempt.previous.trace.map(s => [s.atMs, s.input]), attempt.trace.slice(0, 18).map(s => [s.atMs, s.input]));
      assert.deepEqual(attempt.change, {
        path: "done", before: true, after: false, sharedInputs: 18, atMs: 70000, event: "Bank.bank_lookup::NotFound",
        previousState: "NeedsReconciliation", currentState: "RetryWait", previousCount: 5, currentCount: 5,
      });
    }
    assert.deepEqual(pay.trace.filter(s => s.event === "RetryNow").map(s => s.atMs), [15000, 30000, 45000, 60000, 75000]);
    assert.deepEqual(pay.requests.map(r => r.attemptId), [3, 5, 7, 9, 11, 13]);
    assert.equal(pay.calls.length, 6);
    assert.equal(pay.requests.at(-1).status, "Dispatched");
    assert.equal(pay.calls.at(-1).atMs, 75000);
    assert.equal(lookup.calls.length, 5);
    assert.equal(lookup.trace.at(-1).atMs, 85000);
    assert.equal(lookup.requests.at(-1).status, "Pending");
    assert.equal(lookup.requests.at(-1).claimGen, 0);
    assert.equal(await run(edited, original), undefined);
  }
});

test("review distinguishes the targeted replay from the limited general sample", t => {
  const { inspect } = setup(t);
  const first = inspect(payout);
  const second = inspect(payout.replace("p.attempts + 1", "1"));
  const out = join(dirname(first.file),"comparison");
  const p = invoke(import.meta.dirname, gamma, ["review", first.file, second.file,"--out",out]);
  assert.equal(p.status, 1, p.stdout + p.stderr);
  assert.match(p.stdout, /^CHANGED/);
  assert.match(p.stdout, /SQLite · Bank.bank_payout queued 6 by 75s, past the previous source limit of 5/);
  assert.match(p.stdout, /After 18 shared inputs .*Bank.bank_lookup::NotFound at 70s/);
  assert.match(p.stdout, /Previous NeedsReconciliation, candidate RetryWait · done true → false/);
  assert.doesNotMatch(p.stdout, /No differing execution/);
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  const text=brief(r);
  assert.match(text,/Bank.bank_payout · Previous code allowed at most 5 queued. Candidate queued 6 in SQLite by 75s/);
  assert.match(text,/Bank.bank_lookup::NotFound at 70s.*previous run stopped in NeedsReconciliation.*candidate entered RetryWait/);
  assert.match(text,/103,680 queued per fresh run.*if clocks never go back and timers never fire early/);
  assert.match(text,/recipient's result is unknown/);
  assert.doesNotMatch(text,/done changed from true/);
  assert.ok(text.split("\n").length<=11);
  const sample=r.evidence.boundReplay;
  sample.trials.length=1;
  const [pay]=sample.trials;
  pay.status="exceeded";
  delete pay.change;
  assert.match(brief(r),/Candidate replay only/);
  assert.doesNotMatch(brief(r),/previous run stopped/);
  pay.count++;
  assert.doesNotMatch(brief(r),/Candidate queued/);
  pay.count--;
  sample.programs[0].digest="stale";
  assert.doesNotMatch(brief(r),/Candidate queued/);
});

test("a joint reply can explain a lost bound even after seven unrelated fields", async t => {
  const source = `module Authorization
version 1
type Verdict {
  user: String, account: String, order: String, currency: String,
  country: String, limit: Nat, remaining: Nat, allowed: Bool, revoked: Bool
}
external Office {
  send readonly check(timeout: Duration) -> Answer(Verdict) | TimedOut
  send readonly lookup(timeout: Duration) -> Done | TimedOut
}
states v1 { Checking Looking terminal Done }
machine Authorization uses Office {
  init() => { send Office.check(timeout: 1s) enter Checking }
  state Checking {
    on Office.check::Answer(r) => {
      if r.allowed && !r.revoked {
        send Office.lookup(timeout: 1s)
        enter Looking
      } else { enter Done }
    }
    on Office.check::TimedOut => enter Done
  }
  state Looking {
    on Office.lookup::Done | Office.lookup::TimedOut => enter Done
  }
}`;
  const { inspect, run } = setup(t);
  const before = inspect(source), after = inspect(source.replace("enter Looking", "send Office.lookup(timeout: 1s) enter Looking"));
  const bound = after.model.automatic.requests.find(s => s.operation === "Office.lookup");
  const row = bound.witness.trace[1];
  assert.deepEqual(row.replyInputs, [{ field: "allowed", value: true }, { field: "revoked", value: false }]);
  const [trial] = (await run(before, after)).trials;
  assert.equal(trial.status, "changed", trial.reason);
  assert.deepEqual([trial.change.previousCount, trial.change.currentCount], [1, 2]);
  assert.deepEqual(trial.requests.map(r => r.attemptId), [2, 3]);
  const { allowed, revoked } = trial.trace[1].input.event.payload;
  assert.deepEqual([allowed, revoked], [true, false]);
  row.replyInputs[1].value = true;
  const [wrong] = (await run(before, after)).trials;
  assert.equal(wrong.status, "unreplayed");
  assert.equal(wrong.count, undefined);
});

const batch = `module Batch
version 1
external Catalog {
  send readonly exists(ref: String, timeout: Duration) -> Found | TimedOut
}
event { Stop }
states v1 { First Second terminal Done }
machine Batch uses Catalog {
  init() => {
    send Catalog.exists("one", timeout: 1s)
    send Catalog.exists("two", timeout: 1s)
    enter First
  }
  state First {
    on Stop => enter Done
    on Catalog.exists::TimedOut => stay First
    on Catalog.exists::Found => {
      send Catalog.exists("three", timeout: 1s)
      send Catalog.exists("four", timeout: 1s)
      enter Second
    }
  }
  state Second {
    on Stop => enter Done
    ignore Catalog.exists::TimedOut
    on Catalog.exists::Found => enter Done
  }
}`;
const fewer = batch.replace('send Catalog.exists("four", timeout: 1s)', "");

test("a two-read replacement counts every row including cancelled and settled attempts", async t => {
  const { inspect, run } = setup(t);
  const a = inspect(fewer), b = inspect(batch);
  const r = await run(a, b);
  assert.equal(r.status, "sampled");
  const [trial] = r.trials;
  assert.equal(trial.basis, "model");
  assert.equal(trial.previousLimit, 3);
  assert.equal(trial.change.path, "requests[1]");
  assert.equal(trial.change.after.payload.ref, "four");
  assert.equal(trial.calls.length, 2);
  assert.deepEqual(trial.requests.map(x => [x.payload.ref, x.status]), [
    ["one", "Settled"], ["two", "Cancelled"], ["three", "Pending"], ["four", "Pending"],
  ]);

  // Independently corrupt the stored body of the fourth attempt. The
  // count is still four. That cannot validate the proposed execution.
  const store = SqliteGammaStore.prototype;
  const persist = store.persistTransitionInTx;
  t.mock.method(store, "persistTransitionInTx", function (...args) {
    const result = persist.apply(this, args);
    this.db.prepare("UPDATE outbox SET payload_json = ? WHERE attempt_id=4").run('{"ref":"wrong"}');
    return result;
  });
  const [bad] = (await run(a, b)).trials;
  assert.equal(bad.status, "unreplayed");
  assert.ok(bad.explored.sqlite > 0);
  assert.match(bad.reason, /SQLite queue differs/);
  assert.equal(bad.count, undefined);
});

test("a bound is distinct from a difference replayed through both sets of executable guards", async t => {
  const { inspect, run } = setup(t);
  const deny = value => '\ncontract { enforce only on Catalog.exists(value) => value != "' + value + '" }';
  const [blocked] = (await run(inspect(fewer), inspect(batch + deny("four")))).trials;
  assert.equal(blocked.status, "unreplayed");
  assert.ok(blocked.gaps.includes("ContractError"));
  assert.equal(blocked.count, undefined);

  const [candidate] = (await run(inspect(fewer + deny("one")), inspect(batch))).trials;
  assert.equal(candidate.status, "exceeded");
  assert.equal(candidate.count, 4);
  assert.equal(candidate.previous.status, "unreplayed");
  assert.equal(candidate.change, undefined);
});

const search = `module Search
version 1
external Index { send readonly look(timeout: Duration) -> Hit | TimedOut }
states v1 { Looking terminal Done }
machine Search(n: Int) uses Index {
  init() => { send Index.look(timeout: 1s) enter Looking }
  state Looking {
    on Index.look::Hit => if n / 2 * 2 == 1 {
      send Index.look(timeout: 1s)
      enter Looking
    } else { enter Done }
    on Index.look::TimedOut => enter Done
  }
}`;

test("an open branch can defeat a model path or hide a lost proof behind two identical model maxima", async t => {
  const { inspect, run } = setup(t);
  const old = inspect(search.replace("n / 2 * 2 == 1", "n != n"), true);
  const impossible = inspect(search, true);
  const loop = inspect(search.replace("n / 2 * 2 == 1", "n == n"), true);
  const [spurious] = (await run(old, impossible)).trials;
  assert.equal(spurious.status, "unreplayed");
  assert.equal(spurious.sample.reached, "Done");
  assert.equal(spurious.sample.expected, "Looking");
  for (const p of [impossible, loop]) assert.equal(p.model.automatic.requests[0].maxSends, null);
  const [actual] = (await run(impossible, loop)).trials;
  assert.equal(actual.basis, "source");
  assert.equal(actual.previousLimit, 1);
  assert.equal(actual.count, 2);
  assert.equal(actual.status, "changed");
  assert.equal(actual.change.sharedInputs, 2);
  const invalid = await run(old, loop, { currentInduction: { ...loop.proof, digest: "different" } });
  assert.equal(invalid.status, "unverified");
  assert.match(invalid.error, /changed since/);
  const small = structuredClone(loop.proof);
  small.requests[0].upperBound = 1;
  const contradicted = await run(old, loop, { currentInduction: small });
  assert.equal(contradicted.status, "disagreement");

  const mutate = async f => {
    const current = structuredClone(loop.model);
    f(current.automatic.requests[0]);
    const [r] = (await run(old, loop, { current })).trials;
    assert.equal(r.status, "unreplayed");
    assert.equal(r.change, undefined);
    return r;
  };
  assert.match((await mutate(r => r.witness.cycleStart = -1)).reason, /cycle/);
  assert.match((await mutate(r => r.witness.trace[1].event = "Index.look::UncertainCrash")).reason, /recovery/);
  assert.ok((await mutate(r => r.issueCounts.Init = 2)).gaps.includes("different request count"));
});

const wake = `module Wake
version 1
external Service { send readonly load(timeout: Duration) -> Ok | TimedOut }
event { Open }
states v1 { Waiting Ready Sent terminal Done }
machine Wake(n: Int) uses Service {
  init() => enter Waiting
  state Waiting after 3ms => Bell { defer Bell on Open => enter Ready }
  state Ready {
    on Open => stay Ready
    on Bell => {
      send Service.load(timeout: 1s)
      enter Sent
    }
  }
  state Sent {
    ignore Open
    on Service.load::{Ok | TimedOut} => enter Done
  }
}`;

test("a queued alarm contributes its issue in the replaying transaction", async t => {
  const { inspect, run } = setup(t);
  const asleep = wake.replace("on Bell => {", "on Bell => if n != n {").replace("enter Sent\n    }", "enter Sent\n    } else { enter Done }");
  const a = inspect(asleep, true), b = inspect(wake, true);
  const [trial] = (await run(a, b)).trials;
  assert.equal(trial.status, "changed");
  assert.equal(trial.previousLimit, 0);
  assert.equal(trial.count, 1);
  assert.equal(trial.calls.length, 0);
  assert.equal(trial.change.sharedInputs, 3);
  assert.deepEqual(trial.trace.map(t => [t.event, t.atMs]), [["init", 0], ["Bell", 3], ["Open", 3], ["Bell", 3]]);
  assert.equal(trial.trace[1].deferred, true);
  assert.equal(trial.trace[3].phase, "Replay");
  assert.equal(trial.trace[3].input, undefined);

  const store = SqliteGammaStore.prototype;
  // Corrupt the fired row after the deferred event is committed.
  const dispatch = store.dispatchEvent;
  t.mock.method(store, "dispatchEvent", function (...args) {
    const response = dispatch.apply(this, args);
    this.db.prepare("UPDATE timers SET status='Cancelled' WHERE status='Fired'").run();
    return response;
  });
  const [wrong] = (await run(a, b)).trials;
  assert.equal(wrong.status, "unreplayed");
  assert.match(wrong.reason, /matching timer/);
});

test("a larger batch only on an alternative start must replay its own initial count", async t => {
  const { inspect, run } = setup(t);
  const first = 'send Catalog.exists("one", timeout: 1s)';
  const second = 'send Catalog.exists("two", timeout: 1s)';
  const app = batch.replace("machine Batch uses", "machine Batch(small: Bool, spare: Bool) uses");
  const a = inspect(app.replace(second, ""));
  for (const merged of [false, true]) {
    const one = first + " enter First";
    const two = first + " " + second + " enter First";
    const more = merged ? "if spare { " + two + " } else { " + two + " }" : two;
    const program = app.replace(/init\(\) => \{[^}]+\}/,
      "init() => { if small { " + one + " } else { " + more + " } }");
    const b = inspect(program);
    const label = b.model.automatic.requests[0].witness.trace[0].action;
    assert.match(label, merged ? /^Init_\d+$/ : /^InitialCase_1$/);
    const [trial] = (await run(a, b)).trials;
    assert.equal(trial.status, "changed", trial.reason);
    assert.equal(trial.count, 4);
    assert.equal(trial.change.sharedInputs, 1);
    assert.equal(trial.change.previousCount, 1);
    assert.equal(trial.change.currentCount, 2);
    const bad = structuredClone(b.model);
    bad.automatic.requests[0].witness.trace[0].action = "InitialCase_999";
    const [broken] = (await run(a, b, { current: bad })).trials;
    assert.equal(broken.status, "unreplayed");
    assert.match(broken.reason, /Missing initial model step/);
    assert.equal(broken.explored.sqlite, 0);
  }
});

test("a mismatched sibling claim cannot justify the same count", async t => {
  const { inspect, run } = setup(t);
  const previous = inspect(fewer), current = inspect(batch);
  const store = SqliteGammaStore.prototype;
  const claim = store.claimPendingOutbox;
  for (const change of [c=>c.timeoutMs++,c=>c.instanceId="another"]) {
    let changed=0;
    t.mock.method(store,"claimPendingOutbox",function(...args) {
      const claims = claim.apply(this,args);
      for (const c of claims) if (c.attemptId===2) { change(c); changed++; }
      return claims;
    });
    const [trial] = (await run(previous,current)).trials;
    assert.ok(changed);
    assert.equal(trial.status,"unreplayed");
    t.mock.restoreAll();
  }
});
