// One request at a time, with a reply that can queue the same operation
// and return to the same state. Which inputs do what on each visit?
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ContractError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { starts } from "./decision-model.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { and, tagSlot } from "./induction-logic.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { checkCommands, RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { rename, solve } from "./source-prefix.mjs";

const bounds = { pairs:128, bytes:4<<20, arguments:8, decisions:256, stores:24 };
const check = (ok,msg) => { if (!ok) throw new RequestMismatch(msg); };
const active = rows => rows.filter(r => ["Pending","Dispatched"].includes(r.status));

// Admit only one possible source of this operation and no way back
// after leaving the state. A new entry retires all prior work. A stay
// by a caller may preserve the request, even if it changes saved data.
function candidate(plan) {
  if (plan.gaps.length) return;
  const paths = plan.handlers.flatMap(h=>h.routes.map(r=>({h,r})));
  const initial = paths.filter(x=>x.h.from===null);
  const state = initial[0]?.r.to, operation = initial[0]?.r.sends[0]?.operation;
  if (!operation || plan.timers.some(t=>t.state===state)) return;
  const queues = r=>r.sends.length===1 && r.sends[0].when==="true" &&
    r.sends[0].operation===operation && r.sends[0].kind!=="local" && !r.sends[0].safeUntil;
  const steps = paths.filter(x=>x.h.from===state);
  const arrivals = paths.filter(x=>x.r.to===state);
  if (initial.some(({r})=>!r.entered || r.to!==state || !queues(r)) || arrivals.length*steps.length>bounds.pairs) return;
  if (paths.some(({h,r})=>r.to===state ? h.from!==null && h.from!==state :
    r.sends.some(s=>s.operation===operation))) return;
  for (const edge of steps) {
    const {h,r}=edge;
    const caller=plan.callers.includes(h.event);
    if (!caller && !h.event.startsWith(operation+"::")) return;
    if (r.to!==state) edge.result={to:r.to};
    else if (!caller && queues(r)) edge.result={retry:true};
    else if (caller && !r.entered && !r.sends.length && h.ambient.cancel===null) edge.result={keep:true};
    else return;
  }
  if (steps.some(e=>e.result.retry)) return {state,operation,initial,arrivals,steps};
}

// Every actual pair of consecutive handled decisions must satisfy this
// join. Keep their clocks, reply inputs and unspecified fields independent.
// The outer tags are defined even if the variant payload isn't.
function adjacency(plan,{arrivals,steps}) {
  const before = s=>rename(s,0);
  let script = before(plan.smt)+plan.smt;
  const pairs = [];
  for (const [i,prior] of arrivals.entries()) for (const [j,next] of steps.entries()) {
    const {h,r} = next;
    const terms = [before(prior.h.domain),before(prior.r.when),h.domain,r.when];
    for (const [key,value] of Object.entries(prior.r.updates)) {
      if (key.includes("#") && (!tagSlot(key) || key.indexOf("#")!==key.lastIndexOf("#"))) continue;
      if (Object.hasOwn(h.vars,key)) terms.push("(= "+before(value)+" "+h.vars[key]+")");
    }
    script += "; arrival "+i+" L"+prior.r.line+" -> route "+j+" "+h.event+" L"+r.line+"\n"+
      isolated(and(terms));
    requireThat(script.length<=bounds.bytes,"Retry query too large");
    pairs.push({prior,next});
  }
  const expected=solve(script,bounds).split("\n");
  requireThat(expected.length===pairs.length && expected.every(x=>x==="sat" || x==="unsat"),
    "Incomplete retry query");
  const possible = Map.groupBy(pairs.filter((_,i)=>expected[i]==="sat"),x=>x.prior);
  const routes = steps.map(({h,r,result})=>({event:h.event,line:r.line,result}));
  const incoming = arrivals.map(({h,r})=>({event:h.event,line:r.line}));
  return {possible,script,proof:{digest:hash(script),expected,incoming,routes}};
}

// A stay retains the visit number. An ignored caller changes neither
// state nor request. Never count a satisfiable pair as an execution.
function classify(p,model,possible) {
  const {state,operation,initial,steps}=model;
  const machine=p.machine, source=machine.source.states[state];
  if (machine.local || source.timer || source.defer.length) return;
  const replies=[...machine.inputs.replies].filter(e=>e.startsWith(operation+"::"));
  const events=[...replies,...machine.inputs.events];
  const handled=[...new Set(steps.map(s=>s.h.event))].sort();
  if (!same(Object.keys(source.on).sort(),handled) || replies.some(e=>!handled.includes(e))) return;
  const outcomes=events.map(event=>({event,caller:machine.inputs.events.has(event),visits:[[],[]]}));
  const visits=[new Set(initial),new Set()];
  for (const [visit,edges] of visits.entries()) for (const edge of edges) {
    for (const {next} of possible.get(edge) ?? []) {
      const {h,result}=next;
      if (result.retry && visit===1) return;
      if (result.retry) visits[1].add(next);
      if (result.keep) edges.add(next);
      const targets=outcomes.find(x=>x.event===h.event).visits[visit];
      if (!targets.some(t=>same(t,result))) targets.push(result);
    }
  }
  if (!visits[1].size) return;
  const rows=[];
  for (const {event,caller,visits:[first,second]} of outcomes) {
    if (caller && !handled.includes(event)) {
      first.push({ignored:true}); second.push({ignored:true});
    }
    if (first.length!==1 || second.length!==1) {
      // A conditional retry would make "only X" or "X requeues" unsafe.
      if (first.some(t=>t.retry)) return;
      continue;
    }
    rows.push({event,caller,first:first[0],second:second[0]});
  }
  if (rows.some(r=>r.first.retry)) return rows;
}

// Check state, disposition of the exact previous claim, new commands
// and whether a caller was handled. Exercise each caller twice, once
// before handoff and once while the adapter holds the request.
export async function replayVisits(fresh,path,handoff=true) {
  const witness={states:[]};
  return scriptedRun(fresh,async run=>{
    const issued=[],trace=[];
    for (const step of path) {
      const {input,frame,target}=step;
      if (target?.caller && handoff) check(!(await run.pumpAt(input.atMs)).length,"Unexpected decision during handoff");
      try { await commitStep(run,step); }
      catch (e) { throw new RequestMismatch(e.message); }
      const rows=checkCommands(run,issued,step);
      check(same(frame.state,run.state()) && same(frame.context,run.store.getContext("sample")) &&
        same(active(rows).map(c=>c.attemptId),frame.pending.map(c=>c.attemptId)),
        "Stored retry state or active requests differ");
      if (target) {
        const {caller,expected,attemptId,operation,state}=target;
        const prior=rows.find(r=>r.attemptId===attemptId);
        const keep=expected.keep || expected.ignored;
        const outstanding=handoff ? "Dispatched" : "Pending";
        const status=caller ? (keep ? outstanding : "Cancelled") : "Settled";
        const live=active(rows), [next]=live;
        if (keep || expected.retry) check(run.state().tag===state && live.length===1 && next.kind===operation,
          "Expected one outstanding request in the same state");
        else check(!live.some(c=>c.kind===operation),"Expected no further request for the operation");
        check(prior?.kind===operation && prior.status===status && run.calls.some(c=>c.attemptId===attemptId)===(!caller || handoff) &&
          step.steps.length===1 && !!expected.ignored===step.steps[0].ignored,
          "Retry handling or disposition differs from the source check");
        check(expected.retry ? next.attemptId!==attemptId && next.status==="Pending" :
          keep ? next.attemptId===attemptId : run.state().tag===expected.to,
          "SQLite contradicted a retry destination");
      }
      trace.push({input,state:run.state(),ignored:step.steps[0].ignored,
        attempts:rows.map(({kind,attemptId,status})=>({kind,attemptId,status}))});
    }
    return {trace,calls:run.calls.slice()};
  },{witness});
}

// Always start over with the same launch and compare equal payloads.
// Timeouts consume their actual configured interval. A guarded refusal
// supplies no evidence of what a successful decision would do.
async function examples(p,fresh,result) {
  const {operation,state,rows,explored}=result;
  const gaps=new Set();
  function take(frame,input,target) {
    if (!valid(p,input) || explored.decisions>=bounds.decisions) return;
    explored.decisions++;
    try {
      const step=decision(p,frame,input);
      if (step.frame) return {input,...step,target};
    } catch (e) {
      if (!fault(e) && !(e instanceof ContractError)) throw e;
      gaps.add(e.name);
    }
  }
  function* choices(path,row,visit) {
    const {frame}=path.at(-1);
    check(frame.state.tag===state && frame.pending.length===1 && frame.pending[0].kind===operation,
      "Generated decision differs from the expected wait");
    const target={caller:row.caller,expected:row[visit],attemptId:frame.pending[0].attemptId,operation,state};
    for (const input of inputsFor(p,{event:row.event,fields:{now:frame.now}},frame,gaps)) {
      const next=take(frame,input,target);
      if (next) yield [...path,next];
    }
  }
  async function confirm(path) {
    explored.stores++;
    const sample=await replayVisits(fresh,path);
    if (path.at(-1).target.caller) {
      explored.stores++;
      sample.beforeHandoff=await replayVisits(fresh,path,false);
    }
    return sample;
  }
  const triggers=rows.filter(r=>r.first.retry);
  for (const input of starts([p],bounds)) {
    const start=take(undefined,input);
    if (!start) continue;
    const paths=triggers.map(t=>choices([start],t,"first").next().value);
    if (paths.some(x=>!x)) continue;
    for (const row of rows) {
      if (row.samples) continue;
      for (const first of choices([start],row,"first")) {
        const later=paths.map(path=>[...choices(path,row,"second")].find(x=>
          same(x.at(-1).input.event.payload,first.at(-1).input.event.payload)));
        if (later.some(x=>!x) || explored.stores+(1+later.length)*(row.caller ? 2 : 1)>bounds.stores) continue;
        row.samples=[await confirm(first)];
        for (const path of later) row.samples.push(await confirm(path));
        break;
      }
    }
    if (rows.every(r=>r.samples) || explored.stores>=bounds.stores) break;
  }
  result.gaps=[...gaps];
  return triggers.every(r=>r.samples);
}

export async function repeatEntry(compiler,file,digest,out) {
  const result={status:"unverified",bounds,explored:{decisions:0,stores:0},
    scope:"Successful fresh decisions in a single initial wait. A retry queues another request on the same operation. Its arguments may change.",
    limits:"Trust the checked source projection, Z3 and queue semantics. Guards may prevent a commit. SQLite examples simulate service replies and clocks. No promise of delivery or external effects."};
  try {
    const plan=inductionPlan(compiler,file,digest), model=candidate(plan);
    if (!model) return;
    const p=await enforcedProgram(compiler,file);
    requireThat(p.info.digest===plan.digest,"Program changed during retry analysis");
    const {possible,script,proof}=adjacency(plan,model);
    const rows=classify(p,model,possible);
    if (!rows) return;
    Object.assign(result,{digest:plan.digest,state:model.state,operation:model.operation,rows,proof});
    const fresh=await enforcedProgram(compiler,file,p);
    result.status=await examples(p,fresh,result) ? "proved" : "open";
    if (result.status==="proved") {
      result.maxQueued=2;
      result.retryOn=rows.filter(r=>r.first.retry).map(r=>r.event);
    }
    if (out) {
      proof.file="repeat-entry.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
  } catch (e) {
    result.status=e instanceof RequestMismatch ? "disagreement" : "unverified";
    result.error=e.message.slice(0,200);
  }
  return result;
}

const label=row=>row.caller ? row.event : row.event.split("::")[1];
function outcome(x,brief) {
  if (x.retry) return brief ? "requeue" : "queue one more request";
  if (x.keep) return brief ? "handled, waits" : "handled, keeping the same request outstanding";
  return x.ignored ? "ignored" : x.to;
}

export function repeatLines(result,brief=true) {
  if (result?.status!=="proved") return [];
  const {operation,state,rows}=result;
  const triggers=rows.filter(r=>r.first.retry);
  const name=r=>!r.caller && rows.some(c=>c.caller && c.event===label(r)) ? r.event : label(r);
  if (!triggers.length || !triggers.every(r=>r.samples)) return [];
  const confirmed=rows.filter(r=>r.samples);
  const priority=r=>r.first.retry ? 0 : !same(r.first,r.second) ? 1 : 2;
  const groups=Map.groupBy(confirmed.sort((a,b)=>priority(a)-priority(b)),r=>JSON.stringify([r.caller,r.first,r.second]));
  if (!brief) {
    const lines=["Proved on successful fresh decisions · "+operation+" queues at most twice. Only "+
      triggers.map(name).join(" or ")+" on the first wait can queue the second request."];
    for (const row of confirmed) lines.push("  "+state+" on "+row.event+" · first → "+
      outcome(row.first,false)+", retry → "+outcome(row.second,false)+".");
    return [...lines,"  SQLite committed "+result.explored.stores+" scripts with guards enabled. "+result.limits];
  }
  const head="Proved on commit · "+operation+" first / retry · ";
  const lines=[];
  for (const group of groups.values()) {
    const [{first,second}]=group;
    const previous=lines.at(-1);
    const text=group.map(name).join(" or ")+" → "+outcome(first,true)+
      (same(first,second) ? " both" : " / "+outcome(second,true))+".";
    if (previous && previous.length+1+text.length<=126) lines[lines.length-1]+=" "+text;
    else if (head.length+text.length<=126) lines.push(head+text);
  }
  if (lines.length===2) {
    const one=lines[0]+" "+lines[1].slice(head.length);
    const compact=one.replaceAll(" / ","/");
    if (compact.length<=126) return [compact];
  }
  return lines.slice(0,2);
}
