// Look for an entry that enables an ordinary caller event. Run one copy
// of the event on either side of that entry, holding its payload fixed.
import { ContractError, sameValue as same } from "../../../runtime/src/index.ts";
import { candidates } from "./compare-probe.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { checkEarly, decideEarly, replayEarly } from "./early-input-run.mjs";
import { inductionPlan } from "./induction.mjs";
import { requireThat } from "./load.mjs";
import { RequestMismatch } from "./replay-commands.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { prefixLimits, proposals } from "./source-prefix.mjs";

const bounds={...prefixLimits,perGoal:16,paths:72,assignments:24,decisions:512,perPath:48,stores:16};
const unsupported=e=>/::(Expired|UncertainCrash)$/.test(e);

function questions(p,plan,report) {
  const {states}=p.machine.source;
  const goals=[];
  for (const h of plan.handlers) {
    if (!p.machine.inputs.events.has(h.event)) continue;
    for (const prior of plan.handlers) {
      if (!prior.from || Object.hasOwn(states[prior.from].on,h.event) ||
          !prior.routes.some(r=>r.entered && r.to===h.from)) continue;
      const row={state:prior.from,stateLine:states[prior.from].line,event:h.event,
        disposition:states[prior.from].defer.includes(h.event)?"deferred":"ignored",
        trigger:prior.event,triggerLine:prior.line,ready:h.from,handlerLine:h.line,status:"open"};
      report.rows.push(row);
      if (unsupported(prior.event) || p.machine.inputs.timers.has(prior.event)) {
        row.reason=unsupported(prior.event)?"This entry needs an expiry or a crash":"This entry needs a timer firing";
        continue;
      }
      for (const r of h.routes) {
        const required=r.sends.filter(s=>s.when==="true").map(s=>s.operation);
        goals.push({h,r,target:{row,required}});
      }
    }
  }
  const rank=({r,target})=>Number(target.row.disposition==="deferred")*4+
    (r.sends.some(s=>s.kind==="write") ? 3 : r.sends.length ? 2 : Number(r.entered));
  return goals.sort((a,b)=>rank(b)-rank(a));
}

// Only the prefix, the enabling handler and the subsequent ordinary
// handler have source routes. The ignored/deferred arrival is inserted
// into a separate copy after the inputs have passed the real validators.
function restrict(path) {
  const {target:{row:t}}=path.at(-1), prior=path.at(-2);
  return prior?.h.from===t.state && prior.h.event===t.trigger && prior.r.entered &&
    !path.some(({h})=>unsupported(h.event)) ? "true" : "false";
}

function* seeds(p,step,frame,index,left,gaps) {
  const planned=inputsFor(p,step,frame,gaps);
  const fields=Object.fromEntries(Object.entries(step.fields).filter(([,value])=>typeof value!=="string"));
  const plain=inputsFor(p,{...step,fields},frame,gaps).filter(i=>valid(p,i));
  // Prefer distinct, readable text fields over arbitrary representatives
  // of an equality class. Keep the solver's full assignment as a fallback.
  const choices=step.event && left ? [...planned,...plain] : [...plain.slice(0,1),...planned,...plain.slice(1)];
  if (step.event && p.machine.inputs.timers.has(step.event)) {gaps.add("Timer in prefix");return;}
  for (let input of choices) {
    if (p.machine.inputs.events.has(step.event))
      input={...input,event:{...input.event,eventId:"caller-"+index}};
    if (!left) yield {...input,atMs:frame.now};
    else {
      // Prefer a strictly later trigger. Also test the original time if
      // the handler depends on simultaneous arrivals or a short timeout.
      if (left===1 && input.atMs===frame.now && input.atMs<bounds.elapsedMs &&
          !input.event.kind.endsWith("::TimedOut")) yield {...input,atMs:input.atMs+1};
      yield input;
    }
  }
}

