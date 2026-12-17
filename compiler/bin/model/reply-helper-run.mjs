// The queue, alarm, reply and public read must all survive a new build
// and a fresh SQLite history. Never edit a snapshot to satisfy a branch.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {sameValue as same} from "../../../runtime/src/index.ts";
import {evaluate} from "./decision-rule.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat} from "./load.mjs";
import {change,observingInputs} from "./receipt-run.mjs";
import {checkCommands,RequestMismatch} from "./replay-commands.mjs";
import {conditionTerm,matchesCondition} from "./reply-conditions.mjs";
import {commitReplyStep,directReplyStep} from "./reply-prefixes.mjs";
import {scriptedRun} from "./scripted-run.mjs";
import {rebootInputs,substitute,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

export const helperBounds={...prefixLimits,rows:24,steps:8,perGoal:6,stores:64,decisions:1200,changes:24};
const crash=s=>s.input.event?.kind.endsWith("::UncertainCrash");
const vars=(state,context,{event,atMs})=>({saved:state.value,start:context,input:event.payload,now:atMs});
const applies=(c,v)=>!c.condition || matchesCondition(c.condition,v);

function result(parts,v) {
  const xs=parts.map(x=>evaluate(x,v));
  check(xs.every(x=>x!==undefined) && (xs.length===1 || xs.every(x=>typeof x==="string")),
    "Unknown view operand at replay");
  return xs.length===1 ? xs[0] : xs.join("");
}

export function helperExample(claim,e) {
  const {cells,state,event}=claim, cell=cells[e.case],last=e.inputs.at(-1);
  if (!cell || e.prior.tag!==state || last.event.kind!==event || e.state.tag!==cell.to) return false;
  const v=vars(e.prior,e.context,last);
  return cells.every((c,i)=>applies(c,v)===(e.case===i)) &&
    e.shown===result(cell.parts,v) && e.shown===result(cell.source,{saved:e.state.value});
}

export async function replayHelper(p,path,claim,index) {
  const dir=path.some(crash) && mkdtempSync(join(tmpdir(),"gamma-view-reply-"));
  const witness={states:[],reboots:[],...(dir && {dbPath:join(dir,"run.db")})};
  const inputs=[],machine=observingInputs(p.machine,inputs);
  try {
    return await scriptedRun({...p,machine},async run=>{
      const issued=[],alarms=[];
      let prior,state,context;
      for (const [i,step] of path.entries()) {
        prior=state;
        await commitReplyStep(run,step,inputs,alarms,check,"sample");
        const {db}=run.store;
        const row=db.prepare("SELECT * FROM envelopes WHERE id='sample'").get();
        state=JSON.parse(row.state_json);
        context=JSON.parse(row.context_json);
        check(!db.isTransaction && row.ver===i+1 && row.schema_ver===machine.version &&
          row.is_terminal===Number(machine.terminalTags.has(state.tag)) &&
          same(state,run.state()) && same(state,step.frame.state) && same(context,step.frame.context),
          "Different committed reply state or context");
        checkCommands(run,issued,step);
      }
      const last=inputs.at(-1),{cells,field}=claim,cell=cells[index];
      check(inputs.length===path.length && same(witness.states,path.map(s=>s.frame.state)) &&
        witness.reboots.length===path.filter(crash).length && prior.tag===claim.state &&
        last.event.kind===claim.event && state.tag===cell.to && machine.terminalTags.has(state.tag)===cell.terminal,
        "Different reply history for public view");
      const shown=observed({display:p.views[field.view](state)},["display",...field.to].join("."));
      const example={case:index,inputs,prior,context,state,shown,reboots:witness.reboots};
      check(helperExample(claim,example),"View differs from its source or predicted reply value");
      return example;
    },{witness});
  } finally {
    if (dir) rmSync(dir,{recursive:true,force:true});
  }
}

// Contrast the same branch with another real input. Earlier callers,
// prior replies and the launch can all supply a saved operand.
function* alternatives(plan,path) {
  for (let i=path.length-1;i>=0;i--) {
    const {input}=path[i],{event,init}=input;
    if (event && (event.timerId || /::(TimedOut|UncertainCrash|Expired)$/.test(event.kind))) continue;
    const h=plan.handlers.find(h=>h.from===(path[i-1]?.frame.state.tag??null) && h.event===(event?.kind??null));
    for (const key of Object.keys(h.shape)) {
      if (!(init ? /^(init|start)\./ : /^input(\.|$)/).test(key) || key.includes("#")) continue;
      const x=observed({start:init,init,input:event?.payload},key);
      const values=typeof x==="string" ? ["second / β","B"] : typeof x==="boolean" ? [!x] :
        Number.isSafeInteger(x) ? [x+1,x-1].filter(Number.isSafeInteger) : [];
      for (const y of values) if (x!==y) {
        const value=substitute(init??event.payload,{[key]:y},["start","init","input"]);
        yield {i,alt:init ? {...input,init:value} : {...input,event:{...event,payload:value}}};
      }
    }
  }
}

// The prefix model omits executable guards. A valid integer chosen far
// from a boundary may be rejected. Try nearby literals on the reply
// itself and require the same case, real guard and SQLite transaction.
function* candidates(plan,p,h,s,frame,gaps) {
  const seeds=rebootInputs(p,s,frame,gaps);
  yield* seeds;
  if (s.to || !p.machine.protocol.guarded) return;
  const cuts=new Set([0,1,...plan.constants.slice(0,12).flatMap(n=>[n,n-1,n+1])]);
  for (const [key,type] of Object.entries(h.shape)) {
    if (!/^input(\.|$)/.test(key) || !["Int","Nat"].includes(type)) continue;
    for (const input of seeds) for (const n of cuts) if (Number.isSafeInteger(n)) {
      const payload=substitute(input.event.payload,{[key]:n},["input"]);
      yield {...input,event:{...input.event,payload}};
    }
  }
}

export async function helperExamples(plan,p,fresh,h,claim,explored,gaps) {
  const bounds=helperBounds,found=new Set(),examples=[];
  const goals=claim.cells.map((c,index)=>({h,target:index,goal:c.condition?conditionTerm(h,c.condition,plan.strings):"true"}));
  const full=()=>explored.decisions>=bounds.decisions || explored.stores>=bounds.stores;
  function step(path,input) {
    if (full() || !valid(p,input)) return;
    explored.decisions++;
    return directReplyStep(p,path.at(-1)?.frame,input,gaps);
  }
  async function run(path,index) {
    explored.stores++;
    try { return await replayHelper(fresh,path,claim,index); }
    catch(e) {
      if (e instanceof RequestMismatch) throw e;
      gaps.add(e.message.slice(0,100));
    }
  }
  async function control(path,index,base) {
    const cell=claim.cells[index];
    if (!cell.parts.some(Array.isArray)) return;
    for (const {i,alt} of alternatives(plan,path)) {
      if (full() || explored.changes>=bounds.changes) return;
      const other=path.slice(0,i);
      for (let j=i;j<path.length;j++) {
        const next=step(other,j===i?alt:path[j].input);
        if (!next || next.frame.state.tag!==path[j].frame.state.tag) break;
        other.push(next);
      }
      if (other.length!==path.length) continue;
      const {state,context}=other.at(-2).frame,v=vars(state,context,other.at(-1).input);
      if (!applies(cell,v) || result(cell.parts,v)===base.shown) continue;
      const changed=await run(other,index);
      if (!changed) continue;
      const diff=change(base.inputs,changed.inputs,true);
      check(diff && changed.shown!==base.shown,"Control did not change one input and the answer");
      examples.push({...changed,change:diff});
      explored.changes++;
      return;
    }
  }
  for (const {target:index,steps} of proposals(plan,goals,{explored:{assignments:0}},gaps,bounds)) {
    if (found.has(index)) continue;
    const path=[],cell=claim.cells[index];
    for (const s of steps) {
      const frame=path.at(-1)?.frame;
      if ((frame?.state.tag??null)!==s.from) break;
      for (const input of candidates(plan,p,h,s,frame,gaps)) {
        if (!s.to && !applies(cell,vars(frame.state,frame.context,input))) continue;
        const next=step(path,input);
        if (next?.frame.state.tag!==(s.to??cell.to)) continue;
        path.push(next);
        break;
      }
      if (path.at(-1)?.frame===frame) break;
    }
    if (path.length!==steps.length || full()) continue;
    const sample=await run(path,index);
    if (!sample) continue;
    found.add(index);
    examples.push(sample);
    await control(path,index,sample);
    if (found.size===goals.length || full()) break;
  }
  requireThat(found.size===goals.length,"Missing guarded SQLite history for a public case");
  return examples;
}
