// A timeout is not an ordinary answer. Can a fresh run reach one
// outstanding request whose full timeout restores the same work?
import { ContractError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { and } from "./induction-logic.mjs";
import { timeoutIteration } from "./iteration.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { repetitionImage } from "./recurrence-store.mjs";
import { Unsupported } from "./recover-local.mjs";
import { checkCommands, RequestMismatch } from "./replay-commands.mjs";
import { beforeHandoff } from "./scripted-peer.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { prefixLimits, proposals } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { ...prefixLimits, decisions:512, stores:16 };
const id = "sample";

// The same label on a stay is insufficient. Do not drop IDs inside
// user data, a deadline, unhandled work or the local caller queue.
function single(f,operation) {
  const [c] = f.pending;
  return !f.timers.length && !f.deferred.length && !f.waiting && f.pending.length === 1 &&
    c.kind === operation && c.safeUntilMs == null && c.attemptId + 1 === f.next;
}

function repeated(before,after,operation) {
  const [cmd] = before.pending;
  return single(after,operation) && same(before.context,after.context) && same(before.state,after.state) &&
    after.next === before.next + 1 && same(after.pending,[{ ...cmd,attemptId:before.next }]) &&
    after.now === before.now + cmd.timeoutMs;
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
  if (last && (!same(last.live,live) || history.length !== last.history.length+1 ||
      history.at(-1).attempt_id !== last.report.attemptId || !same(history.slice(0,-1),last.history)))
    throw new RequestMismatch("Expected unchanged live rows and one more settlement");
  return { live,history,report:{ atMs:now,...counters,settled:history.length,digest:hash(JSON.stringify(live)) } };
}

async function replay(p,path) {
  return scriptedRun(p,async run => {
    const trace = [], boundaries = [], issued = [], emits = [];
    let previous;
    for (const [i,step] of path.entries()) {
      const prior = run.emits.length;
      const actual = await commitStep(run,step);
      const rows = checkCommands(run,issued,step);
      trace.push({ atMs:step.input.atMs,...actual,state:run.state().tag });
      if (i < path.length-3) continue;
      previous = boundary(run,rows,step.frame,!!p.machine.local,previous);
      const next = previous.report;
      const last = boundaries.at(-1);
      if (last) {
        const call = run.calls.at(-1);
        emits.push(run.emits.slice(prior));
        if (call?.attemptId !== last.attemptId || call.atMs !== last.atMs ||
            next.atMs - call.atMs !== call.timeoutMs || next.version !== last.version + 1)
          throw new RequestMismatch("Different timeout handoff, duration or revision");
      }
      boundaries.push(next);
    }
    return { trace,boundaries,emits };
  });
}

function goals(plan,rows) {
  const targets = [];
  for (const h of plan.handlers) {
    if (!h.event?.endsWith("::TimedOut")) continue;
    const operation = h.event.split("::")[0];
    let row;
    for (const r of h.routes) {
      if (r.to !== h.from) continue;
      for (const s of r.sends) if (s.operation === operation) {
        if (!row) {
          row = { from:h.from,operation,status:"open" };
          rows.push(row);
        }
        targets.push({ h,goal:and([r.when,s.when]),target:row });
      }
    }
  }
  return targets;
}

export async function timeoutLoops(compiler,file,digest) {
  const gaps = new Set();
  const result = { status:"unverified",bounds,rows:[],
    scope:"One reachable saved state, fixed context and a single remote request. Each full timeout consumes one request and queues an identical replacement with a fresh ID. No active timer, cutoff, queued input, local handoff or other delivery.",
    limits:"Conditional on repeated timeouts, successful commits and any emitted actions returning. The decision law trusts checked lowering and pure functions. Clock, ID and storage limits apply to the runner. No promise about external effects or a physically infinite execution. A service fairness assumption may exclude this pattern.",
    explored:{ paths:0,satisfiable:0,assignments:0,decisions:0,stores:0 } };
  try {
    const plan = inductionPlan(compiler,file,digest);
    const targets = goals(plan,result.rows);
    if (!targets.length) return;
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest === plan.digest,"Program changed during timeout analysis");
    result.digest = plan.digest;
    if (p.machine.local?.role === "writer") return { ...result,status:"unsupported",reason:"Needs an assigned caller queue" };
    const x = result.explored;
    const full = () => result.disagreement || x.decisions >= bounds.decisions || x.stores >= bounds.stores;
    const tried = new Set();
    let fresh;
    function take(frame,input) {
      if (!valid(p,input) || !Number.isSafeInteger(input.atMs) || input.atMs > bounds.elapsedMs) return;
      x.decisions++;
      try {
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
      for (const input of inputsFor(p,step,frame,gaps)) {
        if (full() || row.sample || x.decisions >= limit) return;
        const next = take(frame,input);
        if (!next) continue;
        if (!last) {
          if (next.frame.state.tag === step.to) await visit(row,steps,next.frame,[...path,next],limit);
          continue;
        }
        if (!repeated(frame,next.frame,row.operation) || full()) continue;
        const [again] = inputsFor(p,step,next.frame,gaps);
        if (!again) continue;
        const second = take(next.frame,again);
        if (!second || !repeated(next.frame,second.frame,row.operation)) continue;
        const token = JSON.stringify([row.operation,path.map(s => s.input)]);
        if (tried.has(token)) continue;
        tried.add(token);
        fresh ??= await beforeHandoff(compiler,file,await program(compiler,file,p));
        if (fresh.info.local) result.local = fresh.info.local;
        x.stores++;
        try {
          row.sample = await replay(fresh,[...path,next,second]);
          const [firstEmits,secondEmits] = row.sample.emits;
          const checked = timeoutIteration(compiler,fresh,frame,firstEmits);
          requireThat(same(firstEmits,secondEmits),"The two timeout decisions emitted different actions");
          Object.assign(row,checked);
          row.status = "proved";
        } catch (e) {
          if (e instanceof RequestMismatch || (row.sample && !(e instanceof Unsupported)))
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
  } catch (e) { result.error = e.message.slice(0,240); }
  return { ...result,gaps:[...gaps] };
}

export function printTimeoutLoops(result,log = console.log) {
  if (!result) return;
  if (result.status !== "analyzed") {
    log("  Timeout repetition " + result.status + ".",result.error ?? result.disagreement?.error ?? result.reason ?? "");
    return;
  }
  const examples = result.rows.filter(r => r.sample).slice(0,3);
  for (const row of examples) {
    const [a,b,c] = row.sample.boundaries;
    log("  " + row.from + " · " + row.operation + " timed out twice. SQLite queued the same " +
      "request on attempts " + [a,b,c].map(t => t.attemptId).join(", ") + " at " +
      [a,b,c].map(t => t.atMs).join(", ") + " ms.");
    if (row.status === "proved") log("    L" + row.line + " restarts the same wait after each " + (b.atMs-a.atMs) +
      " ms timeout, while no other input arrives and commits keep succeeding.");
    else log("    Further repetition is open. " + row.reason + ".");
  }
  if (examples.some(r => r.status === "proved"))
    log("    This assumes repeated timeouts, available clock and ID range, and returning emit handlers. An answer may end the wait.");
}
