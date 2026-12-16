// A no-loss service cycle can alternate between a request and an alarm.
// The source solver proposes a prefix and one turn only. Real decisions
// must reach those labels and close a second turn on the same answers.
import { ContractError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { decision, matches } from "./guided-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { same } from "./load.mjs";
import { Unsupported } from "./recover-local.mjs";
import { timedIteration } from "./recurrence-timed-law.mjs";
import { timedReplay } from "./recurrence-timed-store.mjs";
import { fault, inputsFor } from "./source-inputs.mjs";
import { prefixLimits, proposals } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = Object.freeze({ ...prefixLimits, paths:16, decisions:512 });
const special = /::(UncertainCrash|Expired|TimedOut)$/;

function shape({ context, state, pending, timers, now }) {
  const command = pending.map(({ attemptId, ...rest }) => rest);
  return { context,state,command,timers:timers.map(t => ({ name:t.name,delayMs:t.due-now })) };
}

// A caller may cancel an alarm before it is due. Allow a timeout in the
// prefix, measured from actual dispatch. All ordinary replies are immediate.
function scheduled(before,{event,atMs}) {
  if (!Number.isSafeInteger(atMs) || atMs > bounds.elapsedMs) return false;
  if (!before) return atMs === 0;
  if (event.attemptId) {
    const [cmd] = before.pending;
    if (!cmd || /::(Expired|UncertainCrash)$/.test(event.kind)) return false;
    return atMs === before.now + (event.kind.endsWith("::TimedOut") ? cmd.timeoutMs : 0);
  }
  const [alarm] = before.timers;
  if (event.timerId) return alarm && atMs === alarm.due;
  return !before.pending.length && (!alarm || atMs < alarm.due);
}

function discover(p, plan, guide, explored) {
  const { trace, start, period } = guide, { machine:m } = p;
  const word = trace.slice(start+1);
  if (m.local || trace.length > bounds.steps || !word.some(t => m.inputs.replies.has(t.event)) ||
      !word.some(t => m.inputs.timers.has(t.event)) ||
      word.some(t => special.test(t.event) || !m.inputs.timers.has(t.event) && !m.inputs.replies.has(t.event)))
    throw new Unsupported("Need a short single-machine cycle of ordinary replies and timers");
  const targets = plan.handlers.filter(h => h.from === trace.at(-2).state && h.event === trace.at(-1).event)
    .flatMap(h => h.routes.filter(r => r.to === trace.at(-1).state).map(r => ({h,r})));
  const follows = path => String(path.length === trace.length && path.every(({h,r},i) =>
    (h.event ?? "Init") === trace[i].event && r.to === trace[i].state));
  const gaps = new Set();
  function visit(steps,path) {
    const i = path.length;
    if (i === trace.length+period) return path;
    const before = path.at(-1)?.frame, repeat = i >= trace.length;
    const index = repeat ? i-period : i, row = trace[index];
    const source = repeat ? { event:row.event, fields:{ now:before.now } } : steps[i];
    const prior = repeat && path[index].input.event;
    // Only the adapter payload is fixed. Reconstruct transport fields
    // and the next due time from the current live generation.
    const candidates = prior?.attemptId ? [{ atMs:before.now, event:{ ...prior, attemptId:before.pending[0].attemptId } }]
      : inputsFor(p,source,before,gaps);
    for (const input of candidates) {
      if (++explored.decisions > bounds.decisions) throw new Unsupported("Reached the mixed cycle search limit");
      if (!scheduled(before,input)) continue;
      const { event } = input;
      let step;
      try { step = decision(p,before,input); }
      catch (e) { if (fault(e) || e instanceof ContractError) continue; throw e; }
      const { frame, steps:commits } = step;
      if (!frame || commits.length !== 1 || commits[0].ignored || frame.deferred.length || frame.waiting ||
          m.terminalTags.has(frame.state.tag) || frame.timers.length + frame.pending.length > 1 ||
          frame.timers.some(t => t.due <= frame.now) ||
          (i ? !matches(row,commits[0],input) : frame.state.tag !== row.state)) continue;
      const [cmd] = frame.pending;
      if (cmd?.safeUntilMs != null && frame.now >= cmd.safeUntilMs) { gaps.add("dispatch cutoff"); continue; }
      if (i >= start+period && !same(shape(frame),shape(path[i-period].frame))) {
        gaps.add("live data changed");
        continue;
      }
      const reply = event?.attemptId ? { tag:event.kind.split("::")[1],
        ...(event.payload !== undefined && { value:event.payload }) } : undefined;
      const result = visit(steps,[...path,{ ...step,input,reply }]);
      if (result) return result;
    }
  }
  for (const { steps } of proposals(plan,targets,{explored},gaps,bounds,follows)) {
    const path = visit(steps,[]);
    if (path) return path;
  }
  throw new Unsupported("No matching timed repeat in the sampled decisions" +
    (gaps.size ? " (" + [...gaps].join(", ") + ")" : ""));
}

export async function timedLoop(compiler,file,guide) {
  const explored = { decisions:0, paths:0, satisfiable:0, assignments:0 };
  try {
    const p = await enforcedProgram(compiler,file);
    const plan = inductionPlan(compiler,file,p.info.digest);
    const path = discover(p,plan,guide,explored);
    const fresh = await program(compiler,file,p);
    const run = await timedReplay(fresh,path,guide.start,guide.period);
    return { status:"replayed", timed:true, ...run, bounds, explored, programs:[fresh.info],
      timedIteration:timedIteration(compiler,fresh,path,guide),
      assumptions:[
        "One fresh instance. Simulated ordinary answers arrive immediately. Alarms fire at their deadlines. No crash, expiry or new caller in the cycle.",
        "Same private data, context and work at corresponding phases, with fresh transport IDs and relative timer and lease times.",
        "Two finite turns. Every request in the repeated word gets an ordinary answer. Service responsiveness does not require completion.",
        "No guarantee about future answers, schedules, storage, clock or counter capacity, or an infinite run.",
      ] };
  } catch (e) {
    return { status:e instanceof Unsupported ? "unreplayed" : "unverified", reason:e.message, bounds, explored };
  }
}

export function printTimedLoop(r,log) {
  const word = r.trace.slice(r.start+1,r.start+r.period+1).map(t=>t.event);
  log("  SQLite reached " + r.trace[r.start].state + " with matching saved data and work at " +
    r.boundaries.map(b=>b.atMs).join(", ") + " ms.");
  log("    We simulated " + word.join(" then ") + " twice. Each turn advanced the clock by " + r.periodMs + " ms.");
  if (r.timedIteration.status === "proved") {
    log("    These decisions repeat given those exact immediate answers, alarms fired when due, fresh IDs and room on the clock and counters.");
    log("    This does not predict real service answers or establish an infinite execution.");
  } else {
    const why = r.timedIteration.status === "open" ? "Further repetition is open." : "The decision check failed.";
    log("    Only two turns were replayed. " + why + " " + r.timedIteration.reason + ".");
  }
}
