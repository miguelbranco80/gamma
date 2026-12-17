// A saved Instant and a waiting alarm supply questions, never a business
// deadline. Vary one input around that alarm. Every displayed observation
// needs a fresh ordinary build, matching stored values and real deliveries.
import {instant,replayClock} from "./clock-contrast-replay.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly as agree,decideEarly} from "./early-input-run.mjs";
import {checkedRules} from "./event-replay.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,methodOf,requireThat,same} from "./load.mjs";
import {change as difference} from "./receipt-run.mjs";
import {checkedRemoteRules} from "./remote-rules.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {valid} from "./source-inputs.mjs";

const bounds={steps:12,examples:64,decisions:768,stores:32,elapsedMs:30*86400000};
const stamp=({digest,rows})=>hash(JSON.stringify([digest,rows]));
const ordinary=e=>e?.attemptId && !/::(TimedOut|UncertainCrash|Expired)$/.test(e.kind);
const write=s=>s.queued[0].length===1 && !s.queued[0][0].readonly ? s.queued[0][0] : undefined;
const finishes=s=>s.observation.done && !s.queued[0].length;
const outcome=s=>[s.frame.state,s.observation.views,s.queued[0]];

function search(p,x) {
  function decide(prior,input) {
    requireThat(x.decisions<bounds.decisions,"Decision budget");
    x.decisions++;
    requireThat(Number.isSafeInteger(input.atMs) && input.atMs>=(prior?.now??0) && valid(p,input),"Invalid input");
    const s=decideEarly(p,prior,structuredClone(input));
    requireThat(s && s.steps.length===1 && !s.steps[0].ignored && !s.steps[0].deferred &&
      !s.observation.emits.length && !s.frame.deferred.length,"Complex decision or refused input");
    return s;
  }
  function prefix(inputs) {
    requireThat(inputs.length && inputs.length<bounds.steps && inputs[0].init,"Need a short prefix");
    const path=[];
    for (const input of inputs) {
      requireThat(!input.event?.timerId && (!input.event?.attemptId || ordinary(input.event)),
        "Earlier alarm or runner reply");
      const s=decide(path.at(-1)?.frame,input);
      requireThat(s.queued[0].every(c=>c.readonly),"Earlier write");
      path.push(s);
    }
    return path;
  }
  return {decide,prefix};
}

function proposal({decide,prefix},t,key,inputs,reset) {
  const q=inputs.slice(0,-1), input=inputs.at(-1), event=input.event;
  let path=prefix(q), frame=path.at(-1).frame;
  const due=frame.timers[0]?.due, saved=instant(frame.state,key);
  requireThat(frame.state.tag===t.state && frame.timers.length===1 && frame.timers[0].name===t.event &&
    Number.isSafeInteger(saved) && frame.now<due && due<=saved &&
    Math.max(saved,due+1)-q[0].atMs<=bounds.elapsedMs,"No matching active date");
  // Concurrent reads can have timeouts shorter than the wait. Start
  // their pump near the alarm, retaining the very same response data.
  const pair=ordinary(event) && ordinary(q.at(-1).event);
  if (pair && !reset) {
    path=prefix([...q.slice(0,-1),{...q.at(-1),atMs:due-1,claimAtMs:due-1}]);
    frame=path.at(-1).frame;
    requireThat(frame.state.tag===t.state && same(frame.timers,[{name:t.event,due}]) &&
      instant(frame.state,key)===saved,"Moving the earlier reply changed the timer");
  }
  const alarm=decide(frame,{atMs:due,event:{kind:t.event,timerId:1,payload:{at:due}}});
  const base={path,state:t.state,key,event:event.kind};
  if (reset) {
    const update=decide(frame,input);
    if (finishes(alarm) && due===saved && input.atMs<due && update.entries[0] &&
        update.frame.state.tag===t.state && instant(update.frame.state,key)===saved &&
        update.frame.timers[0]?.due>due && !update.queued[0].length)
      return {...base,kind:"reset",steps:[[alarm],[update,{quietAt:due}]]};
    return;
  }
  const around=e=>[due-1,due,Math.max(due+1,saved)].map(atMs=>
    decide(frame,{atMs,event:e,...ordinary(e) && !pair && {claimAtMs:due-1}}));
  const a=around(event);
  const [before,at,after]=a;
  if (finishes(alarm) && same(outcome(after),outcome(alarm))) {
    const steps=[[before],[at],[after],[alarm]];
    if (due===saved && write(at)?.safeUntilMs===due && same(write(before),write(at))) {
      steps[0].push({pumpAt:due-1});
      steps[1].push({pumpAt:due});
      return {...base,kind:"expiry",steps};
    }
    if (due===saved && write(before)?.safeUntilMs>due && same(outcome(at),outcome(alarm))) {
      steps[0].push({pumpAt:due});
      return {...base,kind:"dispatch",steps};
    }
    // Only name a difference that the short sentence can actually show.
    if ((write(at) || (finishes(at) && at.frame.state.tag!==alarm.frame.state.tag)) &&
        same(outcome(before),outcome(at)))
      return {...base,kind:due===saved?"tie":"early",steps};
  }
  // Compare two different declared lanes using exactly the same payload.
  // A fresh database tests each lane and each time independently.
  const change=xs=>xs.map(s=>!same(s.frame.state,frame.state));
  if (due!==saved || !ordinary(event) || !same(change(a),[true,true,false])) return;
  const op=event.kind.split("::")[0];
  if (op.split(".").length!==3 || !frame.pending.some(c=>c.kind===op && c.readonly)) return;
  for (const c of frame.pending) {
    if (c.kind===op || c.kind.split(".").length!==3 || methodOf(c.kind)!==methodOf(op) || !c.readonly) continue;
    const twin={...event,kind:c.kind+"::"+event.kind.split("::")[1],attemptId:c.attemptId};
    const b=around(twin);
    if (same(change(b),[true,false,false]) && [...a,...b].every(s=>!s.entries[0] && !s.queued[0].length))
      return {...base,kind:"lanes",steps:[...a,...b].map(s=>[s])};
  }
}

