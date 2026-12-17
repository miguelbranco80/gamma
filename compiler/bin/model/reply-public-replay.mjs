// A direct example witnesses a cell, but may never have an inbox.
// Move two caller inputs just ahead of the reply. Hints only propose
// values. Check their deferral, real order and the two different tags
// on a fresh SQLite instance before crediting a second destination.
import {ContractError} from "../../../runtime/src/index.ts";
import {decideEarly,checkEarly} from "./early-input-run.mjs";
import {eventTransaction} from "./event-transaction.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,valid} from "./source-inputs.mjs";

function history(p,trace,pair) {
  const path=[], finish=trace.at(-1);
  const prefix=trace.slice(0,-1).map(({from,...input})=>input);
  for (const [i,event] of pair.entries()) {
    prefix.push({event:{...event,eventId:"early-"+i},atMs:finish.atMs});
  }
  prefix.push({event:finish.event,atMs:finish.atMs});
  for (const input of prefix) {
    if (!valid(p,input)) return;
    let next;
    try { next=decideEarly(p,path.at(-1)?.frame,input); }
    catch(e) { if (fault(e) || e instanceof ContractError) return; throw e; }
    if (!next) return;
    path.push(next);
  }
  if (!path.slice(-3,-1).every(x=>x.steps.length===1 && x.steps[0].deferred)) return;
  if (path.at(-2).frame.deferred.length!==2) return;
  return path;
}

export async function confirmReplay(p,fresh,claim,samples,rules,stats,matches) {
  const trials=[];
  for (const entry of claim.entries) for (const cell of entry.cells) {
    if (cell.possibleStates.length===1) continue;
    const examples=samples.filter(s=>s.state===cell.state && matches(s,entry.event,cell));
    const needed=new Set(cell.possibleStates.filter(s=>s!==cell.state));
    const events=(rules?.rows??[]).filter(r=>r.state===cell.state && claim.closure.possible.includes(r.event))
      .flatMap(r=>r.examples??[]).sort((a,b)=>Number(b.state.tag===cell.state)-Number(a.state.tag===cell.state))
      .map(x=>x.inputs.at(-1).event).slice(0,6);
    // A rejected caller followed by a valid one can be the first
    // combination that actually moves the machine.
    for (const sample of examples) for (const a of events) for (const b of events) {
      if (!needed.size) break;
      requireThat((stats.pairs=(stats.pairs??0)+1)<=48,"Too many queued replay trials");
      const path=history(p,sample.trace,[a,b]);
      if (!path) continue;
      const last=path.at(-1), final=last.frame.state.tag;
      checkEarly(same(path.at(-2).frame.state,sample.prior) && last.states[0].tag===cell.state &&
        cell.possibleStates.includes(final),"Unexpected immediate or committed tag after deferral");
      if (!needed.has(final)) continue;
      requireThat((stats.bufferedStores=(stats.bufferedStores??0)+1)<=12,"Too many buffered SQLite trials");
      let replay;
      try { replay=await eventTransaction(fresh,path,0); }
      catch (e) { if (e instanceof RequestMismatch) throw e; continue; }
      const {batch,commits}=replay, end=commits.at(-1);
      const shown=observed(end.views,[claim.field.view,...claim.field.to].join("."));
      checkEarly(same(commits.at(-2).state,sample.prior) && end.state.tag===final &&
        batch.before.length===2 && batch.order[0].input.kind===entry.event &&
        batch.order[0].next.tag===cell.state && batch.order.some(s=>s.phase==="Replay") &&
        same(shown,sample.shown) && same(shown,cell.value),"Different visible outcome after SQLite replay");
      trials.push({sample:samples.indexOf(sample),inputs:commits.map(c=>c.input),batch,final,shown});
      needed.delete(final);
    }
    requireThat(!needed.size,"No buffered history for "+[...needed].join(", "));
  }
  return trials;
}
