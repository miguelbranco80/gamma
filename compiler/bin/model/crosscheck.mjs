// Compare execution to the actual edges emitted by TLC. Keeping just one
// possible vertex, or starting over at another vertex with the same state
// name after each step, can miss a disagreement or manufacture one.
import { ArithmeticError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { requireThat, same, wireKey } from "./load.mjs";
import { checkFailures,limits as failureLimits } from "./failure-guards.mjs";
import { callerCombinations } from "./caller-values.mjs";
import { checkEventPaths, checkStartPaths } from "./event-paths.mjs";
import { compareOrdered } from "./ordered-writes.mjs";
import { graph, readArchive } from "./control-archive.mjs";
import { replyDecisions } from "./reply-decisions.mjs";
import { publicCoverage, publicStep } from "./public-answers.mjs";
import { publicCopies } from "./public-copies.mjs";
import { counterStep } from "./saved-counters.mjs";
import { slotStep } from "./saved-slots.mjs";
import { ambiguitySearch } from "./view-ambiguity.mjs";
import { freshCompletion } from "./view-completion-fresh.mjs";
import { viewCompletion, checkCompletion } from "./view-completion.mjs";
import { ticketAnswers } from "./ticket-answers.mjs";
import { matchingExamples } from "./matching-examples.mjs";
import { authorityPairs } from "./authority-pairs.mjs";
import { textAssemblies } from "./text-assemblies.mjs";
import { invariantAudit } from "./invariant-samples.mjs";
import { stateInputs } from "./state-inputs.mjs";
import { restartReads } from "./restart-reads.mjs";
import { callerExits } from "./caller-exits.mjs";
import { liveWork, missingWork } from "./live-work.mjs";
import { auditFacts } from "./sample-facts.mjs";
import { program } from "./compare.mjs";
import { writeDispatch } from "./write-dispatch.mjs";
import { describe } from "./compare-runtime.mjs";
import { candidates, replyCombinations } from "./compare-probe.mjs";
import { actions, advance, markRead, starts } from "./decision-model.mjs";

const limits = { bytesPerFile: 64 * 1024 * 1024, states: 20000, edges: 150000, operations: 256, edgeChecks: 4000000 };
const defaults = { depth: 32, limit: 6000, replySteps: 216, eventSteps: 216, startSteps: 8, elapsedMs: 30 * 86400000, replay: 2, arguments: 8, payloads: 4, probes: 2 };
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// Compare only known Boolean facts against the actual generated state.
// No projected branch or update supplies the executable values.
function saved(value) {
  if (typeof value === "boolean") return { value };
  const bits = {};
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) if (typeof v === "boolean") bits["field_" + k] = v;
  }
  return bits;
}

// The model preserves Gamma spelling. Executed state records use the
// TypeScript field spelling. Only the latter elides underscores.
function savedName(slot) {
  if (!slot.startsWith("field_")) return slot;
  return "field_" + wireKey(slot.slice(6));
}

function follow(g, from, taken, edgeIds) {
  const matches = vertex => vertex.tag === taken.state &&
    Object.entries(vertex.bits).every(([name, b]) => taken.bits[savedName(name)] === b);
  if (taken.start) {
    return g.starts.filter(({ at, sends }) => matches(g.vertices[at]) && eq(taken.sends, sends)).map(s => s.at);
  }
  const now = new Set(from);
  const after = new Set();
  for (const vertex of now) {
    const before = g.vertices[vertex];
    for (const index of g.outgoing[vertex].values()) {
      const edge = g.edges[index];
      // The clock may change without an external input. No other
      // transition may be skipped to make a real execution fit.
      if (edge.label === "ClockAdvancePastSafe") { now.add(edge.dst); continue; }
      if (edge.label === "TerminalStutter") continue;
      if (edge.event !== taken.event || before.replay !== taken.replay) continue;
      if (edge.slot!==undefined && (edge.slot!==taken.selected || edge.entered!==taken.entered)) continue;
      if (edge.label.startsWith("Defer_") !== taken.deferred) continue;
      if (edge.replyInputs?.some(({ field, value }) => {
        const key = field === "<payload>" ? "value" : "field_" + wireKey(field);
        return taken.replyBits?.[key] !== value;
      })) continue;
      if (!matches(g.vertices[edge.dst]) || !eq([...edge.sends].sort(), taken.sends)) continue;
      after.add(edge.dst);
      edgeIds.add(index);
    }
  }
  return [...after].sort((a, b) => a - b);
}

