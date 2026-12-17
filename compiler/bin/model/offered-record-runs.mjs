// Try a late caller, a caller arriving after a rejected one, and a
// caller already waiting when the read commits. Sources of inputs are
// only hints. All examples must actually reach the live adapter.
import {ContractError} from "../../../runtime/src/index.ts";
import {checkEarly as check,decideEarly} from "./early-input-run.mjs";
import {eventTransaction} from "./event-transaction.mjs";
import {observed} from "./invariant-samples.mjs";
import {same} from "./load.mjs";
import {checkedMatchContrasts} from "./match-contrast.mjs";
import {limits} from "./offered-record-proof.mjs";
import {proposedChanges} from "./offered-record-search.mjs";
import {observation} from "./quantity-runs.mjs";
import {checkedRemoteRules} from "./remote-rules.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,substitute,valid} from "./source-inputs.mjs";
import {handoff} from "./write-observer.mjs";

function* probes(e,digest,q,c,p,stats,plan,missing) {
  const direct=checkedMatchContrasts(e.matchContrast,digest);
  const rules=checkedRemoteRules(e.remoteRules,digest);
  const source=rules.find(r=>r.proof.digest===q.reply && r.event===c.event && r.state===c.state);
  // Stop proposing witnesses once a real handoff has shown every
  // unproved difference. Leave room for the normal comparisons.
  for (const input of proposedChanges(plan,p,c,stats)) {
    yield input;
    if (!missing.size) break;
  }
  if (source) for (const x of source.examples) {
    if (x.state.tag===c.to && x.request?.kind===c.operation) yield x.inputs;
  }
  for (const r of direct.filter(s=>s.operation===c.operation && s.state===c.to)) {
    const all=r.runs.length-1, index=r.accepted.includes(all)?all:r.accepted[0];
    const run=r.runs[index];
    yield run.inputs;
    const other=r.runs.find((_,i)=>!r.accepted.includes(i));
    const correct=run.inputs.at(-1), wrong=other.inputs.at(-1);
    if (other.state.tag===r.state) yield [...other.inputs,{...correct,
      event:{...correct.event,eventId:"second-caller"}}];
    if (index!==all || !q.trials.length) continue;
    const seed=q.trials[0].before, vars={start:seed.context,saved:seed.state.value};
    const fields=Object.fromEntries(r.fields.map(f=>[f.input,observed(vars,f.ref)]));
    const good={...correct.event,eventId:"offer-yes",payload:substitute(correct.event.payload,fields,["input"])};
    const bad={...wrong.event,eventId:"offer-no"};
    const atMs=seed.inputs.at(-1).atMs;
    yield [...seed.inputs,{atMs,event:good}];
    yield [...seed.inputs,{atMs,event:bad},{atMs:atMs+1,event:good}];
    yield [...seed.inputs.slice(0,-1),{atMs,event:bad},{atMs,event:good},seed.inputs.at(-1)];
  }
  for (const trial of source?.buffered??[]) yield trial.inputs;
}

function planRun(p,c,inputs,stats) {
  if (!inputs[0]?.init || inputs[0].atMs!==0 || inputs.length>10 ||
      stats.decisions+inputs.length>limits.decisions) return;
  const path=[];
  let origin;
  for (const [i,input] of structuredClone(inputs).entries()) {
    const prior=path.at(-1), event=input.event;
    if (prior?.observation.done || input.claimAtMs!==undefined || event?.timerId && i!==inputs.length-1 ||
        event && /::(TimedOut|Expired|UncertainCrash)$/.test(event.kind) ||
        !Number.isSafeInteger(input.atMs) || input.atMs<(prior?.frame.now??0) || !valid(p,input)) return;
    stats.decisions++;
    let s;
    try { s=decideEarly(p,prior?.frame,input); }
    catch (err) { if (fault(err) || err instanceof ContractError) return; throw err; }
    if (!s || s.observation.emits.length) return;
    if (event?.kind===c.event && prior?.frame.state.tag===c.state)
      origin=s.states[0]?.tag===c.to?i:undefined;
    if (i+1<inputs.length && s.queued.flat().some(k=>!k.readonly)) return;
    path.push(s);
  }
  const last=path.at(-1), writes=last.queued.flat();
  if (!origin || writes.length!==1) return;
  const [write]=writes;
  if (write.readonly || write.kind!==c.operation || !same(last.frame.pending,[write]) ||
      last.frame.timers.some(t=>t.due<=last.frame.now) ||
      write.safeUntilMs!=null && write.safeUntilMs<=last.frame.now) return;
  return {path,origin,write};
}

const get=(x,k)=>k.split(".").reduce((v,name)=>v?.[name],x);

export function inspectOffer(c,q,{inputs,origin,prior,state,order,call}) {
  const {quantity}=observation(q.claim,{inputs:inputs.slice(0,origin+1),context:inputs[0].init,prior,state});
  const issued=order.filter(x=>x.queued.includes(call.attemptId));
  check(quantity!==null && state.tag===c.to && call.kind===c.operation && call.readonly===false &&
    call.atMs===inputs.at(-1).atMs && issued.length===1 &&
    (origin!==inputs.length-1 || same(order[0].next,state)),"Missing offer before the handoff");
  const offered=get({saved:state.value},c.at), sent=get({sent:call.payload},c.sent), changed=[];
  for (const k of c.fields) {
    const a=get(offered,k), b=get(sent,k);
    check(a!==undefined && b!==undefined,"Missing handoff field");
    if (!same(a,b)) {
      check(!c.kept.includes(k),"The handoff contradicts a proved offer field");
      changed.push(k);
    }
  }
  check(get(offered,c.quantity)===quantity,"The offered amount changed before dispatch");
  return {changed,replayed:issued[0].phase==="Replay",offered,sent,quantity};
}

export async function exampleOffers(e,p,fresh,c,q,stats,plan) {
  const trials=[], missing=new Set(c.fields.filter(k=>!c.kept.includes(k)));
  for (const inputs of probes(e,p.info.digest,q,c,p,stats,plan,missing)) {
    if (trials.length>=limits.samples || stats.stores>=limits.stores) break;
    if (trials.some(t=>same(t.inputs,inputs))) continue;
    const candidate=planRun(p,c,inputs,stats);
    if (!candidate) continue;
    const {path,origin,write}=candidate;
    stats.stores++;
    let call;
    const {commits,batch,calls}=await eventTransaction(fresh,path,0,{validation:true,after:async run=>{
      try { ({call}=await handoff(run,write,inputs.at(-1).atMs,1)); }
      catch (err) { throw new RequestMismatch(err.message); }
    }});
    const observed=commits.map(x=>x.input);
    const planned=structuredClone(inputs);
    // SQLite numbers all the timers ever armed, not just live ones.
    // eventTransaction has already checked the complete alarm ledger.
    if (planned.at(-1).event.timerId) planned.at(-1).event.timerId=observed.at(-1).event.timerId;
    check(same(calls.at(-1),call) && same(observed,planned),"Different offer history or handoff");
    const trial={inputs:observed,origin,prior:commits[origin-1].state,state:commits[origin].decisions[0].state,
      order:batch.order,call};
    for (const k of inspectOffer(c,q,trial).changed) missing.delete(k);
    trials.push(trial);
  }
  return trials;
}
