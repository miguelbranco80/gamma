// A separator in the data can look like the literal between two fields.
// Derive candidate *inputs*, never edited states. A guessed origin only
// counts after the generated decision sees exactly those two values.
import {ContractError,sameValue as same} from "../../../runtime/src/index.ts";
import {checkEarly,decideEarly} from "./early-input-run.mjs";
import {replayEvent} from "./event-replay.mjs";
import {valueAt} from "./event-values.mjs";
import {observed} from "./invariant-samples.mjs";
import {wireKey} from "./load.mjs";
import {observingInputs} from "./receipt-run.mjs";
import {matchesCondition} from "./reply-conditions.mjs";
import {fault,substitute,valid} from "./source-inputs.mjs";

export const bounds={rules:4,assignments:16,steps:8,stores:8,origins:4};
const vars=e=>({saved:e.prior.value,input:e.inputs.at(-1).event.payload,start:e.context,now:e.inputs.at(-1).atMs});
const inputKey=k=>/^input(\.|$)/.test(k);
const splits=sep=>[["a"+sep+"b","c"],["a","b"+sep+"c"]];

export function* joins(claim) {
  for (const cell of claim.cells) if (cell.queue) for (const {field,type,value} of cell.values) {
    const word=value.word;
    if (!field.startsWith("sent.") || type!=="String" || !word) continue;
    const parts=word[2];
    let previous;
    for (const [i,x] of parts.entries()) {
      if (typeof x==="string") continue;
      const left=previous;
      previous=i;
      if (left===undefined) continue;
      const keys=[parts[left][1],x[1]];
      if (keys.some(k=>!/^(saved|input)(\.|$)/.test(k) ||
          parts.filter(t=>Array.isArray(t) && t[1]===k).length!==1)) continue;
      const separator=parts.slice(left+1,i).join("");
      if (separator.length<=32) yield {index:cell.index,field,word,keys,separator,operation:cell.queue.operation};
    }
  }
}

function origins(seed,key) {
  const last=seed.inputs.length-1, path=key.split(".").slice(1).map(wireKey);
  if (inputKey(key)) return [{step:last,path}];
  const want=observed(vars(seed),key), options=[];
  let fuel=128;
  function visit(step,x,parts) {
    if (--fuel<0) return;
    if (x===want && typeof x==="string") options.push({step,path:parts});
    if (x && typeof x==="object" && !Array.isArray(x))
      for (const [k,v] of Object.entries(x)) visit(step,v,[...parts,k]);
  }
  for (let step=last-1;step>0;step--) {
    const event=seed.inputs[step].event;
    if (!event.timerId) visit(step,event.payload,[]);
  }
  // Name and value equality only rank guesses. Renamed copies work too.
  const rank=o=>same(o.path,path)?0:o.path.at(-1)===path.at(-1)?1:2;
  return options.sort((a,b)=>rank(a)-rank(b)).slice(0,bounds.origins);
}

function changed(inputs,sources,values) {
  const result=structuredClone(inputs);
  for (const [i,{step,path}] of sources.entries()) {
    const keys=["payload",...path];
    const parent=keys.slice(0,-1).reduce((x,k)=>x[k],result[step].event);
    parent[keys.at(-1)]=values[i];
  }
  return result;
}

function prior(seed,keys,values) {
  const fields=Object.fromEntries(keys.map((k,i)=>[k,values[i]]));
  return substitute(seed.prior.value,fields,["saved"]);
}

function pathFor(p,seed,job,sources,values,cell) {
  const inputs=changed(seed.inputs,sources,values),path=[];
  for (const input of inputs) {
    if (!valid(p,input)) return;
    const step=decideEarly(p,path.at(-1)?.frame,input);
    if (step?.steps.length!==1 || step.steps[0].deferred || step.steps[0].ignored) return;
    path.push(step);
  }
  const {state,context}=path.at(-2).frame, end=path.at(-1);
  const current=vars({prior:state,inputs,context});
  if (!same(seed.context,context) || state.tag!==seed.prior.tag ||
      !same(state.value,prior(seed,job.keys,values)) || end.frame.state.tag!==cell.to ||
      !same(values,job.keys.map(k=>observed(current,k))) ||
      cell.condition && !matchesCondition(cell.condition,current)) return;
  return path;
}

// Compare every issued command, alarm and emission, including the prefix.
// replayEvent checks the complete SQLite queue against these decisions.
const schedule=path=>path.map(s=>({atMs:s.input.atMs,tag:s.frame.state.tag,issued:s.queued.flat(),
  timers:s.frame.timers,emits:s.observation.emits}));

async function replay(p,path,claim,explored) {
  explored.stores++;
  // A guarded or FIFO transaction already observes every call to step.
  const seen=[], machine=claim.boundary?p.machine:observingInputs(p.machine,seen);
  const e=await replayEvent({...p,machine},path,claim);
  checkEarly(same(path.map(s=>s.input),e.inputs) && (claim.boundary || same(seen,e.inputs)),
    "Different inputs or clocks on message replay");
  return {...e,schedule:schedule(path)};
}

export function sameMessage({histories:[a,b],sources,keys,index,field,word,operation,event,state,separator}) {
  const pairs=splits(separator);
  if (same(sources[0],sources[1]) || !same(changed(a.inputs,sources,pairs[1]),b.inputs) ||
      !same(a.context,b.context) || !same(b.prior.value,prior(a,keys,pairs[1])) ||
      !same(a.schedule,b.schedule) || !same(a.request,b.request)) return false;
  return [a,b].every((e,i)=>{
    const v=vars(e),text=observed({sent:e.request.payload},field);
    return e.index===index && e.prior.tag===state && e.inputs.at(-1).event.kind===event &&
      same(e.inputs,changed(e.inputs,sources,pairs[i])) && same(keys.map(k=>observed(v,k)),pairs[i]) &&
      e.request.kind===operation && ["Pending","Dispatched"].includes(e.request.status) &&
      !e.afterPump && (!e.batch || e.decision===0 && e.batch.order.length===1) &&
      typeof text==="string" && valueAt({word},v)===text;
  });
}

export async function pairedHistories(p,fresh,row,job,explored) {
  const {claim,state,event,line}=row,cell=claim.cells.find(c=>c.index===job.index);
  for (const seed of row.examples) {
    if (seed.index!==job.index || seed.inputs.length>bounds.steps || seed.afterPump ||
        seed.batch && (seed.decision!==0 || seed.batch.order.length!==1)) continue;
    const [xs,ys]=job.keys.map(k=>origins(seed,k));
    for (const x of xs) for (const y of ys) {
      if (explored.assignments>=bounds.assignments || explored.stores+2>bounds.stores) return;
      if (same(x,y)) continue;
      explored.assignments++;
      const sources=[x,y],[a,b]=splits(job.separator);
      let left,right;
      try {
        left=pathFor(p,seed,job,sources,a,cell);
        if (!left) continue;
        right=pathFor(p,seed,job,sources,b,cell);
      } catch (e) {
        if (fault(e) || e instanceof ContractError) continue;
        throw e;
      }
      if (!right || !same(schedule(left),schedule(right))) continue;
      const histories=[await replay(fresh,left,claim,explored),await replay(fresh,right,claim,explored)];
      const result={state,event,line,...job,sources,histories};
      if (sameMessage(result)) return result;
    }
  }
}
