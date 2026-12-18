// Seek a finite prefix, never an invariant. Every proposed event must
// commit in the ordinary build through the real SQLite runner. A failed
// replay, a deferred input or an unnoticed extra step gives no witness.
import {ContractError} from "../../../runtime/src/index.ts";
import {checkMachine} from "./blocked-exit-evidence.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {advance} from "./decision-model.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {scriptedRun} from "./scripted-run.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

const bounds={...prefixLimits,decisions:128,replays:8,startMs:"symbolic",preferSmallStart:true,
  elapsedMs:Number.MAX_SAFE_INTEGER,maxClockMs:Number.MAX_SAFE_INTEGER,lateTimers:true};

async function confirm(p,path) {
  return scriptedRun(p,async run=>{
    const trace=[];
    for (const {input,state} of path) {
      requireThat(valid(p,input),"Invalid prefix input");
      const {steps,delivered}=await run.step(input);
      const [step]=steps;
      requireThat(steps.length===1 && !step.deferred && !step.ignored &&
        step.event===(input.event?.kind??"init") && step.atMs===input.atMs &&
        step.state===state.tag && same(run.state(),state),"Different SQLite prefix");
      trace.push({...delivered,atMs:step.atMs,state:run.state()});
    }
    return {trace,calls:run.calls};
  },{startMs:path[0].input.atMs});
}

const stamp=(digest,state,{trace,calls})=>hash(JSON.stringify([digest,state,trace,calls]));
export function checkedPrefix({digest,state,prefix}) {
  const trace=prefix?.trace;
  return Array.isArray(trace) && trace.length>0 && trace.length<=bounds.steps &&
    trace.at(-1)?.state?.tag===state && Array.isArray(prefix.calls) &&
    trace.every((s,i)=>s?.state?.tag && Number.isSafeInteger(s.atMs) &&
      s.atMs>=(trace[i-1]?.atMs??0) && (i?s.event?.kind && !s.init:s.init && !s.event)) &&
    stamp(digest,state,prefix)===prefix.digest;
}

export async function enter(compiler,file,plan,state,eligible) {
  const targets=plan.handlers.filter(h=>h.from!==state)
    .flatMap(h=>h.routes.filter(r=>r.to===state).map(r=>({h,r})));
  const stats={explored:{assignments:0}},gaps=new Set();
  let p,decisions=0,replays=0;
  async function visit(steps,previous,path) {
    const [step,...rest]=steps;
    if ((previous?.state.tag??null)!==step.from) return;
    for (const input of inputsFor(p,step,previous,gaps)) {
      if (++decisions>bounds.decisions || replays>=bounds.replays) return;
      if (!Number.isSafeInteger(input.atMs) || input.atMs<(previous?.now??0) || !valid(p,input)) continue;
      let frame;
      try {
        frame=advance(p,previous,input,undefined,()=>{}).frame;
      } catch (error) {
        if (fault(error) || error instanceof ContractError) continue;
        throw error;
      }
      if (!frame || frame.state.tag!==step.to) continue;
      const next=[...path,{input,state:frame.state}];
      if (rest.length) {
        const result=await visit(rest,frame,next);
        if (result) return result;
      } else if (frame.state.tag===state) {
        replays++;
        try { return await confirm(p,next); }
        catch { /* An infeasible delivery gives no evidence. */ }
      }
    }
  }
  for (const {steps} of proposals(plan,targets,stats,gaps,bounds)) {
    if (eligible && !eligible(steps.map(s=>s.to))) continue;
    if (!p) {
      p=await enforcedProgram(compiler,file,await enforcedProgram(compiler,file));
      requireThat(p.info.digest===plan.digest,"Build changed before prefix replay");
      checkMachine(p.machine,plan,state);
    }
    const prefix=await visit(steps,undefined,[]);
    if (prefix) {
      prefix.digest=stamp(plan.digest,state,prefix);
      return {machine:p.machine,prefix};
    }
    if (decisions>=bounds.decisions || replays>=bounds.replays) break;
  }
  throw Error("No committed prefix into "+state);
}
