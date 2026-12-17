// Try the nearest nonempty and empty intervals by varying one launch
// argument. Never supply a reply without its real, live SQLite claim.
import {ContractError} from "../../../runtime/src/index.ts";
import {checkEarly as check,decideEarly,replayEarly} from "./early-input-run.mjs";
import {bounds,width} from "./interval-contrast-proof.mjs";
import {inspectFact,observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";
import {fault,substitute,valid} from "./source-inputs.mjs";

const start=(input,key)=>observed({start:input.init},key);
const replace=(input,key,value)=>({...input,init:substitute(input.init,{[key]:value},["start"])});
const fieldAt=(pair,tag)=>pair.states.find(x=>x.tag===tag)?.field;

function* changes(pair,input) {
  const {lower,upper}=pair;
  for (const [edge,fixed,sign] of [[lower,upper,-1],[upper,lower,1]]) {
    const value=start(input,fixed.key);
    if (!Number.isSafeInteger(value)) continue;
    const near=value+sign*width(pair);
    // With one strict end, equality is the closest empty interval.
    // A start rule might refuse equality but accept reversed bounds.
    for (let gap=width(pair)-1;gap>=-1;gap--) {
      const empty=value+sign*gap;
      if (!Number.isSafeInteger(empty)) continue;
      const other=replace(input,edge.key,empty);
      if (Number.isSafeInteger(near) && near!==start(input,edge.key))
        yield [edge.key,replace(input,edge.key,near),other];
      yield [edge.key,input,other];
    }
  }
}

function audit(pair,input,state) {
  const {lower,upper}=pair;
  for (const {tag,field} of pair.states) if (tag===state.tag) {
    const vars={start:input.init,saved:state.value};
    for (const {key,op} of [lower,upper])
      check(!inspectFact(vars,{a:field,op,b:key}),"A reached state refutes the interval proof");
  }
}

function trace(p,pair,inputs,explored) {
  const path=[];
  for (const input of structuredClone(inputs)) {
    const prior=path.at(-1), event=input.event;
    if (prior?.observation.done || input.claimAtMs!==undefined || event?.timerId ||
      event && /::(TimedOut|Expired|UncertainCrash)$/.test(event.kind) ||
      !Number.isSafeInteger(input.atMs) || input.atMs<(prior?.frame.now??0) || !valid(p,input)) return;
    requireThat(explored.decisions<bounds.decisions,"Decision budget");
    explored.decisions++;
    let s;
    try { s=decideEarly(p,prior?.frame,input); }
    catch (err) {
      if (fault(err) || err instanceof ContractError) return;
      throw err;
    }
    if (s?.steps.length!==1 || s.steps[0].ignored || s.steps[0].deferred ||
        s.frame.deferred.length || s.observation.emits.length || s.queued[0].some(c=>!c.readonly)) return;
    audit(pair,inputs[0],s.frame.state);
    path.push(s);
  }
  return path;
}

export function trial(p,pair,example,explored,aligned) {
  const {state,inputs}=example;
  if (!inputs?.[0]?.init || inputs.length<2 || inputs.length>bounds.steps) return;
  const later=inputs.slice(1);
  for (const [key,inside,outside] of changes(pair,inputs[0])) {
    const blocked=trace(p,pair,[outside,...later],explored);
    if (!blocked) continue;
    const reached=trace(p,pair,[inside,...later],explored);
    if (reached?.at(-1).frame.state.tag!==state.tag) continue;
    const prior=path=>path.slice(0,-1).map(s=>s.frame.state.tag);
    if (!same(prior(blocked),prior(reached))) continue;
    return {key,reached,blocked};
  }
  if (aligned) {
    const reached=trace(p,pair,inputs,explored);
    if (reached?.at(-1).frame.state.tag===state.tag) return {reached};
  }
}

export function auditInterval(row) {
  const {lower,upper,key,reached,blocked}=row;
  const [a,...first]=reached.inputs;
  const good=reached.states.at(-1);
  check(first.length && reached.states.length===first.length+1 && row.field &&
    row.field===fieldAt(row,good.tag),"Missing target or nonterminal start");
  for (const state of reached.states) audit(row,a,state);
  if (!blocked) return;
  const [b,...second]=blocked.inputs;
  check([lower.key,upper.key].includes(key) && start(a,key)!==start(b,key) &&
    same(replace(a,key,start(b,key)),b) && same(first,second) &&
    blocked.states.length===second.length+1 &&
    reached.states.slice(0,-1).every((s,i)=>s.tag===blocked.states[i].tag),
    "Expected matching inputs except for one launch field");
  const lo=start(b,lower.key), hi=start(b,upper.key);
  check([lo,hi].every(Number.isSafeInteger) && BigInt(hi)-BigInt(lo)<BigInt(width(row)) &&
    blocked.states.at(-1).tag!==good.tag,"Missing empty interval");
  for (const state of blocked.states) audit(row,b,state);
}

export async function replayInterval(p,pair,{key,reached,blocked},explored) {
  async function replay(path) {
    requireThat(explored.stores<bounds.stores,"SQLite budget");
    explored.stores++;
    const {commits,calls,requests}=await replayEarly(p,path,undefined,{startMs:path[0].input.atMs});
    const inputs=commits.map(c=>c.input), states=commits.map(c=>c.state);
    check(same(inputs,path.map(s=>s.input)) && requests.every(c=>c.readonly) && calls.every(c=>c.readonly),
      "Different inputs or unexpected write");
    return {inputs,states,calls,requests};
  }
  const row={...pair,field:fieldAt(pair,reached.at(-1).frame.state.tag),
    reached:await replay(reached),...blocked && {key,blocked:await replay(blocked)}};
  auditInterval(row);
  return row;
}
