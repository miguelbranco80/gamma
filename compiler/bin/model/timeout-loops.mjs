// A timeout is not an ordinary answer. Can a fresh run reach one
// outstanding request whose full timeout restores the same work?
import { ContractError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { and } from "./induction-logic.mjs";
import { maxTimeoutPeriod, timeoutIteration } from "./iteration.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { writerStart } from "./recurrence.mjs";
import { repetitionImage, replay as replayAssigned } from "./recurrence-store.mjs";
import { Unsupported } from "./recover-local.mjs";
import { checkCommands, RequestMismatch } from "./replay-commands.mjs";
import { beforeHandoff } from "./scripted-peer.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { prefixLimits, proposals } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { ...prefixLimits, decisions:512, stores:16, period:maxTimeoutPeriod };
const id = "sample";

// The same label on a stay is insufficient. Do not drop IDs inside
// user data, a deadline, unhandled work or the local caller queue.
function single(f,operation) {
  const [c] = f.pending;
  return !f.timers.length && !f.deferred.length && !f.waiting && f.pending.length === 1 &&
    (!operation || c.kind === operation) && c.safeUntilMs == null && c.attemptId + 1 === f.next;
}

function repeated(before,after) {
  return same(before.context,after.context) && same(before.state,after.state) &&
    same(after.pending,[{ ...before.pending[0],attemptId:after.next-1 }]);
}

// No repeated labels or solver values determine the period. Follow
// actual timeouts until the starting live image returns, then require
// every intermediate phase to agree on the next lap as well.
function repeat(start,first,take,laps) {
  const turns = [];
  let frame = start, period;
  for (let i=0; i < (period ? laps*period : bounds.period); i++) {
    const [{ kind,attemptId,timeoutMs }] = frame.pending;
    const atMs = frame.now+timeoutMs;
    const next = i===0 ? first : take(frame,{ atMs,event:{ kind:kind+"::TimedOut",attemptId,claimGen:1 } });
    if (!next || !single(next.frame) || next.frame.next !== frame.next+1 || next.frame.now !== atMs) return;
    frame = next.frame;
    if (period && !repeated(turns[i-period].frame,frame)) return;
    if (!period && repeated(start,frame)) period = i+1;
    turns.push(next);
  }
  if (period) return { period,turns };
}

function boundary(run,rows,frame,paired,last) {
  const { db } = run.store;
  const { live:{ now,...live }, counters, history } = repetitionImage(db,id,frame.now,paired);
  const active = rows.filter(r => ["Pending","Dispatched"].includes(r.status));
  if (!same(run.state(),frame.state) || !same(run.store.getContext(id),frame.context) ||
      active.length !== 1 || active[0].status !== "Pending" || counters.attemptId !== frame.pending[0].attemptId ||
      counters.next !== frame.next || run.store.findDueTimers(id,Number.MAX_SAFE_INTEGER).length ||
      live.deferred_inbox.length || live.local_calls?.length)
    throw new RequestMismatch("SQLite changed the live timeout configuration");
  if (last && (history.length !== last.history.length+1 ||
      history.at(-1).attempt_id !== last.report.attemptId || !same(history.slice(0,-1),last.history)))
    throw new RequestMismatch("Expected unchanged live rows and one more settlement");
  return { live,history,report:{ atMs:now,...counters,settled:history.length,digest:hash(JSON.stringify(live)) } };
}

async function replay(p,path,period) {
  return scriptedRun(p,async run => {
    const trace = [], boundaries = [], issued = [], emits = [], images = [];
    for (const [i,step] of path.entries()) {
      const prior = run.emits.length;
      const actual = await commitStep(run,step);
      const rows = checkCommands(run,issued,step);
      trace.push({ atMs:step.input.atMs,...actual,state:run.state().tag });
      if (i < path.length-2*period-1) continue;
      const priorImage = images.at(-1);
      const image = boundary(run,rows,step.frame,!!p.machine.local,priorImage);
      if (images.length >= period && !same(images.at(-period).live,image.live))
        throw new RequestMismatch("Different live rows at the same point in two timeout cycles");
      const next = image.report;
      const last = priorImage?.report;
      if (last) {
        const call = run.calls.at(-1);
        emits.push(run.emits.slice(prior));
        if (call?.attemptId !== last.attemptId || call.atMs !== last.atMs ||
            next.atMs - call.atMs !== call.timeoutMs || next.version !== last.version + 1)
          throw new RequestMismatch("Different timeout handoff, duration or revision");
      }
      if (images.length%period===0) boundaries.push(next);
      images.push(image);
    }
    return { trace,boundaries,emits,period };
  });
}

// Exclude one-way paths into a retry. A state/operation cycle is only a
// search hint. Its guards, payloads and even its length might be wrong.
function goals(plan,rows) {
  const edges = [], targets = [], groups = new Map();
  for (const h of plan.handlers) {
    if (!h.event?.endsWith("::TimedOut")) continue;
    const operation = h.event.split("::")[0];
    for (const r of h.routes) for (const s of r.sends)
      edges.push({ h,operation,from:h.from+" "+operation,to:r.to+" "+s.operation,goal:and([r.when,s.when]),cutoff:s.safeUntil });
  }
  // Preserve all direct questions, including unsupported cutoffs. Never
  // extend through a command known to have an absolute dispatch cutoff.
  const outgoing = Map.groupBy(edges.filter(e=>!e.cutoff),e=>e.from);
  function returns(from,to) {
    const seen = new Set([from]);
    let wave = [from];
    for (let depth=1; depth<bounds.period && wave.length; depth++) {
      const next = [];
      for (const tag of wave) for (const edge of outgoing.get(tag) ?? []) {
        if (edge.to===to) return true;
        if (!seen.has(edge.to)) { seen.add(edge.to); next.push(edge.to); }
      }
      wave = next;
    }
    return false;
  }
  for (const { h,operation,from,to,goal,cutoff } of edges) {
    if (from!==to && (cutoff || !returns(to,from))) continue;
    if (!groups.has(from)) {
      const row = { from:h.from,operation,status:"open" };
      groups.set(from,row);
      rows.push(row);
    }
    targets.push({ h,goal,target:groups.get(from) });
  }
  return targets;
}

export async function timeoutLoops(compiler,file,digest) {
  const gaps = new Set();
  const result = { status:"unverified",bounds,rows:[],
    scope:"Each full timeout consumes the single request and queues one fresh request. A complete cycle restores the exact saved state, context and request except for the delivery ID. No active timer, cutoff, queued input, local handoff or other delivery.",
    limits:"Conditional on repeated timeouts, successful commits and any emitted actions returning. The decision law trusts checked lowering and pure functions. Clock, ID and storage limits apply to the runner. No promise about external effects or a physically infinite execution. A service fairness assumption may exclude this pattern.",
    explored:{ paths:0,satisfiable:0,assignments:0,decisions:0,stores:0 } };
  try {
    const plan = inductionPlan(compiler,file,digest);
    const targets = goals(plan,result.rows);
    if (!targets.length) return;
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest === plan.digest,"Program changed during timeout analysis");
    result.digest = plan.digest;
    const x = result.explored;
    const writer = p.machine.local?.role === "writer" && await writerStart(compiler,file,plan.digest);
    if (writer) {
      x.decisions += writer.tried;
      x.stores += writer.stores;
      result.local = writer.actual.local;
      result.assignment = "One real caller and one assigned item. Its caller stays waiting for this Writer throughout the cycle.";
      for (const gap of writer.gaps) gaps.add(gap);
    }
    const full = () => result.disagreement || x.decisions >= bounds.decisions || x.stores >= bounds.stores;
    const tried = new Set();
    let fresh = writer ? writer.actual.writer : undefined;
    function take(frame,input) {
      if (full() || !valid(p,input) || !Number.isSafeInteger(input.atMs) || input.atMs > bounds.elapsedMs) return;
      x.decisions++;
      try {
        if (writer) return frame ? writer.advanceWriter(frame,input) : writer.start;
        const step = decision(p,frame,input);
        if (step.frame && !step.frame.waiting) return { input,...step };
      } catch (e) {
        if (!(fault(e) || e instanceof ContractError)) throw e;
        gaps.add(e.name);
      }
    }
    async function visit(row,steps,frame,path,limit) {
      const step = steps[path.length];
      if ((frame?.state.tag ?? null) !== step.from) return;
      const last = path.length+1 === steps.length;
      if (last && !single(frame,row.operation)) return;
      const options = writer && !frame ? [writer.start.input] : inputsFor(p,step,frame,gaps);
      for (const input of options) {
        if (full() || row.sample || x.decisions >= limit) return;
        const next = take(frame,input);
        if (!next) continue;
        if (!last) {
          if (next.frame.state.tag === step.to) await visit(row,steps,next.frame,[...path,next],limit);
          continue;
        }
        // Firing a timer (or expiring a command) can hand a new send to
        // the adapter in the very same pump. An older sibling may also
        // have been claimed. The first such command is part of the
        // launch, not necessarily a Pending row like a fresh retry.
        const prior = path.at(-1);
        const event = prior.input.event;
        const settleFirst = !writer && (event?.timerId || event?.kind.endsWith("::Expired") ||
          !prior.queued.flat().some(c=>c.attemptId===frame.pending[0].attemptId));
        // When the launch may already have dispatched this request,
        // consume a complete lap. Compare two further laps at the same
        // phase and check *every* transition in all three on SQLite.
        const cycle = repeat(frame,next,(f,input) => x.decisions < limit && take(f,input),settleFirst ? 3 : 2);
        if (!cycle) continue;
        const { period,turns } = cycle;
        const prefix = settleFirst ? [...path,...turns.splice(0,period)] : path;
        const start = prefix.at(-1).frame;
        const token = JSON.stringify([row.operation,path.map(s => s.input)]);
        if (tried.has(token)) continue;
        tried.add(token);
        fresh ??= await beforeHandoff(compiler,file,await program(compiler,file,p));
        if (fresh.info.local) result.local = fresh.info.local;
        x.stores++;
        try {
          const route = [...prefix,...turns];
          row.sample = writer ? await replayAssigned(writer.actual,writer.prefix,{
            path:route,start:path.length-1,period,timeout:true,queue:writer.src.queue,
          }) : await replay(fresh,route,period);
          if (settleFirst) row.sample.initialTimeoutSteps = period;
          const frames = [start,...turns.slice(0,period-1).map(t=>t.frame)];
          const emits = row.sample.emits;
          const checked = timeoutIteration(compiler,fresh,frames,emits.slice(0,period),writer?.src?.queue);
          requireThat(same(emits.slice(0,period),emits.slice(period)),"Timeout cycles emitted different actions");
          Object.assign(row,checked);
          row.status = "proved";
        } catch (e) {
          if (e instanceof RequestMismatch || ((writer || row.sample) && !(e instanceof Unsupported)))
            result.disagreement = { operation:row.operation,error:e.message };
          else if (row.sample) row.reason = e.message;
          else gaps.add(e.message.slice(0,140));
        }
      }
    }
    for (const { steps,target } of proposals(plan,targets,result,gaps,bounds)) {
      if (!target.sample) await visit(target,steps,undefined,[],x.decisions+48);
      if (full() || result.rows.every(r => r.sample)) break;
    }
    if (!result.disagreement && result.rows.some(r => !r.sample)) gaps.add(full() ? "timeout search budget" : "no confirmed isolated repeat");
    result.status = result.disagreement ? "disagreement" : "analyzed";
  } catch (e) {
    if (e instanceof Unsupported) { result.status = "unsupported"; result.reason = e.message; }
    else result.error = e.message.slice(0,240);
  }
  return { ...result,gaps:[...gaps] };
}

