// Test an answer against the exact attempt it settles in SQLite.
// Hypotheses about matching fields can guide test inputs. Never use
// them as preconditions or as evidence about an actual service.
import { ContractError,sameValue as same } from "../../../runtime/src/index.ts";
import { compareAnswers } from "./answer-fields.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { decision,commitStep } from "./guided-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { and,or } from "./induction-logic.mjs";
import { requireThat,wireKey } from "./load.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault,inputsFor,valid } from "./source-inputs.mjs";
import { prefixLimits,proposals,rename } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

export const needsPeer = "Local calls need --recover and a peer for examples";
const bounds = {...prefixLimits,goals:40,paths:80,assignments:28,decisions:512,replays:24};
const pathOf = k=>k.split(".").slice(1).map(wireKey).join(".");
const value = (body,path)=>!path ? body : path.split(".").reduce((v,k)=>v?.[k],body);

function goals(questions) {
  const targets = [];
  for (const {group,row} of questions) {
    if (row.excluded) continue;
    const choices = row.fields.filter(f=>f.selection);
    const fixed = choices.filter(f=>f.comparison==="equal");
    const different = choices.filter(f=>f.comparison!=="equal");
    const suspect = fixed.length && different.length;
    for (const {h,r} of group) {
      // Prefer a contrast changing one coordinate of an otherwise
      // matching answer. Also ask for a real example without restrictions.
      for (const field of different) targets.push({h,r,target:{row,field,rank:suspect ? 0 : 3}});
      targets.push({h,r,target:{row,rank:fixed.length ? 1 : 2}});
    }
  }
  return targets.sort((a,b)=>a.target.rank-b.target.rank);
}

function restrict(path) {
  const i = path.length-1;
  const {h,target:{row,field}} = path[i];
  if (!field) return "true";
  const choices = [];
  for (let j=i-1; j>=0; j--) {
    const {r} = path[j];
    for (const s of r.sends) if (s.operation===row.operation) {
      const clauses = [rename(s.when,j)];
      for (const f of row.fields) if (f.selection) {
        const left = Object.keys(s.fields).find(k=>pathOf(k)===f.request);
        const right = Object.keys(h.vars).find(k=>(k==="input"||k.startsWith("input.")) && pathOf(k)===f.answer);
        if (left && right) clauses.push("("+(field===f ? "distinct" : "=")+" "+
          rename(s.fields[left],j)+" "+rename(h.vars[right],i)+")");
      }
      choices.push(and(clauses));
    }
    if (r.entered) break;
  }
  return or(choices);
}

async function confirm(p,path,row) {
  return scriptedRun(p,async run=>{
    const trace = [], issued = [], alarms = [];
    for (const step of path) {
      const before = run.state && trace.length ? run.state() : undefined;
      const delivered = await commitStep(run,step);
      checkCommands(run,issued,step);
      if (step.input.event?.timerId!==undefined) {
        // SQLite numbers all timers ever issued. The decision explorer
        // indexes only the active ones. Keep the actual ID in the trace.
        alarms.push({step:trace.length,active:step.input.event.timerId,stored:delivered.event.timerId});
      }
      trace.push({ atMs:step.input.atMs,...delivered });
      requireThat(same(run.state(),step.frame.state),"Different stored state");
      if (step!==path.at(-1)) continue;
      const e = delivered.event;
      requireThat(before?.tag===row.state && e.kind===row.event && run.state().tag===row.to &&
        step.steps.length===1 && !step.steps[0].deferred && !step.steps[0].ignored,"Different reply transition");
      const call = run.calls.find(c=>c.attemptId===e.attemptId);
      requireThat(call?.kind===row.operation && call.claimGen===e.claimGen,"Different handoff");
      return {trace,call,answer:e.payload,...(alarms.length && {alarms})};
    }
  },{startMs:path[0].input.atMs});
}

export function observeAnswer(result,row,witness) {
  let index;
  const ref = ()=>index??=result.traces.push(witness)-1;
  if (row.excluded) {
    result.disagreement = {event:row.event,state:row.state,to:row.to,excluded:true,trace:ref()};
    return;
  }
  for (const field of row.fields) {
    const x=value(witness.call.payload,field.request), y=value(witness.answer,field.answer);
    requireThat(["string","number","boolean"].includes(typeof x) && typeof x===typeof y,"Missing comparison value");
    const relation = x===y ? "equal" : "different";
    if (field.comparison!=="open" && field.comparison!==relation) {
      result.disagreement = {event:row.event,state:row.state,to:row.to,...field,trace:ref()};
      return;
    }
    field.examples??={};
    field.examples[relation]??=ref();
  }
  row.witness??=ref();
}

