// Never manufacture the Writer's answer. Observe the committed task,
// its real waiting row (if any), and each public field in one snapshot.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {valueAt} from "./event-values.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,wireKey} from "./load.mjs";
import {change,observingInputs} from "./receipt-run.mjs";
import {checkCommands,RequestMismatch} from "./replay-commands.mjs";
import {conditionTerm,matchesCondition} from "./reply-conditions.mjs";
import {commitReplyStep,directReplyStep,replyPrefixes} from "./reply-prefixes.mjs";
import {callerId,callerSnapshot} from "./reply-table-local.mjs";
import {beforeCutoff} from "./reply-table-run.mjs";
import {withKey} from "./reply-text-value.mjs";
import {scriptedRun} from "./scripted-run.mjs";
import {rebootInputs,substitute,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

export const taskReadBounds={...prefixLimits,rows:24,steps:8,perGoal:4,goals:8,paths:24,assignments:16,decisions:360,stores:28};
const crash=s=>s.input.event?.kind.endsWith("::UncertainCrash");
const variables=(prior,context,input)=>({saved:prior.value,start:context,input:input.event.payload,now:input.atMs});
const fits=(c,v)=>!c.condition || matchesCondition(c.condition,v);

function read(p,claim,index,prior,context,input,caller,views) {
  const {field,cells}=claim, cell=cells[index], {state,waiting}=caller;
  const vars=variables(prior,context,input);
  check(prior.tag===claim.state && input.event.kind===claim.event && cells.every((c,i)=>fits(c,vars)===(i===index)) &&
    state.tag===cell.to && cell.terminal===p.machine.terminalTags.has(state.tag),"Different committed task reply");
  const expected=cell.value && valueAt(cell.value,vars);
  check(!cell.value || typeof expected==="string","Missing task read operand");
  if (cell.terminal) {
    check(!waiting && same(state.value,{tag:cell.variant}),"Different stored terminal constructor");
  } else {
    check(waiting?.operation===cell.call.operation && observed({saved:state.value},cell.stored)===expected,
      "Different saved value or missing Writer request");
    for (const key of cell.call.shared) check(observed({local:true,sent:waiting.subject},key)===expected,
      "Different value at "+key+" in the queued Writer request");
  }
  const want=cell.option==="Some"?{tag:"Some",value:expected}:cell.option==="None"?{tag:"None"}:expected;
  const shown=observed({display:views[field.view]},["display",...field.to].join("."));
  check(same(want,shown),"Different public task field "+[field.view,...field.to].join("."));
  return shown;
}

export async function replayTaskPrefix(p,path,finish) {
  const id=callerId(p,path);
  const dir=path.some(crash) && mkdtempSync(join(tmpdir(),"gamma-task-read-"));
  const witness={states:[],reboots:[],...(dir && {dbPath:join(dir,"task.db")})};
  const inputs=[], machine=observingInputs(p.machine,inputs);
  try {
    return await scriptedRun({...p,machine},async run=>{
      const issued=[], alarms=[];
      let prior,state,context,caller;
      for (const [i,step] of path.entries()) {
        prior=state;
        // A post-commit read can itself refuse a wrongly owned ticket.
        // Distinguish that disagreement from a failed attempt to commit.
        const owner=()=>run.store.db.prepare("SELECT machine_name FROM machine_owners WHERE instance_id=?").get(id);
        try { await commitReplyStep(run,step,inputs,alarms,check,id); }
        catch (e) {
          if (run.store.db.prepare("SELECT 1 FROM envelopes WHERE id=?").get(id))
            check(owner()?.machine_name===machine.name,"Different committed task owner");
          throw e;
        }
        check(owner()?.machine_name===machine.name,"Different committed task owner");
        state=run.state();
        context=run.store.getContext(id);
        const row=run.store.db.prepare("SELECT context_json FROM envelopes WHERE id=?").get(id);
        check(row && same(state,step.frame.state) && same(context,step.frame.context) && same(JSON.parse(row.context_json),context),
          "SQLite changed the task state or launch context");
        checkCommands(run,issued,step,id);
        caller=callerSnapshot(p,id,run,path.slice(0,i+1));
      }
      check(caller && inputs.length===path.length && same(witness.states,path.map(s=>s.frame.state)) &&
        witness.reboots.length===path.filter(crash).length,"Different task decision or restart history");
      return finish(run,{inputs,prior,context,state,caller,reboots:witness.reboots});
    },{witness,id});
  } finally {
    if (dir) rmSync(dir,{recursive:true,force:true});
  }
}

export function replayTaskReads(p,path,claims,index) {
  return replayTaskPrefix(p,path,(_run,{inputs,prior,context,state,caller,reboots})=>{
    const views=Object.fromEntries([...new Set(claims.map(c=>c.field.view))].map(k=>[k,p.views[k](state)]));
    const shown=claims.map(c=>read(p,c,index,prior,context,inputs.at(-1),caller,views));
    return {case:index,inputs,prior,context,state,caller,shown,reboots};
  });
}

// Prefer changing only the receipt, then a separate earlier value. For a
// payload-free refusal change a launch argument, keeping the ticket fixed.
function* changes(plan,p,path) {
  for (let i=path.length-1;i>=0;i--) {
    const {input}=path[i], {init,event}=input, role=init?"start":"input";
    if (event && /::(UncertainCrash|TimedOut|Expired)$/.test(event.kind)) continue;
    const h=plan.handlers.find(h=>h.from===(path[i-1]?.frame.state.tag??null) && h.event===(event?.kind??null));
    for (const [key,type] of Object.entries(h.shape)) {
      if (type!=="String" || key.includes("#") || (key!==role && !key.startsWith(role+".")) ||
          init && wireKey(key.slice(6))===p.key) continue;
      const old=init??event.payload, value=observed({[role]:old},key);
      const next=substitute(old,{[key]:value==="other / Δ"?"second":"other / Δ"},[role]);
      const alt=init?{...input,init:next}:{...input,event:{...event,payload:next}};
      yield {i,alt};
    }
  }
}

export async function taskReadExamples(plan,p,fresh,h,claims,explored,gaps) {
  const bounds=taskReadBounds, [claim]=claims, found=new Map();
  const full=()=>explored.stores>=bounds.stores || explored.decisions>=bounds.decisions;
  const goals=claim.cells.map((cell,index)=>({h,goal:cell.condition?conditionTerm(h,cell.condition,plan.strings):"true",
    target:{cell,event:h.event,index}}));
  const seekCrash=plan.handlers.some(x=>x.event?.endsWith("::UncertainCrash") && x.routes.some(r=>r.to===h.from));
  const need=t=>!found.has(t) || seekCrash && !found.get(t).some(e=>e.reboots.length);
  function step(path,input) {
    if (full() || !valid(p,input) || path.at(-1)?.frame.waiting || input.event?.kind===p.machine.local.reply) return;
    explored.decisions++;
    return directReplyStep(p,path.at(-1)?.frame,input,gaps);
  }
  async function replay(path,index) {
    explored.stores++;
    try {return await replayTaskReads(fresh,path,claims,index);}
    catch(e) {
      if (e instanceof RequestMismatch) throw e;
      gaps.add(e.message.slice(0,120));
    }
  }
  async function controls(path,target,examples) {
    const kinds=new Set(), [base]=examples;
    for (const {i,alt} of changes(plan,p,path)) {
      const kind=i===path.length-1?"reply":"earlier";
      if (kinds.has(kind) || full()) continue;
      const other=path.slice(0,i);
      for (let j=i;j<path.length;j++) {
        const next=step(other,i===j?alt:path[j].input);
        if (!next || next.frame.state.tag!==path[j].frame.state.tag) break;
        other.push(next);
      }
      if (other.length!==path.length || full()) continue;
      const frame=other.at(-2).frame, last=other.at(-1).input;
      if (!fits(target.cell,variables(frame.state,frame.context,last))) continue;
      const example=await replay(other,target.index);
      if (!example) continue;
      const edit=change(base.inputs,example.inputs,true);
      check(edit && Number(edit.path[0])===i && example.caller.id===base.caller.id,
        "Different task control prefix or service ticket");
      examples.push({...example,change:{kind,...edit}});
      kinds.add(kind);
      explored.changes++;
    }
  }
  async function visit(steps,target,path=[]) {
    const [s,...rest]=steps, frame=path.at(-1)?.frame;
    if ((frame?.state.tag??null)!==s.from) return;
    for (const input of s.inputs??rebootInputs(p,s,frame,gaps)) {
      if (full() || !need(target)) return;
      if (!rest.length && !fits(target.cell,variables(frame.state,frame.context,input))) continue;
      const next=step(path,input);
      if (!next) continue;
      const more=[...path,next];
      if (rest.length) {
        if (next.frame.state.tag===s.to) await visit(rest,target,more);
      } else if (!found.has(target) || more.some(crash)) {
        const example=await replay(more,target.index);
        if (!example) continue;
        if (found.has(target)) found.get(target).push(example);
        else {
          const examples=[example];
          found.set(target,examples);
          await controls(more,target,examples);
        }
      }
    }
  }
  for (const {steps,target} of proposals(plan,goals,{explored:{assignments:0}},gaps,bounds,beforeCutoff)) {
    if (!full() && need(target)) await visit(steps,target);
    if (!full() && need(target) && p.key) {
      const key=rebootInputs(p,steps[0],undefined,gaps)[0]?.init?.[p.key];
      const aligned=withKey(steps,p.key,key);
      if (aligned) await visit(aligned,target);
    }
    if (full() || goals.every(g=>!need(g.target))) break;
  }
  const job={state:claim.state,operation:claim.event.split("::")[0]};
  if (!full() && found.size!==goals.length) {
    for (const {path,step,target} of replyPrefixes(plan,p,job,goals,found,explored,gaps,bounds)) {
      await visit([step],target,path);
      if (full() || found.size===goals.length) break;
    }
  }
  requireThat(found.size===goals.length,"Missing a committed task reading for every alternative");
  return goals.flatMap(g=>found.get(g.target));
}
