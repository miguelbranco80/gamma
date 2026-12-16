import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { invoke } from "./bare.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { ownership, printOwnership } from "../../compiler/bin/model/ownership.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { concurrent, copy, direct, fabricated, gamma, inspect, reissued, stale } from "./ownership-cases.mjs";

async function check(t, source, expected = "analyzed") {
  const { file, report, dir } = inspect(t, source, expected);
  const ordinary = await compile(gamma, file);
  const r = await ownership(gamma, file, report, ordinary.digest);
  assert.equal(r.status, "sampled", JSON.stringify(r));
  assert.ok(!r.error && r.sites.some(s => s.sample?.restarted));
  return { ...r, file, report, dir, machine: ordinary.bindings.ticketMachine };
}

test("close a copy with an identical key, versus move the original through a helper", async t => {
  for (const source of [direct, direct.replace("external Desk", "fn pass(j: Lease) -> Lease { j }\nexternal Desk")
    .replace("close held", "let h = pass(held) close h"), fabricated]) {
    const { sites: [site] } = await check(t, source);
    const { sample: w } = site;
    assert.equal(w.handle.key, w.command.payload.target);
    assert.equal(w.command.attemptId, 1);
    assert.equal(w.claimGen, 1);
    assert.equal(w.queued, 0);
    if (source === fabricated) {
      assert.deepEqual(w.introduced, { index: 1, event: "Desk.finish::Done", received: false });
      assert.equal(w.nextState, "Waiting");
      assert.match(site.message, /built inside the reply handler.*key matched/);
    } else {
      assert.equal(w.nextState, "Closed");
      assert.equal(w.introduced, undefined);
      assert.deepEqual(w.slots, [["value"]]);
      assert.equal(site.message, undefined);
    }
  }
});

