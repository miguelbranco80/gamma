// Differential tests exercise compiler-generated decisions, not an adapter,
// storage engine or recovery worker. The environment supplies typed replies.
import { arithmetic } from "../../../runtime/src/index.ts";
import { requireThat } from "./load.mjs";
import { accepts, distinct, examples } from "./sample-values.mjs";

function values(pair, shape, limit, references = []) {
  const samples = pair.map(p => examples(p, shape(p), limit, references));
  requireThat(samples.every(set => set.length), "No valid sample for " + JSON.stringify(shape(pair[0])));
  return distinct(samples.flat());
}

export function* starts(pair, bounds) {
  const args = values(pair, p => ["record", p.layout.args], bounds.arguments);
  const key = pair[0].key;
  const inputs = key ? distinct(args.map((a, i) => ({ ...a, [key]: JSON.stringify(["scope", "request-" + (1 + i % 2)]) }))) : args;
  for (const init of inputs) yield { atMs: 0, init };
}

export function* actions(pair, previous, bounds, truncated) {
  // Both sides have the same observable pending work, clock and declarations
  // before this point. Their private states and deferred queues may differ.
  const { now, timers, pending, waiting, context } = previous[0];
  function inRange(time) {
    if (time > bounds.elapsedMs) { truncated.add("elapsedMs"); return false; }
    return time >= now;
  }
  for (const [index, { name, due }] of timers.entries()) {
    const atMs = Math.max(now, due);
    if (inRange(atMs)) yield { atMs, event: { kind: name, timerId: index + 1, payload: { at: due } } };
  }
  for (const command of pending) {
    const { kind, attemptId, payload, safeUntilMs, timeoutMs } = command;
    for (const tag of Object.keys(pair[0].layout.operations[kind].replies)) {
      const reply = { kind: kind + "::" + tag, attemptId, claimGen: 1 };
      if (tag === "Expired") {
        const atMs = Math.max(now, safeUntilMs);
        if (inRange(atMs)) yield { atMs, event: { ...reply, payload: { at: atMs } } };
      } else if (tag === "UncertainCrash") {
        // Claiming is durable *before* the runner samples the cutoff.
        // A crash between those steps can leave even an expired write
        // abandoned, with no indication that delivery never started.
        yield { atMs: now, event: { ...reply, payload: { attemptId } } };
      } else if (safeUntilMs == null || now < safeUntilMs) {
        const shape = p => p.layout.operations[kind].replies[tag];
        const times = tag === "TimedOut" ? [now, now + timeoutMs] : [now];
        for (const atMs of times.filter(inRange)) {
          for (const value of values(pair, shape, bounds.payloads, [payload, context])) {
            yield { atMs, event: { ...reply, ...(value === undefined ? {} : { payload: value }) } };
          }
        }
      }
    }
  }
  if (waiting) {
    const kind = waiting.operation;
    for (const tag of Object.keys(pair[0].layout.operations[kind].replies)) {
      const shape = p => p.layout.operations[kind].replies[tag];
      for (const payload of values(pair, shape, bounds.payloads, [waiting.subject, context])) {
        yield { atMs: now, event: { kind: kind + "::" + tag, payload } };
      }
    }
  }

  // Inputs racing a deadline are useful even if the alarm hasn't fired yet.
  const times = distinct([now, ...timers.flatMap(({ due }) => [due - 1, due, due + 1])]).filter(inRange);
  for (const kind of pair[0].machine.inputs.events) {
    const states = pair.map((p, i) => p.machine.source.states[previous[i].state.tag]);
    if (states.every(s => !Object.hasOwn(s.on, kind) && !s.defer.includes(kind))) continue;
    if (states.some((s, i) => s.defer.includes(kind) && previous[i].deferred.length >= bounds.replay)) {
      truncated.add("replay");
      continue;
    }
    const samples = values(pair, p => p.layout.events[kind], bounds.payloads, [context]);
    const arrivals = states.every(s => s.defer.includes(kind)) ? [now] : times;
    for (const payload of samples) for (const atMs of arrivals) {
      yield { atMs, event: { kind, ...(payload === undefined ? {} : { payload }) } };
    }
  }
}

