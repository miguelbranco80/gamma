// Start with the checked program, never the rows that happened to
// survive proof search. Keep equations and concrete examples separate.
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkedMultiple} from "./event-multiple.mjs";
import {checkedRules} from "./event-replay.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,same} from "./load.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const basis=e=>hash(JSON.stringify([e.eventRules,e.eventMultiple]));
const key=(state,event)=>JSON.stringify([state,event]);
function check(ok,reason) {
  if (!ok) throw new CoverageError("Event coverage mismatch · "+reason);
}

function inventory(plan,p) {
  const m=p.machine,expected=new Map(),known=new Set();
  check(plan.digest && plan.digest===p.info.digest,"changed program");
  for (const [state,s] of Object.entries(m.source.states)) {
    for (const [event,line] of Object.entries(s.on)) {
      const caller=m.inputs.events.has(event),timer=m.inputs.timers.has(event);
      if (!caller && !timer) continue;
      const id=key(state,event);
      check(caller!==timer && !expected.has(id),id);
      // A timer name can have an explicit handler outside the state
      // that armed it. Deferred delivery has no fresh delay there.
      const outside=timer && s.timer!==event;
      expected.set(id,{state,event,line,timer,...outside && {outside:true}});
    }
  }
  // inductionPlan also checks all lowered route and effect sites against
  // an independent source traversal, before removing its temporary index.
  for (const h of plan.handlers) {
    const timer=plan.timers.find(t=>t.state===h.from && t.event===h.event);
    const alarm=plan.timers.some(t=>t.event===h.event), caller=plan.callers.includes(h.event);
    if (!alarm && !caller) continue;
    const id=key(h.from,h.event), row=expected.get(id);
    check(alarm!==caller && !known.has(id) && row?.line===h.line && h.routes.length &&
      row.timer===alarm && !!timer===(alarm && !row.outside),id);
    known.add(id);
    row.exits=h.routes.length;
    row.requests=h.routes.map(r=>r.sends.length);
    if (timer) row.delayMs=timer.delayMs;
    const sources=plan.timers.filter(t=>t.event===h.event && m.source.states[t.state]?.defer.includes(h.event));
    if (sources.length) row.deferredFrom=sources.map(({state,delayMs})=>({state,delayMs}));
  }
  check(expected.size===known.size,"missing caller or alarm");
  return expected;
}

