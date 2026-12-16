// The verification input can omit both the explicit key and the test-only emit.
import assert from "node:assert/strict";
import { SqliteGammaStore } from "../../runtime/src/index.ts";

const other = slot => slot === "left" ? "right" : "left";

export function source({ issue, saved, move, flip, retry, take }) {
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

export function observe(machine) {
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

export function* variants() {
  const slots = ["left", "right"];
  for (const issue of slots) for (const saved of slots) for (const take of slots)
  for (const move of ["enter", "stay"]) for (const flip of slots) for (const retry of [null, ...slots]) {
    yield { issue, saved, move, flip, retry, take };
  }
}
