// Reconstruct the entire prefix from an ordinary build. The pump can
// claim a new request while firing a timer. Observe every request at
// that same boundary, already handed off and still awaiting an answer.
import { commitStep } from "./guided-replay.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { repetitionImage } from "./recurrence-store.mjs";
import { checkCommands } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";

const id = "sample";
const plain = row => ({ ...row });

// The decision model retains the very same timer object on stay. On
// re-entry even an identical deadline belongs to a fresh generation.
function advanceTimers(timers, before, frame, event) {
  const prior = before?.timers[0], next = frame.timers[0];
  if (prior === next) return;
  if (prior) {
    const last = timers.at(-1);
    requireThat(last.status === "Active" && (!event.timerId || event.timerId === last.timer_id),
      "Different active timer generation");
    last.status = event.timerId ? "Fired" : "Cancelled";
  }
  if (next) timers.push({ timer_id:timers.length+1, instance_id:id, name:next.name, due_at_ms:next.due, status:"Active" });
}

function snapshot(run, step, index, issued, timers) {
  const { frame } = step, { store, calls } = run;
  const { live, history, counters } = repetitionImage(store.db,id,frame.now,false);
  const rows = checkCommands(run,issued,step);
  requireThat(same(run.state(),frame.state) && same(store.getContext(id),frame.context) && !run.emits.length &&
    !live.deferred_inbox.length && live.envelopes.length === 1 && live.envelopes[0].is_terminal === 0 &&
    counters.version === index+1 && counters.next === frame.next && frame.next === rows.length+1,
    "Different saved state, context, counters or effects");
  requireThat(same(live.timers.map(plain),timers) &&
    same(live.sqlite_sequence.map(plain),timers.length ? [{ name:"timers",seq:timers.length }] : []),
    "Timer history or generation changed");
  const [cmd] = frame.pending;
  const all = history.concat(live.outbox);
  requireThat(live.outbox.length === frame.pending.length && all.length === calls.length && calls.length === rows.length &&
    all.every((row,i) => row.attempt_id === i+1 && row.instance_id === id && row.boot_id === store.bootId &&
      row.status === (i < history.length ? "Settled" : "Dispatched") && calls[i].attemptId === i+1 &&
      row.lease_until_ms === calls[i].atMs + store.leaseDurationMs) &&
    (!cmd || calls.at(-1).atMs === frame.now && store.ownsClaim(calls.at(-1)) && cmd.attemptId === frame.next-1),
    "Different dispatch, lease or settlement");

  // Compare the entire remaining live image at corresponding phases.
  // Never erase numbers from a private field, request or absolute cutoff.
  delete live.now;
  delete live.sqlite_sequence;
  live.timers = frame.timers.map(t => ({ name:t.name, delayMs:t.due-frame.now }));
  if (cmd) {
    delete live.outbox[0].attempt_id;
    live.outbox[0].lease_until_ms -= frame.now;
  }
  return { live, history, step:index, atMs:frame.now, ...counters, settled:history.length,
    ...(cmd ? { attemptId:cmd.attemptId, request:calls.at(-1) } : { timerId:timers.at(-1)?.timer_id }) };
}

export async function timedReplay(p, path, start, period) {
  return scriptedRun(p, async run => {
    const issued = [], timers = [], trace = [], boundaries = [], phases = [];
    let retired = [];
    const periodMs = path[start+period].frame.now-path[start].frame.now;
    requireThat(periodMs > 0, "Expected a clock advance");
    for (const [i,step] of path.entries()) {
      const { frame } = step, before = path[i-1]?.frame;
      const { event, init } = await commitStep(run,step);
      advanceTimers(timers,before,frame,event);
      if (frame.pending.length) await run.claim([{ ...frame.pending[0], claimGen:1 }]);
      const { live, history, ...stamp } = snapshot(run,step,i,issued,timers);
      requireThat(live.envelopes[0].schema_ver === p.machine.version && !live.consumed_events.length &&
        history.length === retired.length+Number(!!event?.attemptId) && same(history.slice(0,retired.length),retired),
        "Different schema, inbox or settled history");
      retired = history;
      const request = event?.attemptId && run.calls[event.attemptId-1];
      const line = event ? p.machine.source.states[before.state.tag].on[event.kind] : p.machine.source.init;
      trace.push({ instance:id, machine:p.machine.name, atMs:frame.now, event:event?.kind ?? "Init", line,
        state:frame.state.tag, ...(init ? { args:init } : request ? { request, reply:step.reply } : { input:event }) });
      if (i < start) continue;
      const phase = (i-start)%period;
      if (i < start+period) phases.push(live);
      else requireThat(same(live,phases[phase]) && frame.now-path[i-period].frame.now === periodMs,
        "Different live data or clock advance in SQLite");
      if (!phase) boundaries.push({ ...stamp, digest:hash(JSON.stringify(live)) });
    }
    requireThat(boundaries.length === 3, "Missing a repeat boundary");
    return { trace, start, period, periodMs, timers, boundaries };
  });
}