function detail(p, old, input, site) {
  const path = [], commands = [], snapshots = [];
  const result = advance(p, old, input, (state, event, decision) => {
    // A replay may encounter a still-deferred item. The control graph
    // leaves it in place while looking for the first eligible item.
    if (event && event !== input.event && decision.deferred) return;
    const sends = decision.outboxCmds.map(c => c.kind);
    const offset = commands.length;
    commands.push(...decision.outboxCmds);
    for (const t of decision.transfers ?? []) if (t.kind === "call") {
      sends.push(t.operation);
      commands.push({ kind: t.operation, payload: t.subject, local: true });
    }
    const handled = !!event && Object.hasOwn(p.machine.source.states[state].on, event.kind);
    snapshots.push({ from: state ?? null, event, handled, entered: decision.entered, next: decision.nextState, sends,
      alarms: decision.timers.map(t => t.name), requests: commands.slice(offset) });
    const selected = event?.attemptId && old?.pending.findIndex(c=>c.attemptId===event.attemptId);
    path.push({ start: !event, ...(selected!==undefined && { selected,entered:decision.entered }), event: event?.kind ?? "Init", state: decision.nextState.tag,
      replyBits: event?.kind.includes("::") ? saved(event.payload) : undefined,
      bits: saved(decision.nextState.value), replay: !!event && event !== input.event, deferred: !!decision.deferred, sends: sends.sort() });
  }, site && markRead(site));
  // Count handled replies, excluding ignored inputs. A real attempt is
  // looked up before retirement, independently of the field-flow pass.
  let received;
  const e = input.event;
  if (e?.kind.includes("::") && Object.hasOwn(p.machine.source.states[old.state.tag].on, e.kind)) {
    const local = e.kind === p.machine.local?.reply;
    const cmd = local ? old.waiting : old.pending.find(c => c.attemptId === e.attemptId);
    requireThat(cmd && e.kind.split("::")[0] === (local ? cmd.operation : cmd.kind), "Missing issuing command");
    received = { reply: e.kind, receivedIn: old.state.tag, payload: e.payload, local,
      issued: local ? cmd.subject : cmd.payload };
  }
  return { ...result, init: input.init, previous: old?.state, path, snapshots, commands, received };
}

function match(g, prior, result, edgeIds, audit, requests, trace, stats) {
  let at = prior;
  for (const [i, taken] of result.path.entries()) {
    const next = follow(g, at, taken, edgeIds);
    if (!next.length) return { miss: { before: at, taken, reason: "No matching step" } };
    const payload = result.snapshots[i].next.value;
    const numbers = counterStep(g, next, taken, payload, stats);
    if (numbers.miss) return numbers;
    const saved = slotStep(g, numbers.vertices, taken, payload, stats);
    if (saved.miss) return saved;
    at = saved.vertices;
  }
  const { waiting, pending, deferred, state } = result.frame;
  const expected = { state: state.tag, pending: pending.map(c => c.kind), deferred: deferred.map(e => e.kind) };
  if (waiting) expected.pending.push(waiting.operation);
  expected.pending.sort();
  const vertices = at.filter(i => {
    const v = g.vertices[i];
    return !v.replay && v.tag === state.tag && eq(v.pending, expected.pending) && eq(v.deferred, expected.deferred);
  });
  if (!vertices.length) return { miss: { before: at, expected, reason: "No matching committed snapshot" } };
  const checked = publicStep(g, vertices, result, stats);
  if (checked.miss) return checked;
  return { ...checked, ...audit(result, requests, trace, stats) };
}

async function reproduce(compiler, file, digest, g, trace, expected, audit) {
  const p = await program(compiler, file, false);
  requireThat(digest === p.info.digest, "Source changed during the comparison");
  let frame, vertices = [], requests;
  for (const [i, input] of trace.entries()) {
    const step = detail(p, frame, input);
    requireThat(step.frame, "Input no longer accepted");
    const result = match(g, vertices, step, new Set(), audit, requests, trace.slice(0, i + 1), { commands: 0, values: 0, copies: 0, answers: 0 });
    if (result.miss) {
      requireThat(i === trace.length - 1 && same(expected, result.miss), "Model disagreement changed during replay");
      return { ...result.miss, trace, replayed: true };
    }
    requests = result.requests;
    frame = step.frame;
    vertices = result.vertices;
  }
  throw Error("Model disagreement did not reproduce");
}

