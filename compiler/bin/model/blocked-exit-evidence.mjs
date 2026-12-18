// A local refusal checks the ordinary generated decision, never reachability,
// elapsed time, the queue or an actual failed commit. A real SQLite launch
// or a separate committed prefix has to supply reachability.
import {ArithmeticError,RefinementError,SqliteGammaStore} from "../../../runtime/src/index.ts";
import {compile,requireThat,same} from "./load.mjs";
import {model} from "./solver-values.mjs";
import {substitute} from "./source-inputs.mjs";
import {solve} from "./source-prefix.mjs";

export async function openingMachine(compiler,file,plan,state) {
  const {bindings,digest}=await compile(compiler,file);
  const machines=Object.values(bindings).filter(x=>x?.protocol && typeof x.step==="function");
  const [m]=machines;
  requireThat(digest===plan.digest && machines.length===1,"Expected the same standalone build");
  return checkMachine(m,plan,state);
}

export function checkMachine(m,plan,state) {
  requireThat(!m.local && !m.protocol.guarded && !m.keyedReplies?.size,
    "Expected a standalone build without guards or keyed replies");
  const opening=m.source.states[state];
  const pairs=plan.handlers.filter(h=>h.from===state).map(h=>[h.event,h.line]);
  requireThat(opening && !m.terminalTags.has(state) && !opening.defer.length &&
    same(opening.on,Object.fromEntries(pairs)) && Object.keys(opening.on).length===pairs.length,
    "Different generated handler inventory");
  return m;
}

export function hypothetical(m,{h,both,minimum,strings},preamble,bounds) {
  const variables=Object.entries(h.vars).map(([field,id])=>({field,id,
    type:h.shape[field]==="Bool"?"boolean":h.shape[field]==="String"?"string":"number"}));
  const request="(get-value ("+variables.map(v=>v.id).join(" ")+"))\n";
  const header=preamble+"(assert "+both+")\n(assert (>= "+h.vars.now+" "+minimum+"))\n(check-sat)\n";
  const answer=solve(header+request,bounds);
  requireThat(answer.startsWith("sat\n"),"No nonnegative example");
  const fields=model({variables,strings},answer.slice(4).trim());
  const init=substitute({},fields,["start"]);
  const ctx=m.extractContext(init);
  m.protocol.arguments(init);
  m.protocol.context(ctx);
  requireThat(same(ctx,init),"Expected immutable scalar launch fields");
  const tag=h.from,kind=h.event,atMs=fields.now;
  const value=substitute(undefined,fields,["saved"]);
  const state=value===undefined?{tag}:{tag,value};
  const payload=substitute(undefined,fields,["input"]);
  const event={kind,...payload!==undefined && {payload}};
  if (m.inputs.timers.has(kind)) {
    requireThat(m.source.states[tag].timer===kind && !payload,"Unexpected timer shape");
    Object.assign(event,{timerId:1,payload:{at:atMs}});
  } else if (m.inputs.replies.has(kind)) Object.assign(event,{attemptId:1,claimGen:1});
  else requireThat(m.inputs.events.has(kind),"Unknown generated input");
  m.protocol.state(m.version,state);
  m.protocol.event(event);
  let next=2;
  try {
    const result=m.step(state,event,()=>next++,atMs,ctx);
    m.protocol.decision(m.version,result,ctx);
  } catch (e) {
    if (!(e instanceof ArithmeticError || e instanceof RefinementError)) throw e;
    return {hypotheticalInit:init,synthetic:{state,event,atMs,name:e.name,message:e.message}};
  }
  throw Error("The generated decision accepted a supposedly impossible exit input");
}

export function example(m,exit,preamble,bounds) {
  const {hypotheticalInit:init,synthetic}=hypothetical(m,exit,preamble,bounds);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"first",nowMs:()=>0});
  try {
    db.createInstance(m,"sample",init);
    const state=db.getState("sample").state;
    requireThat(state.tag===exit.h.from,"A fresh SQLite launch did not enter this state");
    return {launch:{init,state,atMs:0},synthetic};
  } finally {db.close();}
}
