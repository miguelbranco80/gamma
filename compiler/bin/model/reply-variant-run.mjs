// Replay proposed histories through a fresh SQLite runner. The final
// equation uses the actual deciding reply, prior payload and context.
// An UncertainCrash must come from reopening an outstanding write.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly as check} from "./early-input-run.mjs";
import {valueAt} from "./event-values.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat} from "./load.mjs";
import {change,observingInputs} from "./receipt-run.mjs";
import {checkCommands,RequestMismatch} from "./replay-commands.mjs";
import {conditionTerm,matchesCondition} from "./reply-conditions.mjs";
import {commitReplyStep,directReplyStep,replyPrefixes} from "./reply-prefixes.mjs";
import {scriptedRun} from "./scripted-run.mjs";
import {rebootInputs,substitute,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

export const variantBounds={...prefixLimits,rows:24,steps:8,paths:16,perGoal:3,decisions:500,stores:48,changes:16};
const crash=s=>s.input.event?.kind.endsWith("::UncertainCrash");
const vars=(state,context,{event,atMs})=>({saved:state.value,start:context,input:event.payload,now:atMs});
const applies=(c,v)=>!c.condition || matchesCondition(c.condition,v);

function expected({tag,values},v) {
  if (!values.length) return {tag};
  const fields={};
  for (const {tail,value} of values) {
    const x=valueAt(value,v);
    check(x!==undefined,"Missing variant operand");
    fields["payload"+tail]=x;
  }
  return {tag,value:substitute(undefined,fields,["payload"])};
}

export async function replayVariant(fresh,path,claim,index) {
  const dir=path.some(crash) && mkdtempSync(join(tmpdir(),"gamma-variant-"));
  const witness={states:[],reboots:[],...(dir && {dbPath:join(dir,"run.db")})};
  const inputs=[], machine=observingInputs(fresh.machine,inputs);
  try {
    return await scriptedRun({...fresh,machine},async run=>{
      const issued=[],alarms=[];
      let prior,state,context;
      for (const step of path) {
        prior=state;
        await commitReplyStep(run,step,inputs,alarms,check,"sample");
        const {db}=run.store;
        const row=db.prepare("SELECT state_json,context_json,is_terminal FROM envelopes WHERE id='sample'").get();
        check(row,"Missing committed SQLite state");
        state=JSON.parse(row.state_json);
        context=JSON.parse(row.context_json);
        check(!db.isTransaction && same(state,run.state()) && same(state,step.frame.state) &&
          same(context,step.frame.context) && row.is_terminal===Number(machine.terminalTags.has(state.tag)),
          "SQLite stored a different variant state or context");
        checkCommands(run,issued,step);
      }
      const last=inputs.at(-1), {field,cells}=claim, cell=cells[index];
      check(inputs.length===path.length && same(witness.states,path.map(s=>s.frame.state)) &&
        witness.reboots.length===path.filter(crash).length && prior.tag===claim.state && last.event.kind===claim.event &&
        state.tag===cell.to && machine.terminalTags.has(state.tag)===cell.terminal,"Different committed variant history");
      const v=vars(prior,context,last);
      check(cells.every((c,i)=>applies(c,v)===(i===index)),"Committed reply matched a different variant case");
      const result=expected(cell,v);
      if (cell.stored) check(same(observed({saved:state.value},cell.stored),cell.whole?result:result.value),
        "Different saved constructor or payload");
      const shown=observed({display:fresh.views[field.view](state)},["display",...field.to].join("."));
      check(same(shown,result),"Different public constructor or payload");
      return {case:index,inputs,prior,context,state,shown,reboots:witness.reboots};
    },{witness});
  } finally {
    if (dir) rmSync(dir,{recursive:true,force:true});
  }
}

// Vary one real input, never the saved SQLite state. A field carried by
// a prior decision needs a new prefix that reaches the same final case.
function* alternatives(plan,path,role) {
  const last=path.length-1;
  for (let i=role==="input"?last:role==="start"?0:last-1;i>=0;i--) {
    const {input}=path[i], {event,init}=input;
    if (event && /::(TimedOut|UncertainCrash|Expired)$/.test(event.kind)) continue;
    const h=plan.handlers.find(r=>r.from===(path[i-1]?.frame.state.tag??null) && r.event===(event?.kind??null));
    const source=init?"start":"input";
    for (const k of Object.keys(h.shape)) {
      if (k!==source && !k.startsWith(source+".")) continue;
      const before=observed({start:init,input:event?.payload},k);
      const values=typeof before==="string"?["second / β","B"]:typeof before==="boolean"?[!before]:
        Number.isSafeInteger(before)?[before+1,before-1].filter(Number.isSafeInteger):[];
      for (const x of values) if (x!==before) {
        const next=substitute(init??event.payload,{[k]:x},[source]);
        const alt=init?{...input,init:next}:{...input,event:{...event,payload:next}};
        yield {i,alt};
      }
    }
    if (role!=="saved") return;
  }
}

export async function variantExamples(plan,p,fresh,h,claim,explored,gaps) {
  const bounds=variantBounds, found=new Map(), examples=[];
  const goals=claim.cells.map((cell,index)=>({h,goal:cell.condition?conditionTerm(h,cell.condition,plan.strings):"true",
    target:{cell,index,event:h.event}}));
  const full=()=>explored.stores>=bounds.stores || explored.decisions>=bounds.decisions;
  function step(path,input) {
    if (full() || !valid(p,input)) return;
    explored.decisions++;
    return directReplyStep(p,path.at(-1)?.frame,input,gaps);
  }
  async function run(path,index) {
    explored.stores++;
    try {return await replayVariant(fresh,path,claim,index);}
    catch(e) {
      if (e instanceof RequestMismatch) throw e;
      gaps.add(e.message.slice(0,100));
    }
  }
  async function control(path,{index,cell},base,role) {
    for (const {i,alt} of alternatives(plan,path,role)) {
      if (full() || explored.changes>=bounds.changes) return;
      const other=path.slice(0,i);
      for (let j=i;j<path.length;j++) {
        const next=step(other,j===i?alt:path[j].input);
        if (!next || next.frame.state.tag!==path[j].frame.state.tag) break;
        other.push(next);
      }
      if (other.length!==path.length) continue;
      const {state,context}=other.at(-2).frame,v=vars(state,context,other.at(-1).input);
      if (!applies(cell,v) || same(expected(cell,v),base.shown)) continue;
      const changed=await run(other,index);
      if (!changed) continue;
      const diff=change(base.inputs,changed.inputs,true);
      check(diff && changed.shown.tag===base.shown.tag && !same(changed.shown.value,base.shown.value),
        "Control did not change one input and the public payload");
      examples.push({...changed,change:diff});
      explored.changes++;
      return;
    }
  }
  async function visit(path,inputs,target) {
    const {cell,index}=target, {state,context}=path.at(-1).frame;
    for (const input of inputs) {
      if (full() || found.has(target)) return;
      if (!applies(cell,vars(state,context,input))) continue;
      const next=step(path,input);
      if (!next) continue;
      const complete=[...path,next], sample=await run(complete,index);
      if (!sample) continue;
      examples.push(sample);
      found.set(target,sample);
      const roles=new Set(cell.values.map(v=>v.value.key?.split(".")[0]));
      for (const role of roles) if (["input","saved","start"].includes(role)) await control(complete,target,sample,role);
    }
  }
  const job={state:h.from,operation:h.event.split("::")[0]};
  for (const {path,step:goal,target} of replyPrefixes(plan,p,job,goals,found,explored,gaps,bounds)) {
    await visit(path,goal.inputs,target);
    if (found.size===goals.length || full()) break;
  }
  // Rare numeric branches can be absent from the ordinary wire samples.
  const missing=goals.filter(g=>!found.has(g.target));
  if (missing.length && !full()) {
    for (const {steps,target} of proposals(plan,missing,{explored:{assignments:0}},gaps,bounds)) {
      const path=[];
      for (const s of steps) {
        const frame=path.at(-1)?.frame;
        if ((frame?.state.tag??null)!==s.from || full() || found.has(target)) break;
        const seeds=rebootInputs(p,s,frame,gaps);
        if (s===steps.at(-1)) {await visit(path,seeds,target); break;}
        const next=seeds.values().map(input=>step(path,input)).find(n=>n?.frame.state.tag===s.to);
        if (!next) break;
        path.push(next);
      }
      if (found.size===goals.length || full()) break;
    }
  }
  requireThat(found.size===goals.length,"Missing SQLite history for a public variant case");
  return examples;
}
