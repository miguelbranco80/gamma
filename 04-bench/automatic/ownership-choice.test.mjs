import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { ownership } from "../../compiler/bin/model/ownership.mjs";
import { gamma, inspect, stale, twins } from "./ownership-cases.mjs";

const left = ["value", "left"], right = ["value", "right"];
async function check(t, source) {
  const { file, dir, report } = inspect(t, source);
  const result = await ownership(gamma, file, report);
  assert.equal(result.status, "sampled", result.error);
  assert.ok(result.sites.every(s => s.sample?.restarted));
  assert.ok(!result.choice?.error, result.choice?.error);
  return { ...result, file, dir };
}

function paired({ choice }) {
  assert.equal(choice.status, "replayed");
  assert.equal(choice.replays, 2);
  const w = choice.witness;
  assert.equal(w.restarted, true);
  const { claim, state } = w.handoff;
  assert.equal(state.tag, "Busy");
  assert.equal(claim.attemptId, 1);
  assert.equal(claim.claimGen, 1);
  assert.deepEqual(w.reply, { atMs: 0, event: { kind: claim.kind + "::Cleared", attemptId: 1, claimGen: 1 } });
  assert.notDeepEqual(w.paths[0].slots[0], w.paths[1].slots[0]);
  for (const p of w.paths) {
    assert.deepEqual(p.handle, state.value[p.slots[0][1]]);
    assert.equal(p.handle.label, claim.payload.label);
  }
  return w;
}

test("the very same answer can close either equal handle with a declared key, no key, or named lanes", async t => {
  const named = twins.replace(" | TimedOut", " | TimedOut lanes(first, next)")
    .replace("Rack.clear(order", "Rack.clear.first(order")
    .replace("Rack.clear(s.right", "Rack.clear.next(s.right")
    .replace("Rack.clear(t.label", "Rack.clear.next(t.label")
    .replace("Rack.clear::TimedOut", "Rack.clear.first::TimedOut")
    .replace("Rack.clear::Cleared", "Rack.clear.first::Cleared")
    .replaceAll("Rack.clear::", "Rack.clear.next::")
    .replace("state Busy(s) {", "state Busy(s) {\n    ignore Rack.clear.next::Cleared, Rack.clear.next::TimedOut")
    .replace("state Last(t) {", "state Last(t) {\n    ignore Rack.clear.first::Cleared, Rack.clear.first::TimedOut");
  const legacy = twins.replace("Ticket(label)", "Ticket");
  for (const source of [twins, legacy, named]) {
    const report = await check(t, source);
    assert.ok(report.sites.every(s => s.continuity.status === "carried" && !s.message));
    const w = paired(report);
    assert.equal(w.guarded, source !== legacy);
    assert.equal(w.equalFields, true);
    assert.equal(w.handoff.claim.kind, source === named ? "Rack.clear.first" : "Rack.clear");
    assert.equal(w.handoff.trace.length, 1);
    const [a, b] = w.paths;
    assert.deepEqual(a.inputs, []);
    assert.deepEqual(b.inputs, [{ atMs: 0, event: { kind: "Switch" } }]);
    assert.deepEqual(a.slots, [left]);
    assert.deepEqual(b.slots, [right, left]);
    assert.equal(a.line, b.line);
  }
});

test("a shared prefix before issue and opposite orders after issue", async t => {
  const ready = `module Sort
version 1
linear type Ticket { label: String }
external Rack {
  send readonly clear(label: String, timeout: Duration) -> Cleared closes Ticket(label) | TimedOut
}
event { Go, Arm, Switch }
states v1 {
  New
  Busy { left: Ticket, right: Ticket, armed: Bool, seen: Bool }
  Last(Ticket)
  terminal Done
}
machine Sort(order: String) uses Rack {
  init() => enter New
  state New {
    ignore Arm, Switch
    on Go => {
      send Rack.clear(order, timeout: 1s)
      enter Busy { left: Ticket { label: order }, right: Ticket { label: order }, armed: false, seen: false }
    }
  }
  state Busy(s) {
    ignore Go
    on Arm => stay Busy { left: s.left, right: s.right, armed: true, seen: s.seen }
    on Switch => if s.armed {
      stay Busy { left: s.right, right: s.left, armed: true, seen: true }
    } else {
      stay Busy { left: s.left, right: s.right, armed: false, seen: true }
    }
    on Rack.clear::TimedOut => stay Busy(s)
    on Rack.clear::Cleared => if s.armed && s.seen {
      close s.left
      send Rack.clear(s.right.label, timeout: 1s)
      enter Last(s.right)
    } else { stay Busy(s) }
  }
  state Last(t) {
    ignore Go, Arm, Switch
    on Rack.clear::TimedOut => { send Rack.clear(t.label, timeout: 1s) stay Last(t) }
    on Rack.clear::Cleared => { close t enter Done }
  }
}`;
  const w = paired(await check(t, ready));
  assert.deepEqual(w.handoff.trace.map(t => t.event?.kind ?? "init"), ["init", "Go"]);
  assert.deepEqual(w.paths.map(p => [p.inputs.map(i => i.event.kind), p.slots[0]]), [
    [["Arm", "Switch"], right], [["Switch", "Arm"], left],
  ]);
});

function branch(source, guard) {
  return source.replace("::Cleared => {", "::Cleared => if " + guard + ` {
      close s.right
      send Rack.clear(s.left.label, timeout: 1s)
      enter Last(s.left)
    } else {`);
}

