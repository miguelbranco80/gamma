// A satisfiable admission query is only a suggestion. Materialize a
// prefix from launch, then require a named refusal in both executions
// with the same commands or failed argument and no database changes.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError,RefinementError} from "../../../runtime/src/index.ts";
import {checkEarly,decideEarly} from "./early-input-run.mjs";
import {payloadRefusal} from "./event-multiple-payload.mjs";
import {confirmRefusal} from "./event-refusal.mjs";
import {eventSamples} from "./event-words.mjs";
import {requestPins,tryRefusal} from "./event-requests.mjs";
import {and} from "./induction-logic.mjs";
import {hash,requireThat} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {query} from "./reply-result.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals,solve} from "./source-prefix.mjs";

const limits={...prefixLimits,lateTimers:true,perGoal:8,paths:16,steps:6,assignments:12,decisions:128,examples:4};
const inactive=t=>"(not "+t+")";

// Re-check returned commands in protocol order. Two occurrences of the
// same operation can share both a guard and a source line.
function guardSite(p,{commands,rule,context},active) {
  for (const [i,q] of commands.entries()) {
    try { p.machine.protocol.command(q,context); }
    catch (e) {
      checkEarly(e instanceof ContractError && e.message===new ContractError(rule).message,
        "Different failing request guard");
      return active[i];
    }
  }
  checkEarly(false,"No command triggered the observed guard");
}

function pin({plan,h,strings,parts,sites,guards},refusal,active) {
  const [r]=h.routes;
  const atoms=[...strings], group=r.sends.filter((_,i)=>active.includes(i));
  const pins=requestPins(h,refusal,atoms,group);
  const {operation,name,line}=refusal.rule;
  const {site}=refusal;
  checkEarly(active.includes(site) && sites[site].operation===operation &&
    sites[site].rules.some(g=>g.line===line && g.name===name),"The refused rule is missing from the active requests");
  const test=and([h.domain,h.valid,r.when,pins.all,
    ...r.sends.map((s,i)=>active.includes(i)?s.when:inactive(s.when)),
    ...active.filter(i=>i<site).map(i=>parts[i].condition),parts[site].typed,parts[site].denied]);
  const text=plan.smt+"; "+plan.digest+" · "+h.from+" + "+h.event+" L"+h.line+"\n"+
    "; Text atoms · "+JSON.stringify(atoms)+"\n"+guards+
    "; Pin the attempted requests at the refused decision. SQLite checks the prefix.\n"+query(test);
  requireThat(solve(text,limits)==="sat","Could not pin the observed refusal");
  return text;
}

export async function refusalExamples(spec,p,fresh,maskFor,out,number) {
  const {plan,h,strings,guards,parts}=spec;
  const [r]=h.routes;
  const targets=r.sends.flatMap((s,i)=>{
    const part=parts[i], goal=and([r.when,s.when,part.denied]);
    if (!h.sites.some(v=>v.kind==="value" && v.label.startsWith(s.operation+"."))) return [{h,goal,target:i}];
    // All arguments are constructed before the first guard runs. A
    // failed argument only needs the earlier arguments to have passed.
    const typed=r.sends.map((q,j)=>"(=> "+q.when+" "+parts[j].typed+")");
    const prior=r.sends.slice(0,i).map((q,j)=>"(=> "+q.when+" "+parts[j].condition+")");
    return [and([goal,...typed,...prior]),and([goal,...typed.slice(0,i),inactive(part.typed)])]
      .map(goal=>({h,goal,target:i}));
  });
  const search={...plan,strings,startConditions:guards};
  const seen=new Set(),found=[],gaps=new Set(),explored={assignments:0,decisions:0};
  const done=()=>explored.decisions>=limits.decisions || found.length>=limits.examples;
  async function visit(steps,site,path=[]) {
    const step=steps[path.length], frame=path.at(-1)?.frame;
    if ((frame?.state.tag??null)!==step.from) return;
    for (const input of eventSamples(plan,step,frame,inputsFor(p,step,frame,gaps))) {
      if (done()) return;
      if (p.machine.inputs.events.has(input.event?.kind)) input.event.eventId="request-"+path.length;
      if (!valid(p,input)) continue;
      explored.decisions++;
      try {
        if (path.length+1<steps.length) {
          const next=decideEarly(p,frame,input);
          if (next && next.frame.state.tag===step.to && !next.steps[0].ignored && !next.steps[0].deferred)
            await visit(steps,site,[...path,next]);
          continue;
        }
        const mask=maskFor(frame,input);
        const active=r.sends.flatMap((_,i)=>mask&(1<<i)?[i]:[]);
        if (!active.includes(site)) continue;
        let trial,result;
        try { trial=tryRefusal(p,frame,input,active.map(i=>r.sends[i])); }
        catch (e) {
          if (!(e instanceof RefinementError)) throw e;
          if (seen.has(mask+"."+site+".RefinementError")) continue;
          result=await payloadRefusal(spec,p,fresh,path,input,e,active,site,limits,explored);
          if (!result) gaps.add(e.name);
        }
        if (trial) {
          if (seen.has(mask+"."+site+".ContractError")) continue;
          if (guardSite(p,{...trial,context:frame.context},active)!==site) continue;
          const refusal=await confirmRefusal(fresh,{path,input,...trial});
          refusal.site=site;
          result={refusal,text:pin(spec,refusal,active),expected:["sat"]};
        }
        if (!result) continue;
        const {refusal,text,expected}=result;
        const proof={digest:hash(text),expected};
        if (out) {
          proof.file="event-rejected-"+number+"-"+(found.length+1)+".smt2";
          writeFileSync(join(out,proof.file),text,{flag:"wx"});
        }
        seen.add(mask+"."+site+"."+refusal.rule.error);
        found.push({...refusal,active,mask,proof});
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        if (!(fault(e) || e instanceof ContractError)) throw e;
        gaps.add(e.name);
      }
    }
  }
  for (const {steps,target} of proposals(search,targets,{explored},gaps,limits)) {
    await visit(steps,target);
    if (done()) break;
  }
  return {refusals:found,explored,gaps:[...gaps],limits};
}
