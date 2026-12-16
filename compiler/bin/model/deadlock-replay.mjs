// A TLC deadlock is a proposed path. Find typed inputs that follow it,
// then check committed decisions from a fresh, uninstrumented SQLite run.
import { setImmediate } from "node:timers/promises";
import { ArithmeticError, ContractError, ProtocolError, RefinementError, SqliteGammaStore, createRunner } from "../../../runtime/src/index.ts";
import { requireThat, same } from "./load.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { candidates } from "./compare-probe.mjs";
import { actions, advance, starts } from "./decision-model.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { steps: 32, limit: 4096, runs: 32, arguments: 12, payloads: 8, probes: 2, replay: 4, elapsedMs: 30 * 86400000 };
const deadlock = report => Array.isArray(report?.diagnostics) &&
  report.diagnostics.some(d => d?.code === "E0807" && /^Deadlock reached\b/.test(d.message));
const timeout = event => event?.kind.endsWith("::TimedOut");

function decision(p, frame, input) {
  const steps = [];
  const result = advance(p, frame, input, (before, event, next) => {
    const replay = event && event !== input.event;
    // Still deferred items stay in the FIFO. Only newly queued items
    // and actual replays generate a trace entry in the store.
    if (replay && next.deferred) return;
    const phase = !event ? "Init" : replay ? "Replay" : "Step";
    const deferred = !!next.deferred;
    const ignored = event && !deferred && !Object.hasOwn(p.machine.source.states[before].on, event.kind);
    steps.push({ phase, event: event?.kind ?? "init", state: next.nextState.tag, atMs: input.atMs, deferred, ignored: !!ignored });
  });
  return { frame: result.frame, steps };
}

function matches(want, step, input) {
  if (!want || want.state !== step.state || want.event !== step.event) return false;
  const action = step.deferred ? "Defer" : !step.ignored ? step.phase :
    step.phase === "Replay" ? "ReplayIgnore" : input.event.timerId ? "IgnoreTimer" : "IgnoreReply";
  if (want.action.split("_")[0] !== action) return false;
  const flag = want.replyFlag;
  return !flag || input.event?.payload?.[flag.field] === flag.value;
}

function callers(machine, tag) {
  const source = machine.source.states[tag];
  const available = { handled: [], deferred: [], ignored: [] };
  for (const event of machine.inputs.events) {
    const kind = Object.hasOwn(source.on, event) ? "handled" : source.defer.includes(event) ? "deferred" : "ignored";
    available[kind].push(event);
  }
  return available;
}

// Never dispatch a timer or reply directly. A pump takes the
// actual work in runtime order. Keep simultaneous requests in flight until
// the chosen answer arrives, or the instance has cancelled them.
async function confirm({ machine }, path) {
  const id = "sample", trace = [], calls = [], rounds = [], outstanding = new Map();
  let now = 0, error, before;
  const store = new SqliteGammaStore({
    dbPath: ":memory:", bootId: "replay", nowMs: () => now,
    onTrace({ phase, eventKind, stateTag, deferred, nowMs }) {
      const event = phase === "Init" ? "init" : eventKind;
      const ignored = phase !== "Init" && !deferred && !Object.hasOwn(machine.source.states[before].on, event);
      trace.push({ phase, event, state: stateTag, atMs: nowMs, deferred, ignored });
      before = stateTag;
    },
    onTraceError(e) { error ??= e; },
  });
  const runner = createRunner(machine, store, {
    execEmit() {},
    execSend(claim) {
      requireThat(!outstanding.has(claim.attemptId), "SQLite repeated an active attempt");
      const { promise, resolve } = Promise.withResolvers();
      outstanding.set(claim.attemptId, { claim, resolve, sent: now });
      calls.push({ ...claim, atMs: now });
      return promise;
    },
  });
  function pump() { rounds.push(runner.pump(id).catch(e => { error ??= e; })); }
  async function finish() {
    // The store must reject these late answers without another transition.
    for (const request of outstanding.values()) request.resolve({ tag: "TimedOut" });
    outstanding.clear();
    await Promise.all(rounds);
  }
  try {
    for (const { input, steps } of path) {
      const { atMs, event, init } = input;
      requireThat(atMs >= now, "Clock went backwards");
      const start = trace.length;
      let delivered = event;
      if (init) runner.create(id, init);
      else if (event.timerId || event.kind.endsWith("::Expired")) {
        now = atMs;
        if (event.timerId) {
          const timer = store.findDueTimers(id, now)[0];
          requireThat(timer?.name === event.kind && timer.dueAtMs === event.payload.at, "Different timer due in SQLite");
          delivered = { ...event, timerId: timer.timerId };
        }
        pump();
      } else if (event.attemptId) {
        if (!outstanding.has(event.attemptId)) pump();
        const request = outstanding.get(event.attemptId);
        const [kind, tag] = event.kind.split("::");
        requireThat(request?.claim.kind === kind && request.claim.claimGen === event.claimGen, "Different SQLite request");
        const elapsed = atMs - request.sent;
        requireThat(timeout(event) ? elapsed === request.claim.timeoutMs : elapsed < request.claim.timeoutMs,
          "Reply time did not match the simulated timeout");
        now = atMs;
        outstanding.delete(event.attemptId);
        request.resolve(event.payload === undefined ? { tag } : { tag, value: event.payload });
        await setImmediate();
      } else {
        now = atMs;
        runner.dispatch(id, event);
      }
      if (error) throw error;
      requireThat(same(steps, trace.slice(start)) && runner.getState(id).state.tag === steps.at(-1).state,
        "SQLite committed a different sequence of decisions");
      if (event?.attemptId) {
        const row = store.db.prepare("SELECT status, claim_gen, kind FROM outbox WHERE attempt_id=?").get(event.attemptId);
        requireThat(row?.status === "Settled" && row.claim_gen === event.claimGen && row.kind === event.kind.split("::")[0],
          "SQLite did not settle the matching claim");
      }
      trace[start].input = init ? { init } : { event: delivered };
    }
    const state = runner.getState(id).state.tag;
    const terminal = machine.terminalTags.has(state);
    const wake = runner.wake(id).kind;
    const pending = store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status IN ('Pending','Dispatched')").get().n;
    const timers = store.db.prepare("SELECT COUNT(*) AS n FROM timers WHERE status='Active'").get().n;
    const deferred = store.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all().map(row => JSON.parse(row.event_json).kind);
    requireThat(!terminal && wake === "Blocked" && !pending && !timers, "SQLite can still run or has finished");
    const count = trace.length;
    await finish();
    if (error) throw error;
    requireThat(count === trace.length, "A late answer was accepted");
    return { trace, calls, final: { state, terminal, wake, pending, timers, deferred, callers: callers(machine, state) } };
  } finally {
    await finish();
    store.close();
  }
}