function pair(row,path,take) {
  const prefix=path.slice(0,-2), before=prefix.at(-1).frame;
  const [trigger,later]=path.slice(-2);
  const early=take(before,{...later.input,atMs:before.now});
  if (!early) return;
  const saved=row.disposition==="deferred", first=early.steps[0];
  checkEarly(early.steps.length===1 && first.deferred===saved && first.ignored===!saved &&
    same(early.frame,{...before,deferred:saved?[later.input.event]:[]}) && !early.observation.emits.length &&
    !early.queued.flat().length,"Early decision disagrees with caller disposition in "+row.state);
  const after=take(early.frame,trigger.input);
  if (!after) return;
  // Replay runs inside the trigger, at the trigger's clock. It should
  // agree with a separate delivery at that same clock, down to commands.
  const expected=saved?[trigger,later]:[trigger];
  checkEarly(same(after.frame,expected.at(-1).frame) && same(after.states,expected.flatMap(s=>s.states)) &&
    same(after.queued,expected.flatMap(s=>s.queued)) &&
    same(after.observation.emits,expected.flatMap(s=>s.observation.emits)) &&
    same(after.steps,expected.map((s,i)=>({...s.steps[0],phase:i?"Replay":"Step"}))),
    "The enabling decision did not use the expected deferred input");
  return [...prefix,early,after];
}

async function exercise(p,plan,goals,result,gaps,compiler,file) {
  const x=result.explored;
  const full=()=>x.stores+2>bounds.stores || x.decisions>=bounds.decisions;
  let fresh,limit,current;
  function take(frame,input,execute=f=>f()) {
    if (x.decisions>=limit || !valid(p,input) || input.atMs>bounds.elapsedMs) return;
    x.decisions++;
    try { return execute(()=>decideEarly(p,frame,input)); }
    catch (e) {
      if (!(e instanceof ContractError) && !fault(e)) throw e;
      gaps.add(e.name);
      if (e instanceof ContractError) current.reason="No confirmed pair. A guard rejected at least one trial";
    }
  }
  async function visit(steps,target,path) {
    const {row,required}=target;
    const i=path.length, left=steps.length-1-i, step=steps[i];
    const frame=path.at(-1)?.frame;
    if ((frame?.state.tag??null)!==step.from) return;
    for (const {input,execute} of candidates([p],seeds(p,step,frame,i,left,gaps),5)) {
      if (full() || row.sample || x.decisions>=limit) return;
      const next=take(frame,input,execute);
      if (!next || next.frame.state.tag!==step.to || next.steps.length!==1 ||
          next.steps[0].ignored || next.steps[0].deferred) continue;
      const late=[...path,next];
      if (left) {await visit(steps,target,late);continue;}
      if (!required.every(op=>next.queued[0].some(c=>c.kind===op))) continue;
      const early=pair(row,late,take);
      if (!early) continue;
      fresh??=await enforcedProgram(compiler,file,p);
      const trigger=late.at(-2).input;
      async function confirm(script) {
        x.stores++;
        return replayEarly(fresh,script,trigger);
      }
      try {
        const a=await confirm(early), b=await confirm(late);
        checkEarly(same(a.commits.slice(0,-2),b.commits.slice(0,-2)) && same(a.calls,b.calls),
          "The two SQLite prefixes or handoffs differ");
        delete row.reason;
        row.sample={early:a,late:b};
        row.status="sampled";
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,120));
      }
    }
  }
  for (const {steps,target} of proposals(plan,goals,result,gaps,bounds,restrict)) {
    if (full()) {gaps.add("Execution budget");break;}
    if (target.row.sample) continue;
    current=target.row;
    limit=Math.min(bounds.decisions,x.decisions+bounds.perPath);
    await visit(steps,target,[]);
    if (!target.row.sample && x.decisions>=limit) gaps.add("Decisions per path");
    if (goals.every(g=>g.target.row.sample)) break;
  }
}

