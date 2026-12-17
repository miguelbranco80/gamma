// A stable cutoff alone does not stop a decision from queuing expired work.
// Count only when the source forbids queuing past that date AND every path
// between sends must cross a fresh timer. No timeout latency is assumed.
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

function count(plan,p,report,window) {
  const {operation,offsetMs} = window;
  if (window.status!=="proved" || !window.laterSites?.length || !positive(offsetMs) ||
      !window.proof?.digest || !same(window.proof.expected,["sat","unsat"]) ||
      window.example?.safeUntilMs-window.example?.atMs!==offsetMs) return;
  const spacing = issueSpacing(plan,p,report,operation);
  if (!spacing) return;
  const {spacingMs,timers,entryLowerMs,sites} = spacing;
  const checks = sites.map(s=>relation(report,s));
  if (checks.some(c=>!c)) return;
  const inclusive = checks.some(c=>c.inclusive);
  const lastMs = offsetMs-Number(!inclusive);
  const upperBound = Number(1n+BigInt(lastMs)/BigInt(spacingMs));
  if (!positive(upperBound)) return;
  return {operation,status:"proved",offsetMs,inclusive,spacingMs,upperBound,timers,entryLowerMs,checks,
    windowProof:window.proof.digest};
}

export function elapsedCounts(plan,p,report) {
  const digest = plan.digest;
  if (!digest || digest!==report?.windows?.digest || !report.proof?.digest) return;
  // A missing referenced example is not a lack of sampling. An entry
  // check must never paper over a stale or incomplete replay.
  for (const group of report.sends) for (const field of group.relations)
    for (const {trace,atMs} of Object.values(field.examples))
      if (report.traces[trace]?.at(-1)?.atMs!==atMs) return;
  const rows = report.windows.rows.map(w=>count(plan,p,report,w)).filter(Boolean);
  if (rows.length) return {digest,rows,queueProof:report.proof.digest,
    scope:"All writes queued per fresh instance in this build, including the first and later cancelled or expired attempts. " +
      "Assume nondecreasing decision clocks in integer milliseconds, including across restarts, and standard durable timer semantics. " +
      "Only active timers firing at or after their due dates contribute a delay. No delivery, intended limit or attainability inferred."};
}
