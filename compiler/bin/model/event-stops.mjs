// Look for an unfinished stop independently of the model trace. A
// decision may issue nothing and still leave earlier work outstanding.
// Use only the inputs from checked examples, then replay the whole history.
import {sameValue} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {stopped} from "./deadlock-replay.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly as check,decideEarly,replayEarly} from "./early-input-run.mjs";
import {countEvents} from "./event-coverage.mjs";
import {checkedMultiple} from "./event-multiple.mjs";
import {checkedRules} from "./event-replay.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {observingInputs} from "./receipt-run.mjs";
import {RequestMismatch,snapshot} from "./replay-commands.mjs";
import {valid} from "./source-inputs.mjs";

const bounds={histories:128,steps:16,stores:8};
const stamp=({evidence,...r})=>hash(JSON.stringify(r));
const basis=e=>hash(JSON.stringify([e.eventRules,e.eventMultiple]));
const sorted=xs=>[...xs].sort();

function* suggestions(e,digest) {
  for (const [from,rows] of [["eventMultiple",checkedMultiple(e.eventMultiple,digest)],
      ["eventRules",checkedRules(e.eventRules,digest,{direct:true})]]) {
    for (const {state,event,line,proof,examples,replays=[]} of rows)
      for (const [kind,list] of [["examples",examples],["replays",replays]])
        for (const [index,sample] of list.entries()) {
          const origin={from,state,event,line,proof:proof.digest,kind,index,...sample.mask!==undefined && {mask:sample.mask}};
          yield {sample,origin};
        }
  }
}

function inventory(plan,p,fresh,e) {
  const m=p.machine, ordinary=fresh.machine;
  requireThat(!m.local && !ordinary.local && !m.keyedReplies?.size && !plan.gaps.length,
    "Local peer, keyed replies or incomplete source projection");
  countEvents(plan,p,e);
  check(same(m.inputs,ordinary.inputs) && same(m.source,ordinary.source) &&
    same(m.terminalTags,ordinary.terminalTags) &&
    same(sorted(plan.callers),sorted(m.inputs.events)) && same(sorted(plan.callers),sorted(Object.keys(p.layout.events))) &&
    same(sorted(plan.states.filter(s=>s.terminal).map(s=>s.tag)),sorted(m.terminalTags)) &&
    same(sorted(plan.states.filter(s=>!s.terminal).map(s=>s.tag)),sorted(Object.keys(m.source.states))),
    "Different executable caller or state inventory");
}

// Keep the original checks active in both builds. The fresh transaction
// must submit each full decision, including initialization and FIFO work.
function observe(p,fired) {
  const inputs=[], decisions=[], machine=observingInputs(p.machine,inputs);
  const {step}=machine;
  let prior;
  machine.step=(state,event,...args)=>{
    prior=structuredClone(state);
    const result=step(state,event,...args);
    if (fired && event.timerId) inputs.at(-1).event.timerId=fired.get(event);
    return result;
  };
  machine.protocol={...machine.protocol,decision(...args){
    check(inputs.length===decisions.length+1,"Unexpected decision validation");
    decisions.push([...structuredClone(args.slice(0,3)),prior]);
    return p.machine.protocol.decision(...args);
  }};
  return {...p,machine,inputs,decisions};
}