test("a prior lane can consume the original lease before a delayed answer with the same key", async t => {
  const result = await check(t, stale);
  const [a, b] = result.sites;
  assert.deepEqual(a.sample.slots, [["value", "held"]]);
  assert.equal(a.message, undefined);
  assert.equal(b.sample.queued, 0);
  assert.deepEqual(b.sample.trace.slice(1).map(s => s.event.kind), [a.reply, b.reply]);
  assert.deepEqual(b.sample.introduced.alsoClosed.handle, b.sample.handle);
  assert.equal(b.sample.introduced.alsoClosed.attemptId, 1);
  assert.equal(b.sample.command.attemptId, 2);
  assert.equal(b.sample.nextState, "Closed");
  const lines = [];
  printOwnership(result, line => lines.push(line));
  assert.match(lines.join("\n"), /#2 closed a Lease built during Desk.finish.left::Done.*#1 had already closed an equal Lease/);
  const legacy = await check(t, stale.replace("closes Lease(key: target)", "closes Lease"));
  const unkeyed = legacy.sites[1];
  assert.equal(unkeyed.guarded, false);
  assert.equal(unkeyed.sample.command.attemptId, 2);
  assert.equal(unkeyed.sample.introduced.alsoClosed.attemptId, 1);
  assert.match(unkeyed.message, /#1 had already closed an equal Lease/);
  assert.doesNotMatch(unkeyed.message, /declared key/);
  const safe = await check(t, reissued);
  assert.ok(safe.sites.every(s => s.sample && !s.message && !s.sample.introduced));
  const overlap = await check(t, concurrent, "unverified");
  assert.equal(overlap.sites.filter(s => s.message).length, 1);
  assert.equal(overlap.sites.find(s => s.message).sample.command.attemptId, 2);
});

test("a Voucher and a Lease with the same fields are different resources", async t => {
  const source = `module Ticket
version 1
linear type Voucher { key: String }
linear type Lease { key: String }
external Desk {
  send readonly convert(target: String, timeout: Duration) -> Done closes Voucher | TimedOut
  send readonly finish(target: String, timeout: Duration) -> Done closes Lease | TimedOut
}
states v1 { Waiting { first: Voucher, held: Lease } Final(Voucher) terminal Closed }
machine Ticket(order: String) uses Desk {
  init() => {
    let first = Voucher { key: order }
    let held = Lease { key: order }
    send Desk.convert(first.key, timeout: 5s)
    send Desk.finish(held.key, timeout: 5s)
    enter Waiting { first: first, held: held }
  }
  state Waiting(s) {
    on Desk.convert::Done => {
      let old = s.held.key
      let replacement = s.held with { key: old }
      close s.first
      send Desk.convert(replacement.key, timeout: 5s)
      stay Waiting { first: Voucher { key: old }, held: replacement }
    }
    on Desk.finish::Done => {
      close s.held
      send Desk.convert(s.first.key, timeout: 5s)
      enter Final(s.first)
    }
    on Desk.convert::TimedOut => stay Waiting(s)
    on Desk.finish::TimedOut => { send Desk.finish(s.held.key, timeout: 5s) stay Waiting(s) }
  }
  state Final(held) {
    on Desk.convert::Done => { close held enter Closed }
    on Desk.convert::TimedOut => { send Desk.convert(held.key, timeout: 5s) stay Final(held) }
    ignore Desk.finish::Done, Desk.finish::TimedOut
  }
}`;
  const { sites } = await check(t, source);
  const lease = sites.find(s => s.reply === "Desk.finish::Done");
  const prior = lease.sample.introduced.alsoClosed;
  assert.deepEqual(prior.handle, lease.sample.handle);
  assert.equal(prior.resource, "Voucher");
  assert.match(lease.message, /closed a Lease built during Desk.convert::Done/);
  assert.doesNotMatch(lease.message, /already closed an equal Lease/);
});

// A second oracle uses ordinary builds only. Give the two leases different
// visible generations, then close and reopen the real file before delivery.
test("an independently numbered replacement survives the old answer only on reentry", async t => {
  for (const source of [stale, reissued]) {
    const altered = source.replace("Lease { key: String }", "Lease { key: String, generation: Nat }")
      .replace("Lease { key: order }", "Lease { key: order, generation: 1 }")
      .replace("Lease { key: s.held.key }", "Lease { key: s.held.key, generation: 2 }");
    const { dir, machine, sites } = await check(t, altered);
    if (source === stale) {
      assert.equal(sites[1].sample.introduced.alsoClosed.handle.generation, 1);
      assert.equal(sites[1].sample.handle.generation, 2);
    } else assert.ok(sites.every(s => !s.message));
    const open = bootId => new SqliteGammaStore({ dbPath: join(dir, "leases.sqlite"), bootId, nowMs: () => 0 });
    const event = cmd => ({ kind: cmd.kind + "::Done", attemptId: cmd.attemptId, claimGen: cmd.claimGen });
    const initial = open("first");
    let late;
    try {
      initial.createInstance(machine, "i", { order: "case-75" });
      const [left, right] = initial.claimPendingOutbox("i", 0, machine.protocol.command);
      assert.deepEqual(left.payload, { target: "case-75" });
      assert.deepEqual(right.payload, left.payload);
      late = event(right);
      assert.equal(initial.getState("i").state.value.held.generation, 1);
      assert.equal(initial.dispatchEvent(machine, "i", event(left)).accepted, true);
      assert.equal(initial.getState("i").state.value.held.generation, 2);
    } finally { initial.close(); }
    const db = open("second");
    try {
      db.upgrade(machine);
      const old = db.dispatchEvent(machine, "i", late);
      if (source === stale) {
        assert.equal(old.accepted, true);
        assert.equal(old.state.tag, "Closed");
      } else {
        assert.equal(old.accepted, false);
        assert.equal(db.getState("i").state.value.held.generation, 2);
        const [fresh] = db.claimPendingOutbox("i", 0, machine.protocol.command);
        assert.equal(fresh.attemptId, 3);
        assert.equal(db.dispatchEvent(machine, "i", event(fresh)).state.tag, "Closed");
      }
    } finally { db.close(); }
  }
});

test("unreached branches and rejected exchanges cannot provide evidence", async t => {
  const conditional = direct.replace("close held enter Closed", "if order != order { " + copy + " } else { close held enter Closed }");
  const { sites } = await check(t, conditional);
  assert.equal(sites.length, 2);
  assert.deepEqual(sites.map(s => !!s.sample), [false, true]);
  assert.ok(sites.every(s => !s.message));
  const { file, report } = inspect(t, fabricated +
    "\ncontract { enforce refuse on Desk.finish::Done(item) => item != order }");
  const blocked = await ownership(gamma, file, report);
  assert.equal(blocked.status, "unverified");
  assert.ok(blocked.rejected);
  assert.equal(blocked.sites[0].sample, undefined);
});

test("stale build, ambiguous location or a contradicted proof cannot establish continuity", async t => {
  const { file, report, sites } = inspect(t, fabricated);
  const stale = await ownership(gamma, file, report, "stale");
  assert.match(stale.error, /Build changed/);
  assert.ok(!stale.sites[0].sample);
  const falseClaim = inspect(t, direct).sites[0];
  sites[0].continuity = falseClaim.continuity;
  const disagreement = await ownership(gamma, file, report);
  assert.equal(disagreement.status, "disagreement");
  assert.match(disagreement.error, /contradicts/);
  report.requestSources.releases[0].sites.push(structuredClone(sites[0]));
  assert.match((await ownership(gamma, file, report)).error, /Ambiguous/);
});

test("a diverging observation or a changed claim on both copies invalidates the example", async t => {
  const { file, report } = inspect(t, fabricated);
  const proto = SqliteGammaStore.prototype, dispatch = proto.dispatchEvent;
  let n = 0;
  const hook = t.mock.method(proto, "dispatchEvent", function(...args) {
    const result = dispatch.apply(this, args);
    if (++n === 2) this.db.exec("UPDATE envelopes SET next_attempt_id = next_attempt_id + 5");
    return result;
  });
  const changed = await ownership(gamma, file, report);
  assert.equal(changed.status, "unverified");
  assert.match(changed.error, /observer changed/);
  assert.equal(changed.sites[0].sample, undefined);
  hook.mock.restore();
  const claim = proto.claimPendingOutbox;
  t.mock.method(proto, "claimPendingOutbox", function(...args) {
    return claim.apply(this, args).map(c => ({ ...c, payload: { target: "changed" } }));
  });
  const mismatch = await ownership(gamma, file, report);
  assert.equal(mismatch.status, "unverified");
  assert.match(mismatch.error, /claim differs/);
  assert.equal(mismatch.sites[0].sample, undefined);
});

test("moving through a helper differs from rebuilding an equal record during a stay", async t => {
  for (const body of ["h", "let old = h.key h with { key: old }"]) {
    const source = direct.replace("external Desk",
      "event { Stamp }\nfn pass(h: Lease) -> Lease { " + body + " }\nexternal Desk")
      .replace("on Desk.finish::Done", "on Stamp => stay Waiting(pass(held))\n    on Desk.finish::Done");
    const { sites: [site] } = await check(t, source);
    assert.equal(site.sample.command.payload.target, site.sample.handle.key);
    if (body === "h") {
      assert.equal(site.continuity.status, "carried");
      assert.equal(site.sample.introduced, undefined);
    } else {
      assert.equal(site.continuity.status, "open");
      assert.deepEqual(site.sample.introduced, { index: 1, event: "Stamp", received: false });
      assert.match(site.message, /built during Stamp/);
    }
  }
});

test("a handle received in this reply may be intentional and does not come from a saved slot", async t => {
  const source = `module Loan
version 1
linear type Book { id: String }
external Desk { send readonly fetch(key: String, timeout: Duration) -> Ready(Book) closes Book | TimedOut }
states v1 { Waiting terminal Done }
machine Loan(key: String) uses Desk {
  init() => { send Desk.fetch(key, timeout: 2s) enter Waiting }
  state Waiting {
    on Desk.fetch::Ready(item) => { close item enter Done }
    on Desk.fetch::TimedOut => enter Done
  }
}`;
  const { sites: [site] } = await check(t, source);
  assert.equal(site.continuity.status, "open");
  assert.equal(site.guarded, false);
  assert.deepEqual(site.sample.introduced, { index: 1, event: "Desk.fetch::Ready", received: true });
  assert.deepEqual(site.sample.handle, site.sample.trace[1].event.payload);
  assert.match(site.message, /received inside the reply/);
});

test("real Scheduler, Payout and Drain attempts settle through their stated slots on restart", async () => {
  for (const [file, count] of [["exp1-scheduler/scheduler", 4], ["exp2-payout/payout", 6],
    ["exp2-payout/tests/fixtures/drain", 1]]) {
    const name = join(import.meta.dirname, "..", file + ".gamma");
    const result = invoke(import.meta.dirname, gamma, ["verify", name, "--automatic", "--json"]);
    const r = await ownership(gamma, name, JSON.parse(result.stdout));
    assert.equal(r.status, "sampled", r.error);
    assert.equal(r.sites.length, count);
    for (const s of r.sites) {
      assert.equal(s.continuity.status, "carried");
      assert.ok(s.sample?.restarted && s.sample.slots.length);
      assert.equal(s.sample.introduced, undefined);
      assert.equal(s.sample.trace.at(-1).event.kind, s.reply);
      assert.equal(s.sample.trace.at(-1).event.attemptId, s.sample.command.attemptId);
    }
  }
});
