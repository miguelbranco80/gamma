// A TLC deadlock is a proposed path. Confirm the absence of work after
// matching the generated decisions against a fresh, ordinary SQLite run.
import { deadlockPath } from "./deadlock-path.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { same, requireThat } from "./load.mjs";
import { snapshot } from "./replay-commands.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { commitStep, guidedReplay } from "./guided-replay.mjs";

const bounds = { steps: 32, limit: 4096, runs: 32, arguments: 12, payloads: 8, probes: 2, replay: 4, elapsedMs: 30 * 86400000 };
const deadlock = report => Array.isArray(report?.diagnostics) &&
  report.diagnostics.some(d => d?.code === "E0807" && /^Deadlock reached\b/.test(d.message));

function callers(machine, tag) {
  const source = machine.source.states[tag];
  const available = { handled: [], deferred: [], ignored: [] };
  for (const event of machine.inputs.events) {
    const kind = Object.hasOwn(source.on, event) ? "handled" : source.defer.includes(event) ? "deferred" : "ignored";
    available[kind].push(event);
  }
  return available;
}

export async function stopped(run,machine) {
  const { store, trace, calls } = run;
  const state = run.state().tag;
  const terminal = machine.terminalTags.has(state);
  const wake = run.wake().kind;
  const pending = store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status IN ('Pending','Dispatched')").get().n;
  const timers = store.db.prepare("SELECT COUNT(*) AS n FROM timers WHERE status='Active'").get().n;
  const deferred = store.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all().map(row => JSON.parse(row.event_json).kind);
  requireThat(!terminal && wake === "Blocked" && !pending && !timers, "SQLite can still run or has finished");
  const count = trace.length, before = snapshot(run);
  await run.finish(true);
  requireThat(count===trace.length && same(before,snapshot(run)), "A late answer changed the stopped instance");
  return { trace, calls, final: { state, terminal, wake, pending, timers, deferred, callers: callers(machine, state) } };
}

async function confirm(p, path) {
  return scriptedRun(p, async run => {
    for (const step of path) await commitStep(run, step);
    return stopped(run,p.machine);
  },{ startMs:path[0].input.atMs });
}

export async function deadlockReplay(compiler, file, report, options) {
  if (!deadlock(report)) return;
  const result = {
    status: "unreplayed", bounds, explored: { tried: 0, matchedSteps: 0, sqlite: 0 },
    scope: "One fresh SQLite instance with executable checks, typed hypothetical replies and a simulated clock. Compare event order, state tags, ignored inputs, deferral and replay.",
    limits: "Open data choices may be infeasible. The sample clock covers 30 days. A source-guided replay may use later safe instants within the same attempt limits. Samples can miss inputs and schedules. Different branches can share an event and state. Simulated timeouts use the declared delay. No real recipient, crash or local peer is tested.",
  };
  const gaps = new Set();
  try {
    requireThat(Array.isArray(report.trace) && report.trace[0]?.action === "Init", "Missing initial model step.");
    requireThat(report.trace.length <= bounds.steps, "Model trace exceeds " + bounds.steps + " steps.");
    requireThat(!report.assumptions?.length, "Additional model assumptions need a separate check.");
    const p = await enforcedProgram(compiler, file);
    result.program = p.info;
    const attempted = [];
    let run = await guidedReplay(compiler, file, p, report.trace, result, gaps, {
      bounds, confirm, unfinished: true, attempted,
    });
    if (!run) {
      const {result:check,inputs} = deadlockPath(compiler,file,p,report.trace,gaps,options);
      result.pathCheck = check;
      if (check.status === "excluded") result.reason = check.reason;
      if (check.status === "unverified") result.reason ??= "Source check unavailable. " + check.reason;
      if (inputs) {
        run = await guidedReplay(compiler,file,p,report.trace,result,gaps,{
          bounds, confirm, unfinished:true, inputs, attempted,
        });
        if (run) check.status = "matched";
      }
    }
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
    if (result.pathCheck?.status === "matched") console.log("  Source conditions suggested the replay inputs and clock.");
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
        elapsedMs: "sample clock exceeded " + bounds.elapsedMs + " ms",
        replay: "more than " + bounds.replay + " queued inputs",
        runs: bounds.runs + " SQLite runs reached", limit: bounds.limit + " candidate inputs reached",
        ContractError: "an executable guard rejected a sample",
      };
      console.log("  Search limits or skipped cases", result.gaps.map(g => notes[g] ?? g).join(", "));
    }
    if (result?.pathCheck?.status === "excluded")
      console.log("  This does not establish that other paths can make progress.");
    else console.log("  Data choices may be infeasible. A bounded search can also miss a real stop.");
  }
}