async function search(compiler, file, model, result, gaps) {
  const p = await enforcedProgram(compiler, file);
  result.program = p.info;
  requireThat(!p.machine.local, "A bound local peer is needed for SQLite replay.");
  requireThat(!model.some(s => s.action === "ClockAdvancePastSafe"), "The model crosses an abstract clock cutoff.");
  requireThat(!model.some(s => s.event?.endsWith("::UncertainCrash")), "This trace needs crash recovery.");
  const { explored } = result;
  const seen = new Set(), pair = [p];
  let fresh;
  async function visit(frame, index, path) {
    const seeds = frame ? actions(pair, [frame], bounds, gaps) : starts(pair, bounds);
    for (const { input, execute } of candidates(pair, seeds, bounds.probes)) {
      if (explored.tried >= bounds.limit || explored.sqlite >= bounds.runs) {
        gaps.add(explored.tried >= bounds.limit ? "limit" : "runs");
        return;
      }
      explored.tried++;
      if ((input.event?.kind ?? "init") !== model[index].event) continue;
      if (timeout(input.event) && input.atMs === frame.now) continue;
      let step;
      try { step = execute(() => decision(p, frame, input)); }
      catch (e) {
        if (!(e instanceof ArithmeticError || e instanceof ContractError || e instanceof ProtocolError || e instanceof RefinementError)) throw e;
        gaps.add(e.name);
        continue;
      }
      if (!step.frame) continue;
      const miss = step.steps.findIndex((s, i) => !matches(model[index + i], s, input));
      if (miss >= 0) {
        const actual = step.steps[miss], expected = model[index + miss];
        if (expected && actual.state !== expected.state && index + miss > (result.sample?.index ?? -1)) {
          result.sample = { index: index + miss, event: actual.event, atMs: actual.atMs, reached: actual.state, expected: expected.state };
        }
        continue;
      }
      const next = index + step.steps.length;
      explored.matchedSteps = Math.max(explored.matchedSteps, next);
      const prefix = [...path, { input, steps: step.steps }];
      if (p.machine.terminalTags.has(step.frame.state.tag)) { gaps.add("terminal state"); continue; }
      if (next < model.length) {
        const key = JSON.stringify([next, step.frame]);
        if (seen.has(key)) continue;
        seen.add(key);
        const found = await visit(step.frame, next, prefix);
        if (found) return found;
        continue;
      }
      if (step.frame.pending.length || step.frame.timers.length || step.frame.waiting) {
        gaps.add("remaining work");
        continue;
      }
      fresh ??= await program(compiler, file, p);
      explored.sqlite++;
      try { return await confirm(fresh, prefix); }
      catch (e) { result.reason ??= e.message; }
    }
  }
  return visit(undefined, 0, []);
}

