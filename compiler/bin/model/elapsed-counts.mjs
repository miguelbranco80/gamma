// A stable cutoff alone does not stop a decision from queuing expired work.
// Separate all queued attempts from attempts still eligible at queue time.
// Both need positive spacing. Neither credits any timeout latency.
import { methodOf, same } from "./load.mjs";

const positive = n=>Number.isSafeInteger(n) && n>0;

// An entry must arm this exact timer in the executable decisions. An
// earlier firing replayed from the FIFO could defeat that delay. Keep
// observed SQLite dates as a separate check when a trace has a firing.
function clocks(plan,m,traces) {
  const states = Object.entries(m.source.states);
  const alarms = new Map();
  for (const t of plan.timers) {
    const {state,event,delayMs} = t;
    if (!same(t,{state,event,delayMs}) || !positive(delayMs) || !m.inputs.timers.has(event) || m.inputs.events.has(event) ||
        plan.callers.includes(event) || states.some(([,s])=>s.defer.includes(event)) ||
        !same(states.filter(([,s])=>s.timer===event).map(([tag])=>tag),[state]) ||
        plan.timers.filter(d=>d.state===state || d.event===event).length!==1) continue;
    if (!plan.entryTimers?.some(a=>same(a,t))) continue;
    let observed = false;
    for (const [trace,steps] of traces.entries()) {
      if (!steps.some(x=>x.event?.kind===event)) continue;
      observed = true;
      const index = steps.findIndex(({event:e,atMs},i)=>i>0 && e?.kind===event && positive(e.timerId) &&
        e.payload?.at<=atMs && e.payload.at-steps[i-1].atMs===delayMs);
      if (index>=0) { alarms.set(state,{state,event,delayMs,trace,index,basis:"entry+SQLite"}); break; }
    }
    if (!observed) alarms.set(state,{state,event,delayMs,basis:"entry"});
  }
  return alarms;
}

// Check the solver's answer for every site of the method, across lanes.
// The comparison covers all routes of this handler including guarded sends.
function relation(report,site) {
  const [group,extra] = report.sends.filter(g=>g.state===site.state && g.event===site.event && g.operation===site.route);
  if (!group?.lines.includes(site.line) || extra) return;
  const field = group.relations[0], i = field.check;
  const preceding = report.sends.slice(0,report.sends.indexOf(group));
  if (field.left!=="now" || field.right!=="safe_until" || i!==3*preceding.flatMap(g=>g.relations).length) return;
  const answers = report.proof.expected.slice(i,i+3);
  if (answers.length!==3 || answers[2]!=="unsat" ||
      !same(field.possible,["before","at","after"].filter((_,j)=>answers[j]!=="unsat"))) return;
  return {...site,check:i,inclusive:answers[1]!=="unsat"};
}

// No cutoff, counters or feasibility search needed for this lower bound.
// The caller supplies checked decisions and confirmed SQLite input traces
// for the same program, as produced by issue-cutoff.
export function issueSpacing(plan,p,report,operation) {
  if (!plan.digest || p.info.digest!==plan.digest || report?.program?.digest!==plan.digest ||
      p.machine.local || report.status!=="analyzed" || !plan.timers.length ||
      plan.states.length>96 || plan.handlers.flatMap(h=>h.routes).length>1024) return;
  const alarms = clocks(plan,p.machine,report.traces);
  if (!alarms.size) return;
  const edges = [], ages = new Map(), timers = new Set();
  for (const h of plan.handlers) for (const r of h.routes) {
    const [s,extra] = r.sends.filter(x=>methodOf(x.operation)===operation);
    if (extra || (s && (s.kind!=="write" || !r.entered))) return;
    // A stay cannot change the tag or arm another timer. Never count a
    // firing twice, even when several decisions occur on a single entry.
    if (!r.entered) {
      if (h.from!==r.to) return;
      continue;
    }
    const alarm = alarms.get(h.from);
    edges.push({h,to:r.to,s,clock:alarm && alarm.event===h.event ? alarm : undefined});
    if (s) ages.set(r.to,0);
  }

  // Minimum elapsed milliseconds since the last issue at entry to each
  // state. Start at every possible issue destination and omit no branches.
  // A timer's delay runs from entry, even through intervening stays.
  const due = ({h,clock})=>ages.get(h.from)+(clock?.delayMs ?? 0);
  for (let pass=0;pass<plan.states.length;pass++) {
    let changed = false;
    for (const e of edges) if (ages.has(e.h.from) && due(e)<(ages.get(e.to) ?? Infinity)) {
      if (!Number.isSafeInteger(due(e))) return;
      ages.set(e.to,due(e));
      changed = true;
    }
    if (!changed) break;
  }

  const sites = [];
  let spacingMs = Infinity;
  for (const e of edges) {
    const {h,to,s,clock} = e;
    if (!ages.has(h.from)) continue;
    // Inductive check of the candidate distances, including zero at
    // every new issue, independent of the relaxation order above.
    if (!ages.has(to) || !Number.isSafeInteger(due(e)) || ages.get(to)>due(e)) return;
    if (clock) timers.add(clock);
    if (!s) continue;
    if (ages.get(to)!==0) return;
    sites.push({state:h.from,event:h.event,route:s.operation,line:s.line});
    spacingMs = Math.min(spacingMs,due(e));
  }
  if (positive(spacingMs)) return {spacingMs,timers:[...timers],entryLowerMs:Object.fromEntries(ages),sites};
}