export function printTimeoutLoops(result,log = console.log) {
  if (!result) return;
  if (result.status !== "analyzed") {
    log("  Timeout repetition " + result.status + ".",result.error ?? result.disagreement?.error ?? result.reason ?? "");
    return;
  }
  const examples = result.rows.filter(r => r.sample).slice(0,3);
  if (examples.length && result.assignment) log("  " + result.assignment);
  for (const row of examples) {
    const [a,b,c] = row.sample.boundaries;
    const { period } = row.sample;
    const observed = period === 1 ? "timed out twice" : "returned after " + period + " timeouts, twice";
    log("  " + row.from + " · " + row.operation + " " + observed + ". SQLite queued the same " +
      "request on attempts " + [a,b,c].map(t => t.attemptId).join(", ") + " at " +
      [a,b,c].map(t => t.atMs).join(", ") + " ms.");
    if (row.status === "proved") log("    L" + row.line + " restarts the same wait after each " + (b.atMs-a.atMs) +
      (period===1 ? " ms timeout" : " ms cycle") + ", while no other input arrives and commits keep succeeding.");
    else log("    Further repetition is open. " + row.reason + ".");
  }
  if (examples.some(r => r.status === "proved"))
    log("    This assumes repeated timeouts, available clock and ID range, and returning emit handlers. An answer may end the wait.");
}