export function countEvents(plan,p,e) {
  const {digest}=plan, source=inventory(plan,p);
  const singles=e.eventRules, groups=e.eventMultiple;
  const tried=new Map(),proofs=new Map();
  for (const report of [singles,groups]) if (report?.status==="analyzed" && report.digest===digest) {
    for (const r of [...report.rows,...(report.direct??[])]) {
      const id=key(r.state,r.event), row=source.get(id);
      check(row?.line===r.line && !tried.has(id),id+" duplicate or foreign handler");
      check((report===groups)===(row.exits===1 && row.requests[0]>1),id+" wrong request group");
      tried.set(id,r);
    }
  }
  for (const r of [...checkedRules(singles,digest,{direct:true}),...checkedMultiple(groups,digest)]) {
    const id=key(r.state,r.event), row=source.get(id), c=r.claim;
    const routes=plan.handlers.find(h=>h.from===r.state && h.event===r.event).routes;
    const excluded=c.excluded??[];
    const indices=[...c.cells,...excluded].map(x=>x.index).sort((a,b)=>a-b);
    check(tried.get(id)===r && c.state===row.state && c.event===row.event && c.line===row.line &&
      c.timer===row.timer && c.delayMs===row.delayMs && c.outside===row.outside && c.cells.length>0 &&
      same(c.deferredFrom,row.deferredFrom) &&
      (!row.outside || row.deferredFrom && r.examples.length && r.examples.every(x=>x.transfer)) &&
      same(indices,Array.from({length:row.exits},(_,i)=>i)) &&
      (!excluded.length || same(r.proof.expected.slice(-1-excluded.length),Array(excluded.length+1).fill("unsat"))) &&
      excluded.every(x=>x.line===routes[x.index].line) &&
      c.cells.every(x=>x.to===routes[x.index].to && x.line===routes[x.index].line &&
        (x.requests?.length??Number(!!x.queue))===row.requests[x.index]),
      id+" incomplete exit inventory");
    proofs.set(id,r);
  }
  const totals={handlers:source.size,alarms:0,exits:0,proved:0,resolved:0,replayed:0,complete:0,examples:0,fifo:0};
  const rows=[];
  for (const [id,entry] of source) {
    const row={...entry,status:"open"}, r=proofs.get(id);
    rows.push(row);
    totals.exits+=row.exits;
    if (row.timer) totals.alarms++;
    if (!r) {
      const trial=tried.get(id);
      const group=row.exits===1 && row.requests[0]>1;
      const report=group ? groups : singles;
      row.reason=trial?.reason??(trial ? "Missing or changed proof" :
        report?.digest && digest!==report.digest ? "Different program" :
        report?.error??(report?.truncated || report?.directTruncated ? "Handler budget reached" : "Outside this check"));
      continue;
    }
    if (r.claim.excluded) row.excluded=r.claim.excluded;
    const unknown=r.claim.cells.flatMap(c=>c.unknown.map(field=>({line:c.line,field})));
    const examples=r.examples.length,fifo=r.replays?.length??0;
    const replayed=!!r.complete && examples===r.targets && examples>0;
    const complete=replayed && !unknown.length;
    Object.assign(row,{status:complete?"complete":"partial",unknown,examples,targets:r.targets,fifo,proof:r.proof.digest});
    totals.proved++;
    if (!unknown.length) totals.resolved++;
    if (replayed) totals.replayed++;
    if (complete) totals.complete++;
    totals.examples+=examples;
    totals.fifo+=fifo;
  }
  const report={status:"counted",digest,totals,rows,basis:basis(e),
    declaredReplies:p.machine.inputs.replies?.size??null,
    declaredReads:p.views ? Object.keys(p.views).sort() : null,
    scope:"Explicit caller and alarm handlers. Excludes launch, replies, ignore and defer declarations. Only committed decisions. Emissions are sampled.",
    limits:"Complete here means a rule with no reported field omissions and all requested examples. The examples do not cover every input, prove admission, or establish a business requirement."};
  return {...report,evidence:stamp(report)};
}

export async function eventCoverage(compiler,file,digest,e) {
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    const result=countEvents(plan,await enforcedProgram(compiler,file),e);
    if (result.totals.handlers) return result;
  } catch (error) {
    return {digest,status:error instanceof CoverageError?"disagreement":"unverified",error:error.message.slice(0,180)};
  }
}

export function checkedEvents(e,digest) {
  const r=e.eventCoverage;
  if (digest && r?.digest===digest && r.status==="counted" && r.evidence===stamp(r) && r.basis===basis(e)) return r;
}

export function eventCoverageLines(e,digest) {
  const r=checkedEvents(e,digest);
  if (!r) return e.eventCoverage ? ["Caller and alarm coverage unavailable."] : [];
  const t=r.totals;
  const lines=["Explicit caller and alarm handlers · "+t.handlers+" with "+t.exits+" exits. "+t.proved+" proved rules.",
    "  "+t.resolved+" with all fields accounted for. "+t.replayed+" with all requested examples. "+
    t.examples+" SQLite histories and "+t.fifo+" FIFO trials."];
  for (const row of r.rows) {
    for (const {index,line} of row.excluded??[]) lines.push("  "+row.state+" + "+row.event+
      " · exit "+(index+1)+" L"+line+" excluded by the decision conditions.");
    if (row.status==="complete") continue;
    const prefix="  Open · "+row.state+" + "+row.event+" L"+row.line+". ";
    if (row.reason) lines.push(prefix+row.reason);
    else {
      for (const {field,line} of row.unknown) lines.push(prefix+"Missing "+field+" on exit L"+line+".");
      if (row.examples!==row.targets) lines.push(prefix+row.examples+" of "+row.targets+" requested examples.");
    }
  }
  return lines;
}