// For a deadline D milliseconds after the first queueing decision, the
// kth retry cannot queue before k * spacing. The runner accepts only
// strictly earlier work. This implication needs no source expiry guard.
function count(plan,p,report,window) {
  const {operation,offsetMs} = window;
  if (window.status!=="proved" || !window.laterSites?.length || !positive(offsetMs) ||
      !window.proof?.digest || !same(window.proof.expected,["sat","unsat"]) ||
      window.example?.safeUntilMs-window.example?.atMs!==offsetMs) return;
  const spacing = issueSpacing(plan,p,report,operation);
  if (!spacing) return;
  const {spacingMs,timers,entryLowerMs,sites} = spacing;
  const common = {operation,status:"proved",offsetMs,spacingMs,timers,entryLowerMs,windowProof:window.proof.digest};
  const cap = inclusive=>Number(1n+BigInt(offsetMs-Number(!inclusive))/BigInt(spacingMs));
  const eligible = {...common,upperBound:cap(false)};
  if (!positive(eligible.upperBound)) return;

  // The count of ALL writes, including ones that expire, additionally
  // needs the guards in the program to forbid late queueing at every site.
  const checks = sites.map(s=>relation(report,s));
  if (checks.some(c=>!c)) return {eligible};
  const inclusive = checks.some(c=>c.inclusive), upperBound = cap(inclusive);
  if (!positive(upperBound)) return {eligible};
  return {eligible,elapsed:{...common,inclusive,upperBound,checks}};
}

export function timedCounts(plan,p,report) {
  const digest = plan.digest;
  if (!digest || digest!==report?.windows?.digest || !report.proof?.digest) return {};
  // A missing referenced example is not a lack of sampling. An entry
  // check must never paper over a stale or incomplete replay.
  for (const group of report.sends) for (const field of group.relations)
    for (const {trace,atMs} of Object.values(field.examples))
      if (report.traces[trace]?.at(-1)?.atMs!==atMs) return {};
  const rows = report.windows.rows.map(w=>count(plan,p,report,w)).filter(Boolean);
  if (!rows.length) return {};
  const clocks = "Assume nondecreasing decision clocks in integer milliseconds, including across restarts, and standard durable timer semantics. " +
    "Only active timers firing at or after their due dates contribute a delay. ";
  const result = {eligible:{digest,rows:rows.map(r=>r.eligible),
    scope:"Distinct committed write attempts queued strictly before the shared cutoff per fresh instance in this build. " +
      clocks+"This bounds attempts reaching the standard adapter when pumping after commit, with the dispatch clock at least the queue time for each attempt. " +
      "Late queues may continue. No bound on copies made inside an adapter or on recipient effects."}};
  const queued = rows.map(r=>r.elapsed).filter(Boolean);
  if (queued.length) result.elapsed = {digest,rows:queued,queueProof:report.proof.digest,
    scope:"All writes queued per fresh instance in this build, including the first and later cancelled or expired attempts. " +
      clocks+"No delivery, intended limit or attainability inferred."};
  return result;
}