async function exercise(compiler,file,plan,questions,result,gaps) {
  const p = await enforcedProgram(compiler,file);
  requireThat(p.info.digest===plan.digest,"Build changed during answer field comparison");
  if (p.machine.local) { gaps.add(needsPeer); return; }
  let x=result.explored;
  const tried=new Set();
  const full=()=>result.disagreement || x.replays>=bounds.replays || x.decisions>=bounds.decisions;
  let fresh;
  async function visit(steps,frame,path,{row,field}) {
    const step = steps[path.length];
    if ((frame?.state.tag??null)!==step.from) return;
    const inputs = inputsFor(p,step,frame,gaps);
    if (field && path.length===steps.length-1 && frame) {
      // Equal-operation calls may have different bodies. The constraint
      // may fit only one of the actual pending attempts.
      const matches = input=>{
        const call = frame.pending.find(c=>c.attemptId===input.event?.attemptId);
        return call && !same(value(call.payload,field.request),value(input.event?.payload,field.answer));
      };
      inputs.sort((a,b)=>Number(matches(b))-Number(matches(a)));
    }
    for (const input of inputs) {
      if (full()) return;
      if (!valid(p,input) || input.atMs>bounds.elapsedMs) continue;
      let next;
      x.decisions++;
      try { next=decision(p,frame,input); }
      catch (e) {
        if (fault(e) || e instanceof ContractError) { gaps.add(e.name); continue; }
        throw e;
      }
      if (next.frame?.state.tag!==step.to) continue;
      const prefix=[...path,{input,...next}];
      if (prefix.length<steps.length) {
        if (await visit(steps,next.frame,prefix,{row,field})) return true;
        continue;
      }
      if (next.steps.length!==1 || next.steps[0].deferred || next.steps[0].ignored) continue;
      const key=JSON.stringify(prefix.map(s=>s.input));
      if (tried.has(key)) continue;
      tried.add(key);
      fresh??=await program(compiler,file,p);
      requireThat(fresh.info.digest===plan.digest,"Build changed before answer replay");
      x.replays++;
      let witness;
      try { witness=await confirm(fresh,prefix,row); }
      catch (e) {
        if (e instanceof RequestMismatch) {
          result.disagreement={event:row.event,state:row.state,to:row.to,error:e.message};
          return;
        }
        gaps.add(e.message.slice(0,128)); continue;
      }
      x.confirmed++;
      if (x===result.explored.additional) witness.additional = true;
      observeAnswer(result,row,witness);
      if (!field || field.examples?.different!==undefined || result.disagreement) return true;
    }
  }
  async function run(targets,limits,source=plan) {
    for (const {steps,target} of proposals(source,targets,{explored:x},gaps,limits,restrict)) {
      const {field,row}=target;
      if (field ? field.examples?.different!==undefined : row.witness!==undefined) continue;
      await visit(steps,undefined,[],target);
      if (result.disagreement) break;
      if (full()) { gaps.add("execution budget"); break; }
    }
  }
  await run(goals(questions),bounds);
  if (result.disagreement) return;
  // A wide early record can use up the short paths before we even ask
  // about later replies. Give the remaining outcomes a separate turn.
  // A successful path with matching data may hide an omitted comparison.
  // Where other selected fields must agree, retry the exceptional field
  // even if this destination already has a positive example.
  const extra = goals(questions).filter(({target:{field,row,rank}})=>
    field ? rank===0 && field.examples?.different===undefined : row.witness===undefined
  );
  if (!extra.length) return;
  x = result.explored.additional = { paths:0,satisfiable:0,assignments:0,decisions:0,replays:0,confirmed:0 };
  // Spend the extra paths first on replies that change stored data.
  // Omitting an uninteresting stay here can only lose a proposed input.
  const reply = h=>Number(!!h.event?.includes("::"));
  const handlers = plan.handlers.map(h=>({...h,routes:h.routes.filter(r=>
    r.entered || r.sends.length || Object.entries(r.updates).some(([k,v])=>h.vars[k]!==v)
  )})).sort((a,b)=>reply(b)-reply(a));
  await run(extra,bounds,{...plan,handlers});
}

export async function answerFields(compiler,file,digest,out) {
  const gaps = new Set();
  let result;
  try {
    const plan=inductionPlan(compiler,file,digest);
    const study=compareAnswers(plan,out);
    if (!study) return;
    result=study.result;
    result.bounds=bounds;
    result.explored={paths:0,satisfiable:0,assignments:0,decisions:0,replays:0,confirmed:0};
    result.traces=[];
    await exercise(compiler,file,plan,study.questions,result,gaps);
    if (result.disagreement) result.status="disagreement";
    else if (result.traces.length) result.status="analyzed";
  } catch (error) {
    result??={};
    result.status="unverified";
    result.error=error.message.slice(0,225);
  }
  return {...result,gaps:[...gaps]};
}