async function confirmFailure(compiler, file, digest, failure) {
  const p = await program(compiler, file, false);
  requireThat(digest === p.info.digest, "Source changed while reproducing an evaluation failure");
  let frame;
  for (const [i, input] of failure.trace.entries()) {
    const site = {};
    try {
      frame = detail(p, frame, input, site).frame;
      requireThat(frame, "Input no longer accepted");
    } catch (error) {
      requireThat(i === failure.trace.length - 1 && error.name === failure.error && error.message === failure.message &&
        failure.view === site.view, "Evaluation failure changed on replay");
      failure.replayed = true;
      return;
    }
  }
  throw Error("The evaluation failure did not reproduce");
}

async function search(compiler, file, g, report, bounds, audit, exchanges, induction, out, answers, source, events) {
  const p = await program(compiler, file);
  const pair = [p];
  report.program = p.info;
  const dispatch = writeDispatch(p);
  if (dispatch) report.writeDispatch = dispatch;
  // A reply can be checked separately even if the ordinary handler never
  // reads its payload. Keep the owner declarations out of the model.
  report.separateReplyRules = describe(p.machine.protocol).replyRules;
  if (induction?.digest || induction?.status === "proved")
    requireThat(induction.digest === p.info.digest, "Program changed since source induction");
  if (induction?.status === "proved") report.liveWork = liveWork(compiler,p,out);
  const restarts = restartReads(p);
  const waits = callerExits(p,report.liveWork);
  const e = report.explored;
  const truncation = new Set(), seen = new Set(), visited = new Set(), matched = new Set();
  const terminals = new Set(g.vertices.map(v => v.tag).filter(v => p.machine.terminalTags.has(v)));
  const reached = new Set();
  // A vertex matched after a caller input or a reply is not evidence
  // that it matched Init. Distinct starts can share a state tag.
  const initialVertices = new Set();
  const initialStates = () => new Set([...initialVertices].map(i=>g.vertices[i].tag));
  const tickets = ticketAnswers(g.answers.names);
  report.viewCompletion = viewCompletion(p,source);
  if (report.viewCompletion)
    report.viewCompletion.fresh = freshCompletion(compiler,file,p,source.projection,report.viewCompletion,out);
  const ambiguity = ambiguitySearch(p,report.viewCompletion);
  const failures=[];
  function exercise({ frames, vertices = [], requests, trace }, input, prefix, execute = f => f()) {
    const [frame] = frames;
    e.tried++;
    let step;
    const site = {};
    try {
      step = execute(() => detail(p, frame, input, site));
    } catch (error) {
      if (!(error instanceof ArithmeticError || error instanceof ProtocolError || error instanceof RefinementError)) throw error;
      e.failed++;
      const failure={ trace:prefix,error:error.name,message:error.message,...site };
      report.firstFailure??=failure;
      if (p.info.ignoredEnforcements && failures.length<failureLimits.histories) failures.push(failure);
      return { blocked: true };
    }
    if (!step.frame) { e.invalid++; return { blocked: true }; }
    const result = match(g, vertices, step, matched, audit, requests, prefix, e);
    if (result.miss) return { change: result.miss };
    if (step.commands.length || step.observation.done || step.received) exchanges?.observe(step, prefix);
    waits?.observe(frame,step.frame,prefix);
    restarts?.observe(frame,step.frame,prefix);
    e.starts += Number(!frame);
    e.decisions += step.path.length;
    e.depth = Math.max(e.depth, trace.length);
    for (const i of result.vertices) visited.add(i);
    if (!frame) for (const i of result.vertices) initialVertices.add(i);
    if (step.observation.done) {
      reached.add(step.frame.state.tag);
      tickets?.observe(step.observation.views, prefix);
      ambiguity?.observe(step,prefix);
    }
    return { frames: [step.frame], vertices: result.vertices, requests: result.requests, done: step.observation.done };
  }

  // Visit one representative of a new set of graph vertices before
  // exhausting all possible payload variations of a shorter prefix.
  const preferred = [{ frames: [], trace: [] }], more = [];
  const groups = new Set();
  let first = 0, later = 0;
  outer: while (first < preferred.length || later < more.length) {
    const row = first < preferred.length ? preferred[first++] : more[later++];
    const { frames, trace } = row;
    const seeds = frames.length ? actions(pair, frames, bounds, truncation) : starts(pair, bounds);
    const inputs = replyCombinations(seeds, kind => g.replyFields.get(kind));
    for (const { input, execute } of candidates(pair, inputs, bounds.probes)) {
      if (e.tried >= bounds.limit) { truncation.add("limit"); break outer; }
      const prefix = [...trace, input];
      const result = exercise(row, input, prefix, execute);
      if (result.change) {
        report.disagreement = await reproduce(compiler, file, p.info.digest, g, prefix, result.change, audit);
        break outer;
      }
      if (result.blocked || result.done) continue;
      const key = JSON.stringify([result.frames[0], result.vertices]);
      if (seen.has(key)) continue;
      seen.add(key);
      if (trace.length >= bounds.depth) { truncation.add("depth"); continue; }
      const group = result.vertices.join(",");
      const queue = groups.has(group) ? more : preferred;
      groups.add(group);
      queue.push({ ...result, trace: prefix });
    }
  }
  if (!report.disagreement && e.tried < bounds.limit) {
    const extra = callerCombinations(pair, bounds, bounds.limit - e.tried, exercise);
    if (extra) {
      e.combinations = extra.summary;
      for (const gap of extra.summary.gaps) truncation.add(gap === "limit" ? gap : "combinations." + gap);
      if (extra.change) {
        report.disagreement = await reproduce(compiler, file, p.info.digest, g, extra.trace, extra.change, audit);
      }
    }
  }
  // The solver found these inputs and a separate, guarded SQLite run
  // committed them. Start over in the graph comparison. Never import a
  // state, assumed match, solver assignment or claimed coverage.
  if (!report.disagreement && answers?.status==="analyzed" && answers.traces?.length) {
    requireThat(answers.digest===p.info.digest,"Reply samples belong to another build");
    const before = new Set(reached);
    const paths = answers.traces.filter(t=>!t.recovery);
    const extra = e.replyPaths = { available:paths.length, completed:0, attempts:0, skipped:0 };
    const spent = [0,0];
    for (const {trace,alarms,additional} of paths) {
      const budget = Number(!!additional);
      if (trace.length>bounds.depth+1 || spent[budget]+trace.length>(bounds.replySteps??0) ||
          trace.some(x=>(x.event?.timerId!==undefined && !alarms) || x.atMs>bounds.elapsedMs)) {
        extra.skipped++;
        continue;
      }
      let row = { frames:[],trace:[] };
      for (let [i,input] of trace.entries()) {
        if (input.event?.timerId!==undefined) {
          const [clock,other] = alarms.filter(a=>a.step===i);
          const timer = row.frames[0]?.timers[clock?.active-1];
          requireThat(clock && !other && clock.stored===input.event.timerId && Number.isSafeInteger(clock.active) &&
            timer && timer.name===input.event.kind && timer.due===input.event.payload.at && timer.due<=input.atMs,
            "Replayed timer differs from the active alarm");
          input = {...input,event:{...input.event,timerId:clock.active}};
        }
        const prefix = [...row.trace,input];
        extra.attempts++;
        spent[budget]++;
        const result = exercise(row,input,prefix);
        if (result.change) {
          report.disagreement = await reproduce(compiler,file,p.info.digest,g,prefix,result.change,audit);
          break;
        }
        if (result.blocked) break;
        row = { ...result,trace:prefix };
        if (row.done) break;
      }
      if (report.disagreement) break;
      if (row.trace.length===trace.length) extra.completed++;
    }
    extra.additionalEndings = [...reached].filter(x=>!before.has(x)).sort();
  }
  if (!report.disagreement && events) {
    // Keep accepting an event report directly. Replay starts last so
    // they cannot take credit for coverage from the existing searches.
    const checks=[
      ["eventPaths",checkEventPaths,events.eventRules??events],
      ["startPaths",checkStartPaths,events.startRules],
    ];
    for (const [key,check,rules] of checks) {
      const before=new Set(reached), count=e.decisions;
      const initial=initialVertices.size, tags=initialStates();
      const added=check(p,rules,bounds,exercise);
      if (!added) continue;
      e[key]={...added.extra,decisions:e.decisions-count,
        additionalEndings:[...reached].filter(x=>!before.has(x)).sort()};
      if (key==="startPaths") {
        e.startPaths.additionalInitialVertices=initialVertices.size-initial;
        e.startPaths.additionalInitialStates=[...initialStates()].filter(x=>!tags.has(x)).sort();
      }
      if (added.change) {
        report.disagreement=await reproduce(compiler,file,p.info.digest,g,added.trace,added.change,audit);
        break;
      }
    }
  }
  report.terminalCoverage = {
    reached: [...reached].sort(),
    modeledOnly: [...terminals].filter(tag => !reached.has(tag)).sort(),
  };
  report.publicCoverage = publicCoverage(g, visited, p.views);
  e.possibleVertices = visited.size;
  e.possibleInitialVertices = initialVertices.size;
  e.possibleEdges = matched.size;
  report.truncated = [...truncation];
  if (report.disagreement) return "disagreement";
  if (report.firstFailure) {
    await confirmFailure(compiler, file, p.info.digest, report.firstFailure);
    report.withGuards=await checkFailures(compiler,file,p.info,failures,e.failed);
    return "failed";
  }
  requireThat(e.starts, "No accepted start");
  if (waits) {
    const exits = await waits.check(compiler,file,out);
    report.liveWork.callerExits = exits;
    if (exits.status==="disagreement") {
      report.disagreement=exits.disagreement;
      return "disagreement";
    }
  }
  if (ambiguity) {
    report.viewAmbiguity = await ambiguity.replay(compiler,file,source.projection,out);
    if (report.viewAmbiguity?.disagreement) {
      report.disagreement=report.viewAmbiguity.disagreement;
      return "disagreement";
    }
  }
  if (tickets) report.ticketAnswers = await tickets.replay(compiler, file, p.info.digest, bounds);
  if (restarts) {
    report.restartReads = await restarts.check(compiler,file);
    if (report.restartReads?.disagreement) {
      report.disagreement = report.restartReads.disagreement;
      return "disagreement";
    }
  }
  if (g.replyFields.size) report.replyDecisions = replyDecisions(compiler,file,p,g,out);
  return "sampled";
}