export async function deadlockReplay(compiler, file, report) {
  if (!deadlock(report)) return;
  const result = {
    status: "unreplayed", bounds, explored: { tried: 0, matchedSteps: 0, sqlite: 0 },
    scope: "One fresh SQLite instance with executable checks, typed hypothetical replies and a simulated clock. Compare event order, state tags, ignored inputs, deferral and replay.",
    limits: "Open data choices may be infeasible. Samples can miss inputs and schedules. Different branches can share an event and state. Simulated timeouts use the declared delay. No real recipient, crash or local peer is tested.",
  };
  const gaps = new Set();
  try {
    requireThat(Array.isArray(report.trace) && report.trace[0]?.action === "Init", "Missing initial model step.");
    requireThat(report.trace.length <= bounds.steps, "Model trace exceeds " + bounds.steps + " steps.");
    requireThat(!report.assumptions?.length, "Additional model assumptions need a separate check.");
    const run = await search(compiler, file, report.trace, result, gaps);
    if (!run) {
      result.reason ??= "No sampled execution reproduced this stop.";
      if (result.sample?.index < result.explored.matchedSteps) delete result.sample;
    } else {
      delete result.sample;
      delete result.reason;
      Object.assign(result, run);
      const { callers, deferred } = run.final;
      if (callers.handled.length || callers.deferred.length) {
        result.status = "caller-wait";
        const limit = report.bounds?.maxDeferredCallers ?? report.bounds?.maxDeferred;
        if (limit && deferred.filter(e => callers.deferred.includes(e)).length === limit) result.callerQueueLimit = limit;
      }
      else if (deferred.length) result.reason = "SQLite still holds deferred inputs.";
      else result.status = "replayed";
    }
  } catch (e) { result.reason = e.message; }
  result.gaps = [...gaps];
  return result;
}

export function printDeadlock(report, result) {
  if (!deadlock(report)) return;
  const trace = Array.isArray(report.trace) ? report.trace : [];
  const steps = trace.map(s => {
    const label = s.action?.startsWith("Defer_") ? "defer " : s.action?.startsWith("Replay") ? "replay " :
      s.action?.startsWith("Ignore") ? "ignore " : "";
    return (s.line ? "L" + s.line + " " : "") + label + (s.event ?? s.action) + " → " + (s.state ?? "?");
  });
  if (steps.length > 8) steps.splice(4, steps.length - 7, "…");
  if (steps.length) console.log("  Model path", steps.join(" · "));
  if (trace.at(-1)?.source) console.log("  Last model step", trace.at(-1).source.slice(0, 180));
  if (result?.final) {
    const { state, callers, deferred } = result.final;
    const last = result.trace.at(-1);
    console.log("  SQLite replay reached", state, "at", last.atMs, "ms. The instance is unfinished with no pending requests or active timers.");
    const values = result.trace.flatMap(s => {
      const v = s.input?.init ?? s.input?.event?.payload;
      return v === undefined || s.input?.event?.timerId || JSON.stringify(v) === "{}" ? [] : [s.event + " " + JSON.stringify(v)];
    });
    if (values.length) console.log("  Sample inputs", values.join(" · ").slice(0, 180));
    if (deferred.length) console.log("  Still queued", deferred.join(", "));
    if (result.callerQueueLimit) console.log("  The model reached its limit of", result.callerQueueLimit, "queued caller inputs.");
    if (callers.handled.length) console.log("  Waiting for caller input", callers.handled.join(", "));
    if (callers.deferred.length) console.log("  SQLite can queue more caller inputs", callers.deferred.join(", "));
    if (callers.ignored.length) console.log("  Ignored caller inputs", callers.ignored.join(", "));
    if (result.status === "replayed") console.log("  No queued inputs or caller handlers remain.");
    console.log("  Matched events and states using a simulated clock" + (result.calls.length ? " and hypothetical replies." : "."));
  }
  if (!result || result.status === "unreplayed") {
    console.log("  Model deadlock unconfirmed in SQLite.", result?.reason ?? "");
    const sample = result?.sample;
    if (sample) console.log("  A sample of", sample.event, "at", sample.atMs, "ms reached", sample.reached + ". The model chose", sample.expected + ".");
    if (result?.gaps?.length) {
      const notes = {
        elapsedMs: "simulated clock beyond " + bounds.elapsedMs + " ms",
        replay: "more than " + bounds.replay + " queued inputs",
        runs: bounds.runs + " SQLite runs reached", limit: bounds.limit + " candidate inputs reached",
        ContractError: "an executable guard rejected a sample",
      };
      console.log("  Search limits or skipped cases", result.gaps.map(g => notes[g] ?? g).join(", "));
    }
    console.log("  Data choices may be infeasible. A bounded search can also miss a real stop.");
  }
}