export async function earlyInputs(compiler,file,digest) {
  const gaps=new Set();
  const report={status:"unverified",bounds,rows:[],explored:{paths:0,satisfiable:0,assignments:0,decisions:0,stores:0},
    scope:"Two fresh SQLite runs with the same prefix. One new submission before or after an enabling entry. Earlier submissions may occur in the shared prefix. One commit can contain a replay. Views are read only after commit.",
    limits:"Examples with simulated replies and clocks. A queue entry does not establish delivery or a recipient effect. Other schedules, recovery and upgrades remain open."};
  try {
    const plan=inductionPlan(compiler,file,digest);
    if (!plan.callers.length) return;
    const p=await enforcedProgram(compiler,file);
    requireThat(p.info.digest===plan.digest,"Program changed while checking early inputs");
    report.digest=plan.digest;
    const goals=questions(p,plan,report);
    if (!report.rows.length) return;
    if (p.machine.local) gaps.add("Local peer needed");
    else if (goals.length) await exercise(p,plan,goals,report,gaps,compiler,file);
    report.status=report.rows.some(r=>r.sample)?"sampled":"open";
    for (const row of report.rows) if (!row.sample)
      row.reason??=p.machine.local ? "Local peer needed" :
        !report.explored.satisfiable ? "No satisfying input in the bounded source search" :
        "No matching pair of executable paths within the search bounds";
  } catch (e) {
    report.error=e.message.slice(0,200);
    if (e instanceof RequestMismatch) report.status="disagreement";
  }
  return {...report,gaps:[...gaps]};
}

// A trigger can issue its own request and replay can even cancel it.
// Mention only a live request issued by the ordinary input itself.
function example(row) {
  const {early,late}=row.sample;
  const [arrival,end]=early.commits.slice(-2), [ready,use]=late.commits.slice(-2);
  const saved=row.disposition==="deferred", [first]=arrival.decisions;
  if (!same(arrival.input.event,use.input.event) || !same(end.input,ready.input) ||
      first.event!==row.event || first.state.tag!==row.state || first.deferred!==saved || first.ignored===saved ||
      end.decisions[0].event!==row.trigger || end.decisions[0].state.tag!==row.ready ||
      end.decisions.length!==(saved?2:1) || use.decisions[0].ignored ||
      (saved && (end.decisions[1].phase!=="Replay" || end.decisions[1].event!==row.event))) return;
  const final=saved?end:use, run=saved?early:late;
  const ids=final.decisions.at(-1).queued;
  const issued=run.requests.filter(c=>ids.includes(c.attemptId) &&
    final.attempts.some(r=>r.attemptId===c.attemptId && r.status==="Pending"));
  const request=issued.find(c=>!c.readonly)??issued[0];
  const outcome=request ? "queued "+(request.readonly?"read ":"write ")+request.kind :
    "ended in state "+final.state.tag;
  const x=end.input.event.payload;
  const trigger=row.trigger+(["boolean","number"].includes(typeof x)?"("+x+")":"");
  const line="SQLite run · "+row.state+(saved ? " saved "+row.event+". "+trigger+" replayed it and "+outcome+" in one commit." :
    " ignored "+row.event+". In another run, "+row.event+" after "+trigger+" "+outcome+".");
  const rank=Number(saved)*4+(request ? request.readonly?1:2 : 0);
  return {line,rank};
}

export function earlyInputLines(report,digest,short=true) {
  if (!digest || report?.digest!==digest || !["sampled","open"].includes(report.status)) return [];
  const examples=report.rows.filter(r=>r.sample && r.status==="sampled").map(example).filter(Boolean);
  if (short) return examples.filter(x=>x.line.length<=126).sort((a,b)=>b.rank-a.rank).slice(0,1).map(x=>x.line);
  const lines=examples.slice(0,4).map(x=>x.line);
  const missing=report.rows.find(r=>r.reason);
  if (missing) lines.push("Early "+missing.event+" before "+missing.trigger+" remains open. "+missing.reason+".");
  return lines;
}