export async function crosscheck(compiler, file, dir, bounds = defaults, induction, out, observeWrite, answers, control, events) {
  const report = {
    status: "unverified", bounds,
    explored: { tried: 0, invalid: 0, failed: 0, starts: 0, decisions: 0, depth: 0, commands: 0, values: 0, copies: 0, answers: 0 },
    scope: "Finite fresh executions with hypothetical typed inputs. Match state tags, known saved Booleans, counter buckets, inline enum tags, optional handle presence, selected reply fields, projected public answers on committed snapshots, event order, queued operations, pending routes and deferred names. Check request limits, stable fields, copy origins (including direct reads by public views) and any supplied induction results along these prefixes. Owner rules omitted on both sides.",
    limits: "No comparison of exact time, delivery, writes at the recipient or general value equivalence. A sample may miss a translation error.",
  };
  try {
    const input = readArchive(dir, limits);
    const g = graph(input, limits);
    if (control?.status==="proved") {
      try { report.ordered = compareOrdered(g,control); }
      catch (error) {
        return {...report,status:"disagreement",disagreement:{check:"ordered writes",reason:error.message}};
      }
    }
    report.model = { hashes: input.hashes, states: g.vertices.length, edges: g.edges.length };
    const exchanges = authorityPairs(input.report);
    const joins = textAssemblies(input.report);
    const requests = auditFacts(input.report);
    const copies = publicCopies(input.report.projection);
    const invariants = invariantAudit(induction, report.explored);
    const inputs = stateInputs(induction);
    const audit = (step, previous, trace, stats) => {
      const result = requests(step, previous, trace, stats);
      if (result.miss) return result;
      const miss = copies(step, stats) ?? checkCompletion(report.viewCompletion,step);
      if (miss) return { miss };
      if (!invariants) return result;
      const absent = missingWork(report.liveWork,step,stats);
      if (absent) return { miss:absent };
      const check = invariants(step, previous);
      if (check.miss) return check;
      inputs?.observe(step,trace);
      result.requests.counts = check.counts;
      if (check.limitInputs) result.requests.limitInputs = check.limitInputs;
      return result;
    };
    const matches = matchingExamples(input.report);
    const collect = { observe(step, prefix) {
      if (step.commands.length) {
        exchanges?.observe(step, prefix);
        joins?.observe(step, prefix);
        observeWrite?.(step, prefix);
      }
      matches?.observe(step, prefix);
    } };
    report.status = await search(compiler, file, g, report, bounds, audit, collect, induction, out, answers, input.report, events);
    if (report.disagreement?.check === "live work" && report.liveWork) report.liveWork.status = "contradicted";
    if (report.status === "sampled" && matches) report.matchingExamples = await matches.replay(compiler,file,report.program.digest);
    if (report.status === "sampled" && inputs) {
      const evidence = await inputs.replay(compiler,file);
      if (evidence?.disagreement) {
        report.disagreement = evidence.disagreement;
        report.status = "disagreement";
      } else if (evidence?.skipped) report.stateInputGap = evidence.skipped;
      else if (evidence) report.stateInputs = evidence;
    }
    if (report.status === "sampled" && joins) report.textAssemblies = await joins.replay(compiler, file, report.program.digest);
    if (report.status === "sampled" && exchanges) {
      report.authorityPairs = await exchanges.replay(compiler, file, report.program.digest, bounds);
    }
  } catch (error) { report.error = error.message; }
  return report;
}