function preview(p,{sample,origin}) {
  const {inputs}=sample, path=[], fired=new Map(), model=observe(p,fired);
  requireThat(!sample.afterPump && inputs.length>=2 && inputs.length<=bounds.steps,"Complex pump or long history");
  for (const raw of structuredClone(inputs)) {
    const before=path.at(-1)?.frame, {event,atMs}=raw;
    requireThat(Number.isSafeInteger(atMs) && atMs>=(before?.now??0) && !!raw.init===!before &&
      !!event===!!before && !event?.kind.endsWith("::UncertainCrash") && !event?.kind.endsWith("::Expired") &&
      raw.claimAtMs===undefined && valid(p,raw),"Unsupported clock, delivery or start");
    // SQLite numbers timer generations over the entire history. The
    // generated model indexes just the currently live timers.
    if (event?.timerId) {
      const i=before.timers.findIndex(t=>t.name===event.kind && t.due===event.payload.at && t.due<=atMs);
      check(i>=0,"Missing matching timer in the generated history");
      fired.set(event,event.timerId);
      event.timerId=i+1;
    }
    const first=model.inputs.length;
    const step=decideEarly(model,before,raw);
    requireThat(step && !step.observation.done && !step.frame.waiting,"Completed or unavailable history");
    // SQLite keeps the caller receipt outside the replayed FIFO item.
    for (const x of model.inputs.slice(first+1)) delete x.event.eventId;
    path.push(step);
  }
  const last=path.at(-1), {frame}=last, {state,context,pending,timers,deferred}=frame;
  const selected=sample.batch?.order.slice(0,sample.decision).filter(x=>x.phase!=="Replay" || !x.deferred).length??0;
  const prior=selected?last.states[selected-1]:path.at(-2).frame.state;
  check(prior.tag===origin.state && last.steps[selected]?.event===origin.event &&
    sameValue([state,prior,context,timers],[sample.state,sample.prior,sample.context,sample.timers]),
    "Checked history changed on a fresh start");
  requireThat(!pending.length,"Outstanding request");
  requireThat(!timers.length,"Active timer");
  requireThat(!deferred.length,"Deferred input");
  const block=p.machine.source.states[state.tag];
  requireThat([...p.machine.inputs.events].every(k=>!Object.hasOwn(block.on,k) && !block.defer.includes(k)),
    "Handled or deferred caller");
  return {path,model};
}

async function confirm(fresh,{sample,origin},{path,model}) {
  const p=observe(fresh), {machine}=p, alarms=[];
  let i=0,offset=0,version=0,result;
  function onCommit(db) {
    const {frame,steps}=path[i], raw=sample.inputs[i++];
    check(sameValue(p.inputs[offset],raw) && p.inputs.length===p.decisions.length,
      "Different delivery or missing validation");
    if (raw.event?.timerId) {
      const timer=alarms[raw.event.timerId-1];
      check(timer?.status==="Active" && timer.name===raw.event.kind && timer.due===raw.event.payload.at,
        "Changed timer generation");
      timer.status="Fired";
    }
    for (;offset<p.decisions.length;offset++) {
      const entry=p.decisions[offset], [,out]=entry;
      check(sameValue(p.inputs[offset],model.inputs[offset]) && sameValue(entry,model.decisions[offset]),
        "Changed input, previous state or decision at validation");
      if (out.deferred) continue;
      if (out.entered) for (const t of alarms) if (t.status==="Active") t.status="Cancelled";
      for (const t of out.timers) alarms.push({id:alarms.length+1,owner:"sample",name:t.name,
        due:(t.absolute?0:raw.atMs)+t.delayMs,status:"Active"});
    }
    version+=steps.filter(s=>!s.deferred).length;
    const timers=db.prepare("SELECT timer_id AS id,instance_id AS owner,name,due_at_ms AS due,status FROM timers ORDER BY timer_id").all();
    const [row,other]=db.prepare("SELECT * FROM envelopes JOIN machine_owners ON id=instance_id").all();
    check(!other && row?.id==="sample" && row.machine_name===machine.name && row.schema_ver===machine.version &&
      row.ver===version && row.is_terminal===0 && row.next_attempt_id===frame.next &&
      sameValue(JSON.parse(row.state_json),frame.state) && sameValue(JSON.parse(row.context_json),frame.context) &&
      sameValue(timers,alarms) && !db.prepare("SELECT 1 FROM outbox WHERE instance_id<>'sample'").get() &&
      (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_calls'").get() ||
        !db.prepare("SELECT 1 FROM local_calls").get()),"Different saved state, timer history or owner");
  }
  async function after(run) {
    const before=snapshot(run);
    result=await stopped(run,machine);
    const {final}=result;
    check(same(before,snapshot(run)) && same(machine.source,model.machine.source) &&
      same(machine.inputs,model.machine.inputs) && same(machine.terminalTags,model.machine.terminalTags) &&
      !final.deferred.length && !final.callers.handled.length && !final.callers.deferred.length &&
      final.state===sample.state.tag && i===path.length && offset===model.decisions.length &&
      p.inputs.length===offset,"Changed checkpoint or unresolved work at the stop");
  }
  try {
    const {commits,requests}=await replayEarly(p,path,undefined,{onCommit,after,startMs:sample.inputs[0].atMs});
    check(sameValue(commits.map(c=>c.input),sample.inputs) && requests.every(q=>["Settled","Cancelled"].includes(q.status)),
      "Different durable inputs or surviving request");
    return {origin,...result,requests,alarms,state:commits.at(-1).state};
  } catch (e) {
    if (e instanceof RequestMismatch) throw e;
    throw new RequestMismatch("SQLite rejected a previously checked stop · "+e.message);
  }
}

