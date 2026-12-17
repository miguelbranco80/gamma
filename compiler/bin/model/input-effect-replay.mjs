// A local model can use unreachable saved values. Reuse a real caller
// sequence, solve for two histories, then run both from fresh stores.
// No prefix or search bound enters the independence proof.
import {directTrace} from "./direct-contrast-run.mjs";
import {checkEarly as check,replayEarly} from "./early-input-run.mjs";
import {and} from "./induction-logic.mjs";
import {limits} from "./input-effect-proof.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";
import {change,observingInputs} from "./receipt-run.mjs";
import {once,query as ask,wrong} from "./reply-result.mjs";
import {model} from "./solver-values.mjs";
import {substitute} from "./source-inputs.mjs";
import {prefixLimits,query,rename,solve} from "./source-prefix.mjs";
import {priorTerm as other} from "./source-product.mjs";

function pathFor(plan,p,seed,explored) {
  if (seed.length>limits.steps || seed.some(s=>s.event && !plan.callers.includes(s.event.kind))) return;
  const steps=directTrace(p,seed,explored);
  if (!steps) return;
  const path=[];
  for (const [i,s] of steps.entries()) {
    const from=i?steps[i-1].frame.state.tag:null;
    const h=plan.handlers.find(h=>h.from===from && h.event===(s.input.event?.kind??null));
    if (!h || Object.keys(h.slots).length) return;
    if (i===steps.length-1) path.push({h,goal:"true"});
    else {
      const choices=h.routes.filter(r=>r.to===s.frame.state.tag && r.entered===s.entries[0]);
      if (choices.length!==1) return;
      path.push({h,r:choices[0]});
    }
  }
  return path;
}

const copy=fields=>Object.fromEntries(Object.entries(fields).map(([k,x])=>[k,other(x)]));
function second({h,r,goal}) {
  const handler={...h,vars:copy(h.vars),domain:other(h.domain),valid:other(h.valid)};
  return {h:handler,goal,r:r && {...r,when:other(r.when),updates:copy(r.updates)}};
}

// Prefer small numbers and immediate calls, then retry without either
// restriction. Neither condition belongs in the proof.
function reachable(head,targets,step,preferred) {
  const checks=targets.map(t=>({...t,goal:rename(t.goal,step)}));
  for (const hint of [preferred,"true"]) {
    const pending=checks.filter(x=>!x.test);
    if (!pending.length) break;
    const tests=pending.map(x=>and([hint,x.goal]));
    const answers=solve(head+tests.map(ask).join(""),limits).split("\n");
    requireThat(answers.length===tests.length,"Incomplete pair search");
    for (const [i,x] of pending.entries()) if (answers[i]==="sat") x.test=tests[i];
  }
  return checks.filter(x=>x.test);
}

function* candidates(plan,path,targets,seed) {
  const queries=[path,path.map(second)].map(steps=>query(steps,plan,{...prefixLimits,exampleMagnitude:64}));
  const variables=queries.flatMap((q,i)=>q.variables.map(v=>({...v,field:i+":"+v.field})));
  // Keep the two histories one input apart as well. This is stronger
  // than the decision-local premise, and only narrows the examples.
  const pairs=queries[0].variables.map(({id,field},i)=>({field,test:wrong(id,queries[1].variables[i].id)}));
  const sameClocks=pairs.filter(p=>p.field.endsWith(":now")).map(p=>"(not "+p.test+")");
  const single=once(pairs.filter(p=>!p.field.endsWith(":now")).map(p=>p.test));
  const smt=plan.smt+other(plan.smt);
  requireThat(path.length*smt.length<limits.bytes,"Input example too large");
  const head=path.map((_,i)=>rename(smt,i)).join("")+
    "(assert "+and([...queries.map(q=>q.test),...sameClocks,single])+")\n";
  const preferred=and(queries.flatMap(q=>[q.small,q.immediate]));
  const live=reachable(head,targets,path.length-1,preferred);
  if (!live.length) return;
  const get="(get-value ("+variables.map(v=>v.id).join(" ")+"))\n";
  const requests=live.map(x=>"(push 1)\n(assert "+x.test+")\n(check-sat)\n"+get+"(pop 1)\n");
  const [start,...models]=solve(head+requests.join(""),limits).split(/^sat\n/m);
  requireThat(!start && models.length===live.length,"Missing input pair");
  for (const [i,{field,changed}] of live.entries()) {
    const values=model({variables,strings:plan.strings},models[i].trim());
    const inputs=queries.map((q,j)=>seed.map((s,k)=>{
      const prefix=k+":";
      const fields=Object.fromEntries(q.variables.filter(v=>v.field.startsWith(prefix))
        .map(v=>[v.field.slice(prefix.length),values[j+":"+v.field]]));
      const atMs=fields.now;
      if (!s.event) return {atMs,init:substitute(s.init,fields,["start","init"])};
      const event={...s.event};
      if (event.payload!==undefined) event.payload=substitute(event.payload,fields,["input"]);
      return {atMs,event};
    }));
    yield {field,changed,inputs};
  }
}

async function commit(fresh,path) {
  const inputs=[],machine=observingInputs(fresh.machine,inputs);
  const {commits}=await replayEarly({...fresh,machine},path);
  check(same(inputs,commits.map(c=>c.input)),"Input example reached different arguments");
  return {inputs,context:path.at(-2).frame.context,prior:commits.at(-2).state,state:commits.at(-1).state};
}

export function auditInputPair(row,{field,changed,before,after}) {
  function data({inputs,context,prior}) {
    const {atMs,event}=inputs.at(-1);
    check(prior.tag===row.state && event.kind===row.event,"Different decision in input example");
    return {now:atMs,start:context,saved:prior.value,input:event.payload};
  }
  const a=data(before),b=data(after),x=observed(a,field),y=observed(b,field);
  const role=field.split(".")[0];
  const replaced={...a,[role]:substitute(a[role],{[field]:y},[role])};
  check(["input","saved","start"].includes(role) && x!==undefined && y!==undefined && x!==y &&
    same(replaced,b) && change(before.inputs,after.inputs,true) &&
    row.claim.cells.some(c=>c.terminal && c.to===before.state.tag),"Expected one changed terminal decision input");
  check(changed===!same(before.state,after.state),"SQLite disagrees on the effect of "+field);
  return [x,y];
}

export async function inputPairs(plan,p,verified,row,targets) {
  const explored={decisions:0},pairs=[];
  const seed=row.examples.find(e=>p.machine.terminalTags.has(e.state.tag))?.inputs;
  const path=seed && pathFor(plan,p,seed,explored);
  if (!path || !targets.length) return pairs;
  for (const {field,changed,inputs} of candidates(plan,path,targets,seed)) {
    const [a,b]=inputs.map(xs=>directTrace(p,xs,explored));
    if (!a || !b) continue;
    const fresh=await verified();
    check(fresh.info.digest===plan.digest,"Changed build during input comparison");
    const trial={field,changed,before:await commit(fresh,a),after:await commit(fresh,b)};
    auditInputPair(row,trial);
    pairs.push(trial);
  }
  return pairs;
}
