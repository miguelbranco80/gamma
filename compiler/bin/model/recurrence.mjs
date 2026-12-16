// Is one no-loss service loop from the abstract graph executable? Use
// the labels as search hints only. Discover arguments and reply values
// in generated decisions, then try the whole path in a fresh real runner.
// The finite run alone cannot establish repeatability. Check the decision
// law separately, only after reaching a closed live cycle.
import { resolve } from "node:path";
import { ArithmeticError, ContractError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { advance } from "./decision-model.mjs";
import { requireThat, same } from "./load.mjs";
import { inputs, load, Unsupported } from "./recovery.mjs";
import { distinct, examples } from "./sample-values.mjs";
import { iteration } from "./iteration.mjs";
import { ordinary, replay } from "./recurrence-store.mjs";
import { timedLoop, printTimedLoop } from "./recurrence-timed.mjs";

const bounds = Object.freeze({ arguments: 4, replies: 8, prefix: 6, path: 24, decisions: 512, stores: 16 });
const loss = (tag, readonly) => tag === "TimedOut" || tag === "Expired" || !readonly && tag === "UncertainCrash";
const live = ({ next, pending, ...rest }) => ({ ...rest, pending: pending.map(({ attemptId, ...cmd }) => cmd) });

function hint(progress, timers = []) {
  const { trace, cycleStart } = progress.activeLoopWithBoth;
  if (!Array.isArray(trace) || trace[0]?.event !== "Init" || !Number.isInteger(cycleStart) ||
      cycleStart < 0 || cycleStart >= trace.length - 1 || trace.length > bounds.path ||
      trace[cycleStart].state !== trace.at(-1).state)
    throw new Unsupported("Need a short closed route from initialization");
  const word = trace.slice(cycleStart + 1);
  const alarm = event => timers.some(t => t.event === event);
  if (word.some(({ event }) => (!alarm(event) && !progress.adapterEvents.includes(event)) ||
      progress.lossEvents.includes(event) || /::(TimedOut|Expired)$/.test(event)))
    throw new Unsupported("The repeated route needs more than ordinary adapter replies");
  return { trace, start: cycleStart, period: word.length, timed:word.some(t => alarm(t.event)) };
}

// Keep the projected order of labels, but try another point at which
// live data might recur. A two-label loop can hide a three-value counter
// rotation. Moving the start may also expose a transient first value.
function nearby({ trace,start,period }) {
  const word = trace.slice(start + 1);
  const sameLabel = (a,b) => a.event === b.event && a.state === b.state;
  const unit = word.findIndex((_,i) => period % (i+1) === 0 &&
    word.every((a,j) => sameLabel(a,word[j%(i+1)]))) + 1;
  const choices = [];
  for (let offset = 0; offset <= 4; offset++) for (let scale = 1; scale <= 4; scale++) {
    const n = scale*unit;
    if ((!offset && n === period) || start + offset + n >= bounds.path) continue;
    const extend = Array.from({length:offset+n},(_,i) => word[i%period]);
    choices.push({ start:start+offset,period:n,trace:[...trace.slice(0,start+1),...extend] });
  }
  const cost = c => c.start + 2*c.period;
  return choices.sort((a,b) => cost(a) - cost(b));
}

function search(compiler, adjust = false) {
  const reasons = new Set();
  let tried = 0, stores = 0, changed = false;
  function rejected(error) {
    if (!(error instanceof ContractError || error instanceof ProtocolError ||
        error instanceof RefinementError || error instanceof ArithmeticError)) throw error;
    reasons.add(error instanceof ContractError ? error.message : error.constructor.name);
  }
  function attempt(f) {
    if (++tried > bounds.decisions) throw new Unsupported("Reached the decision search limit");
    try { return f(); } catch (error) { rejected(error); }
  }
  function run(p, prefix, route) {
    if (++stores > bounds.stores) throw new Unsupported("Reached the SQLite search limit");
    return replay(p, prefix, route);
  }

  function step(p, previous, input, reply, allowEmits = false) {
    let steps = 0;
    const { frame, observation: o } = advance(p, previous, input, () => steps++);
    if (!o.accepted || o.done || o.deferred || steps !== 1 || (!allowEmits && o.emits.length) ||
        o.transfers.some(t => t.kind !== "call") || frame.timers.some(t => t.due <= frame.now)) return;
    if (frame.waiting ? frame.pending.length !== 0 : frame.pending.length !== 1) return;
    return { frame, input, reply };
  }

  // A writer must check its sends against the actual assigned subject,
  // not against synthetic values taken from the writer's own state.
  function assigned(p, queue) {
    const { machine } = p, { protocol } = machine;
    return { ...p, queue, machine: { ...machine, protocol: { ...protocol,
      decision: (v, s, c) => protocol.decision(v, s, c, queue),
    } } };
  }

  function* responses(p, previous, goal, fixed) {
    const { frame } = previous;
    if (frame.waiting) return;
    const [cmd] = frame.pending;
    if (cmd.safeUntilMs != null && frame.now >= cmd.safeUntilMs) return;
    const { kind, payload, attemptId } = cmd;
    const { protocol, inputs, source } = p.machine;
    const { replies } = p.layout.operations[kind];
    for (const [tag, shape] of Object.entries(replies)) {
      const event = kind + "::" + tag;
      if (goal && goal.event !== event) continue;
      // A prefix may time out. The repeated word has already excluded it.
      if (loss(tag, cmd.readonly) && !(goal && tag === "TimedOut")) continue;
      if (!inputs.replies.has(event) || !Object.hasOwn(source.states[frame.state.tag].on, event)) continue;
      const generated = fixed || shape === null ? [] : examples(p, shape, bounds.replies, [payload, frame.context]);
      const values = fixed ? [fixed.value] : shape === null ? [undefined] : distinct([
        ...generated.slice(0, 1), ...Object.values(payload), ...Object.values(frame.context), ...generated.slice(1),
      ]).slice(0, bounds.replies);
      for (const value of values) {
        const result = attempt(() => {
          const reply = value === undefined ? { tag } : { tag, value };
          protocol.reply(kind, reply);
          protocol.exchange(kind, payload, frame.context, reply, p.queue);
          const atMs = frame.now + (tag === "TimedOut" ? cmd.timeoutMs : 0);
          if (!Number.isSafeInteger(atMs)) return;
          const input = { atMs, event: { kind: event, attemptId, claimGen: 1,
            ...(value === undefined ? {} : { payload: value }) } };
          return step(p, frame, input, reply);
        });
        if (result && (!goal || result.frame.state.tag === goal.state)) yield result;
      }
    }
  }

  function* toQueue(p, path) {
    if (path.at(-1).frame.waiting) { yield path; return; }
    if (path.length > bounds.prefix) return;
    for (const next of responses(p, path.at(-1))) yield* toQueue(p, [...path, next]);
  }

  function* routes(p, guide, path) {
    const { trace, start, period } = guide;
    if (path.length === trace.length + period) { yield { start, period, path }; return; }
    const index = path.length;
    const prior = index >= trace.length ? path[index - period] : undefined;
    const goal = trace[prior ? index - period : index];
    const prev = path.at(-1);
    for (const next of responses(p, prev, goal, prior?.reply)) {
      const { frame } = next;
      if (index > start && (frame.waiting || frame.next !== prev.frame.next + 1 ||
          frame.pending[0].attemptId !== prev.frame.next)) continue;
      if (index >= start + period && !same(live(frame), live(path[index - period].frame))) {
        changed = true;
        reasons.add("Live data changed across turns");
        continue;
      }
      yield* routes(p, guide, [...path, next]);
    }
  }

  async function* launches(p, worker, actual) {
    for (const init of inputs(p, bounds.arguments)) {
      const first = attempt(() => step(p, undefined, { atMs: 0, init }));
      if (!first) continue;
      for (const prefix of worker ? toQueue(p, [first]) : [undefined]) {
        let src = p, start = first;
        if (worker) {
          // A candidate batch can fail the writer's initialization guard.
          const batch = await run(actual, prefix).catch(rejected);
          if (!batch) continue;
          src = assigned(p.writer, batch.queue);
          start = attempt(() => step(src, undefined, batch.input));
        }
        if (start) yield { start,src,prefix,tried,stores };
      }
    }
  }

  async function find(p, worker, actual, guide, variants = [guide]) {
    for await (const { start,src,prefix } of launches(p,worker,actual)) {
      if (start.frame.state.tag !== guide.trace[0].state) continue;
      for (const candidate of variants) for (const route of routes(src, candidate, [start])) {
        // Any disagreement on this complete replay is a test failure.
        const result = await run(actual, prefix, route);
        const frame = route.path[route.start].frame;
        const law = iteration(compiler, worker ? actual.writer : actual, src.queue, route);
        if (candidate !== guide) {
          if (law.status === "unverified") throw new Error(law.reason);
          if (law.status !== "proved") { reasons.add(law.reason); continue; }
        }
        return { ...result, tried, stores, alarms:frame.timers, pending:frame.pending[0], iteration:law,
          ...(candidate !== guide && { adjusted:{ start:route.start,period:route.period } }) };
      }
    }
    const message = "No repeat in the sampled decisions" + (reasons.size ? " (" + [...reasons].join(", ") + ")" : "");
    if (adjust && changed) {
      const choices = nearby(guide);
      if (choices.length) {
        const run = await search(compiler).find(p,worker,actual,guide,choices);
        run.adjusted.original = { start:guide.start,period:guide.period,tried,stores,reason:message };
        run.adjusted.variants = choices.length;
        run.adjusted.limits = "Second search with the same budgets. Up to four extra prefix steps and four periods of the shortest label word.";
        return run;
      }
    }
    throw new Unsupported(message);
  }
  return { find,launches,step };
}

// Take one real assignment. Timeout discovery may supply remote replies,
// never a Writer initializer, fabricated batch, caller or local answer.
export async function writerStart(compiler,file,digest) {
  const probe = await load(compiler,file,false);
  requireThat(probe.writer?.digest===digest && resolve(file)===resolve(probe.writer.file),
    "The selected Writer changed during timeout analysis");
  const actual = await ordinary(compiler,probe);
  const { launches,step } = search(compiler);
  for await (const launch of launches(probe,true,actual)) {
    const { src } = launch;
    const caller = launch.prefix.at(-1).frame;
    if (caller.pending.length || caller.timers.length || caller.deferred.length || !caller.waiting) continue;
    function advanceWriter(frame,input) {
      const [cmd] = frame.pending;
      const { event } = input;
      if (!cmd || event.attemptId!==cmd.attemptId || event.claimGen!==1 ||
          !event.kind.startsWith(cmd.kind+"::") || cmd.safeUntilMs != null && frame.now >= cmd.safeUntilMs) return;
      const tag = event.kind.split("::")[1];
      if (["Expired","UncertainCrash"].includes(tag) ||
          input.atMs !== frame.now + (tag==="TimedOut" ? cmd.timeoutMs : 0)) return;
      const reply = event.payload === undefined ? { tag } : { tag,value:event.payload };
      src.machine.protocol.reply(cmd.kind,reply);
      src.machine.protocol.exchange(cmd.kind,cmd.payload,frame.context,reply,src.queue);
      return step(src,frame,input,reply,true);
    }
    return { ...launch,actual,advanceWriter,gaps:probe.gaps };
  }
  throw new Unsupported("No confirmed Writer assignment in the caller search");
}

// Direct experiments can insist on exactly the proposed graph boundaries.
export function replayLoop(compiler, file, report, peerFile) {
  return analyze(compiler,file,report,peerFile,false);
}

export function reviewLoop(compiler, file, report) {
  return analyze(compiler,file,report,undefined,true);
}

async function analyze(compiler, file, report, peerFile, adjust) {
  const progress = report?.automatic?.conditionalProgress;
  if (!progress?.activeLoopWithBoth) return;
  try {
    const guide = hint(progress, peerFile ? [] : report.projection?.timerDeclarations);
    if (guide.timed) return timedLoop(compiler,file,guide);
    const p = await load(compiler, file, false, peerFile);
    const worker = !!p.writer && resolve(file) === resolve(p.writer.file);
    const actual = await ordinary(compiler, p);
    const run = await search(compiler, adjust).find(p,worker,actual,guide);
    return {
      status: "replayed", bounds, ...run, programs: [actual.info, ...(actual.writer ? [actual.writer.info] : [])],
      ...(p.local && { local: p.local, gaps: p.gaps }),
      assumptions: [
        "Fresh start. Only the listed adapter replies occur, with no provider state model or actual external writes.",
        "Other than prefix timeouts the simulated clock stays fixed. No caller races, expiry, crash or recovery.",
        "Live state includes saved private fields, context, pending request data, alarms, deferred events and local queue.",
        "Only the selected instance's settled history, version, next ID and fresh pending attempt ID differ.",
        "An adapter can see attemptId. Code can branch on the next ID returned by send. Clocks and future replies can change.",
        "These are finite repetitions of live data. They do not establish an infinite run or model provider behavior.",
      ],
    };
  } catch (error) {
    return { status: error instanceof Unsupported ? "unreplayed" : "unverified", reason: error.message, bounds };
  }
}

export function printRecurrence(r, log = console.log) {
  if (!r) return;
  if (r.status !== "replayed") { log("  Could not reproduce this service loop in SQLite. " + r.reason); return; }
  if (r.timed) return printTimedLoop(r,log);
  if (r.adjusted) log("  The graph suggested a different loop. The saved cycle starts on attempt " +
    r.boundaries[0].attemptId + " and takes " + r.period + (r.period === 1 ? " reply." : " replies."));
  const first = r.trace[r.start];
  const prefix = r.trace.slice(0, r.start + 1).filter(t => t.reply?.tag === "TimedOut");
  const word = r.trace.slice(r.start + 1, r.start + 1 + r.period);
  const uniform = word.every(t => t.event === word[0].event && same(t.reply, word[0].reply));
  const summary = uniform ? word[0].event + " " + 2 * word.length + " times"
    : word.map(t => t.event).join(" then ") + " twice";
  log("  SQLite reached " + first.state + " with the same saved data and pending work on attempts " +
    r.boundaries.map(b => b.attemptId).join(", ") + ".");
  log("    " + (prefix.length ? "After " + prefix.map(t => t.event).join(", ") + " we" : "We") +
    " simulated " + summary + " at " + first.atMs + " ms.");
  if (r.iteration?.status === "proved") {
    log("    These decisions can repeat for any number of turns with those replies and fresh IDs, even as time advances.");
    log("    This concerns the program only. Real services, storage and counter limits may prevent another turn.");
  } else {
    if (r.iteration) log("    Further repetition is open. " + r.iteration.reason + ".");
    log("    Later IDs can change a branch. Time and real service replies can also change.");
  }
}