export async function eventStops(compiler,file,digest,e) {
  const rows=[], gaps=new Set(), seen=new Set(), explored={histories:0,stores:0};
  try {
    const jobs=[...suggestions(e,digest)];
    if (!jobs.length || e.current?.assumptions?.length) return;
    const plan=inductionPlan(compiler,file,digest,{events:true});
    const p=await enforcedProgram(compiler,file), fresh=await enforcedProgram(compiler,file,p);
    inventory(plan,p,fresh,e);
    for (const job of jobs) {
      if (explored.histories>=bounds.histories || explored.stores>=bounds.stores) {gaps.add("budget"); break;}
      const key=JSON.stringify(job.sample.inputs);
      if (seen.has(key)) continue;
      seen.add(key);
      explored.histories++;
      let trial;
      try { trial=preview(p,job); }
      catch (error) {
        if (error instanceof RequestMismatch) throw error;
        gaps.add(error.message.slice(0,100));
        continue;
      }
      explored.stores++;
      rows.push(await confirm(fresh,job,trial));
    }
    const report={status:rows.length?"confirmed":"open",digest,basis:basis(e),rows,explored,bounds,gaps:[...gaps],
      scope:"Each confirmed stop is an unfinished instance in a fresh SQLite store with guards. No pending requests, active timers, buffered inputs or handled or deferred callers remain.",
      limits:"Selected caller and alarm histories, simulated clocks and hypothetical remote replies. No local peers, recovery, migration or additional model assumptions. Missing a stop gives no guarantee of progress."};
    return {...report,evidence:stamp(report)};
  } catch (error) {
    return {status:error instanceof RequestMismatch || error instanceof CoverageError?"disagreement":"unverified",
      digest,error:error.message.slice(0,180)};
  }
}

export function checkedEventStops(e,digest) {
  const r=e.eventStops;
  if (!digest || r?.digest!==digest || r.status!=="confirmed" || e.current?.assumptions?.length ||
      r.basis!==basis(e) || r.evidence!==stamp(r)) return [];
  return r.rows;
}

function stepName(s) {
  const prefix=s.phase==="Replay"?"replay ":s.deferred?"defer ":s.ignored?"ignore ":"";
  return prefix+s.event;
}

export function eventStopLines(e,short=false) {
  const rows=checkedEventStops(e,e.currentInduction?.digest);
  if (!rows.length) return [];
  if (short) {
    const {trace,final}=rows[0];
    const path=trace.map(stepName).join(" → ");
    return [
      "A separate SQLite run stopped in "+final.state+" before completion. No work or usable caller remains.",
      path.length<=112 ? "SQLite · "+path : "See the full report for the separate SQLite inputs.",
      "The model path itself was not reproduced. Times and external replies are simulated."
    ];
  }
  const lines=["Separate SQLite histories · simulated clocks and hypothetical external replies."];
  for (const {trace,final} of rows) {
    lines.push("  Stopped in "+final.state+" before completion. No requests, timers, buffered inputs or usable callers remain.");
    for (const s of trace) {
      const data=s.input?.event, body=data?.payload??s.input?.init;
      const detail=data?.timerId?" #"+data.timerId+" due at "+data.payload.at+" ms":
        body===undefined?"":" "+JSON.stringify(body);
      const step="    "+s.atMs+" ms · "+stepName(s);
      const line=step+detail+" → "+s.state;
      lines.push(line.length<=126?line:step+" → "+s.state+" · values in report.json");
    }
  }
  return lines;
}
