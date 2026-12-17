// Evaluate the proposed rule with integer division independent of the
// solver. Check both existing reply examples and fresh one-field trials.
import {directTrace,isolatedOutput,replayDirect} from "./direct-contrast-run.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";
import {substitute} from "./source-inputs.mjs";

export function greatest(claim,vars) {
  function integer(key) {
    const v=observed(vars,key);
    requireThat(Number.isSafeInteger(v),"Expected a concrete quantity input");
    return BigInt(v);
  }
  for (const [a,b] of claim.filters) {
    const x=observed(vars,a), y=observed(vars,b);
    requireThat(typeof x==="string" && typeof y==="string","Missing text argument");
    if (x!==y) return null;
  }
  for (const {key,above} of claim.gates??[]) if (integer(key)<=BigInt(above)) return null;
  let q=BigInt(Number.MAX_SAFE_INTEGER);
  for (const {key,minus,offset} of claim.upper) {
    let n=integer(key);
    if (minus) n-=integer(minus);
    if (offset) n-=BigInt(offset);
    if (claim.extra) n+=BigInt(claim.extra);
    if (n<q) q=n;
  }
  if (q<=0n) return null;
  q-=q%BigInt(claim.factor);
  const l=claim.lower;
  if (!q || l && q<integer(l.key)+BigInt(!!l.strict)) return null;
  return Number(q);
}

export function observation(claim,{inputs,context,prior,state}) {
  const {event}=inputs.at(-1);
  check(event.kind===claim.event && prior.tag===claim.state,"Changed quantity decision");
  const vars={start:context,saved:prior.value,input:event.payload};
  const expected=greatest(claim,vars), offered=state.tag===claim.to;
  check((expected!==null)===offered && (!offered || observed({saved:state.value},claim.field)===expected),
    "The SQLite decision disagrees with the largest eligible quantity");
  return {vars,quantity:expected};
}

function launch(seed,updates) {
  const inputs=structuredClone(seed.inputs);
  const last=inputs.at(-1);
  inputs[0].init=substitute(inputs[0].init,updates,["start"]);
  last.event.payload=substitute(last.event.payload,updates,["input"]);
  // A value in the prior state might come from the previous reply.
  // Try the same path on that reply. Only a replay that actually
  // produced the prescribed value supplies an example.
  for (const [k,x] of Object.entries(updates)) if (k.startsWith("saved")) {
    const earlier=inputs.at(-2)?.event, key="input"+k.slice(5);
    if (!earlier || observed({input:earlier.payload},key)!==observed({saved:seed.prior.value},k)) return;
    earlier.payload=substitute(earlier.payload,{[key]:x},["input"]);
  }
  return inputs;
}

function proposals(claim,n) {
  const base={}, changes=[];
  const {lower,upper}=claim;
  if (lower) base[lower.key]=1;
  for (const {key,minus,offset=0} of upper) {
    if (minus) base[minus]=1;
    const reserve=offset+(minus?1:0);
    base[key]=n+reserve;
    changes.push({key,values:[...claim.extra?[n+reserve-claim.extra]:[],n/2+reserve,reserve]});
  }
  return {base,changes};
}

export function auditComparison(claim,{before,after,key}) {
  const a=observation(claim,before), b=observation(claim,after);
  const x=observed(a.vars,key), y=observed(b.vars,key);
  check(Number.isSafeInteger(x) && Number.isSafeInteger(y) && x!==y &&
    same(a.vars.saved,b.vars.saved) &&
    same(substitute(a.vars.input,{[key]:y},["input"]),b.vars.input) &&
    same(a.vars.start,b.vars.start) && key.startsWith("input.") &&
    same(launch(before,{[key]:y}),after.inputs) && same(before.calls,after.calls) &&
    a.quantity!==null,"Expected only one changed reply field");
  return {from:x,to:y,before:a.quantity,after:b.quantity};
}

// One run balancing the limits, then change one numeric reply field
// at a time. Also try fields missing from the arithmetic, e.g. a
// timestamp or a count a service might use for another purpose.
export async function compareQuantities(p,fresh,h,claim,seed,explored) {
  if (!seed || seed.batch || seed.inputs.length<2 || seed.inputs.length>8 || explored.stores>=15) return [];
  const n=4*claim.factor;
  if (!Number.isSafeInteger(n)) return [];
  const {base,changes}=proposals(claim,n);
  for (const [key,type] of Object.entries(h.shape)) {
    if (key.startsWith("input.") && !key.includes("#") && ["Nat","Int"].includes(type) &&
      base[key]===undefined) {
      base[key]=n;
      changes.push({key,values:[0]});
    }
  }
  const rows=[];
  async function run(example,fields) {
    const inputs=launch(example,fields);
    if (!inputs || explored.stores>=16 || explored.decisions+inputs.length>512) return;
    const path=directTrace(p,inputs,explored);
    if (!path || !isolatedOutput(path.at(-1))) return;
    const {state:prior,context}=path.at(-2).frame;
    if (prior.tag!==claim.state) return;
    const vars={start:context,saved:prior.value,input:inputs.at(-1).event.payload};
    if (!Object.entries(fields).every(([key,x])=>observed(vars,key)===x)) return;
    const exampleRun={...await replayDirect(fresh,path,explored),context,prior};
    observation(claim,exampleRun);
    return exampleRun;
  }
  const before=await run(seed,base);
  if (!before || observation(claim,before).quantity!==n) return [];
  for (const {key,values} of changes) if (key.startsWith("input.")) {
    for (const value of values) {
      const after=await run(before,{[key]:value});
      if (!after) continue;
      const trial={before,after,key};
      auditComparison(claim,trial);
      rows.push(trial);
    }
  }
  return rows;
}
