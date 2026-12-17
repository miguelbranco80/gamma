// Keep one direct prefix and the same final clock and event ID.
// Each field gets one matching value and one fixed alternative.
import {directTrace,isolatedOutput,replayDirect} from "./direct-contrast-run.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";
import {agrees,limits,validFields} from "./match-contrast-proof.mjs";
import {examples} from "./sample-values.mjs";
import {substitute,valid} from "./source-inputs.mjs";

const value=(input,key)=>observed({input:input.event.payload},key);
const scalar=(x,type)=>type==="String" ? typeof x==="string" : type==="Bool" ?
  typeof x==="boolean" : Number.isSafeInteger(x) && (type!=="Nat" || x>=0);
const change=({event,...rest},values)=>({...rest,event:{...event,payload:substitute(event.payload,values,["input"])}});
const before=({prior,context})=>({start:context,saved:prior.value});

function inWindow(gate,vars,now) {
  if (!gate) return true;
  const y=observed(vars,gate.ref);
  return Number.isSafeInteger(y) && ({"<":now<y,"<=":now<=y,">":now>y,">=":now>=y})[gate.op];
}

function alternative(p,base,{input,type},original) {
  const x=value(base,input);
  const nearby=type==="Bool" ? [!x] : type==="String" ? [x+"!"] : [x+1,x-1];
  const values=new Set([value(original,input),...nearby,...examples(p,type,limits.values)]);
  for (const y of values) if (y!==x && scalar(y,type) && valid(p,change(base,{[input]:y}))) return y;
}

export function matchTrial(p,row,example,explored) {
  const {state,event,fields,gate}=row;
  const {inputs,prior,context,batch,decision}=example;
  if (!inputs?.[0]?.init || inputs.length<2 || inputs.length>limits.steps || prior?.tag!==state ||
      batch && (decision!==0 || batch.before.length || batch.order.length!==1)) return;
  const last=inputs.at(-1), prefix=inputs.slice(0,-1);
  if (last.event?.kind!==event || !last.event.eventId) return;
  const vars=before(example);
  const matches=Object.fromEntries(fields.map(({input,ref})=>[input,observed(vars,ref)]));
  const base=change(last,matches);
  if (!valid(p,base)) return;
  const alternatives=fields.map(f=>alternative(p,base,f,last));
  if (alternatives.includes(undefined)) return;
  // A request can be queued exactly at its cutoff without reaching
  // an adapter. Try an earlier common clock for the handoff examples.
  for (const atMs of new Set([last.atMs,last.atMs-1,prefix.at(-1).atMs])) {
    if (atMs<prefix.at(-1).atMs || !inWindow(gate,vars,atMs)) continue;
    requireThat(explored.decisions+inputs.length*2**fields.length<=limits.decisions,"Decision budget");
    const paths=[];
    for (let i=0;i<2**fields.length;i++) {
      const values=Object.fromEntries(fields.map(({input},j)=>[input,agrees(i,j)?matches[input]:alternatives[j]]));
      const input=change({...last,atMs},values);
      const path=directTrace(p,[...prefix,input],explored,{finalWrite:true});
      if (!path || !isolatedOutput(path.at(-1))) break;
      const previous=path.at(-2).frame;
      check(same(previous.state,prior) && same(previous.context,context),"Different caller prefix");
      paths.push(path);
    }
    if (paths.length===2**fields.length) return {paths,prior,context};
  }
}

export function auditMatches({state,event,operation,to,gate,fields,accepted,prior,context,runs}) {
  check(validFields(fields,gate) && prior.tag===state && !!operation!==!!to &&
    runs.length===2**fields.length,"Missing caller match cases");
  const vars=before({prior,context});
  const {inputs,calls}=runs[0], first=inputs.at(-1), prefix=inputs.slice(0,-1);
  const reads=calls.filter(c=>c.readonly);
  check(inputs[0]?.init && prefix.length && first.event?.kind===event && first.event.eventId &&
    Number.isSafeInteger(first.atMs) && inWindow(gate,vars,first.atMs),"Different caller or clock");
  const matches=fields.map(({input,ref,type})=>{
    const x=observed(vars,ref), y=value(first,input);
    check(scalar(x,type) && scalar(y,type) && x!==y,"Expected one distinct alternative per field");
    return x;
  });
  for (const [i,run] of runs.entries()) {
    const values=Object.fromEntries(fields.map(({input},j)=>[input,agrees(i,j)?matches[j]:value(first,input)]));
    check(same(run.inputs,[...prefix,change(first,values)]),"Changed more than the selected caller fields");
    const active=accepted.includes(i), write=!!operation && active;
    const end=run.calls.at(-1);
    check(same(run.calls.slice(0,reads.length),reads) && run.calls.length===reads.length+Number(write) &&
      (!write || end.kind===operation && end.readonly===false && end.claimGen===1 && end.atMs===first.atMs &&
        (end.safeUntilMs===null || end.safeUntilMs>first.atMs)) &&
      (operation || run.state.tag===(active?to:state)),"Different action for a caller match case");
  }
}

export async function replayMatches(p,row,{paths,prior,context},explored) {
  const runs=[];
  for (const path of paths) runs.push(await replayDirect(p,path,explored));
  const result={...row,prior,context,runs};
  auditMatches(result);
  return result;
}