test("different initial handoffs or different reply payloads cannot be paired", async t => {
  const quiet = branch(twins.replace("Busy { left: s.right, right: s.left }", "Busy(s)"), "flag");
  const init = quiet.replace("order: String) uses", "order: String, flag: Bool) uses");
  const answer = quiet.replace("-> Cleared ", "-> Cleared(Bool) ").replace("Cleared => if flag", "Cleared(flag) => if flag");
  for (const source of [init, answer]) {
    const { sites, choice } = await check(t, source);
    const [a, b] = sites.filter(s => s.state === "Busy").map(s => s.sample);
    assert.deepEqual(a.command, b.command);
    assert.notDeepEqual(a.slots[0], b.slots[0]);
    if (source === init) assert.notDeepEqual(a.trace[0], b.trace[0]);
    else assert.notDeepEqual(a.trace.at(-1), b.trace.at(-1));
    assert.equal(choice.status, "unverified");
    assert.equal(choice.replays, 0);
    assert.equal(choice.witness, undefined);
  }
});

// Check which numbered ticket remains using only ordinary generated code.
function remaining(file, machine, switchFirst) {
  const open = bootId => new SqliteGammaStore({ dbPath: file, bootId, nowMs: () => 0 });
  const db = open("start");
  let answer;
  try {
    db.createInstance(machine, "a", { order: "x" });
    const [{ kind, attemptId, claimGen }] = db.claimPendingOutbox("a", 0, machine.protocol.command);
    answer = { kind: kind + "::Cleared", attemptId, claimGen };
    if (switchFirst) assert.equal(db.dispatchEvent(machine, "a", { kind: "Switch" }).accepted, true);
    const { left, right } = db.getState("a").state.value;
    assert.deepEqual([left.n, right.n], switchFirst ? [202, 101] : [101, 202]);
  } finally { db.close(); }
  const reopened = open("second");
  try {
    reopened.upgrade(machine);
    const result = reopened.dispatchEvent(machine, "a", answer);
    assert.equal(result.accepted, true);
    assert.equal(result.state.tag, "Last");
    return result.state.value.n;
  } finally { reopened.close(); }
}

test("a change of intermediate slot alone is insufficient, checked independently by numbering each ticket", async t => {
  const numbered = twins.replace("Ticket { label: String }", "Ticket { label: String, n: Nat }")
    .replace("Ticket { label: order }", "Ticket { label: order, n: 101 }")
    .replace("Ticket { label: order }", "Ticket { label: order, n: 202 }");
  const stable = branch(numbered.replace("right: Ticket }", "right: Ticket, switched: Bool }")
    .replace("n: 202 } }", "n: 202 }, switched: false }")
    .replace("right: s.left }", "right: s.left, switched: !s.switched }"), "s.switched");
  for (const source of [numbered, stable]) {
    const report = await check(t, source);
    const machine = (await compile(gamma, report.file)).bindings.twinMachine;
    const results = [false, true].map(sw => remaining(join(report.dir, sw + ".sqlite"), machine, sw));
    if (source === numbered) {
      const w = paired(report);
      assert.equal(w.equalFields, false);
      assert.deepEqual(w.paths.map(p => p.handle.n), [101, 202]);
      assert.deepEqual(results, [202, 101]);
    } else {
      assert.deepEqual(results, [202, 202]);
      assert.equal(report.choice.witness, undefined);
      assert.equal(report.choice.replays, 0);
      assert.deepEqual(report.sites.filter(s => s.state === "Busy").map(s => s.sample.slots), [[left, right], [left]]);
    }
  }
});

test("replacement handles and rejected exchanges cannot supply the second path", async t => {
  const introduced = await check(t, stale);
  assert.ok(introduced.sites.some(s => s.sample.introduced));
  assert.equal(introduced.choice.witness, undefined);
  const { file, report } = inspect(t, twins + "\ncontract { enforce refuse on Rack.clear::Cleared(x) => x != order }");
  const r = await ownership(gamma, file, report);
  assert.equal(r.status, "unverified");
  assert.ok(r.choice.rejected);
  assert.equal(r.choice.witness, undefined);
});

test("a changed handoff on both SQLite copies invalidates only the proposed comparison", async t => {
  const { file, report } = inspect(t, twins);
  const proto = SqliteGammaStore.prototype, owns = proto.ownsClaim;
  let n = 0;
  t.mock.method(proto, "ownsClaim", function(claim) {
    if (++n > 2) this.db.prepare("INSERT INTO consumed_events VALUES (?, ?)").run(claim.instanceId, "other");
    return owns.call(this, claim);
  });
  const r = await ownership(gamma, file, report);
  assert.equal(n, 4);
  assert.equal(r.status, "sampled");
  assert.ok(r.sites.every(s => s.sample.restarted));
  assert.equal(r.choice.status, "unverified");
  assert.match(r.choice.error, /Different SQLite checkpoints/);
  assert.equal(r.choice.witness, undefined);
});

test("a direct replay cannot excuse an inconsistent source proof on a swapped replay", async t => {
  const { file, report, sites } = inspect(t, twins);
  sites[0].continuity.stays = [];
  const r = await ownership(gamma, file, report);
  assert.deepEqual(r.sites[0].sample.slots, [left]);
  assert.equal(r.status, "disagreement");
  assert.match(r.error, /contradicts the source proof/);
  assert.equal(r.choice.witness, undefined);
});
