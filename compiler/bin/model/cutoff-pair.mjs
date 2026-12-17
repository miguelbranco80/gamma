// Compare conditional bounds even when another edit was found first.
// A larger bound alone is never an observed release difference.
import { enforcedProgram } from "./compare-rules.mjs";
import { cutoffTrial,linkedTrial } from "./cutoff-trial.mjs";
import { timedCounts } from "./elapsed-counts.mjs";
import { inductionPlan } from "./induction.mjs";
import { visibleBounds } from "./issue-text.mjs";
import { requireThat,same } from "./load.mjs";
import { RequestMismatch } from "./replay-commands.mjs";
import { program } from "./upgrade-store.mjs";

const sides = ["previous","current"];
const bounds = {pumps:24,schedules:2};
function limits(e,side,operation) {
  const report = e[side+"Cutoffs"], facts = e[side+"Induction"], runs = e[side+"Executions"];
  const digest = report?.program?.digest;
  if (!digest || !Array.isArray(facts?.requests) || facts.status!=="proved" || facts.digest!==digest || runs?.status!=="sampled" ||
      runs.program?.digest!==digest) return;
  if (![report.windows,report.eligible,report.elapsed].every(x=>Array.isArray(x?.rows))) return;
  const [q] = visibleBounds(report,facts,"elapsed",operation);
  const [a] = visibleBounds(report,facts,"eligible",operation);
  const w = report.windows?.rows.find(r=>r.operation===operation);
  const launch = report.traces?.[w?.example?.trace];
  if (!q || !a || q.spacingMs!==a.spacingMs || q.windowProof!==a.windowProof ||
      launch?.length!==1 || !launch[0].init || launch[0].atMs!==w.example.atMs ||
      !q.checks?.length || !q.checks.every(c=>report.proof?.expected?.[c.check+2]==="unsat" &&
        c.inclusive===(report.proof.expected[c.check+1]!=="unsat"))) return;
  const {offsetMs,spacingMs,inclusive,windowProof} = q;
  return {operation,digest,offsetMs,spacingMs,inclusive,windowProof,queueProof:report.elapsed.queueProof,
    queued:q.upperBound,eligible:a.upperBound,start:launch[0]};
}

function target(e) {
  if (e.compatibility?.status!=="compatible") return;
  for (const {operation} of e.currentCutoffs?.elapsed?.rows ?? []) {
    const [old,next] = sides.map(side=>limits(e,side,operation));
    if (old && next && same(old.start,next.start) && (old.inclusive!==next.inclusive ||
        old.spacingMs!==next.spacingMs || old.offsetMs!==next.offsetMs)) return [old,next];
  }
}

// Include due dates from both releases. A delayed second pump can expose
// a tie even when the earliest possible retries miss the exact millisecond.
function* schedules([a,b]) {
  const start = a.start.atMs, times = new Set([start]);
  for (const {spacingMs,offsetMs} of [a,b]) {
    requireThat(Number.isSafeInteger(start+offsetMs),"Clock overflow in timed comparison");
    for (let i=1;i<bounds.pumps && i*spacingMs<=offsetMs;i++) times.add(start+i*spacingMs);
  }
  const prompt = [...times].sort((a,b)=>a-b).slice(0,bounds.pumps);
  yield prompt;
  const late = [start,start+Math.min(a.offsetMs,b.offsetMs)];
  if (!same(prompt,late)) yield late;
}

function different({before,after}) {
  return before.requests.length!==after.requests.length || before.calls.length!==after.calls.length;
}

