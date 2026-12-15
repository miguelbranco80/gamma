import { mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { requireThat, same } from "./load.mjs";
import { open } from "./outcome-client.mjs";
import { Mismatch } from "./observe.mjs";

// A duration belongs to the named timer. Every declaration must agree,
// including a second site behind an untested branch.
export function timerClaims(spec, timers) {
  const expected = new Map();
  for (const step of spec.before ?? []) if (step.afterMs !== undefined) expected.set(step.timer, step.afterMs);
  return Array.from(expected, ([event, afterMs]) => {
    const sites = timers.filter(site => site.event === event);
    requireThat(sites.length > 0, "No declaration for timer " + event);
    for (const site of sites) {
      requireThat(site.afterMs === afterMs, event + " in " + site.state + " at line " + site.line +
        " declares " + site.afterMs + " ms. Expected " + afterMs + " ms at every declaration.");
    }
    return { event, afterMs, sites };
  });
}

// Stop at the transport boundary. A clock probe never fabricates a reply.
// Reopen the *same* armed database separately for each choice of time.
async function wake(c, file, name, alarm, original, now, next) {
  const early = now < alarm.dueAtMs;
  const stop = new Error("Transport boundary");
  const steps = [], calls = [];
  const scope = open(c, file, name, { now }, cmd => { calls.push(cmd); throw stop; }, step => steps.push(step));
  const { runner } = scope, { id } = c;
  function expect(what, expected, actual) {
    if (same(expected, actual)) return;
    const trace = [{ timer: alarm.name, state: original.state.tag, dueAtMs: alarm.dueAtMs, now, phase: name }];
    const failure = new Mismatch(alarm.name + " at " + now + " ms (due " + alarm.dueAtMs +
      ") failed " + what, trace, expected, actual);
    failure.violation = "TimerDelivery";
    throw failure;
  }
  try {
    expect("restart state", original, runner.getState(id));
    expect("restart timer", [alarm], scope.timers());
    const hint = runner.wake(id);
    if (early) expect("next wake", { kind: "DueAt", dueAtMs: alarm.dueAtMs, timerName: alarm.name }, hint);
    else expect("due wake", "RunnableNow", hint.kind);
    try { await runner.pump(id); }
    catch (error) { if (error !== stop) throw error; }
    // A premature delivery and a second delivery both need to be rejected
    // by retirement, even if the wake hint and pump are correct.
    const result = runner.dispatch(id, { kind: alarm.name, timerId: alarm.timerId, payload: { at: alarm.dueAtMs } });
    expect("manual retirement", false, result.accepted);
    expect("committed decisions", early ? [] : [["Step", alarm.name, now, false]],
      steps.map(s => [s.phase, s.eventKind, s.nowMs, s.deferred]));
    if (early) {
      expect("unchanged state", original, runner.getState(id));
      expect("still armed", [alarm], scope.timers());
    } else {
      expect("retired timer", false, scope.timers().some(row => row.timerId === alarm.timerId));
    }
    expect("outgoing commands", !early && next.op ? [[next.op, next.request]] : [],
      calls.map(cmd => [cmd.kind, cmd.payload]));
    return { now, fired: steps.length, calls: calls.map(cmd => cmd.kind) };
  } finally { scope.close(); }
}

export async function clockWitnesses(c, dir, index) {
  const clocks = [];
  const { before, write } = c.example;
  for (const [i, step] of before.entries()) {
    if (step.afterMs === undefined) continue;
    const storage = "example-" + index + "-timer-" + (i + 1);
    const path = join(dir, storage);
    mkdirSync(path);
    const armed = join(path, "armed.sqlite");
    const clock = { now: 1_000_003 };
    const scope = open(c, armed, "arming", clock);
    let original, alarm;
    try {
      scope.setup(before.slice(0, i));
      original = scope.runner.getState(c.id);
      const pending = scope.timers();
      requireThat(!scope.claim() && pending.length === 1 && pending[0].name === step.timer,
        "Expected a single armed " + step.timer + " before restart");
      alarm = pending[0];
      requireThat(Number.isSafeInteger(alarm.dueAtMs + 1) && alarm.dueAtMs === clock.now + step.afterMs,
        "Cannot establish the restarted deadline for " + step.timer);
    } finally { scope.close(); }
    const evidence = { storage, timer: step.timer, armedAtMs: clock.now, dueAtMs: alarm.dueAtMs };
    for (const [name, delta] of [["early", -1], ["exact", 0], ["late", 1]]) {
      if (delta < 0 && step.afterMs === 0) continue;
      const file = join(path, name + ".sqlite");
      copyFileSync(armed, file);
      evidence[name] = await wake(c, file, name, alarm, original, alarm.dueAtMs + delta, before[i + 1] ?? write);
    }
    clocks.push(evidence);
  }
  return clocks;
}