// One action includes all immediate FIFO replays in its transaction. The
// snapshot is immutable to sibling paths in the breadth-first search.
export function advance(program, previous, input, cover = () => {}, onViewError) {
  const { machine, views } = program;
  const { protocol, version } = machine;
  const { atMs: now, init, event } = input;
  if (!accepts(() => init ? protocol.arguments(init) : protocol.event(event))) {
    return { observation: { accepted: false } };
  }
  const context = previous?.context ?? machine.extractContext(init);
  protocol.context(context);
  let { state, next = 1, pending = [], timers = [], waiting = null, deferred = [] } = previous ?? {};
  // A checked answer must see the original subject before retirement.
  program.checks?.incoming(event, pending, waiting, context);
  const allocate = () => next++;
  const emits = [], transfers = [];
  // Replies in this model always use generation 1. Supply the model's own
  // pending request before removing it, never a field on the incoming event.
  const command = event && machine.keyedReplies?.has(event.kind)
    ? pending.find(cmd => cmd.attemptId === event.attemptId) : undefined;
  const request = command && { ...command, claimGen: 1 };
  if (event?.attemptId) pending = pending.filter(cmd => cmd.attemptId !== event.attemptId);
  if (event?.timerId) timers = timers.filter((_, i) => i + 1 !== event.timerId);
  if (event?.kind === machine.local?.reply && event) waiting = null;
  const terminal = () => machine.terminalTags.has(state.tag);

  function decide(incoming) {
    const tag = state?.tag;
    const step = incoming ? machine.step(state, incoming, allocate, now, context, incoming === event ? request : undefined)
      : machine.init(init, allocate, now, context);
    protocol.decision(version, step, context);
    cover(tag, incoming, step);
    if (step.deferred) return step;
    pending = [...(step.entered ? [] : pending.filter(cmd => !step.cancelledAttempts.includes(cmd.attemptId))), ...step.outboxCmds];
    timers = [...(step.entered ? [] : timers), ...step.timers.map(t => ({
      name: t.name, due: arithmetic("+", t.absolute ? 0 : now, t.delayMs),
    }))];
    for (const item of step.transfers ?? []) {
      if (item.kind === "call") {
        requireThat(!waiting, "Two simultaneous local calls are outside this model");
        waiting = item;
      }
      transfers.push(item);
    }
    emits.push(...step.emits);
    state = step.nextState;
    return step;
  }

  const first = decide(event);
  if (first.deferred) deferred = [...deferred, event];
  let replay = first.entered;
  while (replay && !terminal() && deferred.length) {
    replay = false;
    const queue = deferred;
    deferred = [];
    for (const [index, queued] of queue.entries()) {
      const step = decide(queued);
      if (step.deferred) deferred.push(queued);
      else if (step.entered) {
        deferred.push(...queue.slice(index + 1));
        replay = true;
        break;
      }
    }
  }
  const done = terminal();
  // Each public read is independent and follows the completed decision.
  // A comparison may retain its failure alongside the other observations.
  const projection = {};
  for (const [name, view] of Object.entries(views)) {
    try { projection[name] = view(state); }
    catch (error) {
      if (!onViewError) throw error;
      onViewError(name, error);
    }
  }
  const observation = {
    accepted: true, deferred: first.deferred, pending, timers, emits, transfers, done, views: projection,
  };
  // Views hide private state. A task also has a returned result. Without
  // views a raw machine's terminal tag and data are its visible result.
  if (done && (!Object.keys(views).length || state.tag === "Returned")) observation.result = state;
  return { observation, frame: { context, state, next, now, pending, timers, waiting, deferred } };
}

// A view and its preceding handler can throw the same error. Keep the
// first failure at its actual site, including on guarded replay.
export const markRead = site => (name,error) => {
  site.view = name;
  throw error;
};
