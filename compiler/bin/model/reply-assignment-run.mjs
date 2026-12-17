// Source paths and verified reply examples propose inputs only. On a
// fresh build check the deciding payload, the saved assignment and the
// public copy together after the SQLite transaction has committed.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ContractError,sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {optionsMatch} from "./event-options.mjs";
import {guard} from "./event-rules.mjs";
import {valueAt} from "./event-values.mjs";
import {eventWords} from "./event-words.mjs";
import {commitStep,decision} from "./guided-replay.mjs";
import {and,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat} from "./load.mjs";
import {change,observingInputs} from "./receipt-run.mjs";
import {checkCommands,RequestMismatch} from "./replay-commands.mjs";
import {matchesCondition} from "./reply-conditions.mjs";
import {beforeCutoff} from "./reply-table-run.mjs";
import {withKey} from "./reply-text-value.mjs";
import {scriptedRun} from "./scripted-run.mjs";
import {fault,rebootInputs,substitute,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

export const assignmentBounds={...prefixLimits,rows:16,steps:8,paths:24,perGoal:4,assignments:16,stores:48,decisions:480,changes:24};
const saved=c=>c.values.filter(v=>/^saved(\.|$)/.test(v.field));
const crash=s=>s.input.event?.kind.endsWith("::UncertainCrash");
const variables=(frame,{event,atMs})=>({input:event.payload,now:atMs,saved:frame.state.value,start:frame.context});

function choose(claim,prior,input) {
  if (prior.state.tag!==claim.state || input.event?.kind!==claim.event) return;
  const vars=variables(prior,input);
  const cases=claim.cells.map((c,i)=>!c.condition || matchesCondition(c.condition,vars)?i:null).filter(i=>i!==null);
  check(cases.length===1,"Reply matched zero or several assignment rules");
  return cases[0];
}

export async function replayAssignments(p,path,claim,copies,index) {
  check(same(eventBoundary(p).boundary,claim.boundary),"Changed executable checks on the committing reply");
  const dir=path.some(crash) && mkdtempSync(join(tmpdir(),"gamma-fields-"));
  const witness={states:[],reboots:[],...(dir && {dbPath:join(dir,"run.db")})};
  const inputs=[], machine=observingInputs(p.machine,inputs);
  try {
    return await scriptedRun({...p,machine},async run=>{
      const issued=[];
      let prior;
      for (const [i,step] of path.entries()) {
        if (i) prior=run.state();
        const delivered=await commitStep(run,step,check);
        check(same(run.state(),step.frame.state) && same(run.store.getContext("sample"),step.frame.context),
          "SQLite stored a different reply state or context");
        // Symbolic timer ordinals are translated to durable row IDs.
        // Every other argument must survive the entire prefix verbatim.
        const planned=step.input.event?.timerId ? {...step.input,event:{...step.input.event,
          timerId:delivered.event.timerId}} : step.input;
        check(same(inputs[i],{atMs:step.input.atMs,...delivered}) && same(inputs[i],planned),
          "Different reply arguments at the decision");
        checkCommands(run,issued,step);
      }
      check(inputs.length===path.length && same(witness.states,path.map(s=>s.frame.state)) &&
        witness.reboots.length===path.filter(crash).length,"Changed committed inputs, states or restarts");
      const input=inputs.at(-1),state=run.state(),context=run.store.getContext("sample");
      check(!run.store.db.isTransaction && same(input,path.at(-1).input) && choose(claim,{state:prior,context},input)===index &&
        state.tag===claim.cells[index].to && machine.terminalTags.has(state.tag)===claim.cells[index].terminal,
        "The committed reply reached a different assignment");
      const cell=claim.cells[index],queued=path.at(-1).queued.flat(), [request]=queued;
      check(queued.length===Number(!!cell.queue) && (!cell.queue ||
        request.kind===cell.queue.operation && !!request.readonly===(cell.queue.kind==="read")),
        "Different operation after the committed reply");
      const vars={...variables({state:prior,context},input),sent:request?.payload};
      const output={saved:state.value,sent:vars.sent};
      check(optionsMatch(cell,vars,output),"Different optional assignment after the reply");
      // An alternative can return a literal in a field copied by a sibling.
      // Read each implicated view on every alternative, even when this one copies nothing.
      const views=Object.fromEntries([...new Set(copies.flat().map(c=>c.view))].map(k=>[k,p.views[k](state)]));
      for (const {field,value} of cell.values) {
        const expected=valueAt(value,vars);
        const actual=field==="timeout"?request?.timeoutMs:field==="safeUntil"?request?.safeUntilMs:observed(output,field);
        check(expected!==undefined && actual===expected,"Different assignment to "+field);
      }
      for (const {view,to,some,value} of copies[index]) {
        const expected=valueAt(value,vars);
        const visible=observed({display:views[view]},["display",...to].join("."));
        check(same(visible,some?{tag:"Some",value:expected}:expected),"Different public value in "+[view,...to].join("."));
      }
      return {case:index,inputs,prior,context,state,views,reboots:witness.reboots};
    },{witness});
  } finally {
    if (dir) rmSync(dir,{recursive:true,force:true});
  }
}

function* variations(p,h,claim,frame,input,index) {
  const assignments=saved(claim.cells[index]);
  if (/::(Expired|TimedOut|UncertainCrash)$/.test(h.event) || !assignments.length) return;
  const before=variables(frame,input);
  const fields=Object.keys(h.shape).filter(k=>/^input(\.|$)/.test(k) && !k.includes("#"));
  const numbers=fields.map(k=>observed(before,k)).filter(Number.isSafeInteger);
  for (const key of fields) {
    const old=observed(before,key);
    const choices=typeof old==="string" ? ["other / Δ","second"] : typeof old==="boolean" ? [!old] :
      Number.isSafeInteger(old) ? [old+1,Math.max(...numbers)+1,old-1,0,1].filter(Number.isSafeInteger) : [];
    for (const next of choices) {
      if (next===old) continue;
      const payload=substitute(input.event.payload,{[key]:next},["input"]);
      const alt={...input,event:{...input.event,payload}};
      if (!assignments.some(c=>valueAt(c.value,before)!==valueAt(c.value,{...before,input:payload}))) continue;
      if (!valid(p,alt)) continue;
      const condition=claim.cells[index].condition;
      if (condition && !matchesCondition(condition,{...before,input:payload})) continue;
      yield alt;
      break;
    }
  }
}

// A guard can require two identifiers to match. Asking for a different
// launch, prior or reply field jointly with the guard avoids accidentally
// showing the right answer only because all sample text was identical.
function distinctText(plan,handler,claim,copies) {
  const {shape,vars}=handler;
  const text=Object.keys(shape).filter(k=>shape[k]==="String" && vars[k] && !k.includes("#"));
  return copies.flatMap((outputs,i)=>{
    const comparisons=outputs.flatMap(({value:{key}})=>!text.includes(key)?[]:
      text.filter(k=>k!==key).map(k=>"(distinct "+vars[key]+" "+vars[k]+")"));
    if (!comparisons.length) return [];
    const goal=and([guard(handler,claim.cells[i],plan.strings),or(comparisons)]);
    return [{h:handler,goal}];
  });
}

export async function confirmAssignments(plan,p,fresh,h,claim,copies,suggestions,explored,gaps) {
  const bounds=assignmentBounds;
  const found=new Map(), controls=[], full=()=>explored.stores>=bounds.stores || explored.decisions>=bounds.decisions;
  async function visit(steps,path=[],frame) {
    const step=steps[path.length], last=path.length+1===steps.length;
    if ((frame?.state.tag??null)!==step.from) return;
    const seeds=step.fields ? rebootInputs(p,step,frame,gaps) : [step.input];
    for (const input of seeds) {
      if (full() || found.size===claim.cells.length) return;
      if (!valid(p,input)) continue;
      explored.decisions++;
      let next;
      try { next=decision(p,frame,input); }
      catch(e) {
        if (!(fault(e) || e instanceof ContractError)) throw e;
        gaps.add(e.name);
        continue;
      }
      if (!next.frame || next.steps.length!==1 || next.steps[0].ignored || next.steps[0].deferred) continue;
      const more=[...path,{input,...next}];
      if (!last) {
        if (!step.to || next.frame.state.tag===step.to) await visit(steps,more,next.frame);
        continue;
      }
      const index=choose(claim,frame,input);
      if (index===undefined || found.has(index)) continue;
      explored.stores++;
      try {
        const replay=await replayAssignments(fresh,more,claim,copies,index);
        found.set(index,replay);
        // A tie can make the wrong operand appear correct. When possible
        // replay the same prefix and change just one deciding input.
        for (const alt of variations(p,h,claim,frame,input,index)) {
          if (full() || explored.changes>=bounds.changes) break;
          explored.decisions++;
          let other;
          try { other=decision(p,frame,alt); }
          catch(e) {
            if (!(fault(e) || e instanceof ContractError)) throw e;
            continue;
          }
          if (!other.frame || other.steps.length!==1 || choose(claim,frame,alt)!==index) continue;
          explored.stores++;
          const res=await replayAssignments(fresh,[...path,{input:alt,...other}],claim,copies,index);
          const diff=change(input.event.payload,alt.event.payload,true);
          check(diff && same(replay.inputs.slice(0,-1),res.inputs.slice(0,-1)) && same(replay.prior,res.prior) &&
            same(replay.context,res.context) && !same(replay.state,res.state),"Reply control did not change the saved payload");
          controls.push({...res,change:diff,publicChange:!same(replay.views,res.views)});
          explored.changes++;
        }
      } catch(e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,110));
      }
    }
  }
  const handler=eventWords(plan,h);
  const separate=distinctText(plan,handler,claim,copies);
  if (separate.length) {
    const stats={explored:{assignments:0}};
    const extra={...bounds,perGoal:1,assignments:Math.min(4,separate.length)};
    for (const {steps} of proposals(plan,separate,stats,gaps,extra,beforeCutoff)) {
      await visit(steps);
      if (full() || found.size===claim.cells.length) break;
    }
  }
  for (const {trace} of suggestions) {
    if (trace.length>bounds.steps || trace.at(-1)?.from!==claim.state || trace.at(-1).event?.kind!==claim.event) continue;
    await visit(trace.map(({from,atMs,init,event})=>({from,input:init?{atMs,init}:{atMs,event}})));
  }
  if (found.size!==claim.cells.length && !full()) {
    const goals=claim.cells.flatMap((c,i)=>found.has(i)?[]:[{h:handler,goal:guard(handler,c,plan.strings)}]);
    for (const {steps} of proposals(plan,goals,{explored:{assignments:0}},gaps,bounds,beforeCutoff)) {
      await visit(steps);
      if (!full() && p.key && found.size!==claim.cells.length) {
        const actual=rebootInputs(p,steps[0],undefined,gaps)[0]?.init?.[p.key];
        const aligned=withKey(steps,p.key,actual);
        if (aligned) await visit(aligned);
      }
      if (full() || found.size===claim.cells.length) break;
    }
  }
  if (full()) gaps.add("budget");
  requireThat(found.size===claim.cells.length,"Missing a committed example for each reply assignment");
  return [...found.values(),...controls];
}
