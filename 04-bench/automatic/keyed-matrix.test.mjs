// Run the same source without the keyed declaration first. An ordinary emit
// on the exact value about to close lets SQLite tell us which release occurred.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const other = slot => slot === "left" ? "right" : "left";

function source({ issue, saved, move, flip, retry, take }) {
  const send = key => `send Jobs.drain(${key}.id, timeout: 1s)`;
  return `module Shift
version 1
linear type Job { id: String }
type Start { first: String, second: String }
external Jobs {
  emit release(id: String)
  send readonly drain(subject: String, timeout: Duration) -> Drained closes Job(id: subject) | TimedOut
}
event { Open(Start), Flip }
states v1 {
  Ready
  Pending { left: Job, right: Job }
  Last(Job)
  terminal Done
}
machine Shift() uses Jobs {
  init() => enter Ready
  state Ready {
    defer Flip
    on Open(x) => {
      let left = Job { id: x.first }
      let right = Job { id: x.second }
      ${send(issue)}
      enter Pending { left: ${saved}, right: ${other(saved)} }
    }
  }
  state Pending(s) {
    ignore Open
    on Flip => {
      ${retry ? send("s." + retry) : ""}
      ${move} Pending { left: s.${flip}, right: s.${other(flip)} }
    }
    ignore Jobs.drain::TimedOut
    on Jobs.drain::Drained => {
      let h = s.${take}
      emit Jobs.release(h.id)
      close h
      ${send("s." + other(take))}
      enter Last(s.${other(take)})
    }
  }
  state Last(h) {
    ignore Open
    ignore Flip
    ignore Jobs.drain::TimedOut
    on Jobs.drain::Drained => { close h enter Done }
  }
}`;
}

function observe(machine) {
  const releases = [];
  for (const schedule of ["O", "OF", "FO", "OFF", "FFO", "FOF"]) {
    // At most three commands. Each run settles a different pending attempt.
    for (let n = 0; n < schedule.length; n++) {
      const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "b", nowMs: () => 0 });
      try {
        store.createInstance(machine, "i", {});
        const claims = [];
        for (const action of schedule) {
          store.dispatchEvent(machine, "i", action === "O"
            ? { kind: "Open", payload: { first: "A", second: "B" } } : { kind: "Flip" });
          claims.push(...store.claimPendingOutbox("i", 0, machine.protocol.command));
        }
        if (!claims[n]) break;
        const { attemptId, claimGen, payload } = claims[n];
        const reply = store.dispatchEvent(machine, "i", { kind: "Jobs.drain::Drained", attemptId, claimGen });
        if (reply.duplicate) continue; // Re-entering cancelled this command.
        assert.equal(reply.state.tag, "Last");
        releases.push({ schedule, attemptId, issued: payload.subject, closed: reply.emits[0].payload.id });
      } finally { store.close(); }
    }
  }
  return releases;
}

test("no statically accepted close handles a different live subject after replay, stay or entry", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-keys-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "shift.gamma");
  async function build(text) {
    writeFileSync(file, text);
    return (await compile(gamma, file)).bindings.shiftMachine;
  }
  const counts = { programs: 0, releases: 0, wrong: 0, accepted: 0, unsupported: 0 };
  const slots = ["left", "right"];
  for (const issue of slots) for (const saved of slots) for (const take of slots)
  for (const move of ["enter", "stay"]) for (const flip of slots) for (const retry of [null, ...slots]) {
    const variant = { issue, saved, move, flip, retry, take };
    const text = source(variant);
    const outcomes = observe(await build(text.replace("closes Job(id: subject)", "closes Job")));
    const mismatch = outcomes.find(r => r.issued !== r.closed);
    counts.programs++;
    counts.releases += outcomes.length;
    if (mismatch) counts.wrong++;
    let checked;
    try { checked = await build(text); }
    catch (error) {
      assert.match(error.message, /E0211/);
      if (!mismatch) counts.unsupported++;
      continue;
    }
    counts.accepted++;
    assert.ok(!mismatch, JSON.stringify({ variant, mismatch }));
    assert.deepEqual(observe(checked), outcomes);
  }
  t.diagnostic(JSON.stringify(counts));
  assert.deepEqual(counts, { programs: 96, releases: 752, wrong: 72, accepted: 24, unsupported: 0 });
});