export async function cutoffPair(compiler,files,e) {
  const limits = target(e);
  if (!limits) return;
  const result = {status:"unverified",bounds,limits,trials:[],gaps:[],
    scope:"Upper bounds per fresh instance with nondecreasing clocks through dispatch and no early timers. " +
      "A confirmed difference compares the same launch and pump times in two SQLite stores. " +
      "Every test adapter call immediately returns the TimedOut tag. No timeout delay, recipient effects or recovery modeled."};
  try {
    const programs = [];
    for (const [i,side] of sides.entries()) {
      const file = files[i], report = e[side+"Cutoffs"];
      const p = await enforcedProgram(compiler,file,await program(compiler,file));
      const plan = inductionPlan(compiler,file,limits[i].digest);
      const counts = timedCounts(plan,p,report);
      requireThat(!p.machine.local && same(counts.elapsed,report.elapsed) && same(counts.eligible,report.eligible),
        "Timed counts could not be reproduced for "+side);
      programs.push(p);
    }
    requireThat(programs[0].machine.name===programs[1].machine.name && programs[0].key===programs[1].key,
      "Different launch interfaces");
    const start = limits[0].start;
    for (const pumps of schedules(limits)) {
      try {
        const before = await cutoffTrial(programs[0],start,pumps,limits[0]);
        const after = await cutoffTrial(programs[1],start,pumps,limits[1]);
        result.trials.push({pumps,before,after});
        if (different(result.trials.at(-1))) return {...result,status:"changed"};
      } catch (error) {
        if (error instanceof RequestMismatch) throw error;
        result.gaps.push(error.message.slice(0,150));
      }
    }
    result.status = result.trials.length ? "sampled" : "no-replay";
  } catch (error) {
    if (error instanceof RequestMismatch) result.status = "disagreement";
    result.error = error.message.slice(0,180);
  }
  return result;
}

// Only suppress the raw pending[0] diff for the very request shown here.
// Keep unrelated edits in view even if they came before the retry.
function explains(change,{before,after}) {
  if (change?.path!=="pending[0]") return;
  const added = change.before?.absent;
  const [less,more] = added ? [before,after] : [after,before];
  const {atMs,reply,status,claimGen,...request} = more.requests.at(-1);
  const modelTrace = less.trace.map(x=>x.event?.timerId ? {...x,event:{...x.event,timerId:1}} : x);
  if (more.requests.length===less.requests.length+1 && same(request,added?change.after:change.before) &&
      same(modelTrace,change.trace) && same(more.trace.slice(0,-1),less.trace)) return change;
}

export function cutoffSummary(e,when) {
  const r = e.cutoffPair;
  if (!["changed","sampled","no-replay"].includes(r?.status) || !r.limits || !same(r.limits,target(e))) return;
  const [old,next] = r.limits;
  const first = old.operation+" · Proved upper bounds per fresh run · queued "+old.queued+" → "+next.queued+
    ", eligible for handoff "+old.eligible+" → "+next.eligible+".";
  if (first.length>126) return;
  const lines = [first,"Assumes clocks never go back, including at dispatch, and timers never fire early."];
  if (r.status!=="changed") {
    lines.push(r.status==="no-replay" ? "No paired SQLite run completed." :
      "No difference in these counts confirmed in SQLite with immediate TimedOut replies.");
    return {lines};
  }
  const trial = r.trials?.at(-1);
  if (!trial) return;
  const {pumps,before,after} = trial;
  if (![...schedules(r.limits)].some(x=>same(x,pumps)) ||
      !linkedTrial(before,pumps,old) || !linkedTrial(after,pumps,next) || !different(trial)) return;
  const times = pumps.join(", ");
  const schedule = times.length<=43 ? "pumps at "+times+" ms" : "same "+pumps.length+" pump times";
  lines.push("SQLite · "+schedule+". The test adapter returned TimedOut immediately.");
  lines.push("Queued "+before.requests.length+" → "+after.requests.length+
    ". Adapter calls "+before.calls.length+" → "+after.calls.length+".");
  for (const [run,label] of [[before,"Previous"],[after,"Candidate"]]) {
    const expired = run.requests.find(c=>c.reply==="expiry");
    if (expired) {
      const text = label+" #"+expired.attemptId+" expired at its "+when(expired.safeUntilMs)+" cutoff before handoff.";
      if (lines.at(-1).length+text.length<126) lines.push(lines.pop()+" "+text);
      else lines.push(text);
    }
  }
  return {lines,explained:explains(e.search?.change,trial)};
}