function* candidates(plan,e,digest) {
  const rules=[...checkedRules(e.eventRules,digest),...checkedRemoteRules(e.remoteRules,digest)];
  for (const t of plan.timers) {
    const shape=plan.states.find(s=>s.tag===t.state).shape;
    const timer=e.currentTimers.timers.find(v=>v.state===t.state && v.event===t.event);
    for (const field of timer?.fields??[]) {
      const key=field.name;
      if (shape[key]!=="Instant") continue;
      if (field.later?.phase==="rearm")
        yield {t,key,inputs:e.currentTimers.traces[field.later.trace],reset:true};
      for (const r of rules) {
        if (r.state!==t.state || r.event===t.event) continue;
        for (const {inputs} of r.examples) {
          const event=inputs?.at(-1)?.event;
          if (event?.kind===r.event && (plan.callers.includes(r.event) || ordinary(event)))
            yield {t,key,inputs,reset:false};
        }
      }
    }
  }
}

// A second terminal result can occur at the very same instant. Keep
// one such example when only a single scalar in the caller input varies.
// Require the exact same prefix and clock, including the timer generation.
async function alternative(p,row,{path,steps},explored) {
  if (row.kind!=="tie" || row.alternative) return;
  const a=row.runs[1], b=steps[1][0];
  if (a.commands.length || !finishes(b) || a.state.tag===b.frame.state.tag ||
      a.input.event.attemptId || !same(row.prefix,path.map(s=>s.input))) return;
  const field=difference(a.input.event.payload,b.input.event.payload,true);
  if (!field || typeof field.before!==typeof field.after ||
      !same(a.input,{...b.input,event:{...b.input.event,payload:a.input.event.payload}})) return;
  requireThat(explored.stores<bounds.stores,"Store budget");
  explored.stores++;
  const run=await replayClock(p,path,b,row.key);
  agree(same(a.alarm,run.alarm) && a.saved===run.saved && same(run.input,b.input),
    "Different alarm or caller on the alternative path");
  row.alternative={field,run};
}

export async function clockContrast(compiler,file,digest,e) {
  if (!e?.currentTimers?.timers?.some(t=>t.fields?.length)) return;
  const rows=[], gaps=new Set(), explored={examples:0,decisions:0,stores:0};
  const report={digest,bounds,explored,rows,
    scope:"Fresh SQLite examples, simulated times and replies. The alarm may fire late. No intended priority, dispatch guarantee or recipient effect follows.",
    limits:"Selected handlers and matched inputs only. No earlier write, replay, emission or restart. Missing examples leave other schedules open."};
  try {
    requireThat(digest && e.currentTimers.program?.digest===digest && e.currentTimers.status==="analyzed",
      "Need matching timer evidence");
    const plan=inductionPlan(compiler,file,digest);
    const p=await enforcedProgram(compiler,file);
    requireThat(!p.machine.local && p.info.digest===digest,"Need the same standalone machine");
    const fresh=await enforcedProgram(compiler,file,p);
    const model=search(p,explored);
    for (const {t,key,inputs,reset} of candidates(plan,e,digest)) {
      if (explored.examples===bounds.examples || explored.decisions===bounds.decisions) {
        gaps.add("Search budget"); break;
      }
      explored.examples++;
      try {
        const trial=proposal(model,t,key,inputs,reset);
        if (!trial) continue;
        const {kind,state,event,path,steps}=trial;
        const known=rows.find(r=>r.kind===kind && r.state===state && r.event===event && r.key===key);
        if (known) {
          await alternative(fresh,known,trial,explored);
          continue;
        }
        requireThat(explored.stores+steps.length<=bounds.stores,"Store budget");
        const runs=[];
        for (const [s,options] of steps) {
          explored.stores++;
          runs.push(await replayClock(fresh,path,s,key,options));
        }
        agree(runs.every(r=>same(r.alarm,runs[0].alarm) && r.saved===runs[0].saved),"Different active dates");
        if (kind==="expiry") agree(runs[0].pump.status==="adapter" && runs[1].pump.status==="expired",
          "Wrong cutoff outcomes");
        if (kind==="dispatch") agree(runs[0].pump.status==="adapter","No call at the alarm");
        rows.push({kind,state,event,key,prefix:path.map(s=>s.input),prior:path.at(-1).frame.state,runs});
      } catch (err) {
        if (err instanceof RequestMismatch) throw err;
        gaps.add(err.message.slice(0,160));
      }
    }
    report.status=rows.length?"sampled":"open";
    report.evidence=stamp(report);
  } catch (err) {
    report.status=err instanceof RequestMismatch || err instanceof CoverageError?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  return {...report,gaps:[...gaps]};
}

export function checkedClockContrasts(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="sampled" || report.evidence!==stamp(report)) return [];
  return report.rows;
}
